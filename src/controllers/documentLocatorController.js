'use strict';

const mongoose = require('mongoose');
const { PassThrough } = require('node:stream');
const Agency = require('../models/Agency');
const DocumentAgencyAssignment = require('../models/DocumentAgencyAssignment');
const DocumentDiscoveryJob = require('../models/DocumentDiscoveryJob');
const DocumentLocatorConfig = require('../models/DocumentLocatorConfig');
const { createGoogleDriveClient } = require('../config/googleDrive');
const { kickDocumentDiscoveryWorker } = require('../services/documentDiscoveryWorker');
const { getDriveFolderPathWithinRoot, scanDriveRoot } = require('../services/documentLocatorService');

const ROOTS = {
  excelBitacoras: 'BITACORAS RP Y RME',
  pdfSoporte: 'SOPORTE (REMISION)',
};

function failure(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function safeJob(job) {
  return {
    id: String(job._id),
    type: job.type,
    status: job.status,
    roots: job.roots,
    progress: job.progress,
    summary: job.summary,
    error: job.error,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

async function getConfigDocument() {
  const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
  return config || {
    roots: {
      excelBitacoras: { folderId: '', folderName: '' },
      pdfSoporte: { folderId: '', folderName: '' },
    },
    configuredBy: null,
    configuredAt: null,
    lastDiscoveryAt: null,
  };
}

async function getConfiguration(req, res, next) {
  try {
    const config = await getConfigDocument();
    return res.json({
      success: true,
      data: {
        roots: config.roots,
        configuredBy: config.configuredBy,
        configuredAt: config.configuredAt,
        lastDiscoveryAt: config.lastDiscoveryAt,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function updateConfiguration(req, res, next) {
  const roots = req.body?.roots;
  const acceptedKeys = Object.keys(ROOTS);
  if (!roots || typeof roots !== 'object'
    || !acceptedKeys.some((key) => Object.prototype.hasOwnProperty.call(roots, key))) {
    return failure(res, 400, 'Indica al menos una raíz documental para actualizar.');
  }
  const invalidKey = Object.keys(roots).find((key) => !acceptedKeys.includes(key));
  if (invalidKey) return failure(res, 400, `La raíz "${invalidKey}" no está permitida.`);

  try {
    const drive = createGoogleDriveClient();
    const configuredRoots = {};
    for (const [key, folderIdValue] of Object.entries(roots)) {
      if (typeof folderIdValue !== 'string' || !folderIdValue.trim() || folderIdValue.length > 2048) {
        return failure(res, 400, `El ID de carpeta para ${ROOTS[key]} no es válido.`);
      }
      const { data: folder } = await drive.files.get({
        fileId: folderIdValue.trim(),
        fields: 'id,name,mimeType,trashed',
        supportsAllDrives: true,
      });
      if (folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed) {
        return failure(res, 400, `El ID configurado para ${ROOTS[key]} no corresponde a una carpeta accesible.`);
      }
      configuredRoots[`roots.${key}`] = { folderId: folder.id, folderName: folder.name };
    }

    const config = await DocumentLocatorConfig.findOneAndUpdate(
      { key: 'rp_rme' },
      {
        $set: {
          ...configuredRoots,
          configuredBy: req.user._id,
          configuredAt: new Date(),
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return res.json({ success: true, data: { roots: config.roots, configuredAt: config.configuredAt } });
  } catch (error) {
    return next(error);
  }
}

function escapeTsvCell(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ');
}

async function writeProbeLine(stream, values) {
  if (!stream.write(`${values.map(escapeTsvCell).join('\t')}\r\n`)) {
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        stream.removeListener('drain', onDrain);
        stream.removeListener('error', onError);
        stream.removeListener('close', onClose);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('La descarga del reporte fue interrumpida.'));
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
      stream.once('close', onClose);
    });
  }
}

async function downloadProbeReport(req, res, next) {
  let stream;
  let onResponseClose;
  try {
    const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
    const roots = Object.fromEntries(Object.keys(ROOTS).map((key) => [key, config?.roots?.[key]?.folderId || '']));
    if (Object.values(roots).some((folderId) => !folderId)) {
      return failure(res, 409, 'Configura las dos raíces documentales antes de ejecutar el sondeo.');
    }

    const drive = createGoogleDriveClient();
    const timestamp = new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').replace('Z', '');
    stream = new PassThrough();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sondeo-documental-RP-RME-${timestamp}.txt"`);
    res.setHeader('Cache-Control', 'no-store');
    stream.pipe(res);
    onResponseClose = () => {
      if (!stream.writableEnded) stream.destroy();
    };
    res.once('close', onResponseClose);
    stream.once('end', () => res.removeListener('close', onResponseClose));
    stream.once('close', () => res.removeListener('close', onResponseClose));

    await writeProbeLine(stream, ['SONDEO DOCUMENTAL EFCORE', new Date().toISOString()]);
    await writeProbeLine(stream, ['Solo lectura: el inventario no se persiste en MongoDB ni modifica Drive.']);
    await writeProbeLine(stream, ['Elemento', 'Raiz', 'Tipo', 'ID Drive', 'ID carpeta padre', 'Ruta', 'Nombre', 'MIME', 'Bytes', 'Modificado en Drive', 'Incidencia']);

    const summary = { folders: 0, files: 0, errors: 0, truncated: false };
    for (const rootType of Object.keys(ROOTS)) {
      try {
        const counts = await scanDriveRoot(drive, {
          rootType,
          rootFolderId: roots[rootType],
          onEntry: async (entry) => writeProbeLine(stream, [
            'item',
            rootType,
            entry.itemType,
            entry.driveId,
            entry.parentFolderId,
            entry.path,
            entry.name,
            entry.mimeType,
            entry.sizeBytes,
            entry.driveModifiedTime,
            entry.issue,
          ]),
        });
        summary.folders += counts.folders;
        summary.files += counts.files;
        summary.errors += counts.errors;
        summary.truncated ||= counts.truncated;
      } catch (error) {
        summary.errors += 1;
        await writeProbeLine(stream, [
          'error',
          rootType,
          'error',
          roots[rootType],
          '',
          '',
          ROOTS[rootType],
          '',
          '',
          '',
          error.message || 'No se pudo acceder a esta raíz.',
        ]);
      }
    }
    await writeProbeLine(stream, ['Resumen', '', '', '', '', '', '', '', '', '', JSON.stringify(summary)]);
    stream.end();
    return undefined;
  } catch (error) {
    if (stream) {
      if (!stream.destroyed) stream.destroy();
      return undefined;
    }
    return next(error);
  }
}

async function createDiscovery(req, res, next) {
  const { reviewedReport, reviewedRoots } = req.body || {};
  if (reviewedReport !== true || !reviewedRoots || typeof reviewedRoots !== 'object') {
    return failure(res, 400, 'Confirma que revisaste el reporte .txt y envía las raíces revisadas.');
  }
  try {
    const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
    const currentRoots = Object.fromEntries(Object.keys(ROOTS).map((key) => [key, config?.roots?.[key]?.folderId || '']));
    if (Object.values(currentRoots).some((folderId) => !folderId)) {
      return failure(res, 409, 'Configura las dos raíces documentales antes del descubrimiento.');
    }
    if (Object.keys(ROOTS).some((key) => reviewedRoots[key] !== currentRoots[key])) {
      return failure(res, 409, 'Las raíces cambiaron después de descargar el reporte; ejecuta un sondeo nuevo.');
    }
    const job = await DocumentDiscoveryJob.create({
      type: 'discovery',
      owner: req.user._id,
      roots: currentRoots,
    });
    kickDocumentDiscoveryWorker();
    return res.status(202).json({ success: true, data: safeJob(job) });
  } catch (error) {
    return next(error);
  }
}

async function getJob(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.jobId)) return failure(res, 404, 'Trabajo documental no encontrado.');
  try {
    const job = await DocumentDiscoveryJob.findOne({ _id: req.params.jobId, type: 'discovery' }).lean();
    if (!job) return failure(res, 404, 'Trabajo documental no encontrado.');
    return res.json({ success: true, data: safeJob(job) });
  } catch (error) {
    return next(error);
  }
}

async function listAssignments(req, res, next) {
  const parsedLimit = Number.parseInt(req.query.limit, 10);
  const parsedOffset = Number.parseInt(req.query.offset, 10);
  const limit = Number.isInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : 100;
  const offset = Number.isInteger(parsedOffset) ? Math.min(Math.max(parsedOffset, 0), 1000000) : 0;
  const filter = {};
  if (req.query.status && ['pending', 'matched', 'ambiguous', 'missing', 'needs_review', 'error'].includes(req.query.status)) {
    filter['discovery.status'] = req.query.status;
  } else if (req.query.status) {
    return failure(res, 400, 'El estado de descubrimiento no es válido.');
  }
  try {
    const [assignments, total] = await Promise.all([
      DocumentAgencyAssignment.find(filter)
        .populate('agencyId', 'nombre razonSocial status')
        .sort({ updatedAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      DocumentAgencyAssignment.countDocuments(filter),
    ]);
    return res.json({ success: true, data: { assignments, total, limit, offset } });
  } catch (error) {
    return next(error);
  }
}

async function getAssignment(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  try {
    const assignment = await DocumentAgencyAssignment.findOne({ agencyId: req.params.agencyId })
      .populate('agencyId', 'nombre razonSocial status')
      .lean();
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

async function updateFolders(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  const folders = req.body?.folders;
  const allowedKeys = Object.keys(ROOTS);
  if (!folders || typeof folders !== 'object'
    || !allowedKeys.some((key) => Object.prototype.hasOwnProperty.call(folders, key))) {
    return failure(res, 400, 'Indica al menos una carpeta para asignar.');
  }
  const invalidKey = Object.keys(folders).find((key) => !allowedKeys.includes(key));
  if (invalidKey) return failure(res, 400, `El tipo de carpeta "${invalidKey}" no es válido.`);
  try {
    const [agency, config] = await Promise.all([
      Agency.findById(req.params.agencyId).select('_id').lean(),
      DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean(),
    ]);
    if (!agency) return failure(res, 404, 'Agencia no encontrada.');
    const drive = createGoogleDriveClient();

    const set = {};
    const audit = {};
    for (const [key, folderIdValue] of Object.entries(folders)) {
      const field = `folders.${key}`;
      if (folderIdValue === null || folderIdValue === '') {
        set[field] = {
          folderId: '',
          folderName: '',
          path: '',
          source: 'manual',
          assignedBy: req.user._id,
          assignedAt: new Date(),
        };
        audit[key] = { folderId: '' };
        continue;
      }
      if (typeof folderIdValue !== 'string' || !folderIdValue.trim()) {
        return failure(res, 400, `El ID para ${ROOTS[key]} no es válido.`);
      }
      const rootFolderId = config?.roots?.[key]?.folderId;
      if (!rootFolderId) return failure(res, 409, `Configura la raíz ${ROOTS[key]} antes de asignar carpetas.`);
      const folder = await getDriveFolderPathWithinRoot(drive, folderIdValue.trim(), rootFolderId);
      if (!folder) {
        return failure(res, 400, `La carpeta no pertenece a la raíz configurada de ${ROOTS[key]}.`);
      }
      set[field] = {
        folderId: folder.folderId,
        folderName: folder.folderName,
        path: folder.path,
        source: 'manual',
        assignedBy: req.user._id,
        assignedAt: new Date(),
      };
      audit[key] = { folderId: folder.folderId, folderName: folder.folderName, path: folder.path };
    }
    set['discovery.lastCheckedAt'] = new Date();
    set['discovery.status'] = 'needs_review';
    set['discovery.notes'] = ['La asignación manual de carpetas requiere revisar y ejecutar el descubrimiento documental.'];
    const assignment = await DocumentAgencyAssignment.findOneAndUpdate(
      { agencyId: agency._id },
      {
        $set: set,
        $push: {
          history: {
            $each: [{
              actor: req.user._id,
              action: 'manual_folder_assignment',
              details: { folders: audit },
            }],
            $slice: -100,
          },
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).populate('agencyId', 'nombre razonSocial status');
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

async function updateApplicability(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  const input = req.body?.documentModules;
  if (!input || typeof input !== 'object'
    || !Object.keys(input).length
    || Object.keys(input).some((key) => !['rp', 'rme'].includes(key))
    || Object.values(input).some((value) => !['pending', 'enable', 'disable'].includes(value))) {
    return failure(res, 400, 'Indica rp y/o rme con valor "pending", "enable" o "disable".');
  }
  try {
    const agency = await Agency.findById(req.params.agencyId).select('_id').lean();
    if (!agency) return failure(res, 404, 'Agencia no encontrada.');
    const set = Object.fromEntries(Object.entries(input).map(([key, value]) => [`documentModules.${key}`, value]));
    const assignment = await DocumentAgencyAssignment.findOneAndUpdate(
      { agencyId: agency._id },
      {
        $set: set,
        $push: {
          history: {
            $each: [{
              actor: req.user._id,
              action: 'module_applicability_changed',
              details: { documentModules: input },
            }],
            $slice: -100,
          },
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).populate('agencyId', 'nombre razonSocial status');
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createDiscovery,
  downloadProbeReport,
  getAssignment,
  getConfiguration,
  getJob,
  listAssignments,
  updateApplicability,
  updateConfiguration,
  updateFolders,
};
