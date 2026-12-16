'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');
const {
  createGoogleDriveClient,
  createGoogleDriveOAuthClient,
  DRIVE_METADATA_READ_SCOPE,
  getGoogleDriveOAuthConfig,
} = require('../config/googleDrive');
const Agency = require('../models/Agency');
const AutomaticRefreshJob = require('../models/AutomaticRefreshJob');
const DriveFileSyncEvent = require('../models/DriveFileSyncEvent');
const DriveFileSyncRegistry = require('../models/DriveFileSyncRegistry');
const DriveFolderRegistry = require('../models/DriveFolderRegistry');
const DriveWatchChannel = require('../models/DriveWatchChannel');
const DriveWatchState = require('../models/DriveWatchState');
const { identifyFileType, getFilePeriod } = require('../utils/agencyFileRefreshUtils');
const { iterateDriveDescendants } = require('./agencyDriveRefresh');
const { retryTransientGoogleDriveOperation } = require('./googleDriveService');
const { logEvent } = require('../utils/consoleLogger');

const ACCOUNT_KEY = 'primary';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_FOLDER_DEPTH = 8;
const CHANGE_PAGE_SIZE = 100;
const MAX_CHANGE_PAGES_PER_CYCLE = 5;
const CHANNEL_LIFETIME_MS = 6 * 24 * 60 * 60 * 1000;
const CHANNEL_RENEWAL_WINDOW_MS = 24 * 60 * 60 * 1000;
const BOOTSTRAP_RETRY_MS = 5 * 60 * 1000;
const EVENT_GROUPING_MS = 30 * 1000;
const EVENT_MAX_WAIT_MS = 2 * 60 * 1000;
const BATCH_SIZE = 200;
let driveMetadataScopeCheck;

function isGoogleInvalidGrantError(error) {
  const providerError = error?.response?.data?.error
    || error?.cause?.response?.data?.error
    || error?.error;
  return providerError === 'invalid_grant'
    || /\binvalid_grant\b/i.test(String(error?.message || ''));
}

function validateRefreshTokenFormat(refreshToken, refreshTokenSource = 'GOOGLE_OAUTH_REFRESH_TOKEN') {
  if (typeof refreshToken === 'string' && refreshToken && !/\s/.test(refreshToken)) return;
  const error = new Error(
    `El refresh token activo (${refreshTokenSource || 'GOOGLE_OAUTH_REFRESH_TOKEN'}) está vacío o contiene espacios/saltos. Configura el valor completo, sin modificarlo.`,
  );
  error.code = 403;
  throw error;
}

function validateDriveMetadataScope(scopes, refreshTokenSource = 'GOOGLE_OAUTH_REFRESH_TOKEN') {
  if (Array.isArray(scopes) && scopes.includes(DRIVE_METADATA_READ_SCOPE)) return;
  const error = new Error(
    `El refresh token activo (${refreshTokenSource || 'GOOGLE_OAUTH_REFRESH_TOKEN'}) no tiene drive.metadata.readonly. Actualiza exactamente esa variable en el entorno del backend y reinícialo.`,
  );
  error.code = 403;
  throw error;
}

function ensureDriveMetadataScope() {
  const config = getGoogleDriveOAuthConfig();
  validateRefreshTokenFormat(config.refreshToken, config.refreshTokenSource);
  const refreshTokenFingerprint = crypto.createHash('sha256')
    .update(config.refreshToken || '')
    .digest('hex');
  if (!driveMetadataScopeCheck || driveMetadataScopeCheck.fingerprint !== refreshTokenFingerprint) {
    const promise = (async () => {
      const oauthClient = createGoogleDriveOAuthClient(config);
      oauthClient.setCredentials({ refresh_token: config.refreshToken });
      const { token } = await oauthClient.getAccessToken();
      if (!token) throw new Error('Google no entregó un token para validar los permisos de Drive.');
      const tokenInfo = await oauthClient.getTokenInfo(token);
      return tokenInfo.scopes;
    })().catch((error) => {
      if (
        driveMetadataScopeCheck?.fingerprint === refreshTokenFingerprint
        && !isGoogleInvalidGrantError(error)
        && ![401, 403].includes(Number(error?.code || error?.response?.status))
      ) {
        driveMetadataScopeCheck = null;
      }
      throw error;
    });
    driveMetadataScopeCheck = { fingerprint: refreshTokenFingerprint, promise };
  }
  return driveMetadataScopeCheck.promise.then((scopes) => (
    validateDriveMetadataScope(scopes, config.refreshTokenSource)
  ));
}

