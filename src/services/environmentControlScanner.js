'use strict';

const {
  ENVIRONMENT_CATEGORIES,
  ENVIRONMENT_VOCABULARY,
} = require('../formatosGeneradores/medioAmbiente/environmentControlCategories');
const { retryTransientGoogleDriveOperation } = require('./googleDriveService');

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const MAX_ENTRIES = 100000;
const CONCURRENCY = 6;
const BRAND_DEPTH = 1;
const CITY_DEPTH = 2;
const CATEGORY_DEPTH = 3;

function normalizeName(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('es-MX')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function extractFolderId(input) {
  const text = String(input || '').trim();
  if (!text) return '';
  const fromPath = text.match(/\/folders\/([a-zA-Z0-9_-]+)/);
  if (fromPath) return fromPath[1];
  const fromQuery = text.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (fromQuery) return fromQuery[1];
  return /^[a-zA-Z0-9_-]{10,}$/.test(text) ? text : '';
}

function buildFolderUrl(folderId) {
  return `https://drive.google.com/drive/folders/${folderId}`;
}

const VALUE_EXPIRED = 0.5; // ámbar en el semáforo de la plantilla (>= 0.1 y < 1)

function stripAccents(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('es-MX');
}

function levenshtein(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

function correctToken(token) {
  if (token.length < 4 || ENVIRONMENT_VOCABULARY.includes(token)) return token;
  const maxDistance = token.length >= 7 ? 2 : 1;
  let best = token;
  let bestDistance = maxDistance + 1;
  for (const word of ENVIRONMENT_VOCABULARY) {
    if (Math.abs(word.length - token.length) > maxDistance) continue;
    const distance = levenshtein(token, word);
    if (distance < bestDistance) { best = word; bestDistance = distance; }
  }
  return best;
}

// Banderas del nombre: (NA)/(NO APLICA) → NA; vencida/vencido/vencidas → ámbar.
function getFolderFlags(folderName) {
  const raw = stripAccents(folderName);
  const notApplicable = /\bno\s+aplica\b/.test(raw) || /\(\s*n\.?\s*a\.?\s*\)/.test(raw);
  const expired = /\bvencid[oa]s?\b|\bvencimiento\b/.test(raw);
  return { notApplicable, expired };
}

// Prioridad: NA > vencida (0.5) > con archivos (1) > sin archivos (0).
function classifyCategoryFolder(folderName, fileCount) {
  const { notApplicable, expired } = getFolderFlags(folderName);
  if (notApplicable) return { value: 'NA', flag: 'NO_APLICA' };
  if (expired) return { value: VALUE_EXPIRED, flag: 'VENCIDA' };
  return fileCount > 0 ? { value: 1, flag: 'OK' } : { value: 0, flag: 'VACIA' };
}

function tokenizeCategoryName(folderName) {
  return normalizeName(folderName)
    .replace(/\bvencid[oa]s?\b|\bvencimiento\b/g, ' ')
    .split(' ')
    .filter((token) => token && !['na', 'no', 'aplica'].includes(token))
    .map((token) => (token.length > 4 && token.endsWith('s') && !ENVIRONMENT_VOCABULARY.includes(token)
      ? correctToken(token.slice(0, -1)) : correctToken(token)));
}

function matchCategory(folderName, categories = ENVIRONMENT_CATEGORIES) {
  const tokens = new Set(tokenizeCategoryName(folderName));
  return categories.find((category) => (
    category.all.some((rule) => rule.every((token) => tokens.has(token)))
    && !(category.none || []).some((token) => tokens.has(token))
  )) || null;
}

async function listChildren(drive, parentId) {
  const items = [];
  let pageToken;
  do {
    const { data } = await retryTransientGoogleDriveOperation(() => drive.files.list({
      q: `'${String(parentId).replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' in parents and trashed = false`,
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,size)',
      pageSize: 1000,
      pageToken,
      orderBy: 'name',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
      corpora: 'allDrives',
    }));
    items.push(...(data.files || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return items;
}

// Recorre toda la carpeta padre. Devuelve entradas crudas (carpetas y archivos).
async function scanEnvironmentTree(drive, rootFolderId, { onProgress } = {}) {
  const { data: root } = await retryTransientGoogleDriveOperation(() => drive.files.get({
    fileId: rootFolderId,
    fields: 'id,name,mimeType,modifiedTime,trashed',
    supportsAllDrives: true,
  }));
  if (root.mimeType !== FOLDER_MIME || root.trashed) {
    throw new Error('La URL no corresponde a una carpeta accesible de Google Drive.');
  }

  const entries = [{
    type: 'folder', depth: 0, id: root.id, parentId: '', name: root.name, path: root.name,
    mimeType: FOLDER_MIME, size: '', modifiedTime: root.modifiedTime || '', ancestors: [],
  }];
  const counts = { folders: 1, files: 0, errors: 0, truncated: false };
  let level = [entries[0]];

  while (level.length && !counts.truncated) {
    const next = [];
    for (let i = 0; i < level.length; i += CONCURRENCY) {
      const batch = level.slice(i, i + CONCURRENCY);
      const results = await Promise.all(batch.map(async (folder) => {
        try {
          return { folder, children: await listChildren(drive, folder.id) };
        } catch (error) {
          counts.errors += 1;
          return { folder, children: [], error };
        }
      }));
      for (const { folder, children } of results) {
        for (const child of children) {
          if (entries.length >= MAX_ENTRIES) { counts.truncated = true; break; }
          const isFolder = child.mimeType === FOLDER_MIME;
          const entry = {
            type: isFolder ? 'folder' : 'file',
            depth: folder.depth + 1,
            id: child.id,
            parentId: folder.id,
            name: child.name,
            path: `${folder.path}/${child.name}`,
            mimeType: child.mimeType || '',
            size: child.size || '',
            modifiedTime: child.modifiedTime || '',
            ancestors: [...folder.ancestors, folder.id],
          };
          entries.push(entry);
          if (isFolder) { counts.folders += 1; next.push(entry); } else { counts.files += 1; }
        }
      }
      onProgress?.({ ...counts });
    }
    level = next;
  }
  return { root, entries, counts };
}

// Convierte el inventario en filas por sucursal (marca + ciudad) y anota cada entrada.
function buildControlRows(entries, categories = ENVIRONMENT_CATEGORIES) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const categoryFolders = new Map();
  for (const entry of entries) {
    if (entry.type === 'folder' && entry.depth === CATEGORY_DEPTH) {
      categoryFolders.set(entry.id, { entry, files: 0, folders: 0, latest: '' });
    }
  }
  for (const entry of entries) {
    if (entry.depth <= CATEGORY_DEPTH) continue;
    const owner = categoryFolders.get(entry.ancestors[CATEGORY_DEPTH]);
    if (!owner) continue;
    if (entry.type === 'file') {
      owner.files += 1;
      if (entry.modifiedTime > owner.latest) owner.latest = entry.modifiedTime;
    } else {
      owner.folders += 1;
    }
  }

  const rowsByCity = new Map();
  const cities = entries.filter((entry) => entry.type === 'folder' && entry.depth === CITY_DEPTH);
  const brands = new Set();
  for (const city of cities) {
    const brand = byId.get(city.parentId);
    brands.add(brand.id);
    rowsByCity.set(city.id, {
      marca: brand.name,
      ciudad: city.name,
      sucursal: `${brand.name} ${city.name}`.replace(/\s+/g, ' ').trim(),
      folderUrl: buildFolderUrl(city.id),
      values: Object.fromEntries(categories.map((category) => [category.key, 0])),
      details: {},
    });
  }

  const annotations = new Map();
  let unmatched = 0;
  let matchedFolders = 0;
  for (const { entry, files, folders, latest } of categoryFolders.values()) {
    const row = rowsByCity.get(entry.parentId);
    if (!row) continue;
    const category = matchCategory(entry.name, categories);
    if (!category) { unmatched += 1; annotations.set(entry.id, { category: '', flag: 'SIN_CATEGORIA', files }); continue; }
    matchedFolders += 1;
    const result = classifyCategoryFolder(entry.name, files);
    annotations.set(entry.id, { category: category.column, flag: result.flag, files });
    const previous = row.details[category.key];
    const detail = {
      folderId: entry.id, folderName: entry.name, flag: result.flag, value: result.value,
      files, subfolders: folders, latestFileAt: latest, url: buildFolderUrl(entry.id),
    };
    // Duplicados: 1 > vencida > NA > 0
    const rank = (value) => (value === 1 ? 3 : value === VALUE_EXPIRED ? 2 : value === 'NA' ? 1 : 0);
    if (!previous || rank(result.value) > rank(previous.value)) {
      row.values[category.key] = result.value;
      row.details[category.key] = detail;
    }
  }

  const rows = [...rowsByCity.values()];
  return {
    rows,
    annotations,
    summary: { brands: brands.size, branches: rows.length, categoryFolders: matchedFolders, unmatchedFolders: unmatched },
  };
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n;]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function buildRawCsv(entries, annotations) {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const header = ['Tipo', 'Nivel', 'Marca', 'Ciudad', 'Categoría detectada', 'Estado de carpeta', '# archivos', 'Nombre', 'Ruta', 'ID Drive', 'ID padre', 'MIME', 'Bytes', 'Modificado en Drive', 'URL'];
  const lines = [header.map(csvCell).join(',')];
  for (const entry of entries) {
    const brand = entry.depth >= BRAND_DEPTH ? (entry.depth === BRAND_DEPTH ? entry : byId.get(entry.ancestors[BRAND_DEPTH])) : null;
    const city = entry.depth >= CITY_DEPTH ? (entry.depth === CITY_DEPTH ? entry : byId.get(entry.ancestors[CITY_DEPTH])) : null;
    const note = annotations.get(entry.id);
    lines.push([
      entry.type === 'folder' ? 'carpeta' : 'archivo',
      entry.depth,
      brand?.name || '',
      city?.name || '',
      note?.category || '',
      note?.flag || '',
      note ? note.files : '',
      entry.name,
      entry.path,
      entry.id,
      entry.parentId,
      entry.mimeType,
      entry.size,
      entry.modifiedTime,
      entry.type === 'folder' ? buildFolderUrl(entry.id) : `https://drive.google.com/file/d/${entry.id}/view`,
    ].map(csvCell).join(','));
  }
  return `\ufeff${lines.join('\r\n')}\r\n`;
}

module.exports = {
  buildControlRows,
  buildFolderUrl,
  buildRawCsv,
  classifyCategoryFolder,
  extractFolderId,
  getFolderFlags,
  matchCategory,
  normalizeName,
  scanEnvironmentTree,
};
