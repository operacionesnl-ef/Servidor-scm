'use strict';

function hasIndependentDriveFile(file) {
  if (!file?.driveId) return false;
  if (file.mode === 'drive') return true;
  if (file.systemReportId && file.systemDriveId === file.driveId) return false;
  if (file.mode === 'system') return Boolean(file.systemDriveId && file.driveId !== file.systemDriveId);
  return true;
}

const FILE_SOURCES = ['drive', 'system'];

function hasLinkedDriveFile(file) {
  return Boolean(file && file.mode !== 'system' && (file.driveId || file.nombre));
}

function getSystemFileState(key, file) {
  const isAnx = key === 'archivo1';
  const status = isAnx ? file?.generatedAnxStatus : file?.generatedExcelStatus;
  const revision = isAnx ? file?.generatedAnxRevision : file?.generatedExcelRevision;
  return {
    isReady: status === 'ready'
      && (revision || 0) === (file?.reportRevision || 0)
      && Boolean(file?.systemDriveId),
    isGenerating: ['queued', 'processing'].includes(status),
  };
}

/**
 * Fuente principal de un formato del mes: la que se adjunta en los correos.
 * Con una sola fuente es esa. Con las dos manda lo que eligió el usuario y, si no ha elegido,
 * el Sistema en cuanto su archivo está generado (o generándose). Sin ninguna, el Sistema.
 * La pantalla usa la misma regla en scm/src/features/agencies/utils/monthlyFileSources.js.
 */
function getPrincipalSource(key, file, choice) {
  const hasDrive = hasLinkedDriveFile(file);
  const hasSystem = Boolean(file?.systemReportId || file?.mode === 'system');
  if (hasDrive !== hasSystem) return hasDrive ? 'drive' : 'system';
  if (FILE_SOURCES.includes(choice)) return choice;
  if (!hasDrive) return 'system';
  const { isReady, isGenerating } = getSystemFileState(key, file);
  return isReady || isGenerating ? 'system' : 'drive';
}

/** Archivo que se adjunta según la fuente principal; `file` es null si todavía no existe. */
function resolvePrincipalFile(key, file, choice) {
  const source = getPrincipalSource(key, file, choice);
  if (source === 'system' && hasLinkedDriveFile(file)) {
    return {
      source,
      file: getSystemFileState(key, file).isReady
        ? { ...file, driveId: file.systemDriveId, nombre: file.systemNombre || file.nombre }
        : null,
    };
  }
  return { source, file: file?.driveId ? file : null };
}

module.exports = {
  FILE_SOURCES,
  getPrincipalSource,
  hasIndependentDriveFile,
  hasLinkedDriveFile,
  resolvePrincipalFile,
};
