# Arquitectura: sincronización automática de archivos de Google Drive en EFCORE

**Tipo de documento:** Especificación técnica de implementación  
**Sistema:** EFCORE  
**Backend:** Node.js + Express + MongoDB  
**Integración:** Google Drive API v3  
**Objetivo principal:** Automatizar la detección de cambios en Google Drive y actualizar los estados de archivos de EFCORE en segundo plano, manteniendo disponible el proceso manual existente y minimizando el consumo de RAM.

---

## 1. Objetivo y alcance

Implementar un mecanismo de sincronización automática basado en Google Drive Push Notifications (`changes.watch`) que detecte cambios en la cuenta de Drive, identifique los archivos relacionados con las carpetas de agencias configuradas y programe la actualización de los estados correspondientes en EFCORE.

La actualización automática debe:

- Funcionar sin intervención del frontend ni del usuario.
- Mantenerse activa mediante la renovación automática del canal Watch.
- Concentrarse en el mes anterior completo y el mes actual hasta la fecha de ejecución.
- Detectar archivos nuevos, modificados, movidos o eliminados que afecten las carpetas vigiladas.
- Agrupar eventos cercanos para evitar ejecuciones repetidas.
- Reutilizar la lógica de negocio de actualización existente cuando sea posible.
- No generar notificaciones de usuario por las ejecuciones automáticas.
- Registrar qué archivos fueron detectados, recibidos y procesados.
- Recuperarse de reinicios del servidor sin perder el avance.
- Mantener un consumo de RAM bajo y estable.

### Fuera de alcance

- Sustituir o eliminar el botón de actualización manual.
- Descargar todos los archivos de Drive como parte de la detección de cambios.
- Mantener una suscripción Watch independiente por cada agencia.
- Modificar o eliminar los archivos originales de Google Drive.
- Ejecutar actualizaciones automáticas de todos los períodos históricos.

---

## 2. Principios de arquitectura

1. **Separación manual/automática:** el proceso manual actual permanece disponible y conserva su comportamiento.
2. **Una suscripción por cuenta autorizada:** utilizar `changes.watch` para observar el registro de cambios de la cuenta y filtrar en EFCORE los cambios relevantes para las carpetas vigiladas.
3. **Detección ligera:** el webhook únicamente valida la notificación y registra que hay cambios por consultar. No descarga archivos ni ejecuta actualizaciones.
4. **Procesamiento incremental:** usar `changes.list` con un `pageToken` persistido; no volver a recorrer toda la cuenta en cada notificación.
5. **Cola persistente:** guardar los cambios y trabajos en MongoDB antes de considerarlos aceptados.
6. **Idempotencia:** una misma notificación o cambio puede recibirse más de una vez sin duplicar el procesamiento.
7. **RAM controlada:** limitar concurrencia, páginas y cantidad de trabajos en memoria; transmitir archivos mediante streaming solo cuando sea necesario.
8. **Recuperación:** todo trabajo incompleto debe poder retomarse después de un reinicio.

---

## 3. Arquitectura general

```text
                         GOOGLE DRIVE
                              |
                     changes.watch (1 canal)
                              |
                     Notificación HTTPS
                              |
                              v
                   DriveWebhookController
                 - Validar canal y token
                 - Registrar señal pendiente
                 - Responder rápidamente
                              |
                              v
                    DriveChangeProcessor
                 - Leer changes.list
                 - Avanzar pageToken
                 - Identificar archivos afectados
                 - Relacionar carpeta/agencia
                              |
                              v
                    DriveFileSyncRegistry
                 - Registrar detección
                 - Comparar estado conocido
                 - Evitar duplicados
                              |
                              v
                    AutomaticRefreshQueue
                 - Agrupar por agencia/período
                 - Consolidar eventos
                 - Evitar trabajos repetidos
                              |
                              v
                   AutomaticRefreshWorker
                 - Ejecutar actualización de estados
                 - Sin notificaciones de usuario
                 - Registrar resultado
                              |
                              v
                           MongoDB
```

