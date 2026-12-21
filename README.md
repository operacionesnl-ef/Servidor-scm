# Node.js + Express + MongoDB Base

## Instalación
```bash
npm install
```

## Monitor de disponibilidad

Configura UptimeRobot con un monitor **HTTP(s)** para `https://<tu-dominio>/health`, método `GET` y un intervalo de revisión adecuado para tu plan. La ruta es pública y devuelve `200` con `status: "ok"` cuando el proceso está activo y conectado a MongoDB; si la conexión a la base de datos se pierde, devuelve `503` con `status: "degraded"` para que el monitor marque el servicio como no disponible. La respuesta incluye `timestamp`, `uptimeSeconds` y el estado de MongoDB.

## Recursos y protección de trabajos

`GET /api/admin/system` (solo administrador, developer u organizador) incluye métricas actuales de memoria, disco y CPU en `resources`. En Linux toma el límite y el consumo de memoria del cgroup del contenedor, que es la referencia adecuada para Render; también informa la memoria RSS del proceso. Si no hay límite de cgroup disponible, configura `MEMORY_LIMIT_BYTES` con el límite real de memoria del servicio en Render para que el porcentaje y la protección sean efectivos. La capacidad del disco corresponde al sistema de archivos donde se ejecuta la aplicación.

El monitor comprueba los recursos cada cinco segundos y también antes de tomar cada trabajo complejo. Al llegar a `MEMORY_PAUSE_THRESHOLD_PERCENT` (90 por defecto), deja en cola los nuevos envíos masivos, actualizaciones/verificaciones de agencias y generación de Excel. El worker de correo también espera entre destinatarios mientras la memoria siga por encima del umbral o queden menos de `MAIL_MIN_AVAILABLE_MEMORY_BYTES` (56 MiB por defecto); el correo que ya está preparándose o enviándose termina para no dejarlo en un estado parcial. Los trabajos en cola se reanudan automáticamente cuando la memoria se recupera. La reanudación del resto de trabajos complejos ocurre al bajar a `MEMORY_RESUME_THRESHOLD_PERCENT` (80 por defecto). La reanudación debe ser menor que el umbral de pausa; ambos valores aceptan números de 0 a 100.

La aplicación no termina procesos ni fuerza la recolección de basura: hacerlo podría corromper o interrumpir trabajos. Si un trabajo activo por sí solo consume demasiada memoria, la pausa solo evitará iniciar más trabajos; considera reducir su carga o aumentar el plan. El control es por instancia y no reemplaza los límites ni las alertas configurados en Render.

## Variables de entorno
Copia `.env.example` a `.env` y configura tus variables.

La conexión de MongoDB acepta `MONGO_URI` o `MONGODB_URI` y usa la base definida por `MONGODB_DATABASE` (por defecto `EFCore`). Configura `MONGODB_DATABASE=EFCore` en Render y conserva el URI de Atlas en su variable actual. La base de datos se crea automáticamente cuando MongoDB guarda el primer documento. El servidor seguirá usando colecciones separadas por modelo (por ejemplo, `agencies`, `users` y `maillogs`); `EFCore` es el nombre de la base de datos, no de una colección única.

## Scripts
```bash
npm run dev   # Desarrollo con nodemon
npm start     # Producción
```

## Prueba de generación de imágenes con Cloudflare
Ejecuta `npm run ai:test-image` desde la raíz del proyecto. El script usa el modelo `@cf/black-forest-labs/flux-1-schnell` y guarda la imagen de prueba como `imagen.jpg`. Puedes indicar otra ruta con `npm run ai:test-image -- ruta/de/salida.jpg`.

Configura `CLOUDFLARE_ACCOUNT_ID` y `CLOUD_API_TOKEN` en `.env`; también se acepta `CLOUDFLARE_API_TOKEN` como nombre alternativo para el token. El script requiere Node.js 18 o posterior y no inicia ni modifica el servidor.

## Envíos masivos en segundo plano
Habilita Gmail API en el mismo proyecto de Google Cloud que usa el front. La cuenta debe autorizar el permiso `https://www.googleapis.com/auth/gmail.send` la primera vez que envía un correo. Si la pantalla de consentimiento está en modo de pruebas, agrega esa cuenta como usuario de prueba.

