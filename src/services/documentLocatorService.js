'use strict';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_DESCENDANTS = 50000;
const MAX_DEPTH = 20;
const DRIVE_ROOT_MANIFEST_CACHE_TTL_MS = 300000;
// Tras vencer, la lista se sigue entregando (marcada como `stale`) mientras se renueva.
const DRIVE_ROOT_MANIFEST_STALE_TTL_MS = 6 * 60 * 60 * 1000;
const MANIFEST_SCAN_CONCURRENCY = 8;
const driveRootManifestCache = new Map();

function escapeDriveQuery(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function normalizeAgencyName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es-MX')
    .replace(/\./g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function buildAgencyFolderMatches(agencies, foldersByRoot) {
  const matches = new Map();
  const folderOwners = new Map();
  const folderIndexes = Object.fromEntries(['excelBitacoras', 'pdfSoporte'].map((rootType) => {
    const index = new Map();
    for (const folder of foldersByRoot[rootType]) {
      const name = normalizeAgencyName(folder.name);
      if (!name) continue;
      const candidates = index.get(name) || [];
      candidates.push(folder);
      index.set(name, candidates);
    }
    return [rootType, index];
  }));
  for (const agency of agencies) {
    const identifiers = new Set(
      [agency.nombre, agency.razonSocial]
        .map(normalizeAgencyName)
        .filter((name) => name.length >= 3),
    );
    matches.set(String(agency._id), {
      agency,
      excelBitacoras: [],
      pdfSoporte: [],
    });
    for (const rootType of ['excelBitacoras', 'pdfSoporte']) {
      const candidates = [...identifiers].flatMap((name) => folderIndexes[rootType].get(name) || []);
      matches.get(String(agency._id))[rootType] = candidates;
      for (const folder of candidates) {
        const key = `${rootType}:${folder.driveId}`;
        const owners = folderOwners.get(key) || new Set();
        owners.add(String(agency._id));
        folderOwners.set(key, owners);
      }
    }
  }

  for (const result of matches.values()) {
    for (const rootType of ['excelBitacoras', 'pdfSoporte']) {
      const candidates = result[rootType];
      if (candidates.some((folder) => folderOwners.get(`${rootType}:${folder.driveId}`)?.size > 1)) {
        result[rootType + 'Status'] = 'ambiguous';
      } else {
        result[rootType + 'Status'] = candidates.length === 1
          ? 'matched'
          : candidates.length > 1
            ? 'ambiguous'
            : 'missing';
      }
    }
  }
  return [...matches.values()];
}

async function scanDriveRoot(drive, {
  rootType,
  rootFolderId,
  onEntry,
  onProgress,
  concurrency = 1,
}) {
  if (!rootType || !rootFolderId || typeof onEntry !== 'function') {
    throw new TypeError('Se requieren tipo de raíz, ID de carpeta y manejador de resultados.');
  }

  const { data: root } = await drive.files.get({
    fileId: rootFolderId,
    fields: 'id,name,mimeType,modifiedTime,trashed',
    supportsAllDrives: true,
  });
  if (root.mimeType !== FOLDER_MIME || root.trashed) {
    throw new Error('La raíz configurada no es una carpeta accesible de Google Drive.');
  }

  const queue = [{
    id: root.id,
    name: root.name,
    path: root.name,
    depth: 0,
    ancestors: [],
  }];
  const visited = new Set([root.id]);
  const counts = { folders: 0, files: 0, errors: 0, scannedItems: 0, truncated: false };
  // Las carpetas pueden listarse en paralelo, pero onEntry se sigue llamando de una en una
  // y en orden de llegada, como esperan los manejadores que escriben a disco o a Mongo.
  let emitChain = Promise.resolve();
  const emit = (entry) => {
    emitChain = emitChain.then(() => onEntry(entry));
    return emitChain;
  };

  counts.folders = 1;
  counts.scannedItems = 1;
  await onEntry({
    rootType,
    itemType: 'folder',
    driveId: root.id,
    parentFolderId: '',
    ancestorFolderIds: [],
    name: root.name,
    path: root.name,
    mimeType: FOLDER_MIME,
    driveModifiedTime: root.modifiedTime || null,
  });

  const visit = async (current) => {
    const ancestors = [...current.ancestors, current.id];
    if (current.depth >= MAX_DEPTH) {
      try {
        const { data } = await drive.files.list({
          q: `'${escapeDriveQuery(current.id)}' in parents and trashed = false`,
          fields: 'files(id)',
          pageSize: 1,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
          corpora: 'allDrives',
        });
        if (data.files?.length) {
          counts.errors += 1;
          await emit({
            rootType,
            itemType: 'error',
            driveId: current.id,
            parentFolderId: current.id,
            ancestorFolderIds: ancestors,
            name: current.name,
            path: current.path,
            issue: `Se alcanzó la profundidad máxima de ${MAX_DEPTH}.`,
          });
        }
      } catch {
        counts.errors += 1;
        await emit({
          rootType,
          itemType: 'error',
          driveId: current.id,
          parentFolderId: current.id,
          ancestorFolderIds: ancestors,
          name: current.name,
          path: current.path,
          issue: 'No se pudo verificar el contenido de esta carpeta.',
        });
      }
      return;
    }

    let pageToken = '';
    try {
      do {
        const { data } = await drive.files.list({
          q: `'${escapeDriveQuery(current.id)}' in parents and trashed = false`,
          fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,version,webViewLink,parents,trashed)',
          pageSize: 1000,
          supportsAllDrives: true,
          includeItemsFromAllDrives: true,
          corpora: 'allDrives',
          ...(pageToken ? { pageToken } : {}),
        });
        for (const child of data.files || []) {
          if (counts.scannedItems >= MAX_DESCENDANTS) {
            counts.truncated = true;
            break;
          }
          if (!child.id || child.trashed) continue;
          const path = `${current.path}/${child.name || child.id}`;
          const isFolder = child.mimeType === FOLDER_MIME;
          const entry = {
            rootType,
            itemType: isFolder ? 'folder' : 'file',
            driveId: child.id,
            parentFolderId: child.parents?.[0] || current.id,
            ancestorFolderIds: ancestors,
            name: child.name || '',
            path,
            mimeType: child.mimeType || '',
            sizeBytes: child.size === undefined ? null : Number(child.size),
            driveModifiedTime: child.modifiedTime || null,
            driveVersion: child.version || '',
            webViewLink: child.webViewLink || '',
          };
          await emit(entry);
          counts.scannedItems += 1;
          if (isFolder) {
            counts.folders += 1;
            if (!visited.has(child.id)) {
              visited.add(child.id);
              queue.push({
                id: child.id,
                name: child.name || child.id,
                path,
                depth: current.depth + 1,
                ancestors,
              });
            }
          } else {
            counts.files += 1;
          }
          if (counts.scannedItems % 250 === 0) await onProgress?.(counts);
        }
        if (counts.truncated) break;
        pageToken = data.nextPageToken || '';
      } while (pageToken);
    } catch {
      counts.errors += 1;
      await emit({
        rootType,
        itemType: 'error',
        driveId: current.id,
        parentFolderId: current.id,
        ancestorFolderIds: ancestors,
        name: current.name,
        path: current.path,
        issue: 'No se pudo recorrer esta carpeta.',
      });
    }
  };

  const workers = Math.max(1, Math.min(Number(concurrency) || 1, 16));
  let active = 0;
  await new Promise((resolve, reject) => {
    const pump = () => {
      while (!counts.truncated && active < workers && queue.length) {
        const current = queue.shift();
        active += 1;
        visit(current).then(() => {
          active -= 1;
          pump();
        }, reject);
      }
      if (active === 0 && (counts.truncated || !queue.length)) resolve();
    };
    pump();
  });
  await emitChain;
  await onProgress?.(counts);
  return counts;
}

async function getDriveRootManifest(drive, rootFolderId, { forceRefresh = false } = {}) {
  if (!drive || !rootFolderId) {
    throw new TypeError('Se requieren cliente de Google Drive e ID de carpeta raíz.');
  }

  const cached = driveRootManifestCache.get(rootFolderId);
  if (!forceRefresh && cached) {
    if (cached.manifest && cached.expiresAt > Date.now()) return cached.manifest;
    // Vencida pero reciente: se entrega de inmediato y se renueva en segundo plano, para que
    // abrir una agencia no espere el recorrido completo de SOPORTE.
    if (cached.manifest && cached.staleUntil > Date.now()) {
      if (!cached.promise) {
        getDriveRootManifest(drive, rootFolderId, { forceRefresh: true }).catch(() => {});
      }
      return { ...cached.manifest, stale: true };
    }
    if (cached.promise) return cached.promise;
  }

  for (const [cachedRootId, entry] of driveRootManifestCache) {
    if (!entry.promise && entry.staleUntil <= Date.now()) driveRootManifestCache.delete(cachedRootId);
  }
  const previous = driveRootManifestCache.get(rootFolderId);

  // Mientras se renueva, quien llegue sigue recibiendo la lista anterior si aún es utilizable.
  const cacheEntry = {
    expiresAt: 0,
    staleUntil: previous?.manifest ? previous.staleUntil : 0,
    manifest: previous?.manifest || null,
    promise: null,
  };
  cacheEntry.promise = (async () => {
    const entries = [];
    const summary = await scanDriveRoot(drive, {
      rootType: 'pdfSoporte',
      rootFolderId,
      concurrency: MANIFEST_SCAN_CONCURRENCY,
      onEntry: async (entry) => entries.push(entry),
    });
    const folderPaths = new Map(
      entries
        .filter((entry) => entry.itemType === 'folder')
        .map((entry) => [entry.driveId, `${entry.path.replace(/\/+$/, '')}/`]),
    );
    const parentFolderIds = new Set(
      entries.map((entry) => entry.parentFolderId).filter(Boolean),
    );
    const items = entries
      .filter((entry) => ['folder', 'file'].includes(entry.itemType))
      .map((entry) => {
        const isFolder = entry.itemType === 'folder';
        const path = isFolder
          ? folderPaths.get(entry.driveId)
          : entry.path;
        const item = {
          key: entry.driveId,
          kind: isFolder ? 'folder' : 'file',
          name: entry.name,
          path,
          parentPath: folderPaths.get(entry.parentFolderId) || '',
          contentType: entry.mimeType || '',
          updatedAt: entry.driveModifiedTime || null,
          metadata: {
            driveId: entry.driveId,
            parentFolderId: entry.parentFolderId || '',
            mimeType: entry.mimeType || '',
            webViewLink: entry.webViewLink || '',
            driveVersion: entry.driveVersion || '',
          },
        };
        if (isFolder) item.hasChildren = parentFolderIds.has(entry.driveId);
        else if (entry.sizeBytes !== null) item.size = entry.sizeBytes;
        if (entry.webViewLink) item.url = entry.webViewLink;
        return item;
      });
    const rootEntry = entries.find((entry) => entry.driveId === rootFolderId);
    if (!rootEntry) throw new Error('Google Drive no devolvió la carpeta raíz configurada.');

    return {
      root: {
        id: rootEntry.driveId,
        name: rootEntry.name,
        path: folderPaths.get(rootEntry.driveId),
        updatedAt: rootEntry.driveModifiedTime || null,
      },
      items,
      summary,
      issues: entries
        .filter((entry) => entry.itemType === 'error')
        .map((entry) => ({ path: entry.path, message: entry.issue })),
      generatedAt: new Date().toISOString(),
    };
  })();
  driveRootManifestCache.set(rootFolderId, cacheEntry);

  try {
    const manifest = await cacheEntry.promise;
    if (driveRootManifestCache.get(rootFolderId) === cacheEntry) {
      cacheEntry.manifest = manifest;
      cacheEntry.expiresAt = Date.now() + DRIVE_ROOT_MANIFEST_CACHE_TTL_MS;
      cacheEntry.staleUntil = Date.now() + DRIVE_ROOT_MANIFEST_STALE_TTL_MS;
      cacheEntry.promise = null;
    }
    return manifest;
  } catch (error) {
    if (driveRootManifestCache.get(rootFolderId) === cacheEntry) {
      // Si falla la renovación se conserva la lista anterior en vez de quedarse sin nada.
      if (previous?.manifest) driveRootManifestCache.set(rootFolderId, previous);
      else driveRootManifestCache.delete(rootFolderId);
    }
    throw error;
  }
}

async function getDriveFolderPathWithinRoot(drive, folderId, rootFolderId) {
  if (!folderId || !rootFolderId || folderId === rootFolderId) return null;
  const cache = new Map();
  const getMetadata = async (id) => {
    if (cache.has(id)) return cache.get(id);
    const { data } = await drive.files.get({
      fileId: id,
      fields: 'id,name,mimeType,parents,trashed',
      supportsAllDrives: true,
    });
    cache.set(id, data);
    return data;
  };

  const root = await getMetadata(rootFolderId);
  if (root.mimeType !== FOLDER_MIME || root.trashed) {
    throw new Error('La raíz documental configurada no es accesible.');
  }

  async function findRootPath(currentId, relativePath, depth, ancestors) {
    if (depth > MAX_DEPTH || ancestors.has(currentId)) return null;
    if (currentId === rootFolderId) return [root.name, ...relativePath];
    const current = await getMetadata(currentId);
    if (current.mimeType !== FOLDER_MIME || current.trashed) return null;
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(currentId);
    for (const parentId of current.parents || []) {
      const path = await findRootPath(parentId, [current.name, ...relativePath], depth + 1, nextAncestors);
      if (path) return path;
    }
    return null;
  }

  const path = await findRootPath(folderId, [], 0, new Set());
  if (!path) return null;
  const folder = await getMetadata(folderId);
  return { folderId: folder.id, folderName: folder.name, path: path.join('/') };
}

module.exports = {
  MAX_DEPTH,
  MAX_DESCENDANTS,
  buildAgencyFolderMatches,
  getDriveRootManifest,
  getDriveFolderPathWithinRoot,
  normalizeAgencyName,
  scanDriveRoot,
};