Servicios auxiliares:

```text
Cloudflare Worker / Cron
          |
          +--> Revisar expiración y renovar Watch
          |
          +--> Ejecutar recuperación periódica
          |
          +--> Solicitar procesamiento de cambios pendientes
```

El disparador programado debe ser liviano. El procesamiento real y la persistencia permanecen en el backend EFCORE.

---

## 4. Diferencia entre actualización manual y automática

### 4.1 Proceso manual existente

Se conserva el controlador actual `createAgencyRefreshJob` y su flujo:

```text
Frontend
  -> createAgencyRefreshJob
  -> AgencyRefreshJob
  -> kickAgencyRefreshJobWorker()
  -> Worker manual existente
  -> Notificaciones actuales
```

No se debe cambiar su contrato HTTP ni eliminar las notificaciones que actualmente utiliza el frontend.

### 4.2 Nuevo proceso automático

Crear un flujo independiente:

```text
Google Drive Watch
  -> Webhook
  -> DriveChangeProcessor
  -> AutomaticRefreshQueue
  -> AutomaticRefreshWorker
  -> Registro MongoDB
```

El proceso automático no debe depender de `req.user`, de una sesión del frontend ni de un token de acceso enviado por el navegador.

### 4.3 Reutilización de lógica

Revisar el worker manual y extraer la lógica de negocio común a un servicio reutilizable, por ejemplo:

```text
refreshAgencyFiles({
  agencyId,
  year,
  month,
  driveClient,
  mode
})
```

`mode` puede distinguir `manual` y `automatic`, o puede evitarse si la lógica común no necesita conocer el origen.

Las responsabilidades de notificaciones deben permanecer fuera del servicio de negocio:

- El flujo manual puede seguir notificando mediante su mecanismo actual.
- El flujo automático no debe llamar al servicio de notificaciones.
- No duplicar la lógica que determina estados de archivos.

Si extraer la lógica común implica un cambio demasiado grande, se puede crear inicialmente un worker automático separado y refactorizar después, manteniendo resultados equivalentes.

---

## 5. Ventana de períodos que se actualizan

La sincronización automática se limita a:

- **Mes anterior:** mes completo.
- **Mes actual:** desde el primer día del mes hasta la fecha actual.

La ventana se calcula al momento de programar el trabajo, utilizando la zona horaria de negocio configurada para EFCORE (`America/Monterrey`, si esa es la zona oficial del sistema).

Ejemplo: si la fecha local es 8 de diciembre de 2026:

| Período | Alcance |
|---|---|
| Noviembre 2026 | Mes completo |
| Diciembre 2026 | Del 1 al 8 de diciembre |

Reglas:

1. Determinar el período usando la fecha o nomenclatura que actualmente utiliza EFCORE para clasificar los archivos.
2. No asumir que `modifiedTime` de Drive representa el período documental.
3. Un archivo cargado hoy puede corresponder al mes anterior.
4. Si el cambio pertenece a un período fuera de la ventana, registrar el evento si es necesario para auditoría, pero no programar la actualización automática.
5. Al iniciar el sistema por primera vez, realizar una sincronización inicial de las dos mensualidades para establecer el estado de referencia.
6. En el cambio de mes, recalcular la ventana. El mes que antes era el actual pasa a ser el anterior.

La sincronización inicial debe ser una operación controlada, paginada y con concurrencia limitada.

---

## 6. Google Drive Watch

### 6.1 Tipo de suscripción

Utilizar:

```text
Google Drive API v3
changes.watch
```

`changes.watch` observa los cambios del registro de la cuenta autorizada. No permite establecer un filtro de carpeta directamente en el canal. EFCORE debe filtrar los cambios después de consultarlos mediante `changes.list`.

