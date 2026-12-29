# Continuidad: sincronización automática de Google Drive

## Objetivo

Este documento resume el trabajo realizado y los pasos para continuar la sincronización automática de Drive entre los repositorios `Servidor-scm` (backend) y `scm` (frontend).

La integración usa una sola cuenta de Google con acceso a las carpetas de las agencias. Conserva la actualización manual existente y reutiliza su lógica de clasificación y persistencia mensual.

## Implementación del backend

### Archivos creados

- `src/controllers/driveSyncController.js`: webhook, estado administrativo, inicialización, renovación, solicitud de revisión y consulta de eventos.
- `src/models/AutomaticRefreshJob.js`: trabajos automáticos únicos por agencia y período.
- `src/models/DriveFileSyncEvent.js`: registro idempotente de eventos de Drive.
- `src/models/DriveFileSyncRegistry.js`: último estado conocido de archivos para detectar movimientos y eliminaciones.
- `src/models/DriveFolderRegistry.js`: índice de carpetas vigiladas y sus descendientes.
- `src/models/DriveWatchChannel.js`: metadatos de canales Watch y hash del token de validación.
- `src/models/DriveWatchState.js`: cursor, estado del worker, lease y diagnósticos de carga inicial.
- `src/services/automaticRefreshWorker.js`: worker separado del flujo manual; no crea notificaciones de usuario.
- `src/services/driveSyncService.js`: OAuth/Watch, cursor `changes.list`, catálogo inicial, detección de archivos y cola agrupada.
- `test/driveSyncService.test.js`: pruebas del webhook, scopes, período de negocio, reintentos y carpetas no accesibles.

### Archivos modificados

- `src/config/googleDrive.js`: scope `drive` para leer y actualizar los archivos existentes descubiertos por EFCORE, y compatibilidad con los nombres de refresh token usados por el servidor.
- `src/controllers/googleDriveController.js`: solicita y valida el scope restringido `drive`.
- `src/routes/index.js`: registra el webhook público antes del middleware general de autenticación.
- `src/routes/googleDriveRoutes.js`: agrega rutas administrativas protegidas para Watch y sincronización.
- `src/index.js`: inicia el worker automático al arrancar el backend.
- `src/services/agencyDriveRefresh.js`: comparte la iteración de descendientes y devuelve errores explícitos si el árbol excede los límites admitidos.
- `test/agencyDriveRefresh.test.js`: prueba los límites del recorrido.
- `.env.example` y `README.md`: documentan configuración y operación.

## Implementación del frontend

Repositorio: `scm`.

- `src/services/developer/developerToolsService.js`: clientes para estado, eventos e inicializar/revisar/renovar.
- `src/features/developer/DeveloperToolsPage.jsx`: tablero de estado, cola, eventos, errores de carpetas y acciones de recuperación.
- `src/features/developer/DeveloperToolsPage.css`: estilos del tablero.
- `src/features/developer/DeveloperToolsPage.test.jsx`: pruebas del estado, la configuración faltante, acciones y carpetas no accesibles.

El panel consulta el progreso cada 10 segundos mientras está visible.

## Diagnóstico reciente y correcciones

El backend registró `File not found: <folderId>` al leer una carpeta configurada en una agencia. La causa más probable es que el ID ya no exista o que la cuenta OAuth del servidor no tenga acceso. No se debe concluir que el túnel está fallando solo por ese error.

También se detectó que un reintento de la carga inicial volvía a encolar trabajos que ya habían terminado. La carga ahora:

1. Recorre las agencias una por una.
2. Registra y omite la carpeta de una agencia si Drive devuelve 404/410, en vez de abortar toda la carga.
3. Encola los dos períodos solo después de completar el recorrido de esa agencia.
4. Conserva trabajos de carga inicial ya completados si el escaneo se reintenta.
5. Expone las agencias/carpetas omitidas en el panel para corregirlas y volver a intentar.

La acción `Inicializar Watch` ahora puede reintentar la carga inicial; si existen errores de carpeta, el panel muestra `Reintentar carga inicial`.

Los eventos con `outside_watched_folders` indican que el archivo no se relacionó con una carpeta de agencia. `outside_refresh_window` indica que no se programó trabajo para el período detectado. Los eventos antiguos conservan el resultado que tenían antes de corregir esta distinción.

## Configuración de prueba local

- Mantener `cloudflared tunnel --url http://localhost:3000` activo.
- En el `.env` del backend, establecer `DRIVE_WATCH_WEBHOOK_URL` como la URL HTTPS temporal del túnel más `/api/google-drive/watch/notifications`.
- La URL de Quick Tunnel puede cambiar al reiniciar `cloudflared`; si cambia, actualizar el `.env`, reiniciar el backend y reinicializar Watch.
- Usar una base MongoDB de desarrollo separada de producción.
- El refresh token debe haberse autorizado con `https://www.googleapis.com/auth/drive`; este permiso es restringido y da acceso de lectura/escritura a todo el Drive disponible para esa cuenta.
El worker valida los scopes concedidos al refresh token al iniciar la sincronización. Si falta `drive`, el estado queda como `reauthorization_required`. Después de actualizar el refresh token en el entorno, reinicia el backend.
La respuesta del callback muestra los scopes concedidos y entrega el token como `GOOGLE_OAUTH_REFRESH_TOKEN`. Esa variable tiene prioridad sobre `GOOGLE_DRIVE_REFRESH_TOKEN`; si ambas están configuradas, actualiza la primera.
El panel de desarrollador incluye `Reautorizar cuenta de Drive`, que abre el consentimiento OAuth en otra ventana. Confirma que el callback muestre `https://www.googleapis.com/auth/drive` en `grantedScopes`. El token se configura manualmente como secreto del backend; la aplicación no lo persiste en MongoDB.
El refresh token debe copiarse completo, sin espacios ni saltos de línea. `invalid_grant` significa que Google rechaza el token activo; se clasifica como reautorización necesaria y el panel indica las causas probables.

No copiar valores secretos desde `.env` a este documento.

## Próximos pasos

1. Reiniciar backend y frontend con los cambios más recientes.
2. Verificar que la URL del túnel actual coincida con `DRIVE_WATCH_WEBHOOK_URL`.
3. Abrir **Herramientas de desarrollador → Sincronización automática de Google Drive**.
4. Revisar la sección de carpetas omitidas. Comparar el ID con `Agency.archivos.carpetaPrincipal` y confirmar que la cuenta Google autorizada puede abrir esa carpeta.
5. Corregir el ID o los permisos de cada agencia afectada y pulsar **Reintentar carga inicial**.
6. Observar cola, actualizaciones completadas y eventos. No borrar manualmente los trabajos de MongoDB.
7. Cuando la prueba funcione, configurar la URL pública permanente del backend en el entorno de producción y volver a autorizar Drive si el token de producción aún no tiene el scope nuevo.

## Validación

La última validación pasó: 15 tests enfocados de backend y 7 del panel. También pasaron los chequeos de sintaxis del backend y formato (`git diff --check`) en ambos repositorios.

El build del frontend realizado anteriormente terminó correctamente con advertencias preexistentes en `MailPage.jsx` y `ManualPage.jsx`, ajenas a esta funcionalidad.
