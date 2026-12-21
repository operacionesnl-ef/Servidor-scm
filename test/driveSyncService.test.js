'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const Agency = require('../src/models/Agency');
const DriveFileSyncEvent = require('../src/models/DriveFileSyncEvent');
const DriveFileSyncRegistry = require('../src/models/DriveFileSyncRegistry');
const DriveFolderRegistry = require('../src/models/DriveFolderRegistry');
const DriveWatchChannel = require('../src/models/DriveWatchChannel');
const DriveWatchState = require('../src/models/DriveWatchState');
const AutomaticRefreshJob = require('../src/models/AutomaticRefreshJob');
const {
  DRIVE_FULL_ACCESS_SCOPE,
  DRIVE_FILE_SCOPE,
  DRIVE_METADATA_READ_SCOPE,
  DRIVE_OAUTH_SCOPES,
  getGoogleDriveOAuthConfig,
} = require('../src/config/googleDrive');
const { processPendingChanges, resolveDriveContext } = require('../src/services/driveSyncService');
const {
  bootstrapDriveRegistry,
  getBusinessPeriods,
  isGoogleInvalidGrantError,
  periodIsInWindow,
  upsertAutomaticRefreshJob,
  validateDriveMetadataScope,
  validateRefreshTokenFormat,
  validateChannelToken,
  validateWebhookUrl,
} = require('../src/services/driveSyncService');
const { handleDriveWatchNotification } = require('../src/controllers/driveSyncController');
const { isAuthorizationError } = require('../src/services/automaticRefreshWorker');

function createResponse() {
  return {
    statusCode: 0,
    ended: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    end() {
      this.ended = true;
      return this;
    },
  };
}