No crear un canal por agencia. Una suscripción por cuenta de Drive es suficiente para detectar los cambios y después aplicar el filtro local.

### 6.2 Inicialización

Orden recomendado:

1. Obtener un `startPageToken` mediante `changes.getStartPageToken`.
2. Guardar el token de referencia en MongoDB.
3. Crear el canal `changes.watch` con ese `pageToken`.
4. Guardar `channelId`, `resourceId`, `expiration` y el token de validación del canal.
5. Procesar cualquier cambio que haya ocurrido entre la obtención del token y el establecimiento del canal, usando `changes.list`.
6. Mantener activo el procesador incremental.

El canal debe tener un identificador único generado por EFCORE.

### 6.3 Expiración y renovación

Los canales Watch expiran. Para `changes.watch`, la duración máxima permitida es de siete días; la fecha efectiva se obtiene de la respuesta de Google.

Implementar una renovación preventiva, por ejemplo cuando falten 24 horas o menos para la expiración.

La renovación debe:

1. Consultar el canal activo y su expiración.
2. Crear un canal nuevo con un ID diferente.
3. Guardar el nuevo `resourceId` y `expiration`.
4. Confirmar que el canal nuevo quedó registrado.
5. Mantener el canal anterior durante la transición y aceptar notificaciones válidas de ambos.
6. Retirar el registro anterior cuando haya expirado o se haya detenido explícitamente.

No asumir que Google renueva automáticamente los canales.

### 6.4 Notificaciones

El webhook debe leer y validar, como mínimo:

- `X-Goog-Channel-ID`
- `X-Goog-Resource-ID`
- `X-Goog-Channel-Token`
- `X-Goog-Resource-State`
- `X-Goog-Message-Number`

Validar que el canal, recurso y token correspondan a un canal registrado. No confiar únicamente en que la petición provenga de una URL pública.

Las notificaciones pueden duplicarse, llegar fuera de orden o no llegar. Por eso:

- No usar el número de mensaje como sustituto del `pageToken`.
- No asumir que una notificación representa un único archivo.
- El webhook debe registrar una señal de cambios pendientes y responder rápidamente.
- Un procesador separado consulta el registro real mediante `changes.list`.

El webhook no debe ejecutar descargas, escaneos completos ni actualizaciones de agencias.

---

## 7. Procesamiento incremental de cambios

### 7.1 `pageToken`

Guardar el último token confirmado en MongoDB. Cada ejecución consulta `changes.list` desde ese token.

Solicitar únicamente los campos necesarios, por ejemplo:

- `nextPageToken`
- `newStartPageToken`
- `changes.fileId`
- `changes.removed`
- `changes.time`
- `changes.file.id`
- `changes.file.name`
- `changes.file.mimeType`
- `changes.file.parents`
- `changes.file.modifiedTime`
- `changes.file.size`
- `changes.file.trashed`

Ajustar `fields` a los datos que realmente necesite la implementación.

### 7.2 Paginación y confirmación segura

- Procesar una página a la vez.
- No acumular todo el historial de cambios en memoria.
- Registrar los cambios relevantes y crear/actualizar los trabajos correspondientes.
- Persistir el avance del `pageToken` únicamente después de guardar de forma durable los cambios de la página.
- Si falla el guardado o la creación de trabajos, no avanzar el token de esa página.
- Continuar con `nextPageToken` hasta terminar.
- Cuando Google devuelva `newStartPageToken`, guardarlo como nuevo punto de partida al completar la lectura.

Si el token guardado deja de ser válido, ejecutar una resincronización controlada para reconstruir el estado de las carpetas vigiladas. No descartar silenciosamente los cambios pendientes.

### 7.3 Identificación de carpetas y agencias

Mantener un catálogo de carpetas vigiladas:

```text
folderId -> agencyId + tipo de carpeta + configuración
```

Para cada cambio:

