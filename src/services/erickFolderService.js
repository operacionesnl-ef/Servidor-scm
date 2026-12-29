'use strict';

const { MONTH_NAMES_ES } = require('../utils/drivePatternUtils');
const { resolvePrincipalFile } = require('../utils/monthlyFileSources');
const { isReviewDue } = require('../utils/reviewPeriod');
const {
  escapeDriveQuery,
  findOrCreateFolder,
  getGoogleDriveErrorStatus,
  retryTransientGoogleDriveOperation,
} = require('./googleDriveService');

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const ERICK_FOLDER_NAME = 'Carpeta Erick';
const SERVICES_FOLDER_NAME = 'Servicios EF';
const NO_BRAND_FOLDER_NAME = 'Sin marca';
const CONCURRENCY = 3;
// Marcan cada copia con su original; así se sabe si ya existe y si el original cambió.
const SOURCE_ID_PROPERTY = 'efcoreErickSourceId';
const SOURCE_VERSION_PROPERTY = 'efcoreErickSourceVersion';
const FILE_FIELDS = 'id,name,mimeType,md5Checksum,modifiedTime,trashed,appProperties';

// `folder`: carpeta de Servicios EF donde el sistema guarda ese formato.
const FORMATS = [
  { key: 'archivo1', code: 'ANX', category: 'seguridad', folder: 'Recorridos Seguridad', optional: true },
  { key: 'archivo2', code: 'FOR', category: 'ambiental', folder: 'Recorridos Medio Ambiente' },
  { key: 'archivo3', code: 'REP', category: 'seguridad', folder: 'Recorridos Seguridad' },
  { key: 'archivo4', code: 'REV', category: 'seguridad', folder: 'Recorrido de extintores' },
];

const withRetry = (operation) => retryTransientGoogleDriveOperation(operation, { attempts: 5, delayMs: 1000 });
const isFolder = (file) => file.mimeType === FOLDER_MIME;
const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();
const copyKey = (sourceId, path) => `${sourceId}|${path.map(normalize).join('/')}`;
const getVersion = (file) => file.md5Checksum || file.modifiedTime || '';

function parsePeriod(period) {
  const [year, month] = period.split('-');
  return { year, month: Number(month), monthName: MONTH_NAMES_ES[Number(month) - 1] };
}

async function forEachLimited(items, task) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
    while (queue.length) await task(queue.shift());
  }));
}

async function listChildren(drive, parentId) {
  const items = [];
  let pageToken;
  do {
    const token = pageToken;
    const { data } = await withRetry(() => drive.files.list({
      q: `'${escapeDriveQuery(parentId)}' in parents and trashed = false`,
      spaces: 'drive',
      fields: `nextPageToken,files(${FILE_FIELDS})`,
      pageSize: 1000,
      pageToken: token,
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    }));
    items.push(...(data.files || []));
    pageToken = data.nextPageToken;
  } while (pageToken);
  return items;
}

/** Archivos de un período dentro de una carpeta «Servicios EF»: <categoría>/<año>/<mes>/…, con su ruta. */
async function collectPeriodFiles(drive, servicesFolderId, period) {
  const { year, monthName } = parsePeriod(period);
  const files = [];
  const walk = async (folderId, path) => {
    const children = await listChildren(drive, folderId);
    children.filter((child) => !isFolder(child)).forEach((file) => files.push({ file, path }));
    for (const child of children.filter(isFolder)) await walk(child.id, [...path, child.name]);
  };

  const categories = (await listChildren(drive, servicesFolderId)).filter(isFolder);
  for (const category of categories) {
    const years = (await listChildren(drive, category.id))
      .filter((child) => isFolder(child) && child.name.trim() === year);
    for (const yearFolder of years) {
      const months = (await listChildren(drive, yearFolder.id))
        .filter((child) => isFolder(child) && normalize(child.name) === monthName);
      for (const month of months) await walk(month.id, [category.name, yearFolder.name, month.name]);
    }
  }
  return files;
}

