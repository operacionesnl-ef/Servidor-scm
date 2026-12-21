'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');
const DocumentAgencyAssignment = require('../../models/DocumentAgencyAssignment');
const { loadWorkbook, writeWorkbookBuffer } = require('./rpWorkbookService');

const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const GOOGLE_SHEET_MIME_TYPE = 'application/vnd.google-apps.spreadsheet';
const EDITABLE_WORKBOOK_MIME_TYPES = new Set([XLSX_MIME_TYPE, GOOGLE_SHEET_MIME_TYPE]);
const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024;
const TEMPLATE_DIRECTORY = path.join(__dirname, 'templates');
const writeLocks = new Map();

/**
 * Caché en memoria de los libros anuales. Descargar (o exportar, si es hoja de Google) y leer el
 * libro con ExcelJS es lo más lento de abrir un mes, y cambiar de mes repetía todo. La clave de
 * contenido es el md5 de Drive (los .xlsx lo tienen y solo cambia si cambia el contenido); las
 * hojas de Google no tienen md5, así que usan versión + modifiedTime.
 *  - buffers: bytes del .xlsx; sirven a lecturas y escrituras (cada escritura parsea su copia).
 *  - parsed: libros ya leídos; solo para lecturas, que no modifican el libro.
 */
const BUFFER_CACHE_LIMIT = 24;
const PARSED_CACHE_LIMIT = 4;
const workbookBufferCache = new Map();
const parsedWorkbookCache = new Map();

function workbookContentKey(fileId, metadata) {
  const md5 = String(metadata?.md5Checksum || '').trim().toLowerCase();
  if (md5) return `${fileId}:md5:${md5}`;
  if (!metadata?.version || !metadata?.modifiedTime) return '';
  return `${fileId}:v:${metadata.version}:${metadata.modifiedTime}`;
}

function cacheSet(cache, limit, key, value) {
  if (!key) return;
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) cache.delete(cache.keys().next().value);
}

function cacheGet(cache, key) {
  if (!key || !cache.has(key)) return undefined;
  const value = cache.get(key);
  cache.delete(key);
  cache.set(key, value);
  return value;
}

function forgetCachedWorkbook(fileId) {
  for (const cache of [workbookBufferCache, parsedWorkbookCache]) {
    for (const key of [...cache.keys()]) {
      if (key.startsWith(`${fileId}:`)) cache.delete(key);
    }
  }
}

function withWriteLock(key, operation) {
  const previous = writeLocks.get(key) || Promise.resolve();
  let release;
  const current = new Promise((resolve) => { release = resolve; });
  const tail = previous.then(() => current);
  writeLocks.set(key, tail);
  return previous
    .then(operation)
    .finally(() => {
      release();
      if (writeLocks.get(key) === tail) writeLocks.delete(key);
    });
}

