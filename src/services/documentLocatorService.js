'use strict';

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_DESCENDANTS = 50000;
const MAX_DEPTH = 20;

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

  while (queue.length) {
    const current = queue.shift();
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
          await onEntry({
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
        await onEntry({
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
      continue;
    }

    let pageToken = '';
    try {
      do {
        const { data } = await drive.files.list({
          q: `'${escapeDriveQuery(current.id)}' in parents and trashed = false`,
          fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,parents,trashed)',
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
          };
          await onEntry(entry);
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
      await onEntry({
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
    if (counts.truncated) break;
  }
  await onProgress?.(counts);
  return counts;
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
  getDriveFolderPathWithinRoot,
  normalizeAgencyName,
  scanDriveRoot,
};
