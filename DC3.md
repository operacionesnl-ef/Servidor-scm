# Especificación técnica y funcional — Módulo Generador DC3

**Sistema:** EFCORE  
**Módulo:** Generador DC3  
**Versión del documento:** 1.0  
**Estado:** Especificación funcional y técnica inicial  
**Tecnologías:** React, Node.js, Express, MongoDB, Google Drive y `pdf-lib`

---

## 1. Objetivo

Desarrollar un módulo integrado a EFCORE para automatizar la generación, almacenamiento, consulta y administración de constancias DC3 en formato PDF.

El módulo utilizará una plantilla PDF personalizada y un motor de generación que ya fue desarrollado y probado. El trabajo principal consiste en integrar ese motor con el backend, una cola persistente de trabajos, Google Drive y una nueva pantalla administrativa.

El sistema deberá generar constancias automáticamente al registrarse un usuario, además de permitir generaciones manuales e importaciones masivas desde Excel.

La generación debe ejecutarse en segundo plano y con prioridad baja, procurando no afectar las operaciones normales de EFCORE.

## 2. Decisiones confirmadas

| Elemento | Decisión |
|---|---|
| Ubicación del Worker | Dentro del backend actual |
| Disparador automático | Al registrarse un usuario |
| Persistencia de la cola | MongoDB |
| Prioridad de procesamiento | Baja |
| Concurrencia inicial | Un documento a la vez |
| Motor PDF | Reutilizar el generador existente con `pdf-lib` |
| Plantilla | PDF personalizado existente |
| Almacenamiento | Google Drive |
| Base de datos | MongoDB |
| Edición de datos relevantes | Generar automáticamente una nueva versión |
| Importación Excel | Crear usuarios e inscripciones |
| Descarga de carpetas completas | Utilizar Google Drive |
| Interfaz | Nueva pantalla debajo de Formulario |

Estas decisiones son la base del desarrollo. Cualquier cambio posterior deberá actualizar esta especificación.

---

## 3. Alcance funcional

El módulo incluirá:

1. Generación automática de DC3 al registrarse un usuario.
2. Cola persistente de trabajos.
3. Worker de baja prioridad dentro del backend.
4. Generación de PDF a partir de una plantilla.
5. Almacenamiento organizado en Google Drive.
6. Registro de estados, errores e historial.
7. Control de versiones de las constancias.
8. Generación individual.
9. Generación múltiple.
10. Edición de datos de usuarios e inscripciones.
11. Importación de usuarios e inscripciones mediante Excel.
12. Panel administrativo y monitoreo del Worker.
13. Consulta y descarga de documentos mediante Google Drive.

Fuera del alcance inicial:

- Desarrollar nuevamente el motor de generación PDF desde cero.
- Crear un servicio de backend adicional exclusivamente para el Worker.
- Descargar carpetas completas mediante ZIP generado por el backend.
- Reemplazar o eliminar silenciosamente versiones anteriores de constancias.

---

## 4. Arquitectura general

El módulo se integrará en la arquitectura actual de EFCORE:

- Frontend: React.
- Backend: Node.js y Express.
- Base de datos: MongoDB.
- Almacenamiento de documentos: Google Drive.
- Generación PDF: `pdf-lib`.

### 4.1 Diagrama general

```text
FRONTEND (React)
       |
       v
BACKEND (Node + Express)
       |
       +-------------------------+
       |                         |
       v                         v
  FORMULARIOS               MÓDULO DC3
       |                         |
       v                         v
  MongoDB                 Queue Service
                                 |
                                 v
                          MongoDB Queue
                                 |
                                 v
                          DC3 WORKER
                                 |
                    +------------+------------+
                    |                         |
                    v                         v
               PDF Generator             Drive Service
                    |                         |
                    v                         v
               PDF generado              Google Drive
                    |                         |
                    +------------+------------+
                                 |
                                 v
                          MongoDB Update
                                 |
                                 v
                          FRONTEND DC3
```

### 4.2 Integración del Worker

El Worker se ejecutará dentro del backend actual. No se requiere contratar otro servidor ni desplegar otro servicio.

Será un proceso lógico independiente de las rutas HTTP y se inicializará durante el arranque del backend.

Responsabilidades:

- Consultar trabajos pendientes.
- Reclamar un trabajo de forma segura.
- Obtener los datos de la inscripción.
- Generar el PDF.
- Subir el documento a Google Drive.
- Actualizar el estado y los datos del archivo.
- Registrar errores y administrar reintentos.
- Liberar el bloqueo del trabajo.