1. Obtener el `fileId`.
2. Consultar los metadatos del archivo cuando la respuesta de `changes.list` no contenga toda la información necesaria.
3. Revisar sus padres actuales.
4. Relacionar el archivo con una carpeta vigilada.
5. Resolver agencia, tipo documental y período.
6. Registrar el cambio.
7. Programar actualización si corresponde a la ventana de períodos.

**Movimientos y eliminaciones:** no basta con revisar únicamente el padre actual. Un archivo puede salir de una carpeta vigilada y dejar de aparecer bajo ella. Conservar el último estado conocido de `parents` y comparar con el estado nuevo. Si `removed` es verdadero o el archivo ya no está disponible, utilizar el registro previo para identificar qué agencia y período deben actualizarse.

Para carpetas anidadas, mantener un índice de carpetas descendientes o una relación de pertenencia actualizada. No recorrer todo el árbol de Drive en cada notificación.

---

## 8. Cola y agrupación de actualizaciones

### 8.1 Clave de agrupación

La unidad de trabajo debe ser:

```text
agencyId + year + month
```

Crear un índice único para impedir que existan múltiples trabajos automáticos activos para la misma combinación.

### 8.2 Ventana de agrupación

Configuración inicial recomendada:

- Agrupar eventos durante 30 segundos.
- No retrasar un grupo pendiente más de 2 minutos.
- Procesar una agencia/período a la vez.
- Si llega un cambio mientras el trabajo está procesándose, marcarlo como pendiente de una nueva revisión.

Los valores deben ser configurables y medirse en producción.

### 8.3 Estados de trabajo

```text
queued
processing
completed
error
retry
```

Cada trabajo debe conservar:

- `agencyId`
- `year`
- `month`
- `source: "drive_watch"`
- `status`
- `attempts`
- `createdAt`
- `startedAt`
- `completedAt`
- `lastError`
- `dirty` o indicador equivalente para señalar que llegaron nuevos cambios durante el procesamiento.

### 8.4 Idempotencia

Si ya existe un trabajo `queued` para la misma agencia y período, actualizarlo en vez de crear otro.

Si existe uno `processing`, marcarlo como pendiente de revisión posterior.

No considerar que una notificación equivale a un archivo único: una sola notificación puede representar varios cambios y varias notificaciones pueden representar el mismo conjunto de cambios.

---

## 9. Colecciones MongoDB

Los nombres son propuestas y deben adaptarse a las convenciones actuales del repositorio.

### 9.1 `DriveWatchState`

Un documento por cuenta de Google conectada.

```javascript
{
  accountId: String,
  channelId: String,
  resourceId: String,
  channelTokenHash: String,
  expiration: Date,
  pageToken: String,
  pendingChanges: Boolean,
  lastNotificationAt: Date,
  lastProcessedAt: Date,
  status: "active",
  createdAt: Date,
  updatedAt: Date
}
```

No guardar secretos en texto plano. El token de validación debe generarse aleatoriamente y almacenarse de forma protegida. Si solo se requiere compararlo, guardar un hash.

### 9.2 `DriveWatchedFolders`

Un documento por carpeta configurada.

```javascript
{
  folderId: String,
  agencyId: ObjectId,
  documentType: String,
  enabled: Boolean,
  parentFolderId: String,
  createdAt: Date,
  updatedAt: Date
}
```

Crear índices para `folderId`, `agencyId` y `enabled`.

### 9.3 `DriveFileSyncRegistry`

Un documento por archivo de Drive, conservando su último estado conocido.

```javascript
{
  fileId: String,
  agencyId: ObjectId,
  folderId: String,
  fileName: String,
  mimeType: String,
  size: Number,
  parents: [String],
  documentType: String,
  periodYear: Number,
  periodMonth: Number,
  driveModifiedTime: Date,
  firstDetectedAt: Date,
  lastDetectedAt: Date,
  lastReceivedAt: Date,
  lastProcessedAt: Date,
  status: String,
  lastAction: String,
  trashed: Boolean,
  updatedAt: Date
}
```

