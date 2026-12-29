'use strict';

/** Nombre legible de cada evento operativo. Un evento sin entrada se guarda igual, con su clave. */
const EVENT_LABELS = {
  activity_log_retention_cleanup: 'Limpieza de actividad',
  activity_log_retention_cleanup_failed: 'Falló la limpieza de actividad',
  agency_email_unique_index_removed: 'Índice único de correo de agencias eliminado',
  agency_job_agency_started: 'Procesando agencia',
  agency_job_progress: 'Avance de proceso de agencias',
  agency_job_started: 'Proceso de agencias iniciado',
  agency_integrity_finished: 'Verificación de archivos terminada',
  agency_refresh_failed: 'Falló la actualización de agencias',
  agency_refresh_finished: 'Archivos de agencias actualizados',
  activity_log_failed: 'No se pudo guardar el registro de actividad',
  calendar_reminder_failed: 'Falló el recordatorio de una visita',
  dc3_bulk_generation_requested: 'Generación masiva de DC3 solicitada',
  dc3_excel_batch_cancelled: 'Lote de DC3 cancelado',
  dc3_excel_generation_requested: 'Generación de DC3 desde Excel solicitada',
  dc3_excel_queue_prioritized: 'Cola de DC3 priorizada',
  dc3_generation_requested: 'Generación de DC3 solicitada',
  dc3_job_retried: 'DC3 reintentado',
  document_discovery_job_finished: 'Descubrimiento documental terminado',
  environment_control_scan_failed: 'Falló el sondeo de medio ambiente',
  erick_folder_finished: 'Carpeta Erick generada',
  erick_folder_failed: 'Falló la generación de la Carpeta Erick',
  event_store_failed: 'No se pudo guardar el evento',
  document_search_started: 'Búsqueda documental iniciada',
  document_search_root_started: 'Recuperando archivos de Drive',
  document_search_progress: 'Avance de recuperación documental',
  document_search_retrieval_finished: 'Recuperación documental terminada',
  document_search_preview_error: 'Falló la vista previa documental',
  job_finished: 'Envío terminado',
  job_queued: 'Envío en cola',
  job_recovered: 'Envío recuperado',
  job_resume_log_update_failed: 'No se actualizó el historial al reanudar el envío',
  job_resumed: 'Envío reanudado',
  job_started: 'Envío iniciado',
  'mail_job.recipient': 'Resultado de envío',
  notification_failed: 'No se pudo guardar un aviso',
  push_failed: 'No se pudo entregar un aviso push',
  record_restored: 'Registro restaurado',
  request_failed: 'Error al atender una solicitud',
  server_started: 'Servidor iniciado',
  session_started: 'Sesión iniciada',
};

const EVENT_CATEGORIES = [
  [/^(server_|activity_log_|event_store_)/, 'sistema'],
  [/^session_/, 'sesiones'],
  [/^request_/, 'errores'],
  [/^record_/, 'recuperacion'],
  [/^(notification|push)_/, 'notificaciones'],
  [/^(job_|mail_job)/, 'correos'],
  [/^agency_/, 'agencias'],
  [/^dc3_/, 'dc3'],
  [/^(document|erick)_/, 'documentos'],
  [/^environment_/, 'medio_ambiente'],
];

const FAILED_STATUSES = new Set(['failed', 'error']);
const WARNING_STATUSES = new Set(['completed_with_issues', 'completed-with-errors', 'cancelled']);

function getEventLabel(event) {
  return EVENT_LABELS[event] || String(event || '').replace(/[._]/g, ' ');
}

function getEventCategory(event) {
  return EVENT_CATEGORIES.find(([pattern]) => pattern.test(event))?.[1] || 'sistema';
}

function getEventLevel(event, status) {
  if (FAILED_STATUSES.has(status) || /failed|error|_failure/.test(event)) return 'error';
  return WARNING_STATUSES.has(status) ? 'warning' : 'info';
}

module.exports = { EVENT_LABELS, getEventCategory, getEventLabel, getEventLevel };
