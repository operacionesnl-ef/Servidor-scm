'use strict';

/**
 * Traduce método + ruta a lo que hizo la persona. El orden importa: gana la primera regla.
 * Cada regla: [métodos, ruta, módulo, descripción].
 */
const RULES = [
  ['POST', /^\/auth\/google/, 'sesiones', 'Inició sesión'],
  ['POST', /^\/auth\/logout/, 'sesiones', 'Cerró sesión'],

  ['GET', /^\/admin\/exports\/database/, 'exportaciones', 'Descargó la base de datos completa'],
  ['GET', /^\/admin\/exports\/[^/]+/, 'exportaciones', 'Exportó una colección'],
  ['PUT', /^\/admin\/rme-auto-schedule/, 'bitacoras', 'Cambió la programación automática de RME'],
  ['POST', /^\/admin\/rme-auto-schedule\/run/, 'bitacoras', 'Ejecutó la generación automática de RME'],

  ['PUT', /^\/admin\/documentos\/configuracion/, 'documentos', 'Cambió las carpetas raíz de RP y RME'],
  ['POST', /^\/admin\/documentos\/(sondeos|motor-busqueda\/sondeo)/, 'documentos', 'Generó un sondeo documental'],
  ['POST', /^\/admin\/documentos\/descubrimientos/, 'documentos', 'Inició un descubrimiento documental'],
  ['POST', /^\/admin\/documentos\/motor-busqueda/, 'documentos', 'Ejecutó el motor de búsqueda'],
  ['PUT', /\/workbooks\/[^/]+/, 'bitacoras', 'Editó un libro de bitácora'],
  ['PUT', /\/rp-soportes\/[^/]+\/captura/, 'bitacoras', 'Marcó la captura de un soporte RP'],
  ['POST', /\/rp-bitacoras\/.*\/ensure/, 'bitacoras', 'Preparó una bitácora RP'],
  ['PUT', /\/rp-bitacoras\//, 'bitacoras', 'Guardó una bitácora RP'],
  ['POST', /\/rme-bitacoras\/.*\/generate/, 'bitacoras', 'Generó una bitácora RME'],
  ['POST', /\/rme-bitacoras\/.*\/plan/, 'bitacoras', 'Revisó el plan de una bitácora RME'],
  ['PUT', /\/rme-bitacoras\//, 'bitacoras', 'Guardó una bitácora RME'],
  ['PUT', /^\/admin\/documentos\/asignaciones\/[^/]+\/carpetas/, 'documentos', 'Cambió las carpetas documentales de una agencia'],
  ['PUT', /^\/admin\/documentos\/asignaciones\/[^/]+\/aplicabilidad/, 'documentos', 'Cambió la aplicabilidad RP/RME de una agencia'],
  ['PUT', /^\/admin\/documentos\/asignaciones\/[^/]+\/rme-inicio/, 'documentos', 'Cambió el inicio de RME de una agencia'],

  ['PUT', /^\/admin\/medio-ambiente\/configuracion/, 'medio_ambiente', 'Cambió la carpeta de medio ambiente'],
  ['POST', /^\/admin\/medio-ambiente\/sondeos/, 'medio_ambiente', 'Inició un sondeo de medio ambiente'],
  ['POST', /^\/admin\/medio-ambiente\/excel/, 'medio_ambiente', 'Generó el control de medio ambiente'],

  ['POST', /^\/admin\/carpeta-erick/, 'archivos', 'Generó la Carpeta Erick'],

  ['PUT', /^\/agencies\/search-period/, 'agencias', 'Cambió el período compartido de archivos'],
  ['POST', /^\/agencies\/tags/, 'agencias', 'Creó una etiqueta'],
  ['PATCH', /^\/agencies\/tags\//, 'agencias', 'Editó una etiqueta'],
  ['DELETE', /^\/agencies\/tags\//, 'agencias', 'Eliminó una etiqueta'],
  ['PUT', /^\/agencies\/[^/]+\/personalization/, 'agencias', 'Cambió favoritos o etiquetas de una agencia'],
  ['POST', /^\/agencies\/[^/]+\/notes/, 'agencias', 'Agregó una nota a una agencia'],
  ['DELETE', /^\/agencies\/[^/]+\/notes\//, 'agencias', 'Eliminó una nota de una agencia'],
  ['PUT', /^\/agencies\/[^/]+\/monthly-files\//, 'archivos', 'Editó los archivos mensuales de una agencia'],
  ['PATCH', /^\/agencies\/[^/]+\/monthly-files\/[^/]+\/source/, 'archivos', 'Cambió el archivo principal (Drive o Sistema) de una agencia'],
  ['POST', /^\/agencies\/[^/]+\/monthly-records\/[^/]+\/visit/, 'visitas', 'Programó una visita mensual'],
  ['PATCH', /^\/agencies\/[^/]+\/monthly-records\/[^/]+\/visit/, 'visitas', 'Marcó una visita como realizada'],
  ['PATCH', /^\/agencies\/[^/]+\/monthly-records\/[^/]+\/attendance/, 'visitas', 'Confirmó quién asiste a una visita'],
  ['PUT', /^\/agencies\/[^/]+\/monthly-records\//, 'visitas', 'Cambió la autorización mensual de una agencia'],
  ['DELETE', /^\/agencies\/[^/]+\/monthly-records\//, 'visitas', 'Reinició el registro mensual de una agencia'],
  ['POST', /^\/agencies\/refresh-jobs/, 'archivos', 'Inició una actualización de archivos'],
  ['POST', /^\/agencies\/integrity-jobs/, 'archivos', 'Inició una verificación de archivos'],
  ['POST', /^\/agencies\/[^/]+\/(refresh-files|learn-pattern)/, 'archivos', 'Actualizó los archivos de una agencia'],
  ['POST', /^\/agencies\/?$/, 'agencias', 'Creó una agencia'],
  ['PUT,PATCH', /^\/agencies\/[^/]+\/?$/, 'agencias', 'Editó una agencia'],
  ['DELETE', /^\/agencies\/[^/]+\/?$/, 'agencias', 'Eliminó una agencia'],

  ['POST', /^\/calendar\/recalendarize\//, 'visitas', 'Generó las rutas del mes'],
  ['POST', /^\/calendar\/events\/series/, 'visitas', 'Creó una serie de actividades'],
  ['POST', /^\/calendar\/events/, 'visitas', 'Creó una actividad en el calendario'],
  ['PATCH', /^\/calendar\/events\//, 'visitas', 'Editó una actividad del calendario'],
  ['DELETE', /^\/calendar\/events\//, 'visitas', 'Eliminó una actividad del calendario'],

  ['POST', /^\/mail-jobs\/[^/]+\/resume/, 'correos', 'Reanudó un envío de correos'],
  ['POST', /^\/mail-jobs/, 'correos', 'Inició un envío de correos'],
  ['POST', /^\/gmail\/send/, 'correos', 'Envió un correo'],
  ['DELETE', /^\/maillogs\//, 'correos', 'Eliminó un registro de envío'],
  ['POST', /^\/templates/, 'plantillas', 'Creó una plantilla'],
  ['PATCH', /^\/templates\/[^/]+\/toggle/, 'plantillas', 'Activó o desactivó una plantilla'],
  ['PUT,PATCH', /^\/templates\//, 'plantillas', 'Editó una plantilla'],
  ['DELETE', /^\/templates\//, 'plantillas', 'Eliminó una plantilla'],

  ['PATCH', /^\/profile\/?$/, 'usuarios', 'Actualizó su perfil'],
  ['DELETE', /^\/profile\/sessions/, 'sesiones', 'Cerró sus otras sesiones'],
  ['POST', /^\/users/, 'usuarios', 'Creó un usuario'],
  ['PUT,PATCH', /^\/users\//, 'usuarios', 'Editó un usuario'],
  ['DELETE', /^\/users\//, 'usuarios', 'Desactivó un usuario'],

  ['POST', /^\/formularios\/[^/]+\/cancelar/, 'formularios', 'Canceló un formulario'],
  ['POST', /^\/formularios\/.*flyer/, 'formularios', 'Trabajó en el flyer de un curso'],
  ['GET', /^\/formularios\/[^/]+\/exportar/, 'exportaciones', 'Exportó los registros de un formulario'],
  ['POST', /^\/formularios/, 'formularios', 'Creó un formulario'],
  ['PUT', /^\/formularios\//, 'formularios', 'Editó un formulario'],

  ['POST', /^\/dc3\/jobs\/[^/]+\/retry/, 'dc3', 'Reintentó una constancia DC3'],
  ['POST', /^\/dc3\/jobs\/batches\/[^/]+\/cancel/, 'dc3', 'Canceló un lote de DC3'],
  ['POST', /^\/dc3/, 'dc3', 'Solicitó constancias DC3'],

  ['POST', /^\/(for-aud-amb|rep|rev)\/[^/]+\/(excel|anx)\/generate/, 'reportes', 'Generó un documento de reporte'],
  ['GET', /^\/(for-aud-amb|rep|rev)\/[^/]+\/(excel|anx)\/download/, 'reportes', 'Descargó un documento de reporte'],
  ['POST', /^\/(for-aud-amb|rep)\/.*\/images\//, 'reportes', 'Subió una foto a un reporte'],
  ['PATCH', /^\/for-aud-amb\/.*\/remove/, 'reportes', 'Quitó una foto de un reporte'],
  ['POST', /^\/(for-aud-amb|rep|rev)\/?$/, 'reportes', 'Creó un reporte'],
  ['PUT', /^\/(for-aud-amb|rep|rev)\//, 'reportes', 'Editó un reporte'],

  ['POST', /^\/google-drive\/watch\//, 'drive', 'Administró la sincronización de Drive'],
  ['PATCH', /^\/notifications\/broadcast\/[^/]+\/withdraw/, 'avisos', 'Retiró un aviso global'],
  ['PUT', /^\/notifications\/broadcast\/scheduled\//, 'avisos', 'Editó un aviso programado'],
  ['PATCH', /^\/notifications\/broadcast\/scheduled\//, 'avisos', 'Pausó o reanudó un aviso programado'],
  ['DELETE', /^\/notifications\/broadcast\/scheduled\//, 'avisos', 'Eliminó un aviso programado'],
  ['POST', /^\/notifications\/broadcast/, 'avisos', 'Publicó o programó un aviso global'],
  ['PATCH', /^\/notifications/, 'notificaciones', 'Marcó u ocultó notificaciones'],
  ['POST', /^\/activity\/[^/]+\/restore/, 'recuperacion', 'Restauró un registro eliminado'],
].map(([methods, pattern, module, label]) => ({
  methods: new Set(methods.split(',')), pattern, module, label,
}));

const MODULE_BY_PREFIX = [
  [/^\/auth/, 'sesiones'],
  [/^\/admin\/documentos/, 'documentos'],
  [/^\/admin\/medio-ambiente/, 'medio_ambiente'],
  [/^\/admin\/carpeta-erick/, 'archivos'],
  [/^\/admin/, 'administracion'],
  [/^\/agencies/, 'agencias'],
  [/^\/calendar/, 'visitas'],
  [/^\/(mail-jobs|maillogs|gmail)/, 'correos'],
  [/^\/templates/, 'plantillas'],
  [/^\/(users|profile)/, 'usuarios'],
  [/^\/formularios/, 'formularios'],
  [/^\/dc3/, 'dc3'],
  [/^\/(for-aud-amb|rep|rev)(\/|$)/, 'reportes'],
  [/^\/google-drive/, 'drive'],
  [/^\/notifications/, 'notificaciones'],
  [/^\/activity/, 'actividad'],
];

const TYPE_BY_METHOD = {
  GET: 'consulta', HEAD: 'consulta', POST: 'creacion', PUT: 'edicion', PATCH: 'edicion', DELETE: 'eliminacion',
};
const DEFAULT_LABEL = {
  consulta: 'Consultó', creacion: 'Registró información en', edicion: 'Editó información en', eliminacion: 'Eliminó información en',
};

function describeActivity(method, path) {
  const verb = String(method || '').toUpperCase();
  const route = String(path || '').split('?')[0].replace(/^\/api(?=\/|$)/, '') || '/';
  const rule = RULES.find((entry) => entry.methods.has(verb) && entry.pattern.test(route));
  const module = rule?.module || MODULE_BY_PREFIX.find(([pattern]) => pattern.test(route))?.[1] || 'general';
  let type = TYPE_BY_METHOD[verb] || 'consulta';
  if (rule && module === 'sesiones') type = 'sesion';
  else if (rule && /^(Descargó|Exportó)/.test(rule.label)) type = 'exportacion';
  return {
    module,
    type,
    label: rule?.label || `${DEFAULT_LABEL[type] || 'Usó'} ${module.replace(/_/g, ' ')}`,
  };
}

/** Consultas de rutina: se agrupan y caducan antes que los movimientos. */
function isRoutineRead(method, type) {
  return ['GET', 'HEAD'].includes(String(method).toUpperCase()) && type === 'consulta';
}

module.exports = { describeActivity, isRoutineRead };