Índice único recomendado: `fileId` para la cuenta correspondiente. Si EFCORE administra varias cuentas, usar un índice compuesto `accountId + fileId`.

### 9.4 `DriveFileSyncEvents`

Historial de eventos por archivo.

```javascript
{
  accountId: String,
  fileId: String,
  agencyId: ObjectId,
  eventType: String,
  previousParents: [String],
  currentParents: [String],
  driveModifiedTime: Date,
  detectedAt: Date,
  processedAt: Date,
  result: String,
  error: String
}
```

Eventos sugeridos:

- `detected`
- `created`
- `updated`
- `moved_in`
- `moved_out`
- `trashed`
- `removed`
- `received`
- `processed`
- `processing_error`

Esta colección permite responder qué archivo llegó, cuándo se detectó y qué hizo EFCORE. Para controlar el crecimiento, definir una política de retención acorde a auditoría y almacenamiento.

### 9.5 `AutomaticRefreshJob`

```javascript
{
  agencyId: ObjectId,
  year: Number,
  month: Number,
  source: "drive_watch",
  status: "queued",
  attempts: Number,
  dirty: Boolean,
  detectedFileIds: [String],
  createdAt: Date,
  scheduledAt: Date,
  startedAt: Date,
  completedAt: Date,
  lastError: String
}
```

Crear un índice que impida duplicados activos por agencia, año y mes. MongoDB no permite expresar directamente todos los estados de negocio en un índice único parcial sin diseñarlo cuidadosamente; implementar la transición de estados con operaciones atómicas y, si corresponde, un índice parcial para `queued` y `processing`.

No guardar listas ilimitadas de IDs dentro del trabajo. Si pueden crecer, mantener la relación en otra colección o limitarla a los archivos del lote.

---

## 10. Worker automático y uso de RAM

El worker automático debe estar separado del worker manual si el actual tiene acoplamiento con notificaciones o sesiones del frontend.

### Configuración inicial

| Parámetro | Valor inicial |
|---|---:|
| Concurrencia de trabajos | 1 |
| Páginas de cambios simultáneas | 1 |
| Tamaño de página | 100 cambios |
| Archivos descargados simultáneamente | 1 |
| Buffer de archivo | Evitar buffers completos |
| Agrupación | 30 segundos |
| Espera máxima | 2 minutos |
| Reintentos | 3 para errores recuperables |

Los valores son punto de partida, no límites impuestos por Google. Ajustarlos después de medir RAM, latencia, cuotas y volumen real.

### Reglas de memoria

- No descargar archivos durante la detección de cambios.
- No usar `arrayBuffer()`, `Buffer.concat()` ni cargar archivos completos en memoria para transferencias.
- Cuando una operación requiera descargar contenido, usar `responseType: "stream"` y `stream.pipeline()` hacia almacenamiento persistente.
- No conservar respuestas completas de Drive en arreglos globales.
- Procesar páginas y agencias secuencialmente.
- Liberar referencias y streams al finalizar cada operación.
- Limitar el tamaño de lotes y la cantidad de promesas simultáneas.

**Importante:** `changes.watch` y `changes.list` trabajan con metadatos. No es necesario descargar el contenido de los archivos para detectar que fueron agregados o modificados.

---

## 11. Autenticación y credenciales de Google

El proceso automático no debe depender del `googleAccessToken` que llega desde el frontend en `createAgencyRefreshJob`.

Se requiere una autorización persistente de servidor:

- OAuth con acceso offline.
- `refresh_token` almacenado cifrado.
- Renovación del `access_token` mediante el cliente OAuth de Google.
- Permisos mínimos necesarios para consultar cambios, metadatos y descargar los archivos requeridos.
- Manejo de revocación, expiración o pérdida del consentimiento.