La generación y las operaciones de red deben ser asíncronas. La generación PDF no debe bloquear el hilo principal de Express. Se deberá evaluar `worker_threads` si las pruebas muestran que el procesamiento de PDF consume suficiente CPU como para afectar las solicitudes normales.

### 4.3 Control de recursos y prioridad baja

El objetivo es que el Worker procese documentos cuando exista capacidad disponible en el servidor.

Reglas iniciales:

1. Procesar máximo un documento simultáneamente.
2. No iniciar un nuevo trabajo cuando se detecte carga elevada.
3. Introducir pausas configurables entre trabajos.
4. Suspender temporalmente el inicio de nuevos trabajos si el backend necesita atender operaciones prioritarias.
5. Reanudar automáticamente cuando las condiciones lo permitan.
6. Mantener los trabajos pendientes aunque el Worker se detenga.
7. Terminar o registrar correctamente el trabajo actual antes de liberarlo.

El Worker no debe asumir que el servidor está completamente desocupado solo porque no hay solicitudes HTTP en ese instante. Se utilizarán métricas observables, como uso de CPU, memoria y carga del proceso, junto con límites configurables.

La pausa del Worker debe afectar principalmente el inicio de nuevos trabajos. No se debe interrumpir arbitrariamente una generación que ya está en ejecución.

### 4.4 Múltiples instancias del backend

Aunque el Worker esté integrado al backend, Render u otro entorno podría ejecutar más de una instancia.

MongoDB deberá controlar la reclamación de trabajos mediante operaciones atómicas y bloqueos con expiración. Dos instancias nunca deben procesar el mismo trabajo simultáneamente.

El estado operativo local del Worker puede mantenerse en memoria. La lease global compartida se persistirá únicamente mientras haya un trabajo en proceso y se renovará durante ese trabajo; los ciclos sin tareas no deben actualizar continuamente `dc3_worker_state`.

---

## 5. Flujo principal: registro automático

Cuando una persona se registre mediante el formulario:

1. El frontend envía los datos al backend.
2. El backend valida la información.
3. Se guarda el usuario en MongoDB.
4. Se guarda la inscripción correspondiente.
5. Se crea un trabajo en `generador_dc3`.
6. El trabajo queda con estado `pending`.
7. El Worker detecta el trabajo cuando tiene capacidad.
8. Obtiene los datos guardados para esa inscripción.
9. Genera el PDF utilizando la plantilla.
10. Crea o reutiliza la carpeta correspondiente en Google Drive.
11. Sube el archivo PDF.
12. Actualiza el trabajo con el resultado.
13. Actualiza la versión vigente de la constancia.
14. El documento aparece en la pantalla administrativa DC3.

**Regla crítica:** el registro del usuario no debe depender de que el PDF se genere correctamente. Si el generador falla o Google Drive no está disponible, el usuario debe poder registrarse normalmente. El trabajo debe permanecer guardado para su posterior procesamiento.

La creación del usuario, la inscripción y el trabajo DC3 deberán manejarse de manera consistente. Se debe evitar crear un trabajo si la inscripción no quedó guardada correctamente.

---

## 6. Generación individual y múltiple

### 6.1 Generación individual

El administrador podrá seleccionar una inscripción y solicitar la generación de su DC3.

El sistema deberá:

- Recuperar los datos de esa inscripción.
- Validar los campos requeridos.
- Crear un trabajo nuevo.
- Asignar la versión correspondiente.
- Procesar el PDF.
- Subirlo a Google Drive.
- Actualizar el estado y la referencia del archivo.

### 6.2 Generación múltiple

El administrador podrá seleccionar varios participantes y solicitar la generación de sus constancias.

Cada inscripción tendrá un trabajo independiente en la cola.

Esto permite:

- Que un error no detenga los demás documentos.
- Consultar el progreso individual.
- Reintentar solamente los documentos fallidos.
- Mostrar el avance total de la operación.

La generación múltiple no debe convertirse en un único trabajo indivisible. Cada DC3 debe conservar su propio estado, resultado e historial.

---

## 7. Edición de datos y control de versiones

**Decisión confirmada:** cuando se modifiquen datos relevantes de un usuario o inscripción que ya tenga un DC3 generado, el sistema deberá generar automáticamente una nueva versión.

### 7.1 Reglas