Las plantillas y cada agencia admiten hasta 20 direcciones CC y 20 CCO; al enviar se combinan ambas configuraciones por agencia, se normalizan y deduplican, y las CCO se transmiten como encabezado Bcc.

Las plantillas también indican cuáles archivos individuales de agencia son opcionales. El servidor omite esos archivos cuando la agencia no los tiene y sigue rechazando el envío si falta un archivo marcado como obligatorio.

El front solicita los permisos `gmail.send` y `drive`, valida los destinatarios y crea un trabajo en `POST /api/mail-jobs` con la sesión autenticada y el access token temporal de Google. La sesión se envía mediante cookie segura. El servidor comprueba que la cuenta Google verificada coincide con la cuenta de sesión y que los permisos necesarios estén concedidos. El permiso `drive` es amplio; el proyecto OAuth de Google puede requerir configuración o verificación adicional.

Los adjuntos que exceden 25 MiB, o que harían que el total adjunto exceda ese límite, se copian una sola vez a `Copias_auxiliares` dentro de `GOOGLE_DRIVE_ROOT_FOLDER_ID`. Solo la copia recibe permiso `anyone` de lector y el correo incluye su enlace; el original no se modifica. Las copias y sus enlaces públicos se conservan indefinidamente. Cualquier persona que obtenga el enlace podrá ver la copia; revisa las políticas de Google Workspace antes de habilitar el permiso.

Los trabajos y su avance se guardan en MongoDB. `GET /api/mail-jobs/active` recupera el trabajo activo y `GET /api/mail-jobs/:jobId` consulta uno específico; ambas rutas están limitadas al usuario dueño del trabajo. El navegador conserva solo el ID del trabajo para volver a consultar el estado después de recargar. El access token se cifra con AES-256-GCM usando una clave derivada de `JWT_SECRET`, no se devuelve por las rutas ni se escribe en logs, y el registro terminal se elimina después de 30 días. Desde **Estados de envío**, el propietario puede continuar un lote fallido con `POST /api/mail-jobs/:jobId/resume`; Google vuelve a autorizarse y el servidor verifica que sea la misma cuenta y que conserve los permisos necesarios.

El worker envía destinatarios en serie, limita a 25 MiB el total de contenidos directos de adjuntos retenidos por destinatario y guarda el resultado antes de pasar al siguiente. Los fallos de preparación y las respuestas 4xx explícitas de Gmail se pueden reintentar; los destinatarios que todavía no se habían enviado se continúan desde el botón de historial. Si el proceso se reinicia durante la llamada a Gmail, hay una respuesta 5xx o se pierde la respuesta, el resultado se marca como **incierto** y nunca se reenvía automáticamente. Gmail no ofrece una clave de idempotencia para esta operación: revisa ese destinatario en **Elementos enviados** antes de iniciar un envío manual nuevo. Esta política puede dejar un mensaje sin enviar si el proceso se detiene justo antes de transmitirlo, pero evita duplicarlo cuando no se puede conocer el resultado.

Mantén `JWT_SECRET` como secreto aleatorio, privado y estable entre reinicios. En producción, usa HTTPS y agrega el origen exacto del frontend a `CORS_ORIGINS`. La aplicación web inicia sesión en `POST /api/auth/google/session` y usa cookies `HttpOnly`, `Secure` y `SameSite=Lax`; enruta `/api/*` por un proxy del mismo origen para que el navegador no dependa de cookies de terceros. El servidor conserva únicamente el hash de cada secreto de sesión en MongoDB, aplica vencimiento absoluto de 12 horas e inactividad de 30 minutos, y permite revocar la sesión al cerrar sesión. El endpoint anterior `POST /api/auth/google` continúa emitiendo JWT `client=legacy` durante la migración de clientes; los JWT anteriores a este cambio se invalidan y requieren iniciar sesión otra vez. Ejecuta `npm start` bajo un administrador de procesos (por ejemplo, systemd, PM2 o el servicio de contenedores) y conserva MongoDB disponible para persistir sesiones y trabajos.