/** Lo que falta en las agencias activas; el ANX es opcional y nunca cuenta. */
function getMissingFiles(agencies, recordsByAgency, period) {
  const { year, month } = parsePeriod(period);
  return agencies.flatMap((agency) => {
    const record = recordsByAgency.get(String(agency._id));
    const files = FORMATS.flatMap(({ key, code, category, optional }) => {
      if (optional || !isReviewDue(agency.reviewPeriods, category, year, month)) return [];
      const stored = record?.archivos?.[key];
      const { file } = resolvePrincipalFile(key, stored, record?.fuentesPrincipales?.[key]);
      if (file) return [];
      return [{ code, reason: stored?.systemReportId ? 'not_generated' : 'missing' }];
    });
    return files.length ? [{ agencyId: String(agency._id), name: agency.nombre, files }] : [];
  });
}

/** El archivo principal de cada formato, el mismo que muestra la pantalla de Archivos, y la carpeta que le toca. */
function getAgencySources(agencies, recordsByAgency, period) {
  const { year, monthName } = parsePeriod(period);
  return agencies.flatMap((agency) => {
    const record = recordsByAgency.get(String(agency._id));
    const brand = String(agency.marca || agency.brand || '').trim() || NO_BRAND_FOLDER_NAME;
    return FORMATS.flatMap(({ key, code, folder }) => {
      const { source, file } = resolvePrincipalFile(key, record?.archivos?.[key], record?.fuentesPrincipales?.[key]);
      if (!file) return [];
      return [{
        sourceId: file.driveId,
        origin: source,
        path: [folder, year, monthName, brand],
        name: file.nombre || '',
        code,
        agencyId: String(agency._id),
        agencyName: agency.nombre,
      }];
    });
  });
}

/** Dos agencias de la misma marca pueden tener archivos con el mismo nombre: se distinguen por agencia. */
function getUniqueName(name, agencyName, usedNames) {
  if (!usedNames.has(normalize(name))) return name;
  const [, base, extension] = name.match(/^(.*?)(\.[^.\s]{1,5})?$/s);
  for (let index = 1; ; index += 1) {
    const candidate = `${base} (${agencyName}${index > 1 ? ` ${index}` : ''})${extension || ''}`;
    if (!usedNames.has(normalize(candidate))) return candidate;
  }
}

async function copyFile(drive, { file, name }, folderId) {
  // Drive hereda las appProperties del original y con ellas el sistema localiza sus Excel: se
  // vacían en la copia para que regenerar un reporte nunca la encuentre ni escriba sobre ella.
  const inherited = Object.fromEntries(Object.keys(file.appProperties || {}).map((key) => [key, null]));
  await withRetry(() => drive.files.copy({
    fileId: file.id,
    supportsAllDrives: true,
    requestBody: {
      name,
      parents: [folderId],
      appProperties: {
        ...inherited,
        [SOURCE_ID_PROPERTY]: file.id,
        [SOURCE_VERSION_PROPERTY]: getVersion(file),
      },
    },
    fields: 'id',
  }));
}

function describeError(error, origin) {
  const status = Number(error?.response?.status || error?.status || error?.code);
  if (status === 404) {
    return origin === 'system'
      ? 'El archivo generado por el sistema ya no está en Drive; vuelve a generarlo desde la agencia.'
      : 'El archivo ya no existe en Drive o la cuenta del sistema no tiene acceso.';
  }
  if (status === 403) return 'Drive no permite copiar este archivo; revisa sus permisos.';
  return String(error?.message || 'No se pudo copiar.').slice(0, 300);
}

/**
 * Deja en «Carpeta Erick/<Mes>/Servicios EF», con la estructura de Servicios EF, una copia del archivo
 * principal de cada formato de cada agencia activa. Los originales solo se leen. Repetirlo conserva las copias al
 * día, renueva las que cambiaron en el origen y manda a la papelera las copias que ya no
 * corresponden (solo archivos marcados como copia por este proceso).
 */