1. Detectar cambios en los campos que intervienen en el DC3.
2. Si cambia algún dato relevante, crear un nuevo trabajo.
3. No modificar ni sobrescribir el PDF anterior.
4. Generar una nueva versión.
5. Guardar la referencia de la nueva versión en MongoDB.
6. Conservar el historial de versiones anteriores.
7. No generar documentos si únicamente cambiaron datos que no intervienen en la constancia.
8. Si ya existe una generación pendiente para los mismos datos, evitar crear trabajos redundantes.

La nueva versión se convertirá en la versión vigente únicamente cuando se haya generado y almacenado correctamente. Una versión pendiente o fallida no debe reemplazar a la última versión válida.

### 7.2 Ejemplo conceptual

```text
Usuario: Roberto Carlos Molina

Inscripción: Primeros Auxilios

DC3:
  Versión 1: completed
  Versión 2: completed
  Versión 3: pending
```

### 7.3 Historial de versiones

Cada versión deberá conservar, como mínimo:

- Número de versión.
- Identificador del trabajo que la generó.
- Datos utilizados (`datosSnapshot`).
- Estado.
- Fecha de solicitud.
- Fecha de generación.
- ID y URL del archivo en Drive, cuando exista.
- Usuario o proceso que solicitó la generación.
- Motivo de la regeneración, cuando corresponda.

---

## 8. Importación mediante Excel

**Decisión confirmada:** la importación Excel podrá crear usuarios e inscripciones nuevas.

### 8.1 Flujo de importación

1. El administrador sube un archivo Excel.
2. El backend lee el contenido.
3. Se identifican las columnas.
4. Se validan los datos.
5. Se detectan usuarios existentes.
6. Se detectan inscripciones existentes.
7. Se presenta una vista previa.
8. El administrador confirma la importación.
9. Se crean los usuarios faltantes.
10. Se crean las inscripciones faltantes.
11. Se generan trabajos DC3 para las inscripciones que correspondan.
12. El Worker procesa los documentos.

### 8.2 Reglas de duplicados

- Si el usuario no existe, se crea.
- Si ya existe, se reutiliza; no se crea otro usuario.
- Si ya existe una inscripción equivalente, no se duplica.
- Si existe el usuario, pero no la inscripción del curso, se crea la inscripción.
- Si ya existe un DC3 vigente para esa inscripción y los datos no cambiaron, se omite la generación automática.
- Si los datos relevantes son diferentes y se confirma que corresponden a una actualización, se aplica la política de versiones.

La identificación de usuarios debe basarse en identificadores confiables, preferentemente CURP y, como alternativa controlada, RFC. No se debe utilizar únicamente el nombre.

La equivalencia de una inscripción deberá definirse con los identificadores reales del sistema: usuario, curso, edición o grupo del curso y demás datos que distingan una inscripción de otra.

### 8.3 Vista previa

Antes de confirmar la importación se mostrarán:

| Resultado | Descripción |
|---|---|
| Nuevos usuarios | Se crearán |
| Usuarios existentes | Se reutilizarán |
| Nuevas inscripciones | Se crearán |
| Inscripciones duplicadas | Se omitirán |
| Registros inválidos | Requieren corrección |
| DC3 que se solicitarán | Se agregarán a la cola |

Se permitirá descargar un reporte de errores y filas rechazadas.

### 8.4 Plantilla Excel

Se deberá proporcionar un archivo de ejemplo con las columnas requeridas por el generador y los datos necesarios para crear el usuario y la inscripción.

El importador deberá validar encabezados, tipos de datos, fechas y campos obligatorios. No deberá asumir que todas las columnas del archivo externo tienen exactamente el mismo nombre que las variables internas del PDF.

Se recomienda implementar un mapeo de columnas que convierta los encabezados externos al formato interno del módulo.

### 8.5 Generación desde el Excel de participantes

El archivo `.xlsx` de participantes (hasta 10 MB y 5,000 filas) puede cargarse en el panel DC3 para iniciar la generación masiva. El Worker crea trabajos independientes desde los datos de cada fila; no exige una inscripción previa ni crea usuarios o inscripciones en el portal.

La exportación incluye los datos necesarios para la constancia: participante, CURP, puesto/ocupación, marca, agencia, razón social, RFC, curso, área temática, capacitador, fechas y duración. El encabezado `Curso` es el formato actual; se aceptan `Nombre del curso` y `Nombre DC3 completo` para compatibilidad. El título conserva su capitalización para aprovechar el espacio de la plantilla; el capacitador y la duración usan las constantes DC3 configuradas.