## Actualización de archivos de agencias
El front solicita el permiso `https://www.googleapis.com/auth/drive.readonly` y crea una tarea con `POST /api/agencies/refresh-jobs`, enviando los IDs de agencia, el período y el access token temporal de Google. El servidor valida el permiso, cifra el token y recorre las carpetas de Drive desde Node; los descendientes ya no se envían desde el navegador.

Los archivos se guardan únicamente en `AgencyMonthlyFiles`, una colección separada con un registro único por agencia y período (`YYYY-MM`). Se almacena metadata y referencia de Drive, nunca copias binarias. `Agency.archivos` contiene solamente `carpetaPrincipal` y `carpetaBase`; los documentos mensuales no duplican esos campos. El expediente usa `GET/PUT /api/agencies/:id/monthly-files/:period`; la lectura respeta el período global y la escritura está reservada a administradores/desarrolladores. `GET /api/agencies/:id/monthly-files/history?before=YYYY-MM` recupera las referencias de reportes históricos en una sola petición. `GET /api/agencies?period=YYYY-MM` incluye los archivos del período en un campo de respuesta separado `periodFiles`.

Antes del despliegue, haz respaldo de MongoDB y revisa el diagnóstico con `node src/scripts/migrateAgencyMonthlyFiles.js` (solo lectura). La migración idempotente infiere el período en este orden: año/mes almacenados, ruta o nombre, y fecha `modifiedTime`; archivos ambiguos o en conflicto se reportan y se dejan intactos en el documento legado para revisión manual. Aplica cambios solo después de revisar el reporte con `node src/scripts/migrateAgencyMonthlyFiles.js --apply`. El modo de aplicación traslada los archivos inferibles, elimina sus duplicados legados y retira las carpetas redundantes de los documentos mensuales. El proceso no conecta ni modifica MongoDB sin ejecutarlo explícitamente con `--apply`.

Para migrar los contactos `cc` de un archivo JSON Lines de agencias a `correoInspeccion`, ejecuta `npm run migrate:agency-cc -- "src/scripts/agencies.json"` desde la raíz para validar sin escribir; tras revisar el resultado, agrega `--apply` para aplicar los cambios. Usa `MONGO_URI` o `MONGODB_URI` y, opcionalmente, `MONGODB_DATABASE` (por defecto `EFCore`), cargados desde `.env`.

Los lectores de correo, recordatorios, verificaciones y paneles consultan `AgencyMonthlyFiles` por agencia y período. No se copian slots de archivos de regreso a `Agency`.

Los trabajos y su progreso se guardan en MongoDB. `GET /api/agencies/refresh-jobs/active` recupera la tarea activa del usuario y `GET /api/agencies/refresh-jobs/:jobId` consulta el estado; al reiniciar Node, las tareas en proceso se reanudan. El token no se devuelve en respuestas ni se escribe en logs. Los trabajos sin incidencias caducan después de 30 días; los que registran fallos se conservan como historial. La actualización individual también usa `POST /api/agencies/:id/refresh-files` con `year`, `month`, `folderId` opcional y `googleAccessToken`.

El Administrador de Agencias crea verificaciones completas con `POST /api/agencies/integrity-jobs`; `GET /api/agencies/integrity-jobs/active` consulta el proceso activo. El worker comprueba cada archivo vinculado contra Drive (acceso, nombre/marca, período, fecha de modificación y peso) y conserva los detalles por agencia en el mismo historial. `GET /api/agencies/maintenance/history?limit=30` devuelve procesos terminados con incidencias del usuario autenticado. Los permisos de Drive siguen siendo validados antes de encolar el trabajo.

### Sincronización automática de Google Drive

El backend mantiene una sola suscripción `changes.watch` para la cuenta de servidor que tiene acceso a las carpetas configuradas en `Agency.archivos.carpetaPrincipal`. El webhook público es `POST /api/google-drive/watch/notifications`; Google solo envía señales y el backend consulta los cambios reales con `changes.list`. El cursor, los canales, el registro de archivos detectados y los trabajos agrupados por agencia/período se guardan en MongoDB.