function channelTokenHash(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

test('uses America/Monterrey for current and previous business periods', () => {
  assert.deepEqual(
    getBusinessPeriods(new Date('2026-03-01T05:30:00.000Z')),
    [{ year: 2026, month: 1 }, { year: 2026, month: 2 }],
  );
  assert.deepEqual(
    getBusinessPeriods(new Date('2027-01-01T12:00:00.000Z')),
    [{ year: 2026, month: 12 }, { year: 2027, month: 1 }],
  );
  assert.equal(periodIsInWindow({ year: 2026, month: 1 }, [{ year: 2026, month: 1 }]), true);
  assert.equal(periodIsInWindow({ year: 2025, month: 12 }, [{ year: 2026, month: 1 }]), false);
});

test('validates Watch tokens with a constant-time hash comparison', () => {
  const token = 'drive-watch-secret';
  const channel = { tokenHash: channelTokenHash(token) };
  assert.equal(validateChannelToken(channel, token), true);
  assert.equal(validateChannelToken(channel, 'different-secret'), false);
  assert.equal(validateChannelToken(null, token), false);
});

test('requires a public HTTPS webhook URL', () => {
  assert.equal(validateWebhookUrl('https://api.example.com/api/google-drive/watch/notifications'), 'https://api.example.com/api/google-drive/watch/notifications');
  assert.throws(() => validateWebhookUrl('http://api.example.com/watch'), /HTTPS/);
  assert.throws(() => validateWebhookUrl('not-a-url'), /URL HTTPS válida/);
});

test('preserves the legacy refresh-token variable and requests required Drive access', () => {
  const previous = {
    oauth: process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
    legacy: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  delete process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = 'legacy-refresh-token';
  try {
    assert.equal(getGoogleDriveOAuthConfig().refreshToken, 'legacy-refresh-token');
    assert.deepEqual(DRIVE_OAUTH_SCOPES, [DRIVE_FULL_ACCESS_SCOPE]);
  } finally {
    if (previous.oauth === undefined) delete process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
    else process.env.GOOGLE_OAUTH_REFRESH_TOKEN = previous.oauth;
    if (previous.legacy === undefined) delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    else process.env.GOOGLE_DRIVE_REFRESH_TOKEN = previous.legacy;
  }
});

test('prefers the canonical refresh-token variable when both environment values are configured', () => {
  const previous = {
    oauth: process.env.GOOGLE_OAUTH_REFRESH_TOKEN,
    legacy: process.env.GOOGLE_DRIVE_REFRESH_TOKEN,
  };
  process.env.GOOGLE_OAUTH_REFRESH_TOKEN = 'canonical-refresh-token';
  process.env.GOOGLE_DRIVE_REFRESH_TOKEN = 'legacy-refresh-token';
  try {
    const config = getGoogleDriveOAuthConfig();
    assert.equal(config.refreshToken, 'canonical-refresh-token');
    assert.equal(config.refreshTokenSource, 'GOOGLE_OAUTH_REFRESH_TOKEN');
  } finally {
    if (previous.oauth === undefined) delete process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
    else process.env.GOOGLE_OAUTH_REFRESH_TOKEN = previous.oauth;
    if (previous.legacy === undefined) delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;
    else process.env.GOOGLE_DRIVE_REFRESH_TOKEN = previous.legacy;
  }
});

test('requires metadata-read scope on the server refresh token', () => {
  assert.doesNotThrow(() => validateDriveMetadataScope([DRIVE_FULL_ACCESS_SCOPE]));
  assert.doesNotThrow(() => validateDriveMetadataScope([DRIVE_METADATA_READ_SCOPE]));
  assert.throws(
    () => validateDriveMetadataScope([DRIVE_FILE_SCOPE], 'GOOGLE_DRIVE_REFRESH_TOKEN'),
    (error) => error.code === 403
      && /lectura a metadatos de Drive/.test(error.message)
      && /GOOGLE_DRIVE_REFRESH_TOKEN/.test(error.message),
  );
});

test('rejects whitespace in a refresh token before contacting Google', () => {
  assert.doesNotThrow(() => validateRefreshTokenFormat('valid-token'));
  assert.throws(
    () => validateRefreshTokenFormat('token with-space', 'GOOGLE_OAUTH_REFRESH_TOKEN'),
    (error) => error.code === 403 && /contiene espacios\/saltos/.test(error.message),
  );
});

test('resolves only configured roots and registered descendants without walking to ancestors', async () => {
  const originalAgencyFind = Agency.find;
  const originalFolderFindOne = DriveFolderRegistry.findOne;
  const rootAgency = { _id: 'agency-id' };
  const folderQueries = [];
  Agency.find = (filter) => ({
    select() { return this; },
    limit() { return this; },
    async lean() {
      return filter['archivos.carpetaPrincipal'] === 'configured-root' ? [rootAgency] : [];
    },
  });
  DriveFolderRegistry.findOne = (filter) => {
    folderQueries.push(filter);
    return {
      async lean() {
        return filter.folderId === 'registered-child'
          ? {
            agencyId: 'agency-id',
            rootFolderId: 'configured-root',
            ancestorFolderIds: ['configured-root', 'registered-child'],
            folderPath: ['Child'],
          }
          : null;
      },
    };
  };
  const drive = {
    files: {
      get: async () => {
        throw new Error('The context resolver must not fetch ancestor folders.');
      },
    },
  };
  try {
    assert.deepEqual(await resolveDriveContext(['configured-root']), {
      agencyId: 'agency-id',
      rootFolderId: 'configured-root',
      ancestorFolderIds: ['configured-root'],
      folderPath: [],
    });
    assert.deepEqual(await resolveDriveContext(['registered-child']), {
      agencyId: 'agency-id',
      rootFolderId: 'configured-root',
      ancestorFolderIds: ['configured-root', 'registered-child'],
      folderPath: ['Child'],
    });
    assert.equal(await resolveDriveContext(['unrelated-folder']), null);
    assert.deepEqual(folderQueries, [
      { folderId: 'registered-child', isActive: true },
      { folderId: 'unrelated-folder', isActive: true },
    ]);
  } finally {
    Agency.find = originalAgencyFind;
    DriveFolderRegistry.findOne = originalFolderFindOne;
  }
});

test('ignores account changes outside configured roots without registering them', async () => {
  const originals = {
    agencyFind: Agency.find,
    stateFindOneAndUpdate: DriveWatchState.findOneAndUpdate,
    stateUpdateOne: DriveWatchState.updateOne,
    fileFindOne: DriveFileSyncRegistry.findOne,
    fileUpdateOne: DriveFileSyncRegistry.updateOne,
    folderFindOne: DriveFolderRegistry.findOne,
    eventFindOneAndUpdate: DriveFileSyncEvent.findOneAndUpdate,
  };
  const state = { pageToken: 'cursor-1', notificationCount: 0 };
  const agencyQueries = [];
  DriveWatchState.findOneAndUpdate = async () => state;
  DriveWatchState.updateOne = async () => ({ matchedCount: 1 });
  DriveFileSyncRegistry.findOne = () => ({ lean: async () => null });
  DriveFileSyncRegistry.updateOne = async () => {
    throw new Error('An out-of-scope file must not be registered.');
  };
  DriveFolderRegistry.findOne = () => ({ lean: async () => null });
  DriveFileSyncEvent.findOneAndUpdate = async () => {
    throw new Error('An out-of-scope change must not be recorded.');
  };
  Agency.find = (filter) => {
    agencyQueries.push(filter);
    return {
      select() { return this; },
      limit() { return this; },
      lean: async () => [],
    };
  };
  let ancestorFetches = 0;
  const drive = {
    changes: {
      list: async () => ({
        data: {
          changes: [{
            fileId: 'unrelated-file',
            file: {
              id: 'unrelated-file',
              name: 'outside.pdf',
              mimeType: 'application/pdf',
              parents: ['unrelated-folder'],
            },
          }],
          newStartPageToken: 'cursor-2',
        },
      }),
    },
    files: {
      get: async () => {
        ancestorFetches += 1;
        throw new Error('The worker must not walk outside the configured folder tree.');
      },
    },
  };
  try {
    const result = await processPendingChanges(drive);
    assert.deepEqual(result, { totalChanges: 1, resynchronized: false });
    assert.deepEqual(agencyQueries, [{ 'archivos.carpetaPrincipal': 'unrelated-folder' }]);
    assert.equal(ancestorFetches, 0);
  } finally {
    Agency.find = originals.agencyFind;
    DriveWatchState.findOneAndUpdate = originals.stateFindOneAndUpdate;
    DriveWatchState.updateOne = originals.stateUpdateOne;
    DriveFileSyncRegistry.findOne = originals.fileFindOne;
    DriveFileSyncRegistry.updateOne = originals.fileUpdateOne;
    DriveFolderRegistry.findOne = originals.folderFindOne;
    DriveFileSyncEvent.findOneAndUpdate = originals.eventFindOneAndUpdate;
  }
});

test('treats Google invalid_grant responses as authorization failures', () => {
  const error = { response: { data: { error: 'invalid_grant' } } };
  assert.equal(isGoogleInvalidGrantError(error), true);
  assert.equal(isAuthorizationError(error), true);
  assert.equal(isGoogleInvalidGrantError(new Error('temporary network failure')), false);
});

test('does not requeue an already completed bootstrap job when the initial scan retries', async () => {
  const originalFindOne = AutomaticRefreshJob.findOne;
  const originalFindOneAndUpdate = AutomaticRefreshJob.findOneAndUpdate;
  const completedJob = { status: 'completed', source: 'bootstrap', year: 2026, month: 12 };
  let filter;
  AutomaticRefreshJob.findOne = async (value) => {
    filter = value;
    return completedJob;
  };
  AutomaticRefreshJob.findOneAndUpdate = async () => {
    throw new Error('A completed bootstrap job must not be reset.');
  };
  try {
    const result = await upsertAutomaticRefreshJob('507f1f77bcf86cd799439011', 2026, 12, 'bootstrap', 0);
    assert.equal(result, completedJob);
    assert.equal(filter.status, 'completed');
    assert.equal(filter.source, 'bootstrap');
  } finally {
    AutomaticRefreshJob.findOne = originalFindOne;
    AutomaticRefreshJob.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('records an inaccessible agency folder and continues the initial scan', async () => {
  const originalStateUpdate = DriveWatchState.updateOne;
  const updates = [];
  DriveWatchState.updateOne = async (...args) => {
    updates.push(args);
    return { matchedCount: 1 };
  };
  const missingFolderError = new Error('File not found: missing-folder');
  missingFolderError.code = 404;
  try {
    const errors = await bootstrapDriveRegistry({
      files: {
        async get() {
          throw missingFolderError;
        },
      },
    }, [{
      _id: '507f1f77bcf86cd799439011',
      nombre: 'Agencia Norte',
      archivos: { carpetaPrincipal: 'missing-folder' },
    }]);

    assert.equal(errors.length, 1);
    assert.equal(errors[0].agencyName, 'Agencia Norte');
    assert.equal(errors[0].folderId, 'missing-folder');
    assert.deepEqual(updates[updates.length - 1][1].$set.bootstrapErrors, errors);
  } finally {
    DriveWatchState.updateOne = originalStateUpdate;
  }
});

test('rejects notifications with an unregistered resource without changing sync state', async () => {
  const originalFindOne = DriveWatchChannel.findOne;
  const originalStateUpdate = DriveWatchState.updateOne;
  let stateUpdated = false;
  const token = 'drive-watch-secret';
  DriveWatchChannel.findOne = () => ({
    select: async () => ({
      channelId: 'channel-1',
      resourceId: 'registered-resource',
      tokenHash: channelTokenHash(token),
      expiration: new Date(Date.now() + 60_000),
    }),
  });
  DriveWatchState.updateOne = async () => { stateUpdated = true; };
  try {
    const req = {
      get(name) {
        return {
          'X-Goog-Channel-ID': 'channel-1',
          'X-Goog-Resource-ID': 'other-resource',
          'X-Goog-Channel-Token': token,
          'X-Goog-Resource-State': 'update',
          'X-Goog-Message-Number': '9',
        }[name] || '';
      },
    };
    const res = createResponse();
    await handleDriveWatchNotification(req, res, assert.fail);
    assert.equal(res.statusCode, 404);
    assert.equal(stateUpdated, false);
  } finally {
    DriveWatchChannel.findOne = originalFindOne;
    DriveWatchState.updateOne = originalStateUpdate;
  }
});

test('accepts a valid initial sync notification and durably marks changes pending', async () => {
  const originalFindOne = DriveWatchChannel.findOne;
  const originalStateUpdate = DriveWatchState.updateOne;
  const token = 'drive-watch-secret';
  let update;
  DriveWatchChannel.findOne = () => ({
    select: async () => ({
      channelId: 'channel-1',
      resourceId: 'registered-resource',
      tokenHash: channelTokenHash(token),
      expiration: new Date(Date.now() + 60_000),
    }),
  });
  DriveWatchState.updateOne = async (filter, value) => {
    update = { filter, value };
    return { matchedCount: 1 };
  };
  try {
    const req = {
      get(name) {
        return {
          'X-Goog-Channel-ID': 'channel-1',
          'X-Goog-Resource-ID': 'registered-resource',
          'X-Goog-Channel-Token': token,
          'X-Goog-Resource-State': 'sync',
          'X-Goog-Message-Number': '1',
        }[name] || '';
      },
    };
    const res = createResponse();
    await handleDriveWatchNotification(req, res, assert.fail);
    assert.equal(res.statusCode, 204);
    assert.equal(res.ended, true);
    assert.equal(update.filter._id, 'primary');
    assert.equal(update.value.$set.pendingChanges, true);
    assert.equal(update.value.$inc.notificationCount, 1);
  } finally {
    DriveWatchChannel.findOne = originalFindOne;
    DriveWatchState.updateOne = originalStateUpdate;
  }
});