El backend valida los campos DC3 de cada fila y crea un trabajo independiente en la cola persistente, sin consultar ni crear una inscripción del portal. Las filas incompletas o inválidas, incluido un curso vacío, se devuelven con su número y motivo.

Los trabajos Excel reciben prioridad alta y se procesan uno tras otro mientras los recursos del servidor lo permitan. El panel muestra el participante, la fila del lote y la etapa actual. Se puede priorizar la cola Excel o cancelar el lote: los trabajos pendientes se cancelan de inmediato y un trabajo en proceso atiende la solicitud antes de subir el PDF; una subida ya iniciada no se interrumpe.

| Método | Endpoint | Descripción |
|---|---|---|
| POST | `/api/dc3/generate-excel` | Encolar DC3 de participantes desde un Excel exportado |

---

## 9. Motor de generación PDF

Se reutilizará el generador existente, probado con `pdf-lib`.

### 9.1 Tecnología y funcionamiento

- Node.js.
- `pdf-lib`.
- Plantilla PDF personalizada.
- `StandardFonts`.
- Coordenadas individuales para campos y casillas.
- Generación del PDF en memoria o mediante archivos temporales controlados.

El motor recibirá un objeto de datos normalizado y los bytes de la plantilla, y devolverá los bytes del PDF generado.

El motor PDF debe ser independiente de Express y Google Drive. Otros servicios serán responsables de guardar el documento y actualizar la base de datos.

### 9.2 Campos actualmente contemplados

| Campo | Tipo |
|---|---|
| `NOMBRE` | Texto |
| `OCUPACION` | Texto |
| `PUESTO` | Texto |
| `RAZON_SOCIAL` | Texto |
| `NOMBRE_CURSO` | Texto |
| `DURACION_HORAS` | Texto |
| `AREA_TEMATICA` | Texto |
| `AGENTE_CAPACITADOR` | Texto |
| `CURP` | Casillas individuales |
| `RFC` | Casillas individuales |
| `FECHA_INICIO` | Casillas individuales |
| `FECHA_FIN` | Casillas individuales |

`OCUPACION` y `PUESTO` usan el mismo dato del puesto capturado para la persona participante. `DURACION_HORAS` y `AGENTE_CAPACITADOR` se generan con los valores constantes `8 horas` y `Héctor Arturo Moreno Chapa STPS: MOCH581215NP4`, respectivamente.

La configuración de coordenadas, tamaños, fuentes y posiciones de casillas debe permanecer centralizada en el motor PDF.

No se debe duplicar el código de generación para cada herramienta. Todas las operaciones deberán utilizar el mismo servicio.

### 9.3 Validaciones

- CURP: exactamente 18 caracteres.
- RFC: 12 o 13 caracteres, según corresponda.
- Fechas: formato `AAAA-MM-DD`.
- Campos obligatorios.
- Longitud máxima de textos según el espacio disponible; el nombre del curso usa 11 pt en un renglón y 9 pt al dividirse en dos, centrados verticalmente.
- Existencia y legibilidad de la plantilla.
- Compatibilidad de los datos con las posiciones de la plantilla.

Si un campo no cumple las condiciones, el trabajo deberá registrar el error y no generar un documento incompleto o incorrecto.

### 9.4 Plantilla y configuración

La plantilla deberá estar versionada o identificada de forma que pueda conocerse qué versión se utilizó para cada constancia. Un cambio posterior en la plantilla no deberá alterar los documentos históricos.

### 9.5 Prueba local rápida

Desde la raíz del repositorio, ejecutar:

```powershell
node .\src\formatosGeneradores\dc3\services\generadorPruebaDc3.js
```

El script genera una constancia con datos ficticios en `src\formatosGeneradores\dc3\services\constancias\DC3_PRUEBA.pdf`, sin conectarse a MongoDB ni a Google Drive. Se puede pasar una ruta de salida opcional como primer argumento.

---

## 10. Google Drive y estructura de carpetas

### 10.1 Ruta definida

La estructura de almacenamiento será:

```text
DC3/
└── AÑO/
    └── MES/
        └── CURSO/
            └── ESTADO/
                └── MARCA/
                    └── CIUDAD/
                        └── DC3/
                            ├── DC3_ROBERTO_CARLOS_MOLINA.pdf
                            └── DC3_JUAN_PEREZ_GARCIA.pdf
```

Ruta lógica:

```text
DC3/Año/Mes/Curso/Estado/Marca/Ciudad/DC3/
```

Los nombres de las carpetas deberán normalizarse para evitar problemas con caracteres especiales y variaciones de escritura. Se conservarán los nombres originales de los datos en MongoDB.

### 10.2 Nombre de archivo

Formato:

```text
DC3_NOMBRE_COMPLETO.pdf
```

Ejemplo:

```text
DC3_ROBERTO_CARLOS_MOLINA.pdf
```

La normalización del nombre deberá:

- Convertir a mayúsculas.
- Eliminar acentos.
- Reemplazar espacios por guiones bajos.
- Eliminar caracteres no permitidos.
- Evitar nombres vacíos.

Si dos participantes pueden producir el mismo nombre de archivo dentro de una misma carpeta, se deberá aplicar una regla de desambiguación estable, por ejemplo incorporar un identificador de inscripción. El nombre solicitado se mantendrá cuando no exista conflicto.

### 10.3 Reglas de almacenamiento

- Reutilizar carpetas existentes.
- Crear solamente las carpetas faltantes.
- Evitar archivos duplicados.
- Registrar el ID de Drive.
- Registrar el enlace del archivo.
- Registrar el ID de la carpeta.
- Mantener los documentos anteriores al generar nuevas versiones.
- No depender únicamente del nombre del archivo para identificarlo.

Las búsquedas y creaciones de carpetas deberán centralizarse en `driveService`. Se recomienda almacenar y reutilizar los IDs de carpetas para evitar consultas repetitivas a Drive.

### 10.4 Subida idempotente y recuperación

Antes de repetir una subida después de un error o reinicio, el sistema deberá comprobar si el archivo ya fue creado.

Se deberá contemplar el caso en que Drive haya recibido el archivo, pero el backend no haya alcanzado a guardar el ID en MongoDB. La recuperación debe poder localizar el archivo mediante una referencia de operación o metadatos asociados, evitando generar duplicados.

### 10.5 Acceso y descarga

La interfaz permitirá:

- Abrir la carpeta correspondiente en Google Drive.
- Acceder a la carpeta de un curso.
- Acceder a las constancias de un usuario.
- Abrir un PDF individual.
- Descargar una carpeta completa desde Google Drive.

No se generarán ZIP en el backend ni se descargarán todos los archivos a través del servidor.

La descarga dependerá de los permisos y capacidades de Google Drive. El sistema deberá utilizar enlaces y permisos adecuados para los administradores autorizados.

---

## 11. Estados del proceso y recuperación de errores

### 11.1 Estados oficiales

| Estado | Descripción |
|---|---|
| `pending` | Pendiente de procesamiento |
| `processing` | Generando PDF |
| `uploading` | Subiendo a Google Drive |
| `completed` | Finalizado correctamente |
| `failed` | Error definitivo o agotamiento de reintentos |
| `retry` | Esperando reintento |

### 11.2 Reglas de recuperación

- Si el servidor se reinicia, recupera los trabajos pendientes.
- Si un trabajo queda bloqueado por un reinicio, se recupera al expirar su bloqueo.
- Si falla la generación, se registra el error.
- Si falla la subida, se conserva el PDF generado cuando sea posible y se reintenta la etapa de subida.
- Si Drive ya recibió el archivo, debe verificarse antes de intentar otra subida.
- Los errores recuperables tendrán reintentos automáticos con espera progresiva.
- Los errores de validación requerirán corregir los datos antes de volver a procesar.
- Los trabajos agotados podrán reintentarse manualmente por un administrador.

### 11.3 Bloqueos

Cada trabajo reclamado deberá contar con:

- Identificador del Worker propietario.
- Fecha de adquisición del bloqueo.
- Fecha de expiración.
- Mecanismo de renovación si el trabajo puede superar el tiempo inicial.
- Liberación del bloqueo al terminar o fallar.

La reclamación deberá realizarse de forma atómica en MongoDB.

### 11.4 Idempotencia

Cada trabajo deberá tener una clave de idempotencia que identifique la inscripción, versión y operación solicitada.

La idempotencia debe evitar:

- Dos trabajos equivalentes creados por el mismo evento.
- Dos Workers procesando el mismo trabajo.
- Dos archivos iguales por un reintento de subida.
- Versiones innecesarias por eventos repetidos.

---

## 12. Modelos y colecciones de MongoDB

Se propone separar los trabajos de generación del historial lógico de documentos.

### 12.1 Colección `generador_dc3`