`changes.list` entrega cambios de la cuenta, pero el worker solo registra cambios cuyo padre inmediato es una carpeta raíz configurada o una carpeta descendiente ya registrada bajo esa raíz. No recorre carpetas ascendentes para buscar una raíz ni guarda eventos de archivos ajenos; el escaneo inicial también parte de cada carpeta configurada y avanza solo hacia sus descendientes.

Configura `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `GOOGLE_OAUTH_REDIRECT_URI`, `GOOGLE_OAUTH_REFRESH_TOKEN` y `DRIVE_WATCH_WEBHOOK_URL` en el entorno del servidor. El último valor debe ser la URL HTTPS pública exacta del webhook. `GOOGLE_DRIVE_REFRESH_TOKEN` todavía se acepta como nombre heredado; usa el nombre `GOOGLE_OAUTH_REFRESH_TOKEN` para nuevas instalaciones. El flujo OAuth del servidor solicita `https://www.googleapis.com/auth/drive`, necesario para actualizar libros existentes que EFCORE descubre sin Google Picker. Es un scope restringido de lectura y escritura sobre todo el Drive accesible a esa cuenta; configura la pantalla de consentimiento y la verificación/revisión de seguridad de Google que corresponda. Usa `Reautorizar cuenta de Drive` en el panel de desarrollador, confirma que `grantedScopes` incluya `https://www.googleapis.com/auth/drive`, actualiza `GOOGLE_OAUTH_REFRESH_TOKEN` con el valor nuevo y reinicia el backend. La cuenta autorizada también necesita permiso de editor sobre las carpetas y bitácoras.

El worker se inicia junto con el proceso Node, revisa cambios periódicamente aunque no llegue una notificación y renueva canales antes de su expiración. Por ello, producción debe mantener este servicio activo y MongoDB disponible; no depende de un Cron de Cloudflare. `POST /api/google-drive/watch/initialize`, `POST /api/google-drive/watch/renew`, `POST /api/google-drive/watch/sync`, `GET /api/google-drive/watch/status` y `GET /api/google-drive/automatic-refresh/status` son operaciones administrativas. La actualización automática usa la lógica existente de clasificación y persistencia mensual, no crea notificaciones de usuario y conserva aparte los trabajos manuales.

La sincronización inicial encola el mes anterior y el actual, y genera una referencia de los archivos encontrados para resolver movimientos y eliminaciones. El procesamiento de cambios pagina de forma secuencial y reintenta trabajos fallidos hasta tres veces. La rutina compartida de actualización limita el recorrido a profundidad 8 y 5.000 descendientes por agencia; ahora informa un error explícito si esos límites impedirían completar el recorrido, en vez de guardar un resultado incompleto como exitoso. Los eventos se conservan en MongoDB; establece una política de retención antes de que el volumen de auditoría crezca en producción.

## Actividad y recuperación
La consola imprime cada solicitud con usuario, ruta, estado, duración y datos de entrada sanitizados; tokens y contraseñas siempre se redactan. MongoDB guarda acciones de todos los usuarios en `ActivityLog`, asociadas al actor. Las lecturas repetidas iguales se agrupan durante un minuto; su contador evita llenar la colección con consultas de sondeo. La auditoría caduca a los 14 días.

`GET /api/activity?limit=50` lista tus acciones y usa `nextCursor` como `cursor`. `GET /api/activity/:id` consulta el detalle. Los borrados de agencias, plantillas y registros de correo incluyen un snapshot; el mismo usuario puede restaurarlo con `POST /api/activity/:id/restore`. Los envíos conservan además su historial detallado en `GET /api/maillogs/job/:jobId`.

Solo los registros normales de actividad (`ActivityLog`) se eliminan al cumplir 14 días. La limpieza se ejecuta al iniciar el servidor y cada 24 horas; el índice TTL de MongoDB también elimina registros vencidos. Los eventos del servidor (`ServerEvent`) y el historial de envíos (`MailLog`) no se borran con esta limpieza, por lo que el dashboard puede calcular el mes completo. Los snapshots facilitan recuperar registros borrados por la aplicación, pero no sustituyen los backups de MongoDB para corrupción, borrados directos en la base o incidentes que afecten también a la auditoría.

