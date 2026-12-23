'use strict';

const GlobalSetting = require('../models/GlobalSetting');
const DocumentLocatorConfig = require('../models/DocumentLocatorConfig');
const EnvironmentControlConfig = require('../models/EnvironmentControlConfig');
const RmeAutoSettings = require('../formatosGeneradores/models/RmeAutoSettings');
const User = require('../models/User');

const pickFolder = (folder) => (folder?.folderId ? { id: folder.folderId, name: folder.folderName || '' } : null);

/** Ajustes del sistema que viven en tablas de un solo registro, y dónde se edita cada uno. */
const SETTINGS = [
  {
    key: 'periodo_archivos',
    label: 'Período compartido de archivos',
    collection: 'globalsettings',
    edit: { method: 'PUT', path: '/api/agencies/search-period' },
    load: () => GlobalSetting.findById('agency-search-period').lean(),
    getValue: ({ year, month }) => ({ year, month }),
    getEditor: ({ updatedBy, updatedAt }) => [updatedBy, updatedAt],
  },
  {
    key: 'carpetas_rp_rme',
    label: 'Carpetas raíz de RP y RME',
    collection: 'documentlocatorconfigs',
    edit: { method: 'PUT', path: '/api/admin/documentos/configuracion' },
    load: () => DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean(),
    getValue: ({ roots, lastDiscoveryAt }) => ({
      excelBitacoras: pickFolder(roots?.excelBitacoras),
      pdfSoporte: pickFolder(roots?.pdfSoporte),
      lastDiscoveryAt: lastDiscoveryAt || null,
    }),
    getEditor: ({ configuredBy, configuredAt }) => [configuredBy, configuredAt],
  },
  {
    key: 'carpeta_medio_ambiente',
    label: 'Carpeta raíz de medio ambiente',
    collection: 'environmentcontrolconfigs',
    edit: { method: 'PUT', path: '/api/admin/medio-ambiente/configuracion' },
    load: () => EnvironmentControlConfig.findOne({ key: 'medio_ambiente' }).lean(),
    getValue: ({ rootFolderId, rootFolderName, rootUrl }) => ({
      folder: pickFolder({ folderId: rootFolderId, folderName: rootFolderName }),
      url: rootUrl || '',
    }),
    getEditor: ({ configuredBy, configuredAt }) => [configuredBy, configuredAt],
  },
  {
    key: 'rme_automatico',
    label: 'Programación automática de RME',
    collection: 'rmeautosettings',
    edit: { method: 'PUT', path: '/api/admin/rme-auto-schedule' },
    load: () => RmeAutoSettings.findById(RmeAutoSettings.SETTINGS_ID).lean(),
    getValue: ({ enabled, dayOfMonth, time, timeZone, weekday, startsOn }) => ({
      enabled, dayOfMonth, time, timeZone, weekday, startsOn,
    }),
    getEditor: ({ updatedBy, updatedAt }) => [updatedBy, updatedAt],
  },
];

async function getSystemSettings() {
  const documents = await Promise.all(SETTINGS.map(({ load }) => load()));
  const editorIds = documents.flatMap((document, index) => (
    document ? [SETTINGS[index].getEditor(document)[0]] : []
  )).filter(Boolean);
  const users = editorIds.length
    ? await User.find({ _id: { $in: editorIds } }).select('nombre').lean()
    : [];
  const names = new Map(users.map((user) => [String(user._id), user.nombre]));
  return SETTINGS.map(({ key, label, collection, edit, getValue, getEditor }, index) => {
    const document = documents[index];
    const [updatedBy, updatedAt] = document ? getEditor(document) : [];
    return {
      key,
      label,
      collection,
      edit,
      configured: Boolean(document),
      value: document ? getValue(document) : null,
      updatedAt: updatedAt || null,
      updatedBy: updatedBy ? names.get(String(updatedBy)) || 'Usuario eliminado' : null,
    };
  });
}

module.exports = { SETTINGS, getSystemSettings };