Cada documento representa un trabajo de generación.

Ejemplo conceptual:

```json
{
  "_id": "job_id",
  "userId": "user_id",
  "inscripcionId": "inscripcion_id",

  "version": 1,
  "estado": "pending",

  "datosSnapshot": {
    "NOMBRE": "ROBERTO CARLOS MOLINA",
    "CURP": "XXXXXXXXXXXXXXX",
    "RFC": "XXXXXXXXXXXXX",
    "PUESTO": "OPERADOR",
    "RAZON_SOCIAL": "EMPRESA SA DE CV",
    "NOMBRE_CURSO": "PRIMEROS AUXILIOS",
    "DURACION_HORAS": "8 horas",
    "AREA_TEMATICA": "SEGURIDAD",
    "AGENTE_CAPACITADOR": "Héctor Arturo Moreno Chapa STPS: MOCH581215NP4"
  },

  "archivo": {
    "nombre": null,
    "driveFileId": null,
    "driveUrl": null,
    "carpetaId": null
  },

  "intentos": 0,
  "error": null,

  "lock": {
    "owner": null,
    "expiresAt": null
  },

  "fechas": {
    "creacion": null,
    "inicioProceso": null,
    "finalizacion": null
  }
}
```

El ejemplo es ilustrativo. Los tipos reales, referencias, índices y validaciones deberán adaptarse a los modelos actuales de EFCORE.

### 12.2 Colección `dc3_documentos`

Representará la relación entre una inscripción y sus diferentes versiones.

Campos conceptuales:

- `userId`
- `inscripcionId`
- `versionActual`
- `versiones`
- `estadoActual`
- `createdAt`
- `updatedAt`

Cada entrada de `versiones` deberá relacionarse con un trabajo de `generador_dc3` y conservar su información de archivo y generación.

### 12.3 Relación lógica

```text
Usuario
  |
  +-- Inscripción 1
  |      |
  |      +-- DC3 versión 1
  |      +-- DC3 versión 2
  |
  +-- Inscripción 2
         |
         +-- DC3 versión 1
```

Una persona puede participar en varios cursos y tener varios DC3. No se debe limitar el sistema a un documento por usuario.

### 12.4 Índices recomendados

Evaluar e implementar índices para:

- `estado` y fecha de creación, para consultar la cola.
- `inscripcionId` y `version`.
- Clave de idempotencia única.
- `userId`.
- `driveFileId`, cuando corresponda.
- Referencia de documento e inscripción.

Las restricciones únicas deberán definirse según las reglas de negocio y los datos existentes.

---

## 13. Pantalla administrativa DC3

Se agregará una nueva opción en el menú lateral, debajo de **Formulario**.

Nombre de la pantalla: **DC3**.

La pantalla tendrá cinco apartados principales.

### 13.1 Dashboard del generador

Indicadores:

- Total de DC3 generados.
- Pendientes de generación.
- En procesamiento.
- Errores.
- Total de participantes.
- Total de cursos.
- Última generación.
- Estado de Google Drive.

Los indicadores deberán calcularse desde datos reales de MongoDB, no desde valores estáticos.

### 13.2 Estado del servidor y Worker

Mostrar:

| Indicador | Información |
|---|---|
| Worker | Activo / detenido |
| Actividad | Procesando / esperando / pausado |
| Trabajo actual | Usuario y curso |
| Cola | Trabajos pendientes |
| CPU | Uso actual |
| RAM | Memoria utilizada |
| Última ejecución | Fecha y hora |
| Tiempo de actividad | Tiempo activo |
| Google Drive | Conectado / error |

El dashboard deberá actualizarse periódicamente sin necesidad de recargar la página.

El estado de salud del Worker debe distinguirse del estado general del backend. Un backend activo no significa necesariamente que el Worker esté procesando.

Las métricas de recursos deben indicar si corresponden al proceso Node.js, al contenedor o al entorno disponible. No se deben presentar estimaciones como métricas reales.

El estado operativo y las métricas locales del Worker pueden conservarse en memoria. MongoDB se consulta para mostrar la lease global activa cuando otra instancia está procesando.

### 13.3 Listado de constancias

Tabla administrativa con:

- Nombre del participante.
- Curso.
- Empresa.
- Marca.
- Ciudad.
- Fecha de inscripción.
- Versión actual.
- Estado de generación.
- Acciones.

Filtros:

- Participante.
- Curso.
- Año y mes.
- Marca.
- Ciudad.
- Estado del documento.