function getWatchState() {
  return DriveWatchState.findOneAndUpdate(
    { _id: ACCOUNT_KEY },
    { $setOnInsert: { status: 'uninitialized', pageToken: '' } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
}

function getBusinessPeriods(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Monterrey',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(date);
  const year = Number(parts.find(({ type }) => type === 'year')?.value);
  const month = Number(parts.find(({ type }) => type === 'month')?.value);
  const previous = month === 1
    ? { year: year - 1, month: 12 }
    : { year, month: month - 1 };
  return [previous, { year, month }];
}

function periodIsInWindow(period, periods = getBusinessPeriods()) {
  return Boolean(period && periods.some((item) => item.year === period.year && item.month === period.month));
}

function channelTokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function validateChannelToken(channel, token) {
  if (!channel || typeof token !== 'string' || !token) return false;
  const actual = Buffer.from(channelTokenHash(token), 'hex');
  const expected = Buffer.from(channel.tokenHash || '', 'hex');
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function validateWebhookUrl(value = getGoogleDriveOAuthConfig().watchWebhookUrl) {
  if (!value) throw new Error('Configura DRIVE_WATCH_WEBHOOK_URL con la URL HTTPS pública del webhook.');
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('DRIVE_WATCH_WEBHOOK_URL debe ser una URL HTTPS válida.');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Error('DRIVE_WATCH_WEBHOOK_URL debe usar HTTPS y no incluir credenciales.');
  }
  return parsed.toString();
}

function normalizeExpiration(value, fallback) {
  const timestamp = Number(value);
  return Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp) : fallback;
}

async function provisionDriveWatch(drive, state) {
  const config = getGoogleDriveOAuthConfig();
  const address = validateWebhookUrl(config.watchWebhookUrl);
  if (!state.pageToken) {
    const { data } = await retryTransientGoogleDriveOperation(
      () => drive.changes.getStartPageToken({ supportsAllDrives: true }),
    );
    if (!data.startPageToken) throw new Error('Google Drive no devolvió un startPageToken.');
    state.pageToken = data.startPageToken;
    state.status = 'uninitialized';
    await state.save();
  }

  const channelId = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('base64url');
  const requestedExpiration = new Date(Date.now() + CHANNEL_LIFETIME_MS);
  await DriveWatchChannel.create({
    channelId,
    tokenHash: channelTokenHash(token),
    expiration: requestedExpiration,
    status: 'provisioning',
  });

  try {
    const { data } = await retryTransientGoogleDriveOperation(
      () => drive.changes.watch({
        pageToken: state.pageToken,
        supportsAllDrives: true,
        requestBody: {
          id: channelId,
          type: 'web_hook',
          address,
          token,
          expiration: String(requestedExpiration.getTime()),
        },
      }),
    );
    if (!data.resourceId) throw new Error('Google Drive no devolvió el resourceId del canal Watch.');
    const expiration = normalizeExpiration(data.expiration, requestedExpiration);
    await DriveWatchChannel.updateOne(
      { channelId },
      { $set: { resourceId: data.resourceId, expiration, status: 'active' } },
    );
    await DriveWatchChannel.updateMany(
      { channelId: { $ne: channelId }, status: 'active' },
      { $set: { status: 'retiring' } },
    );
    await DriveWatchState.updateOne(
      { _id: ACCOUNT_KEY },
      { $set: { status: 'active', lastError: '' } },
    );
  } catch (error) {
    await DriveWatchChannel.deleteOne({ channelId });
    throw error;
  }
}

async function ensureDriveWatch({ force = false } = {}) {
  const state = await getWatchState();
  const drive = createGoogleDriveClient();
  const activeChannel = await DriveWatchChannel.findOne({
    status: 'active',
    expiration: { $gt: new Date(Date.now() + CHANNEL_RENEWAL_WINDOW_MS) },
  }).sort({ expiration: -1 });
  if (!force && activeChannel) return { state, channel: activeChannel };
  await provisionDriveWatch(drive, state);
  const channel = await DriveWatchChannel.findOne({ status: 'active' }).sort({ createdAt: -1 });
  return { state: await getWatchState(), channel };
}

async function upsertAutomaticRefreshJob(agencyId, year, month, source = 'drive_watch', delayMs = EVENT_GROUPING_MS) {
  if (source === 'bootstrap') {
    const completedBootstrap = await AutomaticRefreshJob.findOne({
      agencyId,
      year,
      month,
      source: 'bootstrap',
      status: 'completed',
    });
    if (completedBootstrap) return completedBootstrap;
  }

  const now = new Date();
  const firstQueuedAt = {
    $cond: [
      { $in: ['$status', ['queued', 'processing']] },
      { $ifNull: ['$firstQueuedAt', now] },
      now,
    ],
  };
  const isProcessing = { $eq: ['$status', 'processing'] };
  const maxWaitDeadline = { $add: [firstQueuedAt, EVENT_MAX_WAIT_MS] };
  const updatePipeline = [{
    $set: {
      agencyId: { $literal: new mongoose.Types.ObjectId(String(agencyId)) },
      year: { $literal: year },
      month: { $literal: month },
      source: { $literal: source },
      status: { $cond: [isProcessing, 'processing', 'queued'] },
      dirty: { $cond: [isProcessing, true, false] },
      attempts: {
        $cond: [
          { $in: ['$status', ['queued', 'processing']] },
          { $ifNull: ['$attempts', 0] },
          0,
        ],
      },
      firstQueuedAt,
      lastChangeAt: now,
      scheduledAt: {
        $cond: [
          isProcessing,
          { $ifNull: ['$scheduledAt', now] },
          { $min: [new Date(now.getTime() + delayMs), maxWaitDeadline] },
        ],
      },
      startedAt: { $cond: [isProcessing, '$startedAt', null] },
      completedAt: { $literal: null },
      lastError: { $literal: '' },
      createdAt: { $ifNull: ['$createdAt', now] },
      updatedAt: now,
    },
  }];
  const filter = { agencyId, year, month };
  try {
    return await AutomaticRefreshJob.findOneAndUpdate(filter, updatePipeline, {
      upsert: true,
      new: true,
      timestamps: false,
    });
  } catch (error) {
    if (error.code !== 11000) throw error;
    return AutomaticRefreshJob.findOneAndUpdate(filter, updatePipeline, {
      new: true,
      timestamps: false,
    });
  }
}

function buildFileRegistryRecord(file, agency, rootFolderId, ancestorFolderIds, folderPath) {
  const path = [...folderPath, file.name || ''].filter(Boolean).join('/');
  const classificationInput = { ...file, folderPath, path };
  const period = getFilePeriod(classificationInput);
  const type = identifyFileType(classificationInput);
  return {
    fileId: file.id,
    agencyId: agency._id,
    rootFolderId,
    fileName: file.name || '',
    mimeType: file.mimeType || '',
    size: file.size === undefined ? null : Number(file.size),
    parents: file.parents || [],
    ancestorFolderIds,
    folderPath,
    documentType: type?.key || '',
    periodYear: period?.year || null,
    periodMonth: period?.month || null,
    driveModifiedTime: file.modifiedTime ? new Date(file.modifiedTime) : null,
    trashed: Boolean(file.trashed),
    lastAction: 'bootstrap',
    lastDetectedAt: new Date(),
  };
}

async function flushBulk(model, operations) {
  if (operations.length) await model.bulkWrite(operations, { ordered: false });
  operations.length = 0;
}

async function bootstrapDriveRegistry(drive, agencies, { source = 'bootstrap' } = {}) {
  const periods = getBusinessPeriods();
  const windowKeys = new Set(periods.map(({ year, month }) => `${year}-${month}`));
  const seenRootFolders = new Set();
  const bootstrapErrors = [];
  for (const agency of agencies) {
    const rootFolderId = agency.archivos.carpetaPrincipal;
    if (seenRootFolders.has(rootFolderId)) {
      throw new Error(`La carpeta de Drive ${rootFolderId} está asignada a más de una agencia.`);
    }
    seenRootFolders.add(rootFolderId);
    const ancestorsByFolderId = new Map([[rootFolderId, [rootFolderId]]]);
    const folderOperations = [];
    const fileOperations = [];
    let rootFolder;
    try {
      rootFolder = await retryTransientGoogleDriveOperation(
        () => drive.files.get({
          fileId: rootFolderId,
          fields: 'id,name,mimeType,parents,trashed',
          supportsAllDrives: true,
        }),
      );
    } catch (error) {
      const status = Number(error.code || error.response?.status);
      if (![404, 410].includes(status)) throw error;
      const issue = {
        agencyId: String(agency._id),
        agencyName: agency.nombre || '',
        folderId: rootFolderId,
        message: error.message || 'Google Drive no encontró la carpeta configurada.',
        at: new Date(),
      };
      bootstrapErrors.push(issue);
      logEvent('drive_sync_agency_folder_missing', issue);
      continue;
    }
    if (rootFolder.data.mimeType !== FOLDER_MIME || rootFolder.data.trashed) {
      const issue = {
        agencyId: String(agency._id),
        agencyName: agency.nombre || '',
        folderId: rootFolderId,
        message: 'El ID configurado no corresponde a una carpeta activa de Drive.',
        at: new Date(),
      };
      bootstrapErrors.push(issue);
      logEvent('drive_sync_agency_folder_invalid', issue);
      continue;
    }
    folderOperations.push({
      updateOne: {
        filter: { folderId: rootFolderId },
        update: {
          $set: {
            folderId: rootFolderId,
            agencyId: agency._id,
            rootFolderId,
            parentFolderId: '',
            name: rootFolder.data.name || '',
            folderPath: [],
            ancestorFolderIds: [rootFolderId],
            isActive: true,
            lastSeenAt: new Date(),
          },
        },
        upsert: true,
      },
    });

    for await (const file of iterateDriveDescendants(drive, rootFolderId)) {
      const parentId = file.parents?.[0] || rootFolderId;
      const parentAncestors = ancestorsByFolderId.get(parentId) || [rootFolderId];
      if (file.mimeType === FOLDER_MIME) {
        const ancestors = [...parentAncestors, file.id];
        ancestorsByFolderId.set(file.id, ancestors);
        folderOperations.push({
          updateOne: {
            filter: { folderId: file.id },
            update: {
              $set: {
                folderId: file.id,
                agencyId: agency._id,
                rootFolderId,
                parentFolderId: parentId,
                name: file.name || '',
                folderPath: [...file.folderPath, file.name].filter(Boolean),
                ancestorFolderIds: ancestors,
                isActive: true,
                lastSeenAt: new Date(),
              },
            },
            upsert: true,
          },
        });
      } else {
        const record = buildFileRegistryRecord(
          file,
          agency,
          rootFolderId,
          parentAncestors,
          file.folderPath || [],
        );
        if (record.periodYear && windowKeys.has(`${record.periodYear}-${record.periodMonth}`)) {
          fileOperations.push({
            updateOne: {
              filter: { fileId: file.id },
              update: { $set: record },
              upsert: true,
            },
          });
        }
      }

      if (folderOperations.length >= BATCH_SIZE) await flushBulk(DriveFolderRegistry, folderOperations);
      if (fileOperations.length >= BATCH_SIZE) await flushBulk(DriveFileSyncRegistry, fileOperations);
    }
    await flushBulk(DriveFolderRegistry, folderOperations);
    await flushBulk(DriveFileSyncRegistry, fileOperations);
    for (const period of periods) {
      await upsertAutomaticRefreshJob(agency._id, period.year, period.month, source, 0);
    }
  }
  await DriveWatchState.updateOne(
    { _id: ACCOUNT_KEY },
    { $set: { bootstrapErrors } },
  );
  return bootstrapErrors;
}

async function runBootstrapIfNeeded(drive) {
  const state = await getWatchState();
  if (state.initialSyncComplete) return;
  if (state.bootstrapAttemptAt && Date.now() - state.bootstrapAttemptAt.getTime() < BOOTSTRAP_RETRY_MS) return;

  await DriveWatchState.updateOne(
    { _id: ACCOUNT_KEY },
    { $set: { bootstrapAttemptAt: new Date(), bootstrapErrors: [] } },
  );
  const agencies = await Agency.find({
    'archivos.carpetaPrincipal': { $exists: true, $nin: ['', null] },
  }).select('_id nombre archivos.carpetaPrincipal').lean();
  const source = state.fullResyncRequired ? 'drive_watch' : 'bootstrap';
  await bootstrapDriveRegistry(drive, agencies, { source });
  await DriveWatchState.updateOne(
    { _id: ACCOUNT_KEY },
    { $set: { initialSyncComplete: true, fullResyncRequired: false, lastError: '' } },
  );
}

async function resolveDriveContext(drive, parents, fileId = '') {
  const firstParent = Array.isArray(parents) ? parents[0] : '';
  if (!firstParent) return null;

  const reverseFolders = [];
  const visited = new Set();
  let currentId = firstParent;
  for (let depth = 0; currentId && depth <= MAX_FOLDER_DEPTH; depth += 1) {
    if (visited.has(currentId)) throw new Error('Drive devolvió una jerarquía circular de carpetas.');
    visited.add(currentId);
    const agencies = await Agency.find({
      'archivos.carpetaPrincipal': currentId,
    }).select('_id archivos.carpetaPrincipal').limit(2).lean();
    if (agencies.length > 1) {
      throw new Error(`La carpeta de Drive ${currentId} está asignada a más de una agencia.`);
    }
    const agency = agencies[0];
    if (agency) {
      const folders = reverseFolders.reverse();
      const ancestorFolderIds = [currentId, ...folders.map(({ id }) => id)];
      const folderPath = folders.map(({ name }) => name).filter(Boolean);
      const folderOperations = folders.map((folder, index) => ({
        updateOne: {
          filter: { folderId: folder.id },
          update: {
            $set: {
              folderId: folder.id,
              agencyId: agency._id,
              rootFolderId: currentId,
              parentFolderId: folder.parentId,
              name: folder.name,
              folderPath: folderPath.slice(0, index + 1),
              ancestorFolderIds: ancestorFolderIds.slice(0, index + 2),
              isActive: true,
              lastSeenAt: new Date(),
            },
          },
          upsert: true,
        },
      }));
      if (folderOperations.length) await DriveFolderRegistry.bulkWrite(folderOperations, { ordered: false });
      return {
        agencyId: agency._id,
        rootFolderId: currentId,
        ancestorFolderIds,
        folderPath,
      };
    }

    let parent;
    try {
      const { data } = await retryTransientGoogleDriveOperation(
        () => drive.files.get({
          fileId: currentId,
          fields: 'id,name,mimeType,parents,trashed',
          supportsAllDrives: true,
        }),
      );
      parent = data;
    } catch (error) {
      const status = Number(error.code || error.response?.status);
      if (status !== 404 && status !== 410) throw error;
      const cached = await DriveFolderRegistry.findOne({ folderId: currentId, isActive: true }).lean();
      if (cached?.agencyId && cached.rootFolderId) {
        return {
          agencyId: cached.agencyId,
          rootFolderId: cached.rootFolderId,
          ancestorFolderIds: cached.ancestorFolderIds,
          folderPath: cached.folderPath,
        };
      }
      return null;
    }
    if (parent.mimeType !== FOLDER_MIME || parent.trashed) return null;
    reverseFolders.push({
      id: parent.id,
      name: parent.name || '',
      parentId: parent.parents?.[0] || '',
    });
    currentId = parent.parents?.[0] || '';
  }
  if (currentId) {
    // No es un fallo del worker: el archivo no cuelga de una carpeta de agencia dentro
    // de la profundidad admitida, así que se trata como fuera de las carpetas vigiladas.
    // Lanzar un error aquí dejaba el cursor sin avanzar y bloqueaba toda la cola de Drive.
    logEvent('drive_sync_folder_depth_exceeded', {
      fileId: fileId || firstParent,
      maxFolderDepth: MAX_FOLDER_DEPTH,
    });
  }
  return null;
}

function eventTypeForChange(change, previous, file, context) {
  if (change.removed) return 'removed';
  if (file?.trashed) return 'trashed';
  const previousAgencyId = previous?.agencyId ? String(previous.agencyId) : '';
  const currentAgencyId = context?.agencyId ? String(context.agencyId) : '';
  if (!previousAgencyId && currentAgencyId) return previous ? 'moved_in' : 'created';
  if (previousAgencyId && !currentAgencyId) return 'moved_out';
  if (previousAgencyId !== currentAgencyId) return 'moved';
  if (previous && JSON.stringify(previous.parents || []) !== JSON.stringify(file?.parents || [])) return 'moved';
  if (previous && (
    previous.fileName !== file?.name
    || String(previous.driveModifiedTime || '') !== String(file?.modifiedTime || '')
  )) return 'updated';
  return 'changed';
}

async function upsertChangeEvent(data) {
  try {
    return await DriveFileSyncEvent.findOneAndUpdate(
      { eventKey: data.eventKey },
      { $setOnInsert: data },
      { upsert: true, new: true, timestamps: false },
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
    return DriveFileSyncEvent.findOne({ eventKey: data.eventKey });
  }
}

async function enqueueEventPeriods(event) {
  const pairs = new Map();
  const addPair = (agencyId, year, month) => {
    if (!agencyId || !periodIsInWindow({ year, month })) return;
    pairs.set(`${agencyId}:${year}:${month}`, { agencyId, year, month });
  };
  addPair(event.previousAgencyId, event.previousPeriodYear, event.previousPeriodMonth);
  addPair(event.agencyId, event.periodYear, event.periodMonth);
  for (const period of pairs.values()) {
    await upsertAutomaticRefreshJob(period.agencyId, period.year, period.month);
  }
  return pairs.size;
}

async function requeueFolderDescendants(fileId, previousFolder, currentFolderContext) {
  const newContext = currentFolderContext;
  const affectedAgencyIds = new Set([
    previousFolder?.agencyId ? String(previousFolder.agencyId) : '',
    newContext?.agencyId ? String(newContext.agencyId) : '',
  ].filter(Boolean));
  for (const agencyId of affectedAgencyIds) {
    for (const period of getBusinessPeriods()) {
      await upsertAutomaticRefreshJob(agencyId, period.year, period.month);
    }
  }

  const updateDescendants = async (model, filter, isFileRegistry) => {
    const operations = [];
    const cursor = model.find(filter).lean().cursor();
    for await (const entry of cursor) {
      const oldAncestors = entry.ancestorFolderIds || [];
      const index = oldAncestors.indexOf(fileId);
      if (index < 0) continue;
      const rootFolderMoved = newContext?.rootFolderId === fileId;
      const changes = newContext
        ? {
          agencyId: newContext.agencyId,
          rootFolderId: newContext.rootFolderId,
          ancestorFolderIds: rootFolderMoved
            ? [fileId, ...oldAncestors.slice(index + 1)]
            : [...newContext.ancestorFolderIds, fileId, ...oldAncestors.slice(index + 1)],
          folderPath: rootFolderMoved
            ? [...newContext.folderPath, ...(entry.folderPath || []).slice(index)]
            : [
              ...newContext.folderPath,
              currentFolderContext.folderName || '',
              ...(entry.folderPath || []).slice(index),
            ].filter(Boolean),
          ...(isFileRegistry ? {} : { isActive: true }),
        }
        : {
          agencyId: null,
          rootFolderId: '',
          ...(isFileRegistry ? {} : { isActive: false }),
        };
      if (isFileRegistry && newContext) {
        const path = [...changes.folderPath, entry.fileName || ''].filter(Boolean).join('/');
        const classification = {
          name: entry.fileName,
          mimeType: entry.mimeType,
          folderPath: changes.folderPath,
          path,
        };
        const type = identifyFileType(classification);
        const period = getFilePeriod(classification);
        changes.documentType = type?.key || '';
        changes.periodYear = period?.year || null;
        changes.periodMonth = period?.month || null;
      }
      operations.push({
        updateOne: {
          filter: isFileRegistry ? { fileId: entry.fileId } : { folderId: entry.folderId },
          update: { $set: changes },
        },
      });
      if (operations.length >= BATCH_SIZE) await flushBulk(model, operations);
    }
    await flushBulk(model, operations);
  };

  await updateDescendants(
    DriveFileSyncRegistry,
    { ancestorFolderIds: fileId },
    true,
  );
  await updateDescendants(
    DriveFolderRegistry,
    { ancestorFolderIds: fileId, folderId: { $ne: fileId } },
    false,
  );
}

async function processDriveChange(drive, change, pageToken, index) {
  const fileId = change.fileId || change.file?.id;
  if (!fileId) throw new Error('changes.list devolvió un cambio sin fileId.');
  const previous = await DriveFileSyncRegistry.findOne({ fileId }).lean();
  const previousFolder = await DriveFolderRegistry.findOne({ folderId: fileId }).lean();
  let file = change.file || null;
  if (!change.removed && (!file?.name || !Array.isArray(file.parents))) {
    try {
      const { data } = await retryTransientGoogleDriveOperation(
        () => drive.files.get({
          fileId,
          fields: 'id,name,mimeType,parents,modifiedTime,size,trashed',
          supportsAllDrives: true,
        }),
      );
      file = data;
    } catch (error) {
      const status = Number(error.code || error.response?.status);
      if (status !== 404 && status !== 410) throw error;
      change.removed = true;
      file = null;
    }
  }

  let context = null;
  if (file && !change.removed && !file.trashed) {
    if (file.mimeType === FOLDER_MIME) {
      const agencies = await Agency.find({
        'archivos.carpetaPrincipal': fileId,
      }).select('_id archivos.carpetaPrincipal').limit(2).lean();
      if (agencies.length > 1) {
        throw new Error(`La carpeta de Drive ${fileId} está asignada a más de una agencia.`);
      }
      const agency = agencies[0];
      context = agency
        ? { agencyId: agency._id, rootFolderId: fileId, ancestorFolderIds: [fileId], folderPath: [], folderName: file.name || '' }
        : await resolveDriveContext(drive, file.parents, fileId);
      if (context) context.folderName = file.name || '';
    } else {
      context = await resolveDriveContext(drive, file.parents, fileId);
    }
  }

  const previousAgencyId = previous?.agencyId || previousFolder?.agencyId || null;
  const previousPeriod = previous?.periodYear && previous?.periodMonth
    ? { year: previous.periodYear, month: previous.periodMonth }
    : null;
  const currentType = file ? identifyFileType(file) : null;
  const currentPeriod = file && context
    ? getFilePeriod({
      ...file,
      folderPath: context.folderPath,
      path: [...context.folderPath, file.name || ''].filter(Boolean).join('/'),
    })
    : null;
  const previousEventState = previous || (previousFolder
    ? {
      agencyId: previousFolder.agencyId,
      parents: previousFolder.parentFolderId ? [previousFolder.parentFolderId] : [],
      fileName: previousFolder.name,
    }
    : null);
  const event = await upsertChangeEvent({
    eventKey: crypto.createHash('sha256').update(`${pageToken}:${index}`).digest('hex'),
    fileId,
    agencyId: context?.agencyId || null,
    previousAgencyId,
    eventType: eventTypeForChange(change, previousEventState, file, context),
    periodYear: currentPeriod?.year || null,
    periodMonth: currentPeriod?.month || null,
    previousPeriodYear: previousPeriod?.year || null,
    previousPeriodMonth: previousPeriod?.month || null,
    previousParents: previous?.parents || (previousFolder?.parentFolderId ? [previousFolder.parentFolderId] : []),
    currentParents: file?.parents || [],
    driveModifiedTime: file?.modifiedTime ? new Date(file.modifiedTime) : null,
    detectedAt: new Date(),
    result: 'pending',
  });
  const alreadyHandled = ['queued', 'processed', 'outside_refresh_window'].includes(event.result);

  if (file?.mimeType === FOLDER_MIME || previousFolder) {
    const folderContext = context
      ? { ...context, folderName: file.name || '' }
      : null;
    const folderRecord = {
      folderId: fileId,
      agencyId: context?.agencyId || null,
      rootFolderId: context?.rootFolderId || '',
      parentFolderId: file?.parents?.[0] || '',
      name: file?.name || previousFolder?.name || '',
      folderPath: context
        ? (context.rootFolderId === fileId ? [] : [...context.folderPath, file?.name || ''])
        : previousFolder?.folderPath || [],
      ancestorFolderIds: context
        ? (context.rootFolderId === fileId ? [fileId] : [...context.ancestorFolderIds, fileId])
        : previousFolder?.ancestorFolderIds || [],
      isActive: Boolean(context && !file?.trashed),
      lastSeenAt: new Date(),
    };
    await DriveFolderRegistry.updateOne(
      { folderId: fileId },
      { $set: folderRecord },
      { upsert: true },
    );
    if (!alreadyHandled) {
      await requeueFolderDescendants(fileId, previousFolder, folderContext);
      await DriveFileSyncEvent.updateOne(
        { _id: event._id },
        { $set: { result: 'queued' } },
      );
    }
  } else {
    const record = file && context
      ? buildFileRegistryRecord(file, {
        _id: context.agencyId,
      }, context.rootFolderId, context.ancestorFolderIds, context.folderPath)
      : {
        fileId,
        agencyId: null,
        rootFolderId: '',
        fileName: file?.name || previous?.fileName || '',
        mimeType: file?.mimeType || previous?.mimeType || '',
        size: file?.size === undefined ? previous?.size || null : Number(file.size),
        parents: file?.parents || [],
        ancestorFolderIds: [],
        folderPath: [],
        documentType: currentType?.key || previous?.documentType || '',
        periodYear: currentPeriod?.year || previous?.periodYear || null,
        periodMonth: currentPeriod?.month || previous?.periodMonth || null,
        driveModifiedTime: file?.modifiedTime ? new Date(file.modifiedTime) : previous?.driveModifiedTime || null,
        trashed: Boolean(change.removed || file?.trashed),
        lastAction: event.eventType,
        lastDetectedAt: new Date(),
      };
    record.lastAction = event.eventType;
    record.lastDetectedAt = new Date();
    await DriveFileSyncRegistry.updateOne(
      { fileId },
      { $set: record },
      { upsert: true },
    );
  }
  if (!alreadyHandled) {
    const queuedCount = await enqueueEventPeriods(event);
    await DriveFileSyncEvent.updateOne(
      { _id: event._id },
      {
        $set: {
          result: queuedCount
            ? 'queued'
            : context
              ? 'outside_refresh_window'
              : 'outside_watched_folders',
        },
      },
    );
  }
}

async function resynchronizeDriveCursor(drive) {
  const { data } = await retryTransientGoogleDriveOperation(
    () => drive.changes.getStartPageToken({ supportsAllDrives: true }),
  );
  if (!data.startPageToken) throw new Error('Google Drive no devolvió un token para resincronizar.');
  await DriveWatchState.updateOne(
    { _id: ACCOUNT_KEY },
    {
      $set: {
        pageToken: data.startPageToken,
        initialSyncComplete: false,
        fullResyncRequired: true,
        bootstrapAttemptAt: null,
        pendingChanges: true,
        status: 'active',
        lastError: 'El pageToken expiró; se inició una resincronización completa.',
      },
    },
  );
}

async function processChangesPage(drive) {
  const state = await getWatchState();
  if (!state.pageToken) throw new Error('No existe pageToken de Drive; inicializa el canal Watch primero.');
  const cursor = state.pageToken;
  const { data } = await retryTransientGoogleDriveOperation(
    () => drive.changes.list({
      pageToken: cursor,
      pageSize: CHANGE_PAGE_SIZE,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      fields: 'nextPageToken,newStartPageToken,changes(fileId,removed,time,file(id,name,mimeType,parents,modifiedTime,size,trashed))',
    }),
  );
  const changes = data.changes || [];
  for (let index = 0; index < changes.length; index += 1) {
    await processDriveChange(drive, changes[index], cursor, index);
  }

  const nextToken = data.nextPageToken || data.newStartPageToken || cursor;
  const notificationCount = state.notificationCount || 0;
  const update = {
    pageToken: nextToken,
    lastProcessedAt: new Date(),
    lastError: '',
    pendingChanges: Boolean(data.nextPageToken),
  };
  const filter = {
    _id: ACCOUNT_KEY,
    pageToken: cursor,
  };
  if (!data.nextPageToken) filter.notificationCount = notificationCount;
  const result = await DriveWatchState.updateOne({ ...filter }, { $set: update });
  if (!result.matchedCount) throw new Error('El pageToken cambió durante el procesamiento; se reintentará desde el cursor durable.');
  return { changes: changes.length, hasMore: Boolean(data.nextPageToken) };
}

async function processPendingChanges(drive) {
  let totalChanges = 0;
  for (let page = 0; page < MAX_CHANGE_PAGES_PER_CYCLE; page += 1) {
    let result;
    try {
      result = await processChangesPage(drive);
    } catch (error) {
      const status = Number(error.code || error.response?.status);
      const message = String(error.message || '');
      if (status === 410 || (status === 400 && /page.?token|start.?page.?token/i.test(message))) {
        await resynchronizeDriveCursor(drive);
        return { totalChanges, resynchronized: true };
      }
      throw error;
    }
    totalChanges += result.changes;
    if (!result.hasMore) break;
  }
  return { totalChanges, resynchronized: false };
}

async function ensureDriveSyncReady() {
  await ensureDriveMetadataScope();
  const previousState = await getWatchState();
  const { state } = await ensureDriveWatch({ force: previousState.renewRequested });
  if (previousState.renewRequested) {
    await DriveWatchState.updateOne(
      { _id: ACCOUNT_KEY },
      { $set: { renewRequested: false } },
    );
  }
  const drive = createGoogleDriveClient();
  await runBootstrapIfNeeded(drive);
  return { state: await getWatchState(), drive };
}

async function stopExpiredChannels(drive) {
  const expired = await DriveWatchChannel.find({
    status: { $in: ['active', 'retiring'] },
    expiration: { $lte: new Date() },
  }).select('channelId resourceId').lean();
  for (const channel of expired) {
    if (channel.resourceId) {
      try {
        await retryTransientGoogleDriveOperation(
          () => drive.channels.stop({
            requestBody: { id: channel.channelId, resourceId: channel.resourceId },
          }),
        );
      } catch (error) {
        logEvent('drive_watch_stop_failed', {
          channelId: channel.channelId,
          message: error.message,
        });
      }
    }
    await DriveWatchChannel.updateOne(
      { channelId: channel.channelId },
      { $set: { status: 'stopped' } },
    );
  }
}

module.exports = {
  ACCOUNT_KEY,
  BATCH_SIZE,
  CHANNEL_RENEWAL_WINDOW_MS,
  bootstrapDriveRegistry,
  resolveDriveContext,
  ensureDriveSyncReady,
  ensureDriveWatch,
  getBusinessPeriods,
  getWatchState,
  isGoogleInvalidGrantError,
  periodIsInWindow,
  processPendingChanges,
  stopExpiredChannels,
  upsertAutomaticRefreshJob,
  validateDriveMetadataScope,
  validateRefreshTokenFormat,
  validateChannelToken,
  validateWebhookUrl,
};