No solicitar un nuevo consentimiento en cada ejecución. Si el usuario revoca el acceso o Google devuelve un error de autorización permanente, detener la sincronización automática, registrar el estado y solicitar reautorización administrativa.

Nunca almacenar tokens en logs ni devolverlos al frontend.

---

## 12. Webhook y seguridad

Crear una ruta pública HTTPS, por ejemplo:

```text
POST /api/google-drive/watch/notifications
```

Requisitos:

1. No depender de autenticación de sesión del frontend.
2. Validar `X-Goog-Channel-ID`, `X-Goog-Resource-ID` y `X-Goog-Channel-Token`.
3. Comparar el token de forma segura.
4. Rechazar canales desconocidos o vencidos según la política definida.
5. Registrar la señal de cambios pendientes de forma durable.
6. Responder rápidamente con un código HTTP exitoso cuando la notificación sea válida.
7. No ejecutar procesamiento pesado dentro de la petición.
8. Evitar registrar encabezados sensibles o tokens completos.

Las notificaciones de inicialización del canal no representan necesariamente un cambio de archivo. Deben reconocerse y manejarse sin generar trabajos documentales falsos.

---

## 13. Renovación automática del Watch

Crear un servicio:

```text
DriveWatchMaintenance
```

Puede activarse mediante el Cloudflare Worker/Cron ya utilizado por EFCORE, con una frecuencia de revisión diaria.

Flujo:

1. Leer `DriveWatchState`.
2. Verificar si el canal está próximo a expirar.
3. Si faltan 24 horas o menos, preparar un canal nuevo.
4. Guardar el canal nuevo y su expiración.
5. Aceptar notificaciones del canal anterior y del nuevo durante la transición.
6. Evitar procesar dos veces los cambios usando `pageToken` e idempotencia.
7. Retirar el canal anterior cuando corresponda.
8. Si la renovación falla, registrar el error y reintentar antes de la expiración.

El Cron no debe asumir que el backend estuvo activo todo el tiempo. También debe disparar una revisión de cambios pendientes al recuperar servicio.

---

## 14. Recuperación y sincronización de respaldo

Las notificaciones Push son una señal para consultar cambios; no deben tratarse como un registro infalible.

Implementar:

- Procesamiento de cambios pendientes al iniciar el backend.
- Revisión periódica de `changes.list` aunque no haya llegado una notificación.
- Recuperación de trabajos `processing` abandonados por un reinicio.
- Reintentos con espera incremental para errores temporales y límites de API.
- Detección de tokens de página inválidos y resincronización controlada.
- Reconciliación periódica de las carpetas vigiladas para detectar inconsistencias.
- Registro de errores permanentes y mecanismo administrativo para reactivar la integración.

No avanzar el `pageToken` antes de que los cambios de la página estén registrados de manera durable.

---

## 15. API interna propuesta

Las rutas son propuestas; no todas necesitan exponerse al frontend.

| Método | Ruta | Responsabilidad |
|---|---|---|
| `POST` | `/api/google-drive/watch/notifications` | Webhook de Google |
| `POST` | `/api/google-drive/watch/initialize` | Inicializar Watch, restringido a administración |
| `POST` | `/api/google-drive/watch/renew` | Ejecutar mantenimiento/renovación, protegido para uso interno |
| `GET` | `/api/google-drive/watch/status` | Consultar estado del canal |
| `POST` | `/api/google-drive/watch/sync` | Solicitar procesamiento de cambios pendientes |
| `GET` | `/api/google-drive/automatic-refresh/status` | Consultar estado de la cola automática |

El webhook es público porque Google necesita alcanzarlo, pero debe validar el token del canal. Las rutas administrativas y de mantenimiento deben estar protegidas y no quedar disponibles para invocaciones anónimas.

No crear una ruta que permita al usuario enviar arbitrariamente `pageToken`, `channelId` o credenciales.

---

## 16. Diferencias de comportamiento entre procesos