Acciones:

- Abrir PDF.
- Abrir carpeta en Drive.
- Consultar historial.
- Regenerar DC3.
- Consultar detalle del trabajo.

### 13.4 Seguimiento por cursos

Agrupar los documentos por curso y mostrar:

- Participantes inscritos.
- DC3 generados.
- Pendientes.
- Errores.
- Porcentaje de avance.
- Acceso a carpeta de Drive.

### 13.5 Herramientas administrativas

Acciones disponibles:

1. Editar datos de usuario.
2. Generar DC3 individual.
3. Generar DC3 múltiple.
4. Importar Excel.
5. Reintentar trabajos fallidos.
6. Consultar historial de versiones.
7. Abrir carpeta de Drive.
8. Acceder a documentos individuales.

---

## 14. API del módulo

Propuesta inicial de endpoints:

| Método | Endpoint | Función |
|---|---|---|
| GET | `/api/dc3` | Consultar constancias |
| GET | `/api/dc3/stats` | Obtener estadísticas |
| GET | `/api/dc3/worker-status` | Consultar estado del Worker |
| GET | `/api/dc3/:id` | Consultar detalle |
| GET | `/api/dc3/:id/versions` | Consultar versiones |
| POST | `/api/dc3/generate/:inscripcionId` | Solicitar generación individual |
| POST | `/api/dc3/generate-bulk` | Solicitar generación múltiple |
| POST | `/api/dc3/generate-excel` | Solicitar generación desde el Excel de participantes |
| POST | `/api/dc3/:id/retry` | Reintentar trabajo |
| POST | `/api/dc3/import-excel` | Importar Excel |
| GET | `/api/dc3/:id/drive` | Obtener ubicación en Drive |
| GET | `/api/dc3/courses` | Consultar cursos y avances |

La modificación de datos seguirá utilizando el endpoint correspondiente a usuarios o inscripciones que ya exista en el sistema. Al actualizarse, deberá activar la detección de cambios y la generación de una nueva versión cuando corresponda.

### 14.1 Seguridad

- Validar autenticación en todas las rutas protegidas.
- Validar roles y permisos en el backend.
- No depender únicamente de ocultar botones en React.
- Limitar las operaciones de importación y generación masiva a roles autorizados.
- Validar archivos Excel y su tamaño antes de procesarlos.
- No exponer credenciales ni tokens de Google Drive al frontend.
- Registrar quién solicitó generaciones, modificaciones y reintentos.

---


## 16. Consideraciones especiales de implementación

### 16.1 No bloquear el backend

La generación PDF y las operaciones con Drive deben ser asíncronas. Si se utiliza `worker_threads`, la comunicación debe estar controlada y no duplicar el acceso a la cola.

### 16.2 No perder trabajos

MongoDB será la fuente persistente de la cola. La memoria del servidor solamente se utilizará para el trabajo que se está ejecutando.

### 16.3 No duplicar documentos

Cada trabajo debe tener una clave de idempotencia que identifique la inscripción y la versión solicitada. También se deben comprobar los resultados de Drive antes de repetir una subida.

### 16.4 No perder versiones

Un PDF generado anteriormente nunca será reemplazado silenciosamente por otro. Las versiones deben conservar su referencia y fecha.

### 16.5 No saturar Google Drive

Las búsquedas y creaciones de carpetas deben reutilizar IDs previamente almacenados y evitar consultas repetitivas para cada participante.

### 16.6 Datos personales

Los DC3 contienen información personal. Se deberá:

- Restringir su acceso a usuarios autorizados.
- Evitar registrar CURP, RFC y otros datos sensibles en logs.
- Evitar enlaces públicos innecesarios.
- Mantener credenciales de Drive únicamente en el backend.
- Aplicar permisos adecuados en las carpetas.
- Registrar las acciones administrativas relevantes.

---

## 17. Orden de desarrollo

Se recomienda implementar en el siguiente orden:

| Fase | Desarrollo | Prioridad |
|---|---|---|
| 1 | Revisar arquitectura actual y definir modelos MongoDB | Alta |
| 2 | Implementar cola persistente y bloqueo de trabajos | Alta |
| 3 | Implementar Worker y control de recursos | Alta |
| 4 | Integrar el generador PDF existente | Alta |
| 5 | Integrar Google Drive y estructura de carpetas | Alta |
| 6 | Integrar el registro automático de trabajos | Alta |
| 7 | Implementar control de versiones | Alta |
| 8 | Desarrollar pantalla administrativa DC3 | Alta |
| 9 | Implementar generación individual y múltiple | Media |
| 10 | Implementar importación Excel | Media |
| 11 | Implementar estadísticas y monitoreo avanzado | Media |
| 12 | Pruebas de recuperación, duplicados y carga | Alta |