function escapeDriveQuery(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function getDriveMetadata(drive, fileId) {
  const { data } = await drive.files.get({
    fileId,
    fields: 'id,name,mimeType,version,modifiedTime,md5Checksum,size,parents,webViewLink,trashed',
    supportsAllDrives: true,
  });
  return data || {};
}

function isMissingDriveWorkbookError(error, notFoundCode) {
  return error?.response?.status === 404
    || (error?.code === notFoundCode && error?.status === 404);
}

async function readTemplateBuffer(matcher, error) {
  const files = await fs.readdir(TEMPLATE_DIRECTORY);
  const templateName = files.find((name) => /\.xlsx$/i.test(name) && matcher(name));
  if (!templateName) throw error;
  return fs.readFile(path.join(TEMPLATE_DIRECTORY, templateName));
}

/**
 * Persistencia en Google Drive común a las bitácoras anuales por agencia (RP, RME…).
 * Cada módulo se describe con:
 *  - moduleKey: clave bajo `documents.<moduleKey>.annualWorkbooks` en DocumentAgencyAssignment.
 *  - code: prefijo de los códigos de error (RP, RME).
 *  - label: nombre legible ("Bitácora RP").
 *  - actionPrefix: prefijo de las acciones del historial (rp_bitacora, rme_bitacora).
 *  - ErrorClass: clase de error con `status` y `code`.
 */
/**
 * Google Drive sube el número de versión después de procesar una subida (sin cambiar el
 * contenido ni modifiedTime), así que la versión devuelta por files.update puede quedar
 * atrás de inmediato. Si quien guarda trae la versión de nuestro último guardado y Drive
 * conserva el mismo modifiedTime de ese guardado, nadie más ha escrito el archivo.
 */
function isUnchangedSinceLastSave(metadata, expectedVersion, lastSave) {
  if (!lastSave?.version || !lastSave?.modifiedTime || !metadata?.modifiedTime) return false;
  if (String(lastSave.version) !== String(expectedVersion)) return false;
  const saved = new Date(lastSave.modifiedTime).getTime();
  const current = new Date(metadata.modifiedTime).getTime();
  return Number.isFinite(saved) && saved === current;
}

/**
 * El contenido no cambió desde que el cliente lo leyó: mismo md5 que el que recibió. Drive sube el
 * número de versión por su cuenta (después de cada subida y en ajustes internos) sin tocar el
 * contenido, así que la versión sola no sirve para detectar ediciones externas; el md5 sí.
 */
function isSameContent(metadata, expectedChecksum) {
  const expected = String(expectedChecksum || '').trim().toLowerCase();
  const current = String(metadata?.md5Checksum || '').trim().toLowerCase();
  return Boolean(expected && current && /^[a-f0-9]{32}$/.test(expected) && expected === current);
}

function createBitacoraDriveStore({
  moduleKey,
  code,
  label,
  actionPrefix,
  ErrorClass,
}) {
  const field = `documents.${moduleKey}.annualWorkbooks`;
  const fail = (message, suffix, status, details) => new ErrorClass(message, {
    code: `${code}_${suffix}`,
    status,
    ...(details ? { details } : {}),
  });

  function validateDriveId(value, name) {
    const id = String(value || '').trim();
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) {
      throw fail(`${name} no es válido.`, 'VALIDATION_ERROR', 400);
    }
    return id;
  }

  async function getAssignment(agencyId) {
    return DocumentAgencyAssignment.findOne({ agencyId }).lean();
  }

  function getWorkbooks(assignment) {
    return assignment?.documents?.[moduleKey]?.annualWorkbooks || [];
  }

  function getAnnualWorkbook(assignment, year) {
    return getWorkbooks(assignment).find(
      (item) => Number(item.year) === year && item.status !== 'missing',
    ) || null;
  }

  function findAnnualWorkbook(assignment, year) {
    const workbook = getAnnualWorkbook(assignment, year);
    return workbook?.fileId ? workbook : null;
  }

  async function downloadWorkbook(drive, fileId, metadata) {
    if (!EDITABLE_WORKBOOK_MIME_TYPES.has(metadata.mimeType)) {
      throw fail(
        'La bitácora debe ser un archivo .xlsx o una hoja de Google Sheets para editarla desde el formulario.',
        'UNSUPPORTED_WORKBOOK',
        415,
      );
    }
    // Las hojas nativas de Google no tienen contenido binario: se exportan como .xlsx.
    const response = metadata.mimeType === GOOGLE_SHEET_MIME_TYPE
      ? await drive.files.export({ fileId, mimeType: XLSX_MIME_TYPE }, { responseType: 'stream' })
      : await drive.files.get({
        fileId,
        alt: 'media',
        supportsAllDrives: true,
      }, { responseType: 'stream' });
    if (!response.data || typeof response.data[Symbol.asyncIterator] !== 'function') {
      throw new Error('Google Drive no devolvió el contenido de la bitácora como flujo de lectura.');
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.data) {
      size += chunk.length;
      if (size > MAX_WORKBOOK_BYTES) {
        response.data.destroy?.();
        throw fail('La bitácora supera el límite de 5 MB para su interpretación.', 'WORKBOOK_TOO_LARGE', 413);
      }
      chunks.push(chunk);
    }
    if (size === 0) {
      throw fail('El archivo Excel de Drive está vacío.', 'INVALID_WORKBOOK', 422);
    }
    return Buffer.concat(chunks);
  }

  /**
   * `readOnly: true` puede devolver un libro compartido con otras lecturas: quien lo use no
   * debe modificarlo. Sin esa opción siempre se entrega una copia propia.
   */
  async function loadDriveWorkbook(drive, annualWorkbook, { readOnly = false } = {}) {
    const { fileId } = annualWorkbook;
    const metadata = await getDriveMetadata(drive, fileId);
    if (metadata.trashed) {
      forgetCachedWorkbook(fileId);
      throw fail('La bitácora anual ya no está disponible en Google Drive.', 'WORKBOOK_NOT_FOUND', 404);
    }
    const key = workbookContentKey(fileId, metadata);
    if (readOnly) {
      const parsed = cacheGet(parsedWorkbookCache, key);
      if (parsed) return { metadata, workbook: parsed };
    }
    let buffer = cacheGet(workbookBufferCache, key);
    if (!buffer) {
      buffer = await downloadWorkbook(drive, fileId, metadata);
      forgetCachedWorkbook(fileId);
      cacheSet(workbookBufferCache, BUFFER_CACHE_LIMIT, key, buffer);
    }
    const workbook = await loadWorkbook(buffer);
    if (readOnly) cacheSet(parsedWorkbookCache, PARSED_CACHE_LIMIT, key, workbook);
    return { metadata, workbook };
  }

  async function registerWorkbook(agencyId, workbook, { userId, action } = {}) {
    const now = new Date();
    await DocumentAgencyAssignment.updateOne({ agencyId }, {
      $setOnInsert: { agencyId },
      $push: {
        [field]: { ...workbook, lastSystemUpdateAt: now, status: 'available' },
        history: {
          actor: userId || null,
          action: action || `${actionPrefix}_file_registered`,
          at: now,
          details: { year: workbook.year, fileId: workbook.fileId },
        },
      },
    }, { upsert: true });
  }

  async function touchWorkbook(agencyId, fileId, metadata, { year, userId, action } = {}) {
    const now = new Date();
    await DocumentAgencyAssignment.updateOne(
      { agencyId, [`${field}.fileId`]: fileId },
      {
        $set: {
          [`${field}.$.driveModifiedTime`]: metadata.modifiedTime || now,
          [`${field}.$.driveVersion`]: String(metadata.version || ''),
          [`${field}.$.parentFolderId`]: metadata.parents?.[0] || '',
          [`${field}.$.webViewLink`]: metadata.webViewLink || '',
          [`${field}.$.status`]: 'available',
          [`${field}.$.lastSystemUpdateAt`]: now,
        },
        ...(action ? {
          $push: {
            history: { actor: userId || null, action, at: now, details: { year, fileId } },
          },
        } : {}),
      },
    );
  }

  async function markWorkbookMissing(agencyId, fileId, { year, userId } = {}) {
    const now = new Date();
    await DocumentAgencyAssignment.updateOne(
      { agencyId, [`${field}.fileId`]: fileId },
      {
        $set: {
          [`${field}.$.status`]: 'missing',
          [`${field}.$.lastSystemUpdateAt`]: now,
        },
        $push: {
          history: {
            actor: userId || null,
            action: `${actionPrefix}_workbook_recreated`,
            at: now,
            details: { year, fileId },
          },
        },
      },
    );
  }

  async function validateFolder(drive, folderId) {
    const id = validateDriveId(folderId, 'El ID de carpeta');
    const metadata = await getDriveMetadata(drive, id);
    if (metadata.trashed || metadata.mimeType !== 'application/vnd.google-apps.folder') {
      throw fail(
        'El ID indicado no corresponde a una carpeta disponible de Google Drive.',
        'INVALID_FOLDER',
        400,
      );
    }
    return metadata;
  }

  async function resolveParentFolder(drive, assignment, folderId) {
    const workbooks = getWorkbooks(assignment)
      .filter((item) => item.fileId && item.status !== 'missing')
      .sort((left, right) => Number(right.year) - Number(left.year));
    for (const workbook of workbooks) {
      if (workbook.parentFolderId) return validateFolder(drive, workbook.parentFolderId);
      try {
        const metadata = await getDriveMetadata(drive, workbook.fileId);
        if (!metadata.trashed && metadata.parents?.[0]) {
          return validateFolder(drive, metadata.parents[0]);
        }
      } catch (error) {
        if (error?.response?.status !== 404) throw error;
      }
    }
    if (!folderId) {
      throw fail(
        `No hay una carpeta asociada a una ${label} anterior. Indica el ID de la carpeta de Google Drive donde se generará el archivo.`,
        'FOLDER_ID_REQUIRED',
        400,
      );
    }
    return validateFolder(drive, folderId);
  }

  /** Archivos .xlsx de la carpeta cuyo nombre contiene `namePart` (p. ej. "RME"). */
  async function listXlsxByNamePart(drive, folderId, namePart) {
    const { data } = await drive.files.list({
      q: `'${escapeDriveQuery(folderId)}' in parents and name contains '${escapeDriveQuery(namePart)}' and (mimeType = '${XLSX_MIME_TYPE}' or mimeType = '${GOOGLE_SHEET_MIME_TYPE}') and trashed = false`,
      spaces: 'drive',
      pageSize: 50,
      fields: 'files(id,name,mimeType,parents,webViewLink,modifiedTime,version,size,trashed)',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    return data.files || [];
  }

  async function findDriveFileByName(drive, folderId, fileName) {
    const { data } = await drive.files.list({
      q: `'${escapeDriveQuery(folderId)}' in parents and name = '${escapeDriveQuery(fileName)}' and trashed = false`,
      spaces: 'drive',
      pageSize: 10,
      fields: 'files(id,name,mimeType,parents,webViewLink,modifiedTime,version,size,trashed)',
      supportsAllDrives: true,
      includeItemsFromAllDrives: true,
    });
    const files = data.files || [];
    if (files.length > 1) {
      throw fail(
        `Hay más de un archivo llamado "${fileName}" en la carpeta seleccionada.`,
        'DUPLICATE_ANNUAL_FILE',
        409,
      );
    }
    return files[0] || null;
  }

  function workbookRecordFromMetadata(metadata, year, folderId) {
    return {
      year,
      fileId: metadata.id,
      fileName: metadata.name,
      parentFolderId: metadata.parents?.[0] || folderId,
      webViewLink: metadata.webViewLink || '',
      mimeType: metadata.mimeType || XLSX_MIME_TYPE,
      driveModifiedTime: metadata.modifiedTime || null,
      driveVersion: String(metadata.version || ''),
      status: 'available',
    };
  }

  async function createDriveWorkbook(drive, { fileName, folderId, buffer }) {
    const { data: createdFile } = await drive.files.create({
      requestBody: { name: fileName, mimeType: XLSX_MIME_TYPE, parents: [folderId] },
      media: { mimeType: XLSX_MIME_TYPE, body: Readable.from([buffer]) },
      fields: 'id,name,mimeType,parents,webViewLink,modifiedTime,version,md5Checksum,size',
      supportsAllDrives: true,
    });
    return createdFile.version ? createdFile : getDriveMetadata(drive, createdFile.id);
  }

  function assertDriveVersion(metadata, expectedVersion, lastSave = null, expectedChecksum = '') {
    const currentVersion = String(metadata.version || '');
    if (!currentVersion) {
      throw fail(
        'Google Drive no devolvió la versión actual de la bitácora.',
        'DRIVE_VERSION_MISSING',
        502,
      );
    }
    if (String(expectedVersion) !== currentVersion
      && !isUnchangedSinceLastSave(metadata, expectedVersion, lastSave)
      && !isSameContent(metadata, expectedChecksum)) {
      throw new ErrorClass(
        'La bitácora cambió en Google Drive desde que se abrió. Recarga el mes para evitar sobrescribir cambios externos.',
        { code: 'DRIVE_VERSION_CONFLICT', status: 409, details: { currentVersion } },
      );
    }
  }

  async function saveWorkbookToDrive(drive, {
    fileId, expectedVersion, workbook, lastSave = null, expectedChecksum = '',
  }) {
    assertDriveVersion(await getDriveMetadata(drive, fileId), expectedVersion, lastSave, expectedChecksum);
    const buffer = await writeWorkbookBuffer(workbook);
    const { data: savedFile } = await drive.files.update({
      fileId,
      supportsAllDrives: true,
      media: { mimeType: XLSX_MIME_TYPE, body: Readable.from([buffer]) },
      fields: 'id,name,mimeType,version,modifiedTime,md5Checksum,size,parents,webViewLink',
    });
    forgetCachedWorkbook(fileId);
    // Lo recién guardado es el contenido vigente: la siguiente lectura no tiene que descargarlo.
    // En hojas de Google, Drive convierte el archivo y su exportación puede diferir del buffer,
    // por eso solo se guarda en caché cuando el archivo sigue siendo .xlsx.
    if (savedFile?.mimeType === XLSX_MIME_TYPE) {
      cacheSet(workbookBufferCache, BUFFER_CACHE_LIMIT, workbookContentKey(fileId, savedFile), buffer);
    }
    return { metadata: savedFile, size: buffer.length };
  }

  function listYears(assignment, agencyId) {
    const years = getWorkbooks(assignment)
      .filter((item) => item.fileId && item.status !== 'missing')
      .map((item) => ({
        year: Number(item.year),
        fileId: item.fileId,
        fileName: item.fileName || '',
        parentFolderId: item.parentFolderId || '',
        mimeType: item.mimeType || '',
        driveVersion: String(item.driveVersion || ''),
        driveModifiedTime: item.driveModifiedTime || null,
      }))
      .sort((left, right) => right.year - left.year);
    return { agencyId: String(agencyId), years, folderIdRequired: years.length === 0 };
  }

  return {
    assertDriveVersion,
    createDriveWorkbook,
    findAnnualWorkbook,
    findDriveFileByName,
    listXlsxByNamePart,
    getAssignment,
    getAnnualWorkbook,
    isMissingDriveWorkbookError: (error) => isMissingDriveWorkbookError(error, `${code}_WORKBOOK_NOT_FOUND`),
    listYears,
    loadDriveWorkbook,
    markWorkbookMissing,
    registerWorkbook,
    resolveParentFolder,
    saveWorkbookToDrive,
    touchWorkbook,
    validateDriveId,
    workbookRecordFromMetadata,
  };
}

module.exports = {
  isSameContent,
  isUnchangedSinceLastSave,
  XLSX_MIME_TYPE,
  GOOGLE_SHEET_MIME_TYPE,
  createBitacoraDriveStore,
  getDriveMetadata,
  readTemplateBuffer,
  withWriteLock,
};