async function buildErickFolder(drive, { rootFolderId, period, agencies, recordsByAgency, onProgress = () => {} }) {
  const { monthName } = parsePeriod(period);
  const failures = [];
  const counts = { total: 0, completed: 0, copied: 0, unchanged: 0, replaced: 0 };
  const report = () => onProgress({ ...counts, failures: [...failures] });

  // 1. Qué se copia.
  const addFailure = ({ name, code, agencyId, agencyName, origin }, error) => failures.push({
    name, code, agencyId, agencyName, error: describeError(error, origin),
  });
  const sources = getAgencySources(agencies, recordsByAgency, period);
  // Lo que no se pudo leer ahora conserva la copia que ya tuviera.
  const unreadable = new Set();
  const loaded = new Map();
  await forEachLimited(sources, async (source) => {
    try {
      const { data: file } = await withRetry(() => drive.files.get({
        fileId: source.sourceId, fields: FILE_FIELDS, supportsAllDrives: true,
      }));
      if (file.trashed) throw new Error('El archivo está en la papelera de Drive.');
      if (isFolder(file)) throw new Error('El enlace guardado es una carpeta, no un archivo.');
      loaded.set(source, file);
    } catch (error) {
      unreadable.add(source.sourceId);
      addFailure(source, error);
    }
  });
  const usedNames = new Map();
  const plan = sources.filter((source) => loaded.has(source)).map((source) => {
    const file = loaded.get(source);
    const folder = source.path.map(normalize).join('/');
    if (!usedNames.has(folder)) usedNames.set(folder, new Set());
    const names = usedNames.get(folder);
    const name = getUniqueName(file.name, source.agencyName, names);
    names.add(normalize(name));
    return { ...source, file, name };
  });

  if (!plan.length) {
    throw new Error(failures.length
      ? 'No se pudo leer ninguno de los archivos del período en Drive.'
      : 'No hay archivos para copiar en este período.');
  }
  counts.total = plan.length;
  report();

  // 2. Dónde: se crean solo las carpetas que faltan, una a la vez para no repetirlas.
  const ensureFolder = async (parentId, name) => (await withRetry(() => findOrCreateFolder(drive, parentId, name))).id;
  const erickId = await ensureFolder(rootFolderId, ERICK_FOLDER_NAME);
  const monthFolderId = await ensureFolder(erickId, `${monthName[0].toUpperCase()}${monthName.slice(1)}`);
  const targetId = await ensureFolder(monthFolderId, SERVICES_FOLDER_NAME);
  counts.folderId = monthFolderId;
  report();
  const existing = new Map();
  const outdated = [];
  (await collectPeriodFiles(drive, targetId, period)).forEach(({ file, path }) => {
    const sourceId = file.appProperties?.[SOURCE_ID_PROPERTY];
    if (!sourceId) return;
    const id = copyKey(sourceId, path);
    if (existing.has(id)) outdated.push(file);
    else existing.set(id, file);
  });

  const folderIds = new Map();
  for (const { path } of plan) {
    let parentId = targetId;
    for (let depth = 1; depth <= path.length; depth += 1) {
      const id = path.slice(0, depth).map(normalize).join('/');
      if (!folderIds.has(id)) folderIds.set(id, await ensureFolder(parentId, path[depth - 1]));
      parentId = folderIds.get(id);
    }
  }

  // 3. Copias.
  await forEachLimited(plan, async (item) => {
    const id = copyKey(item.file.id, item.path);
    const previous = existing.get(id);
    existing.delete(id);
    try {
      if (previous?.appProperties[SOURCE_VERSION_PROPERTY] === getVersion(item.file)) {
        counts.unchanged += 1;
      } else {
        await copyFile(drive, item, folderIds.get(item.path.map(normalize).join('/')));
        if (previous) {
          outdated.push(previous);
          counts.replaced += 1;
        } else {
          counts.copied += 1;
        }
      }
    } catch (error) {
      addFailure(item, error);
    }
    counts.completed += 1;
    report();
  });

  // 4. Copias que ya no corresponden: a la papelera, y nunca un archivo sin nuestra marca.
  existing.forEach((file) => {
    if (!unreadable.has(file.appProperties[SOURCE_ID_PROPERTY])) outdated.push(file);
  });
  await forEachLimited(outdated, async (file) => {
    try {
      await withRetry(() => drive.files.update({
        fileId: file.id, supportsAllDrives: true, requestBody: { trashed: true }, fields: 'id',
      }));
    } catch (error) {
      failures.push({ name: file.name, error: `Quedó una copia anterior sin retirar. ${describeError(error)}` });
    }
  });

  return { ...counts, failures };
}

/** La carpeta sigue disponible en Drive: no la borraron ni está en la papelera. */
async function folderExists(drive, folderId) {
  try {
    const { data } = await withRetry(() => drive.files.get({ fileId: folderId, fields: 'trashed', supportsAllDrives: true }));
    return !data.trashed;
  } catch (error) {
    if (getGoogleDriveErrorStatus(error) === 404) return false;
    throw error;
  }
}

module.exports = { buildErickFolder, folderExists, getMissingFiles };