### Fase 1. Infraestructura

- Revisar los modelos actuales de usuarios e inscripciones.
- Crear modelos de trabajos y documentos DC3.
- Definir índices y claves de idempotencia.
- Implementar el servicio de cola.
- Implementar reclamación atómica y bloqueos.

### Fase 2. Worker

- Crear el Worker dentro del backend.
- Implementar ciclo de consulta.
- Implementar concurrencia máxima de uno.
- Implementar pausas y control de carga.
- Implementar recuperación de bloqueos vencidos.
- Implementar reintentos.

### Fase 3. Generación y almacenamiento

- Integrar el generador PDF existente.
- Integrar Google Drive.
- Crear estructura automática de carpetas.
- Guardar referencias y estados.
- Implementar recuperación de subidas.

### Fase 4. Integración con formularios

- Detectar nuevas inscripciones.
- Crear trabajos automáticamente.
- Evitar duplicados.
- Validar información antes de generar.

### Fase 5. Versiones y administración

- Detectar cambios relevantes.
- Crear nuevas versiones.
- Conservar historial.
- Implementar pantalla DC3.
- Implementar filtros y seguimiento.

### Fase 6. Herramientas adicionales

- Generación individual.
- Generación múltiple.
- Importación Excel.
- Creación de usuarios e inscripciones.
- Vista previa y reporte de errores.

### Fase 7. Pruebas

- Reinicios del backend.
- Interrupciones de Google Drive.
- Errores de validación.
- Duplicados de registros.
- Duplicados de trabajos.
- Fallos durante la subida.
- Múltiples instancias del backend.
- Carga simultánea de solicitudes normales y generación DC3.

---

## 18. Criterios de aceptación

El módulo se considerará funcional cuando cumpla los siguientes puntos:

- [ ] Un registro crea automáticamente un trabajo DC3.
- [ ] El registro funciona aunque el generador esté detenido.
- [ ] El Worker procesa los trabajos pendientes.
- [ ] El procesamiento no bloquea las operaciones normales del backend.
- [ ] El Worker trabaja con concurrencia máxima de uno.
- [ ] La cola sobrevive a reinicios.
- [ ] Los bloqueos vencidos pueden recuperarse.
- [ ] El PDF se genera utilizando la plantilla existente.
- [ ] Los datos se colocan correctamente en todas las posiciones.
- [ ] Se validan CURP, RFC, fechas y campos obligatorios.
- [ ] Se crea y reutiliza la estructura de carpetas en Drive.
- [ ] Se almacena el ID y enlace del documento.
- [ ] Se muestran estados y errores en la pantalla DC3.
- [ ] La edición de datos relevantes genera una nueva versión.
- [ ] Se conserva el historial de versiones.
- [ ] Se pueden generar documentos individualmente.
- [ ] Se pueden generar documentos de múltiples participantes.
- [ ] Se pueden importar usuarios e inscripciones desde Excel.
- [ ] Se detectan usuarios e inscripciones duplicados.
- [ ] Se pueden abrir y descargar carpetas desde Google Drive.
- [ ] Los administradores pueden consultar estadísticas y estado del Worker.
- [ ] Los endpoints validan autenticación y permisos.
- [ ] Los errores y reintentos no producen documentos duplicados.

---

## 19. Resultado esperado

Un módulo DC3 integrado a EFCORE que automatice las constancias desde el registro hasta su almacenamiento en Google Drive.

El módulo deberá permitir administrar documentos, consultar estados, conservar versiones, generar constancias manualmente e incorporar participantes mediante Excel.

La cola persistente y el Worker de baja prioridad permitirán procesar documentos progresivamente sin que la generación dependa de una petición HTTP ni interfiera innecesariamente con las operaciones normales del sistema.

**Principio central de diseño:** MongoDB será la fuente de verdad de los trabajos, sus estados y los bloqueos compartidos; el estado operativo local del Worker podrá mantenerse en memoria. El motor PDF será responsable exclusivamente de generar el documento; Google Drive será el almacenamiento de archivos; y el Worker coordinará el procesamiento de forma controlada, recuperable e idempotente.