| Comportamiento | Manual | Automático |
|---|---|---|
| Inicio | Botón del frontend | Google Drive Watch |
| Selección de agencias | Usuario | Detección de carpeta |
| Selección de período | Usuario | Mes anterior y actual |
| Persistencia de trabajo | `AgencyRefreshJob` | `AutomaticRefreshJob` |
| Worker | Existente | Automático |
| Notificaciones de usuario | Mantener comportamiento actual | No generar |
| Registro de archivos | Según implementación actual | `DriveFileSyncRegistry` y eventos |
| Recuperación | Según worker actual | Persistente y automática |
| Dependencia del frontend | Sí, para iniciar | No |

---

## 17. Monitoreo y métricas

Registrar métricas operativas sin almacenar información sensible:

- Estado del canal Watch.
- Fecha de expiración.
- Última notificación recibida.
- Último `pageToken` procesado o marca temporal equivalente.
- Cantidad de cambios consultados.
- Cantidad de archivos relevantes.
- Trabajos creados, agrupados y omitidos por duplicidad.
- Trabajos completados y fallidos.
- Tiempo promedio de procesamiento.
- Consumo de RAM del worker.
- Errores y respuestas de cuota de Google.

El proceso automático no debe generar notificaciones de usuario, pero sí debe generar logs técnicos y registros de auditoría.

---

## 18. Manejo de escenarios especiales

| Escenario | Comportamiento esperado |
|---|---|
| Se agrega un archivo | Registrar y programar actualización |
| Se modifica un archivo | Registrar cambio y actualizar agencia/período |
| Se mueve un archivo a carpeta vigilada | Detectar entrada y programar actualización |
| Se mueve fuera de carpeta vigilada | Usar estado anterior para actualizar la agencia afectada |
| Se elimina o manda a papelera | Registrar evento y actualizar el estado correspondiente |
| Llegan varios archivos juntos | Agrupar por agencia/período |
| Llega un cambio durante un trabajo | Marcar `dirty` y ejecutar revisión posterior |
| Notificación duplicada | No duplicar trabajo |
| Notificación perdida | Recuperar mediante `changes.list` |
| Render se reinicia | Retomar desde MongoDB |
| Watch está por expirar | Crear un canal nuevo |
| OAuth es revocado | Pausar sincronización y solicitar reautorización |
| Cambio fuera de la ventana de períodos | Registrar sin actualizar automáticamente |
| Archivo no pertenece a carpeta vigilada | Ignorar para sincronización documental |

---

## 19. Plan de implementación

### Fase 1 — Preparación

- Revisar `AgencyRefreshJob` y su worker.
- Identificar la función exacta que consulta Drive y determina los estados.
- Separar lógica de negocio de notificaciones, si es necesario.
- Confirmar cómo EFCORE relaciona carpetas de Drive con agencias y tipos documentales.
- Confirmar el mecanismo actual de OAuth y persistencia de `refresh_token`.

### Fase 2 — Watch

- Crear `DriveWatchState`.
- Implementar obtención y persistencia del `startPageToken`.
- Implementar `changes.watch`.
- Crear el webhook y validación de encabezados.
- Implementar renovación automática.

### Fase 3 — Detección incremental

- Implementar `changes.list`.
- Procesar páginas de forma secuencial.
- Crear `DriveWatchedFolders`.
- Resolver cambios de carpetas, movimientos y eliminaciones.
- Crear `DriveFileSyncRegistry` y `DriveFileSyncEvents`.

### Fase 4 — Cola automática

- Crear `AutomaticRefreshJob`.
- Implementar agrupación por agencia/año/mes.
- Implementar deduplicación y control de trabajos concurrentes.
- Aplicar la ventana del mes anterior y mes actual.

### Fase 5 — Worker

- Crear `AutomaticRefreshWorker`.
- Reutilizar la lógica de actualización de estados.
- Desactivar notificaciones de usuario en el flujo automático.
- Implementar reintentos, recuperación y registro de resultados.

