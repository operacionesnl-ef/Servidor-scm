'use strict';

const mongoose = require('mongoose');

/**
 * Para qué sirve cada colección. `kind`:
 *  datos: información del negocio · configuracion: un registro por ajuste, es normal que tenga 1
 *  estado: memoria interna de un proceso · cola: trabajos en segundo plano
 *  registro: bitácoras · temporal: se vacía sola · obsoleta: ya no se usa
 */
const COLLECTIONS = {
  agencies: ['agencias', 'datos', 'Agencias'],
  agencynotes: ['agencias', 'datos', 'Notas del expediente de cada agencia'],
  agencytags: ['agencias', 'datos', 'Etiquetas de agencias'],
  agencypersonalizations: ['agencias', 'datos', 'Favoritos y etiquetas por usuario'],
  agencymonthlyfiles: ['agencias', 'datos', 'Archivos de Drive de cada agencia por mes'],
  agencymonthlyinspections: ['agencias', 'datos', 'Autorización y visita mensual de cada agencia'],
  agencyhistories: ['agencias', 'registro', 'Historial de cambios de cada agencia'],
  agencyrefreshjobs: ['agencias', 'cola', 'Actualizaciones y verificaciones de archivos'],
  erickfolderjobs: ['agencias', 'cola', 'Generaciones de la Carpeta Erick por período'],

  calendarevents: ['visitas', 'datos', 'Visitas y actividades del calendario'],
  monthlyschedulegenerations: ['visitas', 'estado', 'Rutas mensuales ya generadas'],

  users: ['usuarios', 'datos', 'Cuentas de usuario'],
  authsessions: ['usuarios', 'temporal', 'Sesiones abiertas; cada una se borra al vencer o al salir'],
  subscriptions: ['usuarios', 'datos', 'Dispositivos que reciben avisos push'],
  googledriveoauthstates: ['usuarios', 'temporal', 'Existe unos minutos mientras alguien conecta Google Drive'],

  templates: ['correos', 'datos', 'Plantillas de correo'],
  maillogs: ['correos', 'registro', 'Historial de envíos'],
  mailjobs: ['correos', 'cola', 'Envíos de correo en proceso y recientes'],
  sentemails: ['correos', 'obsoleta', 'Reemplazada por maillogs; ningún proceso le escribe'],

  forreports: ['reportes', 'datos', 'Reportes FOR'],
  repreports: ['reportes', 'datos', 'Reportes REP'],
  revreports: ['reportes', 'datos', 'Reportes REV'],
  anxes: ['reportes', 'datos', 'Anexos ANX'],
  generationjobs: ['reportes', 'cola', 'Generación de documentos de reportes'],

  formularios: ['formularios', 'datos', 'Formularios publicados'],
  registros_formularios: ['formularios', 'datos', 'Respuestas de los formularios'],
  plantillas_formularios: ['formularios', 'obsoleta', 'Sin código que la use'],
  versiones_formularios: ['formularios', 'obsoleta', 'Sin código que la use'],

  dc3_documentos: ['dc3', 'datos', 'Constancias DC3 generadas'],
  generador_dc3: ['dc3', 'cola', 'Solicitudes de constancias DC3'],
  dc3_worker_state: ['dc3', 'estado', 'Último estado del generador DC3'],

  documentagencyassignments: ['documentos', 'datos', 'Carpetas RP y RME asignadas a cada agencia'],
  documentdiscoveryjobs: ['documentos', 'cola', 'Descubrimientos de carpetas documentales'],
  documentsearchruns: ['documentos', 'cola', 'Ejecuciones del motor de búsqueda'],
  document_search_results: ['documentos', 'datos', 'Documentos encontrados por el motor de búsqueda'],
  archivos_revision_motor: ['documentos', 'datos', 'Revisión manual de documentos encontrados'],
  rmeautoruns: ['documentos', 'registro', 'Generaciones automáticas de RME'],
  environmentcontroljobs: ['documentos', 'cola', 'Sondeos de medio ambiente'],

  globalsettings: ['configuracion', 'configuracion', 'Período compartido de archivos'],
  documentlocatorconfigs: ['configuracion', 'configuracion', 'Carpetas raíz de RP y RME'],
  environmentcontrolconfigs: ['configuracion', 'configuracion', 'Carpeta raíz de medio ambiente'],
  rmeautosettings: ['configuracion', 'configuracion', 'Programación automática de RME'],

  drivewatchstates: ['drive', 'estado', 'Avance de la sincronización con Drive'],
  drivewatchchannels: ['drive', 'estado', 'Canales de aviso de Drive'],
  drivefolderregistries: ['drive', 'estado', 'Carpetas vigiladas de Drive'],
  drivefilesyncregistries: ['drive', 'estado', 'Archivos conocidos de Drive'],
  drivefilesyncevents: ['drive', 'registro', 'Cambios detectados en Drive'],
  automaticrefreshjobs: ['drive', 'cola', 'Actualizaciones automáticas por cambios en Drive'],

  notifications: ['sistema', 'registro', 'Avisos del centro de notificaciones'],
  schedulednotices: ['sistema', 'registro', 'Avisos globales programados y periódicos'],
  activitylogs: ['sistema', 'registro', 'Acciones de los usuarios y respaldos de lo eliminado'],
  serverevents: ['sistema', 'registro', 'Eventos del servidor'],
};

const EXPECTED_WHEN_EMPTY = {
  temporal: 'Es normal que esté vacía: se limpia sola.',
  cola: 'Es normal que esté vacía: solo guarda trabajos en curso o recientes.',
  configuracion: 'Se creará al guardar este ajuste por primera vez.',
  estado: 'Se creará cuando el proceso se ejecute por primera vez.',
  registro: 'Aún no hay movimientos.',
  datos: 'Aún no se ha capturado información.',
};

function getStatus(kind, documents) {
  if (!kind) return 'sin_clasificar';
  if (kind === 'obsoleta') return 'obsoleta';
  return documents ? 'en_uso' : 'vacia';
}

/** Mapa de la base: qué hay, para qué sirve y qué se puede ignorar. Solo lee. */
async function describeDatabase(database = mongoose.connection.db) {
  const existing = (await database.listCollections({}, { nameOnly: true }).toArray())
    .map(({ name }) => name)
    .filter((name) => !name.startsWith('system.'));
  const counts = await Promise.all(existing.map((name) => database.collection(name).estimatedDocumentCount()));
  const collections = existing.map((name, index) => {
    const [group = 'sin_clasificar', kind, purpose = 'Colección sin describir en databaseCatalog.js'] = COLLECTIONS[name] || [];
    const documents = counts[index];
    const status = getStatus(kind, documents);
    return {
      name,
      group,
      kind: kind || 'desconocida',
      purpose,
      documents,
      status,
      ...(status === 'vacia' ? { note: EXPECTED_WHEN_EMPTY[kind] } : {}),
    };
  }).sort((left, right) => left.group.localeCompare(right.group) || left.name.localeCompare(right.name));

  const countStatus = (status) => collections.filter((item) => item.status === status).length;
  return {
    summary: {
      collections: collections.length,
      inUse: countStatus('en_uso'),
      emptyExpected: countStatus('vacia'),
      obsolete: countStatus('obsoleta'),
      unclassified: countStatus('sin_clasificar'),
    },
    collections,
  };
}

module.exports = { COLLECTIONS, describeDatabase };