## Herramientas developer
Las cuentas autenticadas con rol `developer` pueden usar `GET /api/users`, `POST /api/users`, `PATCH /api/users/:id` y `DELETE /api/users/:id` para consultar y administrar accesos, también en producción. La eliminación es lógica y cambia `status` a `inactivo`; no se permite desactivar la propia cuenta ni dejar el sistema sin un developer activo.

El visor consulta `GET /api/activity/server?source=activity&limit=50` para paginar auditorías de solicitudes de todos los usuarios; `source=events` selecciona eventos operativos `ServerEvent`. Ambos feeds aceptan `cursor`. Estas APIs requieren una sesión válida cuyo usuario tenga rol `developer`. La autorización del servidor es obligatoria aunque el frontend también oculte las rutas.

En producción, el frontend consulta cambios de notificaciones cada 10 segundos en lugar de mantener una conexión SSE larga a través del proxy de Netlify, que puede cerrarla con `504`. En desarrollo local se conserva SSE.

La salida de consola presenta solicitudes HTTP con método, estado, duración y usuario; los eventos de workers muestran estado y progreso en barra cuando hay un total conocido. Los colores se activan en terminales interactivas y pueden controlarse con `NO_COLOR` o `FORCE_COLOR`.

## Dashboard, recursos y exportaciones administrativas

Las rutas `/api/admin/*` requieren `Authorization: Bearer <token>` y una cuenta activa con rol `admin` o `developer`:

- `GET /api/admin/dashboard?year=2026&month=10`: envíos y agencias del mes UTC. Sin parámetros usa el mes UTC actual. Incluye agencias con envíos, agencias sin un correo válido, campañas, totales enviados/fallidos y dos métricas de archivos: completitud de los campos `nombre`/`ruta` de los cuatro archivos de agencias activas, y porcentaje de archivos en estado `ok` según la última verificación de integridad completada por agencia.
- `GET /api/admin/system`: memoria y uptime del proceso Node, recursos del host y tamaño/uso de MongoDB. `storageUsagePercentage` es `null` si no se configura el límite; establece `STORAGE_LIMIT_BYTES` en `.env` con un entero positivo para calcularlo. El límite debe corresponder al límite contratado/configurado en tu proveedor.
- `GET /api/admin/exports`: lista las colecciones Mongoose disponibles para descarga y su número estimado de documentos.
- `GET /api/admin/exports/:collection?format=json|csv`: descarga una colección en JSON (predeterminado) o CSV. Cada petición descarga una colección; consulta primero la lista anterior. Para evitar exportar credenciales, se excluyen hashes/identificadores de acceso de usuarios y tokens de Google cifrados de trabajos.

Ejemplo de React para consultar el dashboard:

```js
const response = await fetch(
  `${API_URL}/api/admin/dashboard?year=2026&month=10`,
  { headers: { Authorization: `Bearer ${token}` } }
);
if (!response.ok) throw new Error('No se pudo cargar el dashboard');
const dashboard = await response.json();
```

Para descargar datos desde el cliente web, la cookie de sesión autenticada sirve para listar colecciones y solicitar el archivo. Los clientes heredados pueden continuar enviando su JWT:

```js
const response = await fetch(`${API_URL}/api/admin/exports/maillogs?format=csv`, {
  headers: { Authorization: `Bearer ${token}` },
});
if (!response.ok) throw new Error('No se pudo exportar la colección');
const downloadUrl = URL.createObjectURL(await response.blob());
const link = document.createElement('a');
link.href = downloadUrl;
link.download = 'maillogs.csv';
link.click();
URL.revokeObjectURL(downloadUrl);
```

`GET /api/admin/system` devuelve estadísticas de base de datos; el porcentaje no representa el espacio libre del disco del servidor. Para que coincida con un plan de hosting, configura `STORAGE_LIMIT_BYTES` con el límite aplicable a MongoDB.

## Estructura
```
src/
├── config/         # DB y variables de entorno
├── controllers/    # Lógica de cada recurso
├── middlewares/    # Error handler, notFound
├── models/         # Schemas de Mongoose
├── routes/         # Definición de rutas
└── utils/          # Helpers reutilizables
logs/               # Logs del servidor
```