### Fase 6 — Validación y despliegue

- Probar con una carpeta y una agencia.
- Probar altas, modificaciones, movimientos y eliminaciones.
- Probar duplicación y pérdida de notificaciones.
- Simular reinicio del backend durante el procesamiento.
- Verificar renovación del Watch.
- Medir RAM y ancho de banda.
- Ampliar gradualmente a las demás agencias.

---

## 20. Criterios de aceptación

La actualización se considera terminada cuando:

- [ ] El botón manual sigue funcionando como antes.
- [ ] El Watch se registra y renueva sin intervención manual.
- [ ] El webhook valida las notificaciones y responde rápidamente.
- [ ] Los cambios se consultan mediante `changes.list`.
- [ ] El `pageToken` se conserva y avanza de forma segura.
- [ ] Se identifican correctamente las carpetas y agencias.
- [ ] Solo se programan actualizaciones para el mes anterior y el actual.
- [ ] Los eventos cercanos se agrupan.
- [ ] No se generan trabajos duplicados para la misma agencia y período.
- [ ] El proceso automático no genera notificaciones de usuario.
- [ ] Se registra qué archivo fue detectado, recibido y procesado.
- [ ] Se manejan movimientos y eliminaciones usando el estado previo.
- [ ] El sistema recupera trabajos después de reinicios.
- [ ] La detección de cambios no descarga archivos.
- [ ] La concurrencia y el uso de memoria están controlados.
- [ ] Existe una sincronización de respaldo para cambios no notificados.

---

## 21. Decisiones técnicas que deben confirmarse antes de programar

1. **Cuenta de Google:** confirmar si todas las carpetas vigiladas pertenecen a una sola cuenta OAuth o si EFCORE utiliza varias cuentas. La suscripción y el token de cambios corresponden a una cuenta autorizada.
2. **Relación carpeta/agencia:** identificar dónde se guardan actualmente los IDs de carpetas de Drive y cómo se determina el tipo documental.
3. **Período documental:** confirmar la regla actual que extrae año y mes del nombre, metadatos o estructura de carpetas.
4. **Destino de archivos recibidos:** confirmar si el proceso actual descarga y almacena documentos en Render, en otro almacenamiento persistente o si solamente actualiza metadatos y estados.
5. **Lógica de actualización:** revisar el worker actual para reutilizar su lógica sin acoplar el proceso automático a las notificaciones del frontend.

---

## 22. Documentación oficial

- [Google Drive API — Push notifications](https://developers.google.com/workspace/drive/api/guides/push)
- [Google Drive API — Manage changes](https://developers.google.com/workspace/drive/api/guides/manage-changes)
- [Google Drive API — changes.watch](https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/watch)
- [Google Drive API — changes.list](https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/list)
- [Google Drive API — getStartPageToken](https://developers.google.com/workspace/drive/api/reference/rest/v3/changes/getStartPageToken)
- [Google OAuth 2.0 — Web server applications](https://developers.google.com/identity/protocols/oauth2/web-server)

---

## Resumen de la arquitectura final

EFCORE conservará su actualización manual actual y añadirá un proceso automático independiente basado en `changes.watch`.

Google Drive notificará que existen cambios; EFCORE consultará el registro incremental, identificará los archivos y agencias afectadas, agrupará actualizaciones por agencia y período y ejecutará un worker de baja concurrencia. MongoDB conservará el estado de los canales, los archivos detectados y los trabajos ejecutados.

El sistema se enfocará en el mes anterior y el mes actual, no generará notificaciones de usuario por las ejecuciones automáticas y podrá recuperarse de reinicios mediante tokens y trabajos persistidos.

La prioridad de implementación es **no descargar archivos para detectar cambios, no duplicar la lógica de negocio y no mantener trabajo importante únicamente en memoria**.
