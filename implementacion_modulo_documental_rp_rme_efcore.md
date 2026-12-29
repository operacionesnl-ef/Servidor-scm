# Implementación: Gestión documental y edición de RP por agencia

**Sistema:** EFCORE\
**Módulo:** Generación de RP y RME\
**Primera entrega:** Gestión documental de RP\
**Estado del documento:** Especificación funcional y técnica + bitácora
viva de reconocimiento e implementación

------------------------------------------------------------------------

## 1. Objetivo

Incorporar dentro de cada agencia de EFCORE una sección para consultar y
administrar la documentación relacionada con la generación de RP (y
dejar preparada la estructura para RME, sin implementar su flujo en esta
primera entrega).

La sección permitirá:

-   Consultar los archivos de la agencia almacenados en Google Drive.
-   Navegar por las carpetas y documentos disponibles.
-   Abrir archivos PDF dentro de EFCORE.
-   Abrir libros de Excel dentro del sistema.
-   Consultar los datos del Excel mediante un nuevo motor de
    interpretación especializado para RP.
-   Editar el libro desde la vista de celdas o desde el formulario
    interpretado.
-   Guardar los cambios en el mismo archivo de Google Drive.
-   Consultar la fecha de actualización y el último registro disponible.

La implementación debe reutilizar los servicios existentes de
localización de archivos en Drive y tomar como referencia código y
patrones funcionales del proyecto para crear un motor nuevo de
interpretación especializado para RP. El motor existente sirve como
base de estudio y reutilización de soluciones probadas, no como
dependencia de ejecución ni sustituto del motor RP nuevo.

## 2. Alcance

### 2.1 Incluido en la primera entrega

1.  Configuración de dos carpetas raíz independientes de Google Drive:
    una para los Excel de bitácoras y otra para los PDF de soporte.
2.  Descubrimiento inicial de carpetas y documentos por agencia.
3.  Asignación y persistencia de las relaciones entre agencias, carpetas
    y archivos.
4.  Panel de control para configurar, ejecutar y verificar la
    localización.
5.  Explorador de carpetas y archivos de EFCORE.
6.  Visualizador de PDF integrado.
7.  Localización y apertura de un libro Excel RP por agencia y año; cada
    libro contiene hojas correspondientes a los meses.
8.  Creación e integración de un motor nuevo de interpretación RP,
    basado en código funcional existente.
9.  Edición del Excel desde la vista de celdas y desde el formulario
    interpretado.
10. Guardado de cambios en el mismo archivo de Google Drive.
11. Indicadores de última actualización y último registro.
12. Localización y consulta de cero o más manifiestos PDF por agencia y
    mes; el número de manifiestos no tiene un máximo fijo.

### 2.2 Fuera del alcance inicial

-   Implementación funcional de RME. La estructura puede reservar el
    tipo documental, pero debe mostrarse como pendiente/no disponible
    hasta una fase posterior.
-   Sustitución del motor existente de búsqueda de archivos.
-   Desarrollo de un motor de interpretación para RME en esta primera
    entrega. El motor RP sí se crea en esta fase, tomando como referencia
    código funcional existente.
-   Migración de los documentos fuera de Google Drive.
-   Creación de copias nuevas del Excel cada vez que se guarda.
-   Edición colaborativa simultánea en tiempo real. En esta entrega se
    debe prevenir el sobrescrito de cambios concurrentes, no implementar
    coedición en vivo.
-   Automatización de una búsqueda completa de Drive cada vez que el
    usuario abre una agencia.

## 3. Ubicación y acceso en EFCORE

La funcionalidad debe estar disponible dentro de la ficha o vista de
cada agencia, no como un apartado general independiente.

Nombre funcional sugerido de la sección:

**Generación de RP y RME**

El acceso debe estar restringido a administradores y roles superiores
autorizados. Los consultores y otros roles no autorizados no deben poder
consultar ni modificar estos documentos mediante la interfaz ni llamando
directamente a los endpoints.

### 3.1 Vista de agencia

La sección debe presentar, como mínimo:

-   Estado de configuración documental de la agencia.
-   Fecha y hora de la última actualización registrada por EFCORE.
-   Último registro o periodo identificado en el documento RP.
-   Acción para abrir el libro anual de RP y consultar sus hojas por mes.
-   Listado de los manifiestos PDF asociados a la agencia y al mes
    seleccionado, que puede contener cero o varios archivos.
-   Acción para actualizar/recargar la información.
-   Acceso al explorador de documentos de la agencia.
-   Estado de RME como pendiente, sin habilitar su flujo de trabajo.
-   En la pantalla de bitácoras, un modo de depuración visible únicamente
    para el rol `developer` debe permitir consultar y corregir la carpeta
    final asociada a los archivos de esa agencia. El cambio manual debe
    actualizar la asignación persistida y evitar ejecutar de nuevo todo
    el descubrimiento.

Los indicadores deben distinguir entre: - **Última modificación en
Drive:** fecha reportada por Google Drive. - **Última actualización en
EFCORE:** fecha en que el sistema terminó correctamente su proceso de
lectura/actualización. - **Último registro:** fecha, mes o periodo más
reciente que el motor de interpretación pudo identificar dentro del
libro.

No se deben presentar estas tres fechas como si fueran el mismo dato.

## 4. Arquitectura general

### 4.1 Principios

-   Google Drive continúa siendo la fuente de verdad de los archivos.
-   MongoDB conserva las relaciones, identificadores y estados
    necesarios para no repetir el descubrimiento completo.
-   React no debe recibir ni almacenar credenciales o tokens de Google.
-   Node/Express realiza las operaciones autenticadas con Google Drive.
-   Se reutiliza el localizador de archivos existente.
-   Se crea un motor de interpretación especializado para RP, basado en
    código y patrones funcionales del proyecto; no se invoca el motor
    anterior como intérprete de RP.
-   Los componentes visuales no deben asumir que se conectan
    directamente a Google Drive: el backend adapta los datos y archivos
    al formato que necesitan.
-   La vista de celdas y el formulario interpretado deben trabajar sobre
    una misma sesión de edición.
-   Guardar debe actualizar el archivo original de Drive, conservando su
    identificador.

### 4.2 Flujo de componentes

``` text
React - Vista de agencia
    |
    +-- Sección Generación de RP y RME
    |      |
    |      +-- Explorador de archivos
    |      +-- Visor PDF (EmbedPDF)
    |      +-- Editor Excel (Extend XLSX Editor)
    |      +-- Formulario / vista interpretada RP
    |      +-- Estado de actualización y guardado
    |
    v
API Node / Express
    |
    +-- Control de acceso por rol y agencia
    +-- Adaptador del explorador de Drive
    +-- Servicio de contenido PDF
    +-- Servicio de contenido XLSX
    +-- Nuevo motor de interpretación RP (basado en código existente)
    +-- Servicio de validación de versiones
    +-- Servicio de guardado en Drive
    |
    +--------------------+
    |                    |
    v                    v
MongoDB              Google Drive API
Configuración,       Carpetas, PDF,
asignaciones,        XLSX y actualización
estados y versiones  del archivo original
```

## 5. Fase 1: Localización y asignación de archivos

### 5.1 Objetivo

Configurar, desde las herramientas de desarrollador, dos IDs de carpetas
raíz y ejecutar el localizador existente para encontrar las carpetas y
documentos correspondientes a cada agencia:

-   **Excel:** `BITACORAS RP Y RME`.
-   **PDF:** `SOPORTE (REMISION)`.

Los IDs son configuraciones distintas; el localizador debe buscar cada
tipo de documento bajo su raíz correspondiente.

La estructura funcional de los documentos es distinta para cada tipo:
el libro Excel de RP es anual y contiene hojas mensuales; los manifiestos
son archivos PDF independientes agrupados por mes y puede haber cero,
varios o más de cuatro en un mismo mes.

El descubrimiento inicial debe ejecutarse una vez para generar las
asignaciones persistentes. Después, EFCORE debe utilizar los
identificadores guardados para acceder directamente a los recursos.

Esto no significa que Drive nunca vuelva a consultarse: para obtener el
contenido actual de un archivo, su metadata o guardar cambios, el
backend seguirá consultando el identificador correspondiente. Lo que se
evita es recorrer nuevamente toda la estructura para descubrir los
mismos archivos cada vez que se abre una agencia.

### 5.2 Panel de control

Crear una pantalla para supervisar el proceso. La configuración de los
dos IDs raíz se realiza en las herramientas de desarrollador y queda
restringida al rol `developer`.

Debe permitir:

-   Registrar o modificar el ID de la carpeta raíz de Excel
    (`BITACORAS RP Y RME`).
-   Registrar o modificar el ID de la carpeta raíz de PDF
    (`SOPORTE (REMISION)`).
-   Ejecutar el proceso de descubrimiento.
-   Consultar el avance y resultado del proceso.
-   Ver las agencias encontradas y las agencias sin coincidencia.
-   Ver las carpetas y archivos asociados a cada agencia.
-   Detectar coincidencias ambiguas o duplicadas.
-   Corregir manualmente una asignación cuando sea necesario.
-   Repetir el descubrimiento de forma controlada.
-   Consultar errores y fecha de la última ejecución.
-   Ejecutar primero un sondeo de las dos raíces y consultar/exportar el
    reporte de carpetas y archivos antes del descubrimiento definitivo.

El panel debe ser un entorno de configuración y verificación; no debe
convertirse en un segundo explorador independiente de documentos.

### 5.2.1 Sondeo previo para perfeccionar el buscador

Antes de ejecutar el buscador principal, debe existir un modo de sondeo
que navegue recursivamente las raíces configuradas de Excel y PDF y
genere un reporte de la estructura encontrada. El objetivo es que el
desarrollador revise las rutas y archivos reales y, con esa evidencia,
perfeccione las reglas del buscador antes de crear asignaciones
definitivas.

El reporte debe incluir como mínimo la raíz/tipo documental, IDs de Drive
de carpetas y archivos, ruta completa desde la raíz, nombre, tipo MIME y
metadata de modificación disponible. Debe señalar rutas inaccesibles,
errores y elementos que no encajan con los patrones conocidos. El reporte
se descarga directamente como archivo `.txt` UTF-8; su contenido no se
guarda en MongoDB ni se conserva en un archivo del servidor.

Este sondeo es preliminar y de sólo lectura: no modifica archivos de
Drive ni escribe en MongoDB. El reporte se entrega al
desarrollador para revisión y posible análisis asistido por IA; EFCORE no
debe enviar el reporte automáticamente a servicios externos de IA.

### 5.3 Proceso de descubrimiento

El descubrimiento definitivo se ejecuta después de revisar el reporte
del sondeo y ajustar las reglas de búsqueda; no sustituye ni elimina el
reporte preliminar.

1.  Leer por separado las raíces configuradas para Excel y PDF y aplicar
    las reglas de búsqueda revisadas.
2.  Invocar el localizador existente para cada raíz.
3.  Identificar las carpetas correspondientes a las agencias registradas
    en EFCORE.
4.  Para Excel, localizar el libro RP anual por agencia y año. Para PDF,
    localizar todos los manifiestos de la agencia por año y mes; cero
    resultados en un mes es válido y no debe considerarse ambiguo.
5.  Relacionar cada resultado con el ID interno de la agencia.
6.  Validar que la coincidencia sea suficientemente clara.
7.  Guardar los IDs de Drive y sus metadatos en MongoDB.
8.  Reportar agencias encontradas, pendientes, ambiguas y con error.

El proceso debe ser idempotente: ejecutarlo nuevamente no debe crear
asignaciones duplicadas ni duplicar registros en MongoDB.

### 5.3.1 Estructuras de carpetas de Drive proporcionadas

Las siguientes rutas y patrones describen la organización funcional
compartida para el módulo. Deben utilizarse como guía para el
descubrimiento y validarse con los IDs reales configurados:

**Manifiestos PDF:**

```text
SOPORTE (REMISION)/
└── RP´S/
    └── {año}/
        └── {mes y año}/
            └── {razón social}/
                └── S_{razón social} {sucursal} {folio} {fecha}.pdf
```

Cada PDF es un manifiesto individual. Puede haber entre cero y cuatro o
más manifiestos por agencia/mes; no imponer un límite superior ni asumir
que cada mes debe contener al menos uno.

**Libros Excel de bitácoras:**

```text
EF equipo CLEBER/
└── NUEVO LEON/
    └── BITACORAS RP Y RME/
        └── {MARCA}/
            └── {archivos}/
                └── Bitacora de RME (Basura comun) {año} - {sucursal}.xlsx
```

El libro RP es uno por agencia y año; dentro del Excel se organiza la
información mensual en hojas. El nombre mostrado es el ejemplo recibido
para una bitácora RME, no una confirmación del patrón de nombre del libro
RP. RME continúa fuera del flujo funcional de esta primera entrega.

### 5.4 Reglas de asignación

-   La relación principal debe utilizar el ID de agencia de EFCORE, no
    depender únicamente del nombre visible.
-   Guardar el ID de carpeta de Drive y el ID de cada archivo localizado:
    un libro Excel por agencia/año y una colección de cero o más
    manifiestos PDF por agencia/mes.
-   La existencia de varios manifiestos PDF en el mismo mes es normal y
    no constituye por sí misma una coincidencia ambigua.
-   Si hay más de una coincidencia para el libro anual o para la carpeta
    de una agencia, marcarla como revisión manual. Deduplicar los PDF
    por ID de Drive, no por cantidad.
-   No asignar silenciosamente un archivo a una agencia cuando la
    coincidencia no sea confiable.
-   Mantener el historial básico de descubrimientos y cambios de
    asignación.
-   No eliminar archivos históricos porque ya no aparezcan en una
    búsqueda posterior; marcar su estado como no localizado o
    inaccesible y permitir revisión.

### 5.5 Resultado esperado

Cada agencia debe quedar relacionada con su libro RP anual y con la
colección de manifiestos PDF encontrada para cada mes. Una colección
vacía de manifiestos es un resultado válido. Las agencias sin libro anual
esperado o con coincidencias dudosas deben mostrar un estado explícito
para que un administrador pueda resolverlo.

### 5.6 Seguimiento automático después de la asignación

Una vez que las carpetas finales estén asignadas a las agencias, EFCORE
debe mantener actualizadas sus referencias mediante el mecanismo
existente de Google Drive Watch, en lugar de volver a ejecutar el
descubrimiento global.

El flujo esperado es:

1.  Inicializar en los registros de seguimiento las carpetas y archivos
    que quedaron asociados a cada agencia.
2.  Recibir las notificaciones de Drive como señales de que hay cambios;
    el backend consulta los cambios reales con el cursor persistido.
3.  Identificar cambios de creación, actualización, movimiento o
    eliminación dentro de las carpetas asignadas.
4.  Registrar el evento y encolar una actualización sólo para la agencia
    y el alcance afectado: año para el libro Excel, año/mes para los
    manifiestos PDF.
5.  Actualizar en MongoDB los IDs y metadata encontrados, conservando un
    único libro por agencia/año y todos los manifiestos del período.

La integración RP debe adaptar el registro de carpetas por agencia y la
clasificación de cambios al esquema de dos raíces. No debe crear un
canal Watch por agencia ni depender del clasificador mensual actual
(ANX/FOR/REP/REV). Un cambio manual de carpeta final desde Bitácoras
debe actualizar el registro de seguimiento de esa agencia/carpeta para
que los cambios posteriores se atribuyan correctamente.

El Watch existente no implementa por sí solo esta persistencia RP: sus
trabajos actuales refrescan slots mensuales del sistema. La adaptación
debe conservar los eventos y el procesamiento durable del Watch, pero
guardar los libros anuales y las listas mensuales de manifiestos según
las cardinalidades de esta especificación.

## 6. Fase 2: Explorador de archivos y visor PDF

### 6.1 Explorador

Integrar el componente **Extend File System** como interfaz visual para
navegar por las carpetas y archivos disponibles.

La integración debe adaptar la información de Google Drive al modelo que
espera el componente:

-   ID del elemento.
-   Nombre.
-   Tipo: carpeta o archivo.
-   Tipo MIME.
-   ID del elemento padre.
-   Fechas y metadatos disponibles.
-   Estado de acceso, cuando aplique.

El explorador debe mostrar únicamente el contenido al que el usuario
tiene permiso de acceder y que pertenezca a la agencia seleccionada.
Los manifiestos PDF deben presentarse agrupados por año y mes; el grupo
mensual puede estar vacío o contener varios documentos.

El componente es una interfaz; no se conecta por sí mismo a Drive. La
lectura de carpetas, archivos y acciones debe pasar por los endpoints
del backend.

### 6.2 Comportamiento

-   Un clic selecciona un elemento.
-   Una carpeta permite navegar a su contenido.
-   Un doble clic sobre un PDF abre el visor integrado.
-   Un doble clic sobre un Excel abre el editor o la vista documental
    correspondiente.
-   Los archivos no compatibles pueden mostrarse en el explorador, pero
    no deben intentar abrirse en un visor no compatible.
-   Mostrar estados de carga, archivo no disponible y falta de permisos.

### 6.3 Visor PDF

Utilizar **`@embedpdf/viewer-react`** para visualizar PDF dentro de
EFCORE.

Flujo:

1.  El usuario abre un PDF desde el explorador.
2.  React solicita el contenido al backend mediante el ID del archivo.
3.  El backend valida el rol, la agencia y la asignación del archivo.
4.  El backend obtiene el contenido desde Google Drive.
5.  El contenido se entrega al visor sin exponer credenciales de Google.

El refresh token del backend debe incluir `https://www.googleapis.com/auth/drive`
para actualizar los libros existentes que EFCORE descubre automáticamente.
Este scope es restringido y permite leer y escribir todos los archivos de Drive
accesibles a la cuenta autorizada. Después de cambiarlo, hay que volver a
autorizar Drive, confirmar `grantedScopes`, actualizar
`GOOGLE_OAUTH_REFRESH_TOKEN` y reiniciar el backend; los tokens existentes no
reciben scopes nuevos automáticamente.

Evaluar si la integración requiere soporte de solicitudes
parciales/rangos (`Range`) para documentos grandes. Si la librería puede
trabajar con el archivo completo, se puede entregar el contenido como
bytes o mediante una URL autenticada de EFCORE.

La primera entrega requiere visualización; la edición de PDF no forma
parte del alcance salvo que se defina posteriormente.

## 7. Fase 3: Localización y visualización del Excel RP

### 7.1 Localización

Reutilizar el localizador actual para identificar un libro Excel RP por
agencia y año. Cada libro contiene las hojas mensuales, por lo que la
unidad de localización y guardado es el libro anual, no un archivo por
mes.

El proceso debe guardar:

-   ID del archivo en Drive.
-   Nombre original.
-   ID de carpeta contenedora.
-   Tipo MIME.
-   Año del libro.
-   Nombres/identificadores de las hojas mensuales y su correspondencia
    con cada mes.
-   `modifiedTime` de Drive.
-   Versión o metadato equivalente para control de concurrencia.
-   Estado de disponibilidad.

RME puede quedar representado en la configuración con estado pendiente,
pero no debe ejecutarse ni mostrarse como una función terminada.

### 7.2 Editor Excel

Utilizar **`@extend/xlsx-editor`** para la vista de celdas tipo Excel.

Debe permitir, según las capacidades reales de la librería:

-   Visualizar hojas del libro.
-   Navegar por celdas.
-   Consultar filas y columnas.
-   Editar celdas.
-   Mantener el formato y estructura del libro en la medida soportada.
-   Reflejar cambios pendientes antes de guardar.

No se debe asumir que el paquete conecta automáticamente con Google
Drive. La carga y persistencia del libro se implementan mediante el
backend de EFCORE.

### 7.3 Nuevo motor de interpretación RP y formulario

Crear un motor de interpretación de Excel específico para RP. El código
existente del proyecto se usará como referencia para aprovechar patrones,
utilidades, validaciones y soluciones que ya funcionan; el nuevo motor
mantendrá su propio flujo y reglas de dominio RP, sin depender en tiempo
de ejecución del intérprete previo.

El motor nuevo debe:

1.  Recibir el libro o la estructura que entrega el backend.
2.  Interpretar hojas, celdas y campos conforme a las reglas propias del
    documento RP.
3.  Transformar el resultado al modelo requerido por el formulario.
4.  Devolver referencias explícitas de hoja y celda para cada dato
    editable.
5.  Permitir que los cambios realizados desde el formulario se apliquen
    a las celdas correspondientes.
6.  Incluir pruebas con libros RP reales y casos de estructura
    incompleta o valores inválidos.

Los ejemplos existentes, como importadores o generadores Excel del
proyecto, son material de referencia para construir este motor; no se
deben tratar como intérprete RP si resuelven otro dominio. No guardar
cambios en Excel basándose únicamente en la posición visual de un campo
del formulario.

## 8. Fase 4: Edición sincronizada entre Excel y formulario

### 8.1 Una sola sesión de edición

La vista de celdas y el formulario interpretado deben representar el
mismo libro y compartir una única sesión de cambios pendientes.

No deben mantener dos copias independientes que puedan divergir.

Flujo conceptual:

``` text
Archivo XLSX original de Drive
          |
          v
Backend obtiene el libro
          |
          v
Sesión de edición en React
          |
          +-----------------------+
          |                       |
          v                       v
Editor de celdas            Formulario interpretado
          |                       |
          +-----------+-----------+
                      |
                      v
             Modelo de cambios
                      |
                      v
             Validación y guardado
                      |
                      v
             Google Drive - mismo ID
```

### 8.2 Edición desde la vista Excel

Cuando el usuario modifique una celda:

-   Registrar el cambio como pendiente.
-   Actualizar el estado compartido de la sesión.
-   Reflejar el cambio en el formulario si corresponde.
-   Marcar el documento como no guardado.

### 8.3 Edición desde el formulario

Cuando el usuario modifique un campo interpretado:

-   Validar el valor según las reglas existentes del formulario.
-   Resolver la referencia de hoja y celda asociada.
-   Aplicar el cambio al mismo modelo/libro de la sesión.
-   Reflejarlo en la vista Excel.
-   Marcar el documento como no guardado.

### 8.4 Estado visual

La interfaz debe distinguir:

-   Cargando documento.
-   Documento listo.
-   Hay cambios sin guardar.
-   Guardando.
-   Guardado correctamente.
-   Error al guardar.
-   Conflicto: el archivo cambió en Drive desde que se abrió.
-   Archivo eliminado, movido o sin permisos.

Debe existir una acción clara **Guardar cambios**. La acción
**Actualizar** debe tener un significado diferenciado: volver a
consultar/cargar la información desde Drive. Si existen cambios
pendientes, solicitar confirmación antes de descartarlos.

## 9. Guardado y sincronización con Google Drive

### 9.1 Principio

Google Drive es la fuente de verdad. EFCORE debe actualizar el archivo
original, no crear una copia nueva en cada guardado.

### 9.2 Flujo de guardado

1.  El usuario pulsa **Guardar cambios**.
2.  React valida que haya cambios pendientes.
3.  React envía el archivo XLSX actualizado o la representación aceptada
    por el editor al backend.
4.  El backend valida identidad, rol, agencia, asignación del archivo,
    tamaño y tipo de contenido.
5.  El backend comprueba que el archivo no haya cambiado en Drive desde
    que se cargó.
6.  Si no hay conflicto, actualiza el contenido del mismo archivo
    mediante Google Drive API.
7.  El backend obtiene y registra la nueva metadata/versión.
8.  React marca la sesión como guardada y actualiza la fecha de última
    actualización.

### 9.3 Control de concurrencia

Al abrir el archivo, guardar la versión o metadata necesaria para
detectar modificaciones posteriores en Drive.

Antes de actualizar:

-   Comparar la versión/metadata inicial con la actual.
-   Si el archivo cambió externamente, no sobrescribirlo
    automáticamente.
-   Mostrar un aviso de conflicto.
-   Ofrecer recargar la versión actual de Drive, descartando cambios
    locales previa confirmación.
-   No implementar una combinación automática de cambios si no existe
    una estrategia segura para resolver conflictos de celdas.

Usar los mecanismos de control de versión/precondición que permita
Google Drive API para evitar sobrescritos.

### 9.4 Conservación del libro

El proceso debe evitar reconstruir el Excel desde cero.

Se debe conservar, en la medida que lo permita el editor seleccionado:

-   Hojas y nombres.
-   Orden de hojas.
-   Formato de celdas.
-   Fórmulas.
-   Anchos de filas/columnas.
-   Estilos.
-   Estructuras existentes.

Antes de cerrar la implementación, realizar pruebas con los archivos
reales de RP para verificar qué elementos conserva `@extend/xlsx-editor`
al exportar el libro.

No agregar ExcelJS como segundo motor de edición por defecto. Solo
considerar una librería adicional si se identifica una operación
concreta que el editor no pueda realizar y se demuestra que no rompe la
integridad del libro.

### 9.5 Errores

El backend debe devolver errores diferenciados para:

-   Archivo no encontrado.
-   Permiso insuficiente.
-   Archivo no asociado a la agencia.
-   Formato inválido.
-   Archivo demasiado grande.
-   Conflicto de versión.
-   Error al descargar de Drive.
-   Error al actualizar en Drive.
-   Error de validación del libro.

Los mensajes para el usuario deben ser comprensibles y no exponer
tokens, credenciales, rutas internas ni detalles sensibles.

## 10. Persistencia en MongoDB

La estructura final debe adaptarse a los modelos actuales de EFCORE. El
siguiente esquema es una propuesta conceptual, no una instrucción para
crear una colección duplicada si ya existe una entidad apropiada.

### 10.1 Configuración general

Guardar la configuración global del localizador:

``` js
{
  module: "rp_rme",
  rootFolders: {
    excelBitacoras: {
      folderId: "google_drive_excel_folder_id",
      folderName: "BITACORAS RP Y RME"
    },
    pdfSoporte: {
      folderId: "google_drive_pdf_folder_id",
      folderName: "SOPORTE (REMISION)"
    }
  },
  configuredBy: "user_id",
  configuredAt: Date,
  lastDiscoveryAt: Date,
  discoveryStatus: "completed"
}
```

### 10.2 Relación documental por agencia

``` js
{
  agencyId: "efcore_agency_id",
  documentModules: {
    rp: "enable",
    rme: "disable"
  },
  documents: {
    rp: {
      annualWorkbooks: [{
        year: 2026,
        fileId: "rp_excel_file_id",
        fileName: "Bitacora RP 2026 - Sucursal.xlsx",
        parentFolderId: "agency_excel_folder_id",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        driveModifiedTime: Date,
        driveVersion: "version_value",
        lastSystemUpdateAt: Date,
        lastRecord: "period_or_record_value",
        status: "available"
      }],
      manifestsByPeriod: [{
        period: "2026-01",
        folderId: "agency_month_company_folder_id",
        files: [{
          fileId: "manifest_pdf_file_id",
          fileName: "S_Razon Social Sucursal F123 2026-01-15.pdf",
          mimeType: "application/pdf",
          folio: "F123",
          manifestDate: Date,
          driveModifiedTime: Date
        }]
      }]
    },
    rme: {
      fileId: null,
      status: "pending"
    }
  },
  discovery: {
    lastCheckedAt: Date,
    status: "matched",
    source: "existing_locator"
  },
  updatedAt: Date
}
```

### 10.3 Reglas de persistencia

-   Crear índices para `agencyId`, año del libro, período de manifiestos
    e identificadores de Drive que deban consultarse con frecuencia.
-   Mantener como máximo un libro RP asignado por agencia/año; guardar
    varios libros si corresponden a años distintos.
-   Una agencia/mes puede tener cero, uno o varios manifiestos PDF.
    Deduplicar los manifiestos por `fileId`; no aplicar un límite de
    cuatro archivos.
-   Un período sin manifiestos debe poder quedar explícitamente con
    `files: []` o sin elementos y considerarse válido, no faltante.
-   Conservar fechas de descubrimiento y actualización.
-   No guardar el contenido binario del Excel o PDF en MongoDB.
-   No guardar tokens de Google en documentos accesibles desde React.
-   Registrar quién realizó cambios manuales de asignación y guardados
    relevantes.
-   Ajustar nombres y tipos al estándar de modelos actual del proyecto.
-   Guardar por agencia la aplicabilidad independiente de cada módulo:
    `documentModules.rp` y `documentModules.rme`, cada uno con valor
    `enable` o `disable`. `disable` significa que esa agencia no genera ni
    debe entregar ese tipo documental; no es un archivo faltante.
-   Mantener configurados por separado los IDs raíz de Excel y PDF. La
    configuración y modificación de esos IDs se limita al rol
    `developer`.
-   Persistir por agencia la carpeta final encontrada para cada tipo de
    contenido que aplique. La herramienta de depuración puede corregir
    esa asignación sin repetir el descubrimiento global.
-   Validar en backend que el rol sea exactamente `developer` y que la
    carpeta elegida pertenezca a la raíz configurada para su tipo.
    Registrar quién cambió la asignación, cuándo y los valores anterior
    y nuevo.
-   No inferir `disable` automáticamente porque una búsqueda no encontró
    documentos. Una agencia habilitada sin archivo debe conservar el
    estado de faltante para revisión y, cuando se implementen alarmas,
    poder reportarse como pendiente.
-   Antes de activar alarmas para las agencias existentes, clasificar
    explícitamente RP y RME por agencia. Una agencia todavía sin
    clasificación debe mostrarse como configuración pendiente y no
    contarse como faltante ni marcarse silenciosamente como `disable`.
-   No generar una alarma de manifiestos faltantes sólo porque un mes
    tenga cero PDF: esa cantidad está permitida. Las alarmas de RP deben
    distinguir la existencia/actualización del libro anual de la
    cantidad de manifiestos mensuales. Sólo marcar un manifiesto faltante
    si otra regla de negocio confirma que se esperaba ese manifiesto.

## 11. API del backend

Los nombres siguientes son rutas sugeridas. Antes de implementarlas,
revisar las rutas y servicios actuales para reutilizar lo que ya exista
y evitar endpoints duplicados.

  --------------------------------------------------------------------------------------------------------
  Método                  Ruta sugerida                                            Responsabilidad
  ----------------------- -------------------------------------------------------- -----------------------
  GET                     `/api/agencias/:agencyId/documentos`                     Consultar estado y
                                                                                   documentos asignados a
                                                                                   la agencia.

  GET                     `/api/agencias/:agencyId/documentos/explorador`          Obtener contenido de
                                                                                   una carpeta asociada y
                                                                                   sus elementos.

  GET                     `/api/agencias/:agencyId/documentos/:fileId/contenido`   Obtener contenido
                                                                                   autorizado de PDF o
                                                                                   XLSX.

  GET                     `/api/agencias/:agencyId/rp`                             Obtener metadata y
                                                                                   estado del libro RP.

  GET                     `/api/agencias/:agencyId/rp/interpretacion`              Obtener datos mediante
                                                                                   el motor de
                                                                                   interpretación
                                                                                   existente.

  PUT                     `/api/agencias/:agencyId/rp`                             Guardar el libro
                                                                                   actualizado en el
                                                                                   archivo original.

  POST                    `/api/admin/documentos/configuracion`                    Configurar la carpeta
                                                                                   madre.

  POST                    `/api/admin/documentos/descubrimiento`                   Ejecutar el
                                                                                   descubrimiento
                                                                                   controlado.

  GET                     `/api/admin/documentos/descubrimiento/:jobId`            Consultar el
                                                                                   resultado/estado de una
                                                                                   ejecución.

  PUT                     `/api/admin/documentos/asignaciones/:agencyId`           Corregir una asignación
                                                                                   documental.
  --------------------------------------------------------------------------------------------------------

Los endpoints son una guía de responsabilidades, no una obligación de
crear exactamente esas rutas. Se deben adaptar al patrón REST,
autenticación, controladores y servicios que ya utiliza EFCORE.

### 11.2 Endpoints implementados en la base backend de Fase 1

| Método | Ruta | Acceso | Alcance actual |
|---|---|---|---|
| GET / PUT | `/api/admin/documentos/configuracion` | `developer` | Consulta o configura por separado las dos carpetas raíz; al guardar valida que cada ID sea una carpeta accesible de Drive. |
| POST | `/api/admin/documentos/sondeos` | `developer` | Recorre ambas raíces en solo lectura y transmite el reporte como descarga `.txt`; no crea trabajo ni persiste el inventario en MongoDB. |
| POST | `/api/admin/documentos/descubrimientos` | `admin`, `developer` | Encola asociación conservadora tras confirmar la revisión del `.txt` y las raíces usadas; el worker vuelve a consultar Drive. |
| GET | `/api/admin/documentos/trabajos/:jobId` | `admin`, `developer` | Consulta estado, avance, resumen y errores del trabajo. |
| GET | `/api/admin/documentos/asignaciones` y `/api/admin/documentos/asignaciones/:agencyId` | `admin`, `developer` | Consulta asignaciones y su estado de descubrimiento. |
| PUT | `/api/admin/documentos/asignaciones/:agencyId/carpetas` | `developer` | Corrige manualmente la carpeta de Excel y/o PDF, validando su pertenencia a la raíz configurada directamente en Drive; registra auditoría. |
| PUT | `/api/admin/documentos/asignaciones/:agencyId/aplicabilidad` | `developer` | Define por agencia `rp` y/o `rme` como `enable` o `disable`; una agencia sin clasificación queda en `pending`. |
| POST | `/api/admin/documentos/motor-busqueda/sondeo` | `developer` | Ejecuta el motor en solo lectura y transmite el resultado CSV sin crear trabajos, revisiones ni relaciones en MongoDB. |
| POST | `/api/admin/documentos/motor-busqueda` | `developer` | Encola la ejecución persistente del motor; consulta ambas raíces y guarda libros, PDF, revisiones y resultados del reporte. |
| GET | `/api/admin/documentos/motor-busqueda/:runId` | `developer` | Consulta el estado, avance y resumen de la ejecución persistente. |
| GET | `/api/admin/documentos/motor-busqueda/:runId/reporte` | `developer` | Descarga el CSV completo de archivos y resultados de la ejecución. |

El sondeo transmite el reporte `.txt` en la respuesta HTTP, no modifica
Drive, no guarda el inventario ni el estado del sondeo en MongoDB y no lo
envía a servicios externos. El motor de clasificación también ofrece una
vista previa CSV descargable que no escribe en MongoDB. La vista previa y la
ejecución persistente muestran en la consola la raíz actual y el avance de
lectura cada 250 elementos y al terminar cada raíz. La ejecución persistente
usa trabajos separados y conserva sus resultados descargables; si el
recorrido presenta errores o truncamiento, no actualiza relaciones
documentales. Ambos motores respetan los límites de 50.000 elementos y 20
niveles por raíz.

La clasificación de bitácoras y PDF ya aplica las reglas de
`motor_busqueda.md`, incluidas normalización y alias, coincidencia
conservadora de agencias, periodo, razón social, fecha, folio y resolución
de duplicados. Para la búsqueda difusa, normaliza acentos, mayúsculas y
separadores espacio/guion bajo; quita el sufijo de ciudad del nombre
registrado y pondera los tokens de marca (35%) y sucursal (65%). También
reconoce como sufijos de ubicación `MONTERREY`, `SAN NICOLAS`,
`SAN PEDRO`, `GUADALUPE` y `SALTILLO` cuando el catálogo no tiene `ciudad`;
la ubicación sigue participando en la desambiguación y no se elimina si es
la única sucursal. La asignación por similitud solo ocurre cuando el
candidato único con mayor puntuación supera 75%; las coincidencias exactas,
reglas especiales y marca única conservan su asignación determinista. Una
nave registrada de forma única tiene prioridad como marca propia. Los
porcentajes y candidatos sugeridos aparecen en el CSV y en los registros de
revisión. Una puntuación igual o inferior a 75%, empates o ambigüedad
geográfica no se asignan.

Los `.xlsx` de la raíz de bitácoras se evalúan como candidatos; se reconoce
RP por `RP`, `Bitácora` o `Residuos Peligrosos`. Si no hay indicador de tipo,
se sugiere la agencia pero no se asigna automáticamente. Los nombres que
indiquen solo RME se excluyen del guardado RP, pero el CSV sí muestra la
agencia candidata y su porcentaje; los que indiquen ambos módulos quedan
para revisión. El año se extrae de tokens normalizados incluso cuando va
separado con `_`; si falta, se sugiere la agencia pero no se asigna un año.
Los archivos con extensión no admitida o año fuera del rango siguen
ignorados y el CSV expone el motivo. Para validar PDF se eliminan sufijos
societarios; la razón social se puede reconocer en una carpeta o en el
nombre del PDF para acotar agencias, pero la sucursal todavía debe coincidir
con el catálogo. Se permiten nombres de carpeta cortos que sean frases
consecutivas de la razón social canónica. Los periodos PDF aceptan meses
completos o abreviados con año de dos o cuatro dígitos en la carpeta o en el
nombre (`FEBRERO 26`, `ABR26`); las fechas aceptan `d-m-aa` y `ddmmaa`, y
folios `COT` más dígitos cuando no hay fecha diaria. La ejecución persistente actualiza
`DocumentAgencyAssignment.documents.rp`, registra
los casos pendientes, duplicados y reemplazos en
`archivos_revision_motor`, y conserva un
resultado por archivo para exportar el CSV. La integración del Watch
existente sigue pendiente; los nombres y rutas reales de Drive deben
confirmarse con una ejecución de prueba antes de habilitar una ejecución
persistente en producción.

### 11.1 Validaciones obligatorias

En cada operación:

-   Validar sesión y rol.
-   Validar que el usuario tenga acceso a la agencia.
-   Validar que el archivo pertenezca a la agencia indicada.
-   No confiar en un `fileId` enviado por React sin verificar la
    asignación en MongoDB.
-   Validar MIME y tamaño del archivo.
-   Limitar las operaciones de descubrimiento a roles administrativos
    autorizados.
-   Limitar la configuración de las raíces `BITACORAS RP Y RME` y
    `SOPORTE (REMISION)`, así como la corrección manual de carpeta final
    en modo debug, exclusivamente al rol `developer`.
-   Registrar errores operativos sin incluir secretos.

## 12. Interfaz y experiencia de usuario

### 12.1 Distribución sugerida

La pantalla puede organizarse en dos áreas:

**Área izquierda: explorador documental** - Árbol o lista de carpetas. -
Archivos disponibles. - Tipo de archivo. - Fecha de modificación. -
Estado de disponibilidad.

**Área derecha: visor y edición** - PDF abierto en EmbedPDF. - Excel
abierto en Extend XLSX Editor. - Formulario interpretado existente. -
Acciones de guardar y actualizar. - Indicadores de cambios pendientes y
estado de sincronización.

La distribución debe adaptarse a pantallas pequeñas sin perder las
acciones principales. En móvil, el explorador y el visor pueden
convertirse en vistas consecutivas o paneles navegables.

### 12.2 Acciones principales

-   Abrir archivo.
-   Guardar cambios.
-   Actualizar desde Drive.
-   Volver al explorador.
-   Reintentar cuando exista un error recuperable.

Evitar acciones duplicadas con nombres distintos que realicen la misma
operación.

## 13. Seguridad y protección de datos

-   Las credenciales y tokens de Google permanecen exclusivamente en el
    backend.
-   React solo consume endpoints propios de EFCORE.
-   Validar permisos tanto en frontend como en backend; la validación
    del backend es obligatoria.
-   Verificar la relación entre usuario, agencia, carpeta y archivo en
    cada solicitud.
-   No aceptar IDs arbitrarios de Drive como autorización suficiente.
-   Limitar tamaño de archivos y validar tipo MIME.
-   No exponer URLs privadas permanentes ni tokens de descarga al
    navegador.
-   Evitar registrar contenido documental o credenciales en logs.
-   Registrar quién guardó un documento y cuándo.
-   Manejar expiración y renovación de credenciales de Google con el
    mecanismo que ya utiliza el proyecto.

## 14. Manejo de actualizaciones

Se deben distinguir dos operaciones:

### Actualizar información

Vuelve a consultar la metadata y el contenido actual del libro RP anual
asignado en Drive, vuelve a ejecutar el motor de interpretación RP y
actualiza la lista de manifiestos PDF del período correspondiente.

Si hay cambios locales sin guardar, la interfaz debe advertirlo antes de
reemplazar la sesión.

### Guardar cambios

Envía el libro modificado al backend y actualiza el archivo original de
Drive.

No debe confundirse una recarga desde Drive con una escritura en Drive.

La fecha de última actualización de EFCORE se modifica únicamente
después de una operación exitosa. La fecha de modificación de Drive se
obtiene de la metadata del archivo.

## 15. Pruebas y criterios de aceptación

### Fase 1: localización y asignación

-   [ ] El sistema distingue y usa la raíz correspondiente para Excel y
    para PDF.
-   [ ] Un developer puede configurar independientemente las raíces
    `BITACORAS RP Y RME` (Excel) y `SOPORTE (REMISION)` (PDF).
-   [ ] El sistema ejecuta el localizador existente.
-   [ ] Antes del buscador principal, el sondeo recorre ambas raíces y
    genera un reporte con rutas, IDs y archivos.
-   [x] El reporte del sondeo se descarga como `.txt` y su inventario no
    se guarda en MongoDB ni en el filesystem del servidor.
-   [ ] El sondeo es de sólo lectura y no crea ni modifica asignaciones
    definitivas.
-   [ ] El desarrollador puede revisar el reporte y perfeccionar las
    reglas antes de ejecutar el descubrimiento definitivo; no se envía
    automáticamente a una IA externa.
-   [ ] Las carpetas y archivos se relacionan con las agencias
    correctas.
-   [ ] Las coincidencias ambiguas quedan pendientes de revisión.
-   [ ] Las asignaciones quedan guardadas en MongoDB.
-   [ ] Repetir el proceso no crea duplicados.
-   [ ] Se asigna un solo libro RP por agencia/año y sus hojas se
    relacionan con los meses correspondientes.
-   [ ] Los manifiestos se guardan como una lista de cero o más PDF por
    agencia/mes; varios documentos no se marcan como coincidencia
    ambigua.
-   [ ] Un mes con cero manifiestos no genera una alarma por sí solo.
-   [ ] En la pantalla de bitácoras, sólo un developer puede activar el
    modo de depuración y consultar la carpeta final asociada a la agencia.
-   [ ] El developer puede corregir esa carpeta desde la misma pantalla;
    el cambio se persiste y se audita sin relanzar el descubrimiento
    global.
-   [ ] RP y RME se pueden habilitar o deshabilitar de forma independiente
    para cada agencia.
-   [ ] Una agencia con RP o RME en `disable` no se reporta como faltante
    ni genera una alarma por ese módulo.
-   [ ] Una agencia habilitada sin archivo se distingue de una agencia
    para la que el módulo no aplica.
-   [ ] Las agencias sin clasificación se identifican como configuración
    pendiente y no se excluyen definitivamente ni generan falsos
    faltantes.
-   [ ] Se puede consultar el resultado y los errores desde el panel de
    control.
-   [ ] Abrir una agencia utiliza las asignaciones guardadas y no
    ejecuta un escaneo global.
-   [ ] Después de asignar las carpetas, el Watch detecta altas,
    actualizaciones, movimientos y eliminaciones y actualiza sólo los
    documentos/agencias afectados, sin repetir el descubrimiento global.
-   [ ] Los cambios del Excel anual disparan actualización por agencia y
    año; los manifiestos disparan actualización por agencia y período,
    incluso para períodos históricos ya asignados.

### Fase 2: explorador y PDF

-   [ ] El usuario autorizado puede navegar por los documentos de su
    agencia.
-   [ ] El explorador muestra carpetas y archivos con sus tipos.
-   [ ] Los manifiestos se agrupan por agencia, año y mes y se muestran
    todos los PDF asociados al mes.
-   [ ] Un doble clic abre un PDF dentro de EFCORE.
-   [ ] Un usuario sin permiso no puede obtener el PDF llamando
    directamente al endpoint.
-   [ ] Se muestran estados de carga y errores.

### Fase 3: Excel e interpretación

-   [ ] El sistema localiza un Excel RP por agencia y año.
-   [ ] El libro se abre en Extend XLSX Editor.
-   [ ] Se muestran sus hojas mensuales y celdas.
-   [ ] El formulario utiliza el nuevo motor de interpretación RP.
-   [ ] El motor RP está basado en patrones/código funcional existente,
    pero mantiene sus propias reglas y pruebas de dominio.
-   [ ] La vista interpretada corresponde al contenido real del libro.
-   [ ] RME se muestra como pendiente y no ejecuta procesos.

### Fase 4: edición y guardado

-   [ ] Una edición desde Excel se refleja en el formulario cuando
    corresponda.
-   [ ] Una edición desde el formulario se refleja en la celda
    correspondiente.
-   [ ] Ambas vistas comparten una sola sesión de cambios.
-   [ ] El sistema identifica cambios sin guardar.
-   [ ] Guardar actualiza el mismo archivo de Drive.
-   [ ] El ID del archivo no cambia después de guardar.
-   [ ] Se conserva la estructura y formato del libro dentro de las
    capacidades verificadas del editor.
-   [ ] Un cambio externo en Drive genera un conflicto y evita el
    sobrescrito silencioso.
-   [ ] La fecha de actualización de EFCORE cambia después de guardar
    correctamente.
-   [ ] Un error de Drive no marca el documento como guardado.

## 16. Plan de implementación recomendado

Implementar en entregas pequeñas, validando cada fase con archivos y
agencias reales antes de avanzar.

1.  **Auditoría del código existente** [x]
    -   [x] Identificar el localizador actual, su entrada/salida y sus
        servicios.
    -   [x] Estudiar el código de interpretación/importación Excel
        existente como referencia y documentar qué patrones reutilizar al
        construir el motor RP nuevo.
    -   [x] Identificar autenticación, roles, modelos de agencia y
        conexión actual con Drive.
    -   [x] Confirmar si ya existe almacenamiento de asignaciones
        documentales.
2.  **Fase 1: configuración y descubrimiento**
    -   [x] Crear en el backend la configuración independiente de las
        raíces Excel `BITACORAS RP Y RME` y PDF `SOPORTE (REMISION)`.
    -   [x] Implementar el sondeo recursivo y descargar rutas/metadata en
        `.txt`, sin crear asignaciones ni persistir el inventario.
    -   [x] Permitir revisar el `.txt` antes del descubrimiento; el backend
        no lo envía a servicios externos de IA.
    -   [~] Implementar el descubrimiento conservador por nombre exacto
        normalizado para carpetas; las reglas de archivos RP/PDF aún
        requieren revisión del reporte.
    -   [~] Persistir y corregir asignaciones de carpetas con auditoría;
        las asignaciones de libros anuales y manifiestos aún no se
        generan.
    -   [ ] Adaptar el localizador mensual existente para el flujo RP/RME.
    -   [ ] Añadir la vista de depuración y corrección developer-only en
        Bitácoras.
    -   [ ] Registrar carpetas asignadas en el Watch y adaptar el
        procesamiento para libros RP anuales y manifiestos multi-PDF.
    -   [x] Crear panel developer inicial para configuración, descarga
        `.txt`, confirmación de revisión y asignaciones.
    -   [~] Añadir pruebas unitarias para recorrido, normalización y
        ambigüedad; faltan pruebas con reportes reales de Drive.
3.  **Fase 2: explorador y PDF**
    -   Crear endpoints de exploración autorizada.
    -   Adaptar los resultados a Extend File System.
    -   Integrar EmbedPDF.
    -   Probar permisos y documentos grandes.
4.  **Fase 3: Excel e interpretación**
    -   Crear carga segura del XLSX.
    -   Integrar Extend XLSX Editor.
    -   Crear y probar el nuevo motor de interpretación RP basado en
        patrones del código existente.
    -   Definir el modelo compartido de edición y el mapeo de celdas.
5.  **Fase 4: guardado**
    -   Implementar exportación del libro desde el editor.
    -   Validar versiones y conflictos.
    -   Actualizar el archivo original en Drive.
    -   Probar conservación de formato, fórmulas y hojas.
    -   Registrar estado y fecha de actualización.
6.  **Preparación futura de RME**
    -   Una vez estable el flujo de RP, definir las reglas y estructura
        específicas de RME.
    -   Reutilizar la infraestructura documental cuando corresponda, sin
        asumir que sus formatos o reglas son idénticos a RP.

## 17. Dependencias y librerías seleccionadas

  --------------------------------------------------------------------------
  Uso                     Librería/servicio          Responsabilidad
  ----------------------- -------------------------- -----------------------
  Explorador              Extend File System         Interfaz para navegar
                                                     carpetas y archivos
                                                     adaptados desde Drive.

  Visor PDF               `@embedpdf/viewer-react`   Visualización de PDF
                                                     dentro de EFCORE.

  Editor Excel            `@extend/xlsx-editor`      Visualización y edición
                                                     del libro en formato de
                                                     celdas.

  Almacenamiento          Google Drive API           Fuente de verdad y
                                                     actualización del
                                                     archivo original.

  Persistencia de         MongoDB                    Configuración,
  relaciones                                         asignaciones, versiones
                                                     y estados.

  Interpretación          Motor RP nuevo basado en   Interpretación del
                          código funcional existente Excel RP y mapeo hoja/
                                                     celda al formulario.

  Localización            Localizador existente de   Descubrimiento de
                          EFCORE                     carpetas y archivos en
                                                     Drive.
  --------------------------------------------------------------------------

Las capacidades exactas de exportación, conservación de fórmulas,
estilos y compatibilidad de archivos deben validarse con la versión
instalada de cada librería antes de comprometerlas como comportamiento
garantizado.

## 18. Consideraciones finales

-   La prioridad es RP. RME queda explícitamente pendiente.
-   La nueva funcionalidad vive dentro de cada agencia.
-   El localizador existente se reutiliza. Para interpretar RP se crea
    un motor nuevo basado en código funcional del proyecto; no se usa el
    intérprete previo como dependencia de ejecución ni se mezclan reglas
    de dominios distintos.
-   El descubrimiento global se realiza bajo control administrativo y
    sus resultados se persisten.
-   La navegación diaria utiliza IDs guardados y consultas directas a
    Drive.
-   El frontend nunca se conecta directamente a Drive con credenciales
    de servicio.
-   El editor de celdas y el formulario deben compartir una sola sesión
    de edición.
-   Guardar actualiza el archivo original y debe proteger contra
    conflictos.
-   Antes de implementar el guardado definitivo, se debe comprobar con
    libros reales que el editor conserva los elementos necesarios del
    Excel.

**Resultado esperado:** cada agencia autorizada cuenta con una sección
documental integrada en EFCORE desde la que puede localizar, consultar y
abrir sus documentos RP, visualizar PDF, editar el Excel desde dos
representaciones sincronizadas y guardar los cambios en el archivo
original de Google Drive. RME queda preparado para una fase posterior,
sin formar parte de esta primera entrega.

## 19. Bitácora de reconocimiento del backend — Paso 0

**Fecha del reconocimiento:** 2026-12-09  
**Alcance revisado:** backend de este repositorio (`Node.js`, Express,
Mongoose). No se encontró aquí el frontend React; las interfaces y sus
dependencias deben contrastarse en el repositorio frontend antes de
implementarlas.  
**Estado del paso:** [x] Reconocimiento inicial del backend completado.

### 19.1 Mapa breve del proyecto

- `src/index.js`: arranque de Express, conexión/servicios y montaje de la
  API bajo `/api`.
- `src/routes/`: composición de rutas; `src/controllers/`: handlers HTTP;
  `src/services/`: lógica de Drive, trabajos y dominio; `src/models/`:
  esquemas Mongoose.
- `src/formatosGeneradores/`: generación de documentos existentes
  (incluye FOR, REP-INS, REV y DC3); no asumir que estos formatos son el
  libro RP de esta especificación.
- `test/`: pruebas con el runner integrado de Node (`npm test`, `node
  --test`).

### 19.2 Estado frente al alcance de esta especificación

Leyenda: **[x] disponible/reutilizable**, **[~] existe parcialmente y
requiere adaptación**, **[ ] no encontrado como capacidad RP/RME en el
backend revisado**.

| Área | Estado | Qué existe y qué falta |
|---|---|---|
| Conexión con Google Drive | [x] | Cliente OAuth backend, scope `drive` restringido para leer/actualizar archivos existentes, refresh token configurado en servidor y endpoints de estado/autorización. La configuración raíz actual es `GOOGLE_DRIVE_ROOT_FOLDER_ID`; también la usan varios generadores. No se debe asumir que esa carpeta sea automáticamente la carpeta madre RP/RME. |
| Recorrido y localización | [~] | El refresco de agencia recorre recursivamente la carpeta `Agency.archivos.carpetaPrincipal`, pagina resultados y aplica límites de 5.000 descendientes y profundidad 8. Clasifica los cuatro tipos mensuales actuales (ANX, FOR, REP, REV), no el flujo documental RP/RME descrito. El refresco manual vuelve a recorrer esa carpeta para el período solicitado. |
| Descubrimiento persistente y Watch | [~] | Ya hay un Watch de cuenta con cursor durable, registro de carpetas/archivos, eventos y cola de refresco por agencia/período. Actualmente resuelve agencias sólo a través de `Agency.archivos.carpetaPrincipal` y el worker refresca los cuatro slots mensuales ANX/FOR/REP/REV en la ventana del mes actual y anterior. Requiere adaptación para las dos raíces RP, libros anuales y múltiples manifiestos mensuales. |
| Modelos y asignaciones | [~] | `Agency` guarda carpeta principal/base y patrones aprendidos; `AgencyMonthlyFiles` guarda cuatro slots por agencia y período con ID, ruta, MIME, peso y `modifiedTime`. `DriveFolderRegistry` y `DriveFileSyncRegistry` conservan jerarquías y metadata de Drive. No existe hoy asignación documental RP/RME, indicador de aplicabilidad por agencia, último registro interpretado ni versión de edición. |
| Excel | [~] | Está instalado ExcelJS. Hay un importador de Excel para participantes DC3 y generadores/verificadores de libros FOR/REP/REV. No se encontró un intérprete del libro RP, referencias hoja/celda para campos RP ni una sesión compartida entre editor de celdas y formulario. |
| Contenido y guardado en Drive | [~] | Hay lectura de archivos como streams para adjuntos y actualizaciones in-place de libros que EFCORE genera (REP/REV), conservando el ID en ese flujo. Esos servicios no son un endpoint genérico de lectura/edición para cualquier XLSX RP asignado. No se encontró en el esquema mensual control de versión/precondición para evitar conflictos del libro editado. |
| APIs RP/RME | [ ] | No se encontraron rutas, controladores o modelos con un flujo específico RP/RME, explorador documental de agencia, contenido PDF/XLSX autorizado, interpretación RP, configuración de las dos raíces o edición de carpeta final por agencia. Sí existen APIs de metadata mensual de archivos. |
| RME | [ ] | No se encontró lógica o estado documental específico de RME. Mantenerlo explícitamente pendiente como establece el alcance. |
| UI y librerías propuestas | [ ] | Este repositorio es el backend y su `package.json` no contiene React ni las librerías UI propuestas. La integración de Extend/EmbedPDF y la sesión de edición pertenece al frontend; aquí corresponderían adaptadores y endpoints seguros. |
| Fechas de estado | [~] | Hay `modifiedTime` de Drive y timestamps de MongoDB, pero no campos RP dedicados para última lectura exitosa de EFCORE, último registro interpretado o versión base de una sesión de edición. |

### 19.3 Piezas existentes a reutilizar o adaptar

| Ruta | Pieza comprobada | Uso potencial / límite |
|---|---|---|
| `src/services/agencyDriveRefresh.js` | `iterateDriveDescendants`, `listDescendants`, `buildAgencyRefresh` y `refreshAgencyFromDrive` | Referencia para paginación, recorrido seguro, límites y persistencia de metadata. Adaptar la clasificación y destino de persistencia; no tratar ANX/FOR/REP/REV como sinónimos de RP/RME. |
| `src/utils/agencyFileRefreshUtils.js` | `FILE_TYPES`, identificación de tipo, extracción de período y selección del mejor archivo | Reutilizar patrones generales sólo si coinciden con la nomenclatura y reglas confirmadas de los libros RP. El `REP` existente es REP-INS de inspección, no prueba de que sea el RP solicitado. |
| `src/services/driveSyncService.js` | `changes.watch`, `changes.list`, `bootstrapDriveRegistry`, resolución de contexto y eventos | Reutilizar el Watch de cuenta, el cursor durable, la detección de movimientos/cambios y la cola. Actualmente el bootstrap y la asociación de agencia dependen de `Agency.archivos.carpetaPrincipal`; ampliar para las carpetas RP asignadas y los períodos anuales/mensuales requeridos. |
| `src/services/automaticRefreshWorker.js` | Worker con lease, recuperación de trabajos, agrupación y reintentos | Referencia para procesar cambios en segundo plano. Actualmente ejecuta `refreshAgencyFromDrive` para los períodos actual/anterior; la cola nueva debe admitir año del workbook y cualquier período de manifiestos asignado. |
| `src/models/DriveWatchState.js`, `src/models/DriveWatchChannel.js`, `src/models/DriveFileSyncEvent.js`, `src/models/AutomaticRefreshJob.js` | Estado/cursor/canales, historial de eventos y trabajos idempotentes por agencia/período | Reutilizar las piezas durables y los eventos; revisar el modelo de job para distinguir refresco de libro anual y sincronización de manifiestos en vez de asumir sólo `year` + `month`. |
| `src/models/Agency.js` | `archivos.carpetaPrincipal`, `archivos.carpetaBase`, `drivePattern` | Conserva las carpetas por agencia y patrones mensuales existentes. Añadir la aplicabilidad RP/RME independiente por agencia; revisar antes de ampliar para no cambiar el contrato de archivos mensual vigente. |
| `src/models/AgencyMonthlyFiles.js` | Clave única `{ agencyId, period }` y metadata de `archivos.archivo1`–`archivo4` | Puede ser fuente de referencias ya localizadas cuando corresponda; no sustituye sin decisión de diseño a una asignación RP/RME persistente. |
| `src/models/DriveFolderRegistry.js`, `src/models/DriveFileSyncRegistry.js` | IDs de Drive, agencia, ancestros, ruta, tipo y período | Posible soporte para consulta rápida y cambios incrementales. No ofrecen por sí solos la edición manual developer-only de la carpeta final de bitácoras. Revisar cómo extenderlos sin romper las tareas automáticas actuales. |
| `src/config/googleDrive.js`, `src/services/googleDriveService.js` | OAuth backend, reintentos, metadata y helpers de Drive | Reutilizar cliente y manejo de errores. Separar la raíz RP/RME de carpetas compartidas de generación si sus propósitos o permisos difieren. |
| `src/formatosGeneradores/rep/services/repDriveStorage.js`, `src/formatosGeneradores/rev/services/revDriveStorage.js` | Descarga de recursos y actualización del archivo generado mediante `drive.files.update` | Patrones útiles para streams y actualización del mismo ID, pero están ligados a reportes generados por EFCORE y sus revisiones; requieren un servicio independiente para libros RP externos. |
| `src/formatosGeneradores/dc3/services/dc3ExcelImport.js` | Parseo de un XLSX con ExcelJS | Referencia de importación y validación de workbook, no motor de interpretación RP ni editor de XLSX. |
| `src/scripts/migrateAgencyMonthlyFiles.js` | Migración idempotente de slots legados a registros agencia/período, con dry run | Ejemplo de migración revisable; no aplica automáticamente al nuevo modelo RP/RME. |

### 19.4 Rutas actuales relevantes y brechas de acceso

- La API se monta en `/api` (`src/index.js:163`).
- `GET /api/agencies/:id/monthly-files/:period` y el historial de archivos
  consultan metadata mensual; `PUT` guarda esa metadata
  (`src/routes/agencyRoutes.js:120-122`,
  `src/controllers/agencyMonthlyFilesController.js:259-365`). No entregan
  el contenido binario de un documento.
- `POST /api/agencies/:id/refresh-files` y los trabajos de refresco
  localizan archivos para un mes (`src/routes/agencyRoutes.js:130-141`,
  `src/controllers/agencyController.js:911-965`). El refresco individual
  recibe un access token de Drive en la petición; los trabajos guardan el
  token cifrado temporalmente. El nuevo flujo deberá cumplir el principio
  de que React no gestione credenciales y decidir si usa exclusivamente
  la autorización backend ya disponible.
- `/api/google-drive/*` tiene middleware de autenticación y
  `requireAdminOrDeveloper` (`src/routes/googleDriveRoutes.js:22-31`).
  Ese middleware admite `admin`, `developer` y `organizador`
  (`src/middlewares/requireAdminOrDeveloper.js:3-10`).
- Las rutas de agencia permiten a consultores asignados leer metadata
  mensual, mientras limitan ciertas escrituras
  (`src/routes/agencyRoutes.js:55-103,120-122`). Por tanto, las nuevas
  rutas de contenido/edición necesitan autorización explícita y
  comprobación de pertenencia agencia-archivo en backend; no basta con
  ocultar controles en React. Confirmar si el rol `organizador` debe
  acceder al nuevo módulo, pues la regla funcional debe ser explícita.

### 19.5 Pruebas y evidencia existente

- `test/agencyDriveRefresh.test.js`: recorrido paginado, límites de
  profundidad/descendientes, clasificación y selección mensual.
- `test/agencyMonthlyFiles.test.js`: validación/persistencia de metadata,
  slots, acceso a las rutas existentes y migración.
- `test/agencyRoutes.test.js`: comprobaciones acotadas de orden/rutas;
  no constituye cobertura de autorización para nuevos endpoints RP/RME.
- `test/driveSyncService.test.js`: cubre ventana de períodos,
  configuración/validación del canal, idempotencia básica del bootstrap,
  carpeta inaccesible y recepción de notificaciones. No prueba la
  persistencia incremental del modelo RP anual/manifiestos múltiples.
- No se ejecutó la suite: este paso sólo documenta el reconocimiento y
  no modifica código ejecutable.

### 19.6 Aclaración funcional: módulos no aplicables por agencia

No todas las agencias generan RP o RME. La ausencia de un archivo no
significa por sí sola que haya un problema: puede ser que el módulo no
aplique a esa agencia. Para distinguirlo y evitar positivos y falsos
positivos en futuras alarmas:

- Cada agencia tendrá configuración independiente para RP y RME dentro
  de su modelo, con valor `enable` o `disable` (propuesta conceptual:
  `documentModules.rp` y `documentModules.rme`).
- `enable`: la agencia participa en el módulo. Para RP se espera un libro
  Excel por año y su ausencia/desactualización podrá reportarse según las
  reglas y períodos que se definan. No se exige una cantidad mínima de
  manifiestos PDF por mes: cero archivos es válido y no genera una alarma
  por sí solo.
- `disable`: el módulo no aplica a esa agencia; no se considera faltante
  y no debe generar alarmas por documentos de ese tipo.
- No cambiar a `disable` sólo porque el localizador no encuentre un
  archivo. Eso convertiría un faltante real en una exclusión y ocultaría
  incidencias.
- Para agencias existentes aún no clasificadas, usar estado de
  configuración pendiente durante la transición: mostrarlas para
  clasificación administrativa y excluirlas temporalmente de los
  conteos de faltantes/alarmas. No asignar un valor global por defecto
  que presuponga que todas generan o que ninguna genera RP/RME.
- Las métricas futuras deben contar faltantes sólo entre agencias con el
  módulo en `enable`; mostrar por separado agencias `disable` y pendientes
  de clasificación.

La selección de `enable`/`disable` debe realizarse por RP y RME por
separado; una agencia puede tener uno habilitado y el otro deshabilitado.
Los umbrales, períodos y definición exacta de “sin actualizar” quedan
pendientes para la fase de alarmas.

### 19.7 Aclaración operativa: raíces y depuración por developer

Se añaden dos configuraciones de carpeta raíz desde las herramientas de
desarrollador: `BITACORAS RP Y RME` para los Excel y `SOPORTE (REMISION)`
para los PDF. Deben almacenarse separadas y cada búsqueda debe operar
sólo en la raíz correspondiente.

En la pantalla de bitácoras, el modo de depuración será exclusivo del rol
`developer`. Para cada agencia permitirá ver y corregir la carpeta final
asignada a los archivos, guardando el cambio directamente en la relación
persistida para que las siguientes consultas la reutilicen sin repetir el
descubrimiento global. La API debe validar el rol y que la carpeta
seleccionada esté dentro de la raíz configurada para su tipo; también
debe dejar historial de quién cambió la carpeta, cuándo y cuál era el
valor anterior.

Este comportamiento es un requisito nuevo, no una función encontrada en
el backend actual. Los registros existentes de carpetas/archivos pueden
servir de base, pero no equivalen a esta configuración ni a la edición
manual de la carpeta final desde Bitácoras.

### 19.8 Aclaración funcional: cardinalidad y estructura de RP

La estructura de Drive y la cardinalidad compartidas se detallan en
`5.3.1`; se registra aquí su impacto en el diseño:

- RP se compone de un libro Excel por agencia/año, con hojas mensuales, y
  de una lista de manifiestos PDF individuales agrupados por agencia/año/
  mes.
- La lista mensual puede contener cero o cualquier número de manifiestos.
  La presencia de varios PDF no es ambigua ni duplicada si tienen IDs de
  Drive distintos; el sistema los conserva todos.
- El nombre de ejemplo del Excel compartido corresponde a RME
  (`Bitacora de RME (Basura comun) {año} - {sucursal}.xlsx`), aunque se
  indicó que el libro RP también es anual. Falta validar en Drive el
  patrón de nombre y los nombres exactos de las hojas RP.
- La agencia debe identificarse considerando la razón social y sucursal
  presentes en la jerarquía/nombre, y revisar coincidencias con los datos
  de EFCORE; no depender sólo de nombres de archivo.

### 19.9 Aclaración operativa: sondeo previo del buscador

Antes de ejecutar el buscador principal, se requiere un sondeo recursivo
de las raíces `BITACORAS RP Y RME` y `SOPORTE (REMISION)`. Debe producir
un reporte legible de rutas y archivos con IDs de Drive para que el
desarrollador revise la estructura real y perfeccione las reglas de
búsqueda antes de generar asignaciones.

El sondeo no debe modificar Drive ni persistir asignaciones definitivas.
El uso de IA para analizar el reporte y afinar el buscador lo decide e
inicia manualmente el desarrollador; no se integra un envío automático a
servicios externos. Quedan por definir el formato de exportación y el
procedimiento para ejecutar el buscador definitivo después de revisar el
reporte.

### 19.10 Watch de Drive existente y adaptación necesaria para RP

El backend ya tiene implementado el patrón de sincronización automática
que se busca aprovechar:

1.  Mantiene un canal `changes.watch` de la cuenta autorizada. El webhook
    valida la notificación y sólo registra que hay cambios pendientes;
    no recorre Drive dentro de la petición.
2.  El worker consulta los cambios reales con `changes.list` usando un
    `pageToken` persistido y registra eventos idempotentes para archivos
    creados, actualizados, movidos o eliminados.
3.  El bootstrap recorre las carpetas configuradas en
    `Agency.archivos.carpetaPrincipal` y guarda la jerarquía de carpetas.
    Registra metadata de archivos con período detectado dentro de la
    ventana mensual de trabajo en los registros de archivos.
4.  Los cambios se agrupan en trabajos durables por agencia/año/mes.
    El worker usa lease, recupera trabajos interrumpidos, procesa hasta
    diez por ciclo y reintenta fallos hasta tres veces.
5.  Para cada trabajo, el worker llama a `refreshAgencyFromDrive`, que
    vuelve a recorrer la carpeta de esa agencia para el período y
    actualiza los slots mensuales de `AgencyMonthlyFiles`; luego marca
    procesados el registro y sus eventos. Se persisten referencias y
    metadata, no copias binarias de los documentos.

Esta implementación confirma que se puede reutilizar la infraestructura
de Watch, notificaciones, cursor, registros, eventos y jobs, no que la
sincronización RP ya esté lista. Tiene límites que deben cambiar para
este módulo:

- El bootstrap y la resolución del contexto identifican agencias sólo
  mediante `Agency.archivos.carpetaPrincipal`, no mediante las dos raíces
  RP ni las carpetas finales asociadas desde Bitácoras.
- El refresco automático actual sólo procesa el período mensual actual y
  el anterior (`America/Monterrey`) y actualiza ANX/FOR/REP/REV. Un Excel
  anual sin mes no entra en esa cola y sus slots actuales no admiten una
  lista variable de manifiestos.
- Los manifiestos de años/meses históricos deben poder procesarse cuando
  cambien si ya están asignados; no aplicarles el filtro de dos meses del
  Watch de archivos mensuales.
- La integración RP debe mantener la misma detección incremental, pero
  encolar el libro por agencia/año y los manifiestos por agencia/año/mes,
  actualizar sus IDs/metadata en MongoDB y conservar todos los PDF.
  Cuando se cambie manualmente una carpeta final, actualizar los
  registros de seguimiento de esa carpeta sin redescubrir ambas raíces.

Referencias verificadas: `src/services/driveSyncService.js:101-116,206-235,288-460,467-540,554-593,675-888`;
`src/services/automaticRefreshWorker.js:22-25,142-172,211-337`;
`src/services/agencyDriveRefresh.js:56-118,121-188,191-238`;
`src/utils/agencyFileRefreshUtils.js:3-7,120-190,259-290`;
modelos `src/models/DriveWatchState.js`,
`src/models/DriveFileSyncEvent.js`,
`src/models/DriveFileSyncRegistry.js` y
`src/models/AutomaticRefreshJob.js`;
endpoints administrativos `src/routes/googleDriveRoutes.js:22-31`.

### 19.11 Pendientes para el siguiente paso

1. Validar en Drive las rutas de `5.3.1`, el patrón de nombre del libro RP,
   los nombres de sus hojas mensuales y cómo se interpretan los meses;
   diferenciar RP de REP-INS y del ejemplo de archivo RME.
2. Definir dónde se guardan los dos IDs raíz configurados desde las
   herramientas de desarrollador y cómo se separan las búsquedas de Excel
   y PDF.
3. Elegir dónde viven las asignaciones por agencia y si se amplía un
   modelo existente, preservando los registros mensuales actuales.
4. Acordar los roles autorizados, incluyendo explícitamente `organizador`,
   y definir comprobación de acceso a agencia y archivo en cada endpoint.
5. Definir los valores RP/RME por agencia existente y el proceso de
   clasificación para las nuevas agencias; hacerlo antes de activar
   alarmas.
6. Definir la asignación/corrección developer-only de la carpeta final por
   agencia en la pantalla de bitácoras, con validación contra su raíz y
   auditoría; debe evitar repetir el descubrimiento global.
7. Localizar el repositorio frontend para verificar librerías, contratos
   de datos y capacidades de exportación antes de prometer conservación
   de formato del XLSX.
8. Especificar descarga PDF/XLSX, límite de tamaño, edición/stream de
   escritura al mismo ID, comparación de versión Drive y registro de
   última lectura/registro interpretado. Definir alarmas sólo para
   manifiestos cuya existencia sea requerida explícitamente; una lista
   mensual vacía no basta para dispararlas.
9. Definir formato, filtros y ciclo de revisión del reporte de sondeo
   (incluidos errores, rutas, IDs y metadata) antes de perfeccionar y
   ejecutar el buscador principal.
10. Extender el Watch existente para reconocer las carpetas finales RP
    por agencia y mantener libros anuales/manifiestos de todos los
    períodos asignados, sin reutilizar el límite mensual actual ni los
    slots ANX/FOR/REP/REV como modelo RP.

**Conclusión del paso 0:** existe una base importante de Drive, OAuth,
recorrido por carpeta de agencia, metadata mensual, workers y monitoreo de
cambios que conviene reutilizar. La funcionalidad nueva no está ya
implementada: faltan el dominio/asignación RP-RME, el intérprete RP, los
endpoints documentales autorizados, la sesión de edición/concurrencia y
la integración frontend. El punto de partida del siguiente paso debe ser
definir RP y su localización concreta sin confundirla con REP-INS ni
duplicar el refresco mensual existente.

## 20. Progreso de implementación

Esta sección se conserva separada del plan y de la bitácora técnica. Se
agrega una entrada por interacción para registrar qué se completó y cuál
es el siguiente paso; no se sustituye el historial anterior.

### Entrada — 2026-12-09 — Auditoría del código existente

**Estado:** completada.

| Punto auditado | Estado | Resultado verificado |
|---|---|---|
| Localizador, entrada/salida y servicios | [x] | `refreshAgencyFromDrive(agency, drive, year, month, folderId?)` usa `folderId` o `Agency.archivos.carpetaPrincipal`, recorre descendientes con paginación y límites, clasifica ANX/FOR/REP/REV para un período mensual y persiste metadata en `AgencyMonthlyFiles`. La salida incluye archivos, resultados por tipo, estado y resumen. No localiza todavía libros RP anuales ni manifiestos múltiples. |
| Referencia Excel para el motor RP | [x] | `dc3ExcelImport.js` aporta patrones de carga con ExcelJS, selección de hoja, normalización de encabezados/texto/fechas, validaciones explícitas, límite de filas, deduplicación y procesamiento por lotes con errores por fila. Reutilizar esos patrones según las reglas RP confirmadas; no reutilizar el intérprete DC3 como motor RP. |
| Autenticación, roles, agencias y Drive | [x] | `requireAuth` valida sesión/cuenta activa; `User.rol` define `developer`, `admin`, `user`, `consultor` y `organizador`. `requireAdminOrDeveloper` admite también `organizador`, por lo que los permisos RP/RME deben definirse explícitamente. `Agency` guarda `archivos.carpetaPrincipal`, `archivos.carpetaBase`, relaciones de consultores y patrones Drive. La conexión OAuth y el cliente de Google Drive están en `config/googleDrive.js`; la raíz actual viene de configuración de entorno y no debe asumirse como raíz RP. |
| Almacenamiento de asignaciones documentales | [x] | Sí existe persistencia de metadata mensual en `AgencyMonthlyFiles` (clave única agencia/período, cuatro slots), y registros de jerarquía/archivos en `DriveFolderRegistry` y `DriveFileSyncRegistry`. No existe una asignación RP/RME por agencia ni soporte de cardinalidad para libro anual y múltiples PDF mensuales; esos modelos no satisfacen por sí solos el nuevo requerimiento. |

**Referencias revisadas:** `src/services/agencyDriveRefresh.js`,
`src/utils/agencyFileRefreshUtils.js`,
`src/formatosGeneradores/dc3/services/dc3ExcelImport.js`,
`src/middlewares/requireAuth.js`,
`src/middlewares/requireAdminOrDeveloper.js`, `src/models/User.js`,
`src/models/Agency.js`, `src/models/AgencyMonthlyFiles.js`,
`src/config/googleDrive.js` y la bitácora de reconocimiento en la
sección 19.

**Siguiente paso:** iniciar la Fase 1 con el diseño/configuración de las
dos raíces y un sondeo de solo lectura; mantener pendiente la decisión
del modelo de asignaciones RP/RME y los roles habilitados antes de
persistir asignaciones definitivas.

### Entrada — 2026-12-09 — Base backend de Fase 1

**Estado:** base de backend implementada; Fase 1 continúa en curso.

- Añadidos modelos para configuración de raíces, asignación documental
  por agencia y trabajos del descubrimiento definitivo. El inventario del
  sondeo no tiene modelo ni colección en MongoDB.
- Añadidos endpoints de configuración, sondeo, descubrimiento, consulta
  de trabajos/reportes, corrección developer-only de carpetas y
  aplicabilidad RP/RME por agencia.
- Añadido worker con cliente OAuth de Drive del backend para el
  descubrimiento definitivo. El sondeo se transmite como `.txt` y no
  escribe en Mongo; el descubrimiento vuelve a escanear y no asigna
  carpetas si encuentra errores o truncamiento.
- El descubrimiento asigna solo carpetas con una coincidencia exacta y
  única por nombre de agencia o razón social. No adivina archivos ni
  marca agencias como `disable`; las asignaciones ambiguas quedan para
  revisión y el estado de aplicabilidad inicia como `pending`.
- La corrección manual valida en Drive que la carpeta pertenezca a la raíz
  actual y conserva un historial acotado de cambios.
- La validación ejecutada fue `node --check` sobre los archivos
  modificados y `node --test test/documentLocatorService.test.js`
  (3/3 aprobadas). `npm test` reportó 390 aprobadas y 12 fallidas en
  pruebas ajenas a este cambio (incluye timeouts, errores de memoria y
  expectativas de otros módulos); ninguna falla correspondió a las
  pruebas nuevas del localizador.

**Pendiente antes de completar la fase:** revisar un reporte `.txt` real para
confirmar el patrón RP y las rutas de período; implementar asignación de
libros/manifiestos y su cardinalidad; integrar el Watch existente;
agregar pruebas de endpoints/worker con fixtures; y construir el panel
frontend en su repositorio.

### Entrada — 2026-12-09 — Panel developer para pruebas

**Estado:** panel inicial implementado; falta validación con Drive real.

- Integré el panel en
  `../scm/src/features/developer/DeveloperToolsPage.jsx`, mediante
  `DocumentLocatorPanel.jsx`.
- El panel permite guardar/validar cada raíz independientemente, descargar
  y confirmar la revisión del sondeo `.txt`, consultar avance del
  descubrimiento, ver asignaciones y editar carpetas/aplicabilidad.
- Añadí clientes API con validación de respuestas y pruebas para el
  contrato, el flujo del panel y la pantalla developer.
- Validación: 23 pruebas frontend focalizadas aprobadas; `npm run build`
  compiló correctamente sin warnings. El servicio backend tiene 4 pruebas
  focalizadas aprobadas.

**Siguiente paso:** configurar raíces reales desde el panel, ejecutar un
sondeo con la cuenta autorizada de Drive y revisar el reporte. Con esa
evidencia se ajustarán las reglas de carpetas/nombres y se completará la
asignación de Excel RP y manifiestos PDF antes de integrar el Watch.

### Entrada — 2026-12-09 — Sondeo no persistente

Se ajustó el diseño para no guardar el inventario del sondeo en MongoDB ni
crear una colección para sus elementos:

- `POST /api/admin/documentos/sondeos` recorre Drive en modo lectura y
  transmite el reporte como descarga `.txt`; no crea un trabajo, no
  modifica Drive y no escribe datos del sondeo en MongoDB.
- Se eliminó el modelo de elementos del reporte y la consulta paginada
  del inventario. La lectura inicial de configuración tampoco crea un
  documento vacío.
- El descubrimiento definitivo vuelve a leer las raíces en el worker y
  solo persiste la asignación y el estado del descubrimiento. Si el nuevo
  recorrido tiene errores o queda truncado, no actualiza asignaciones.
- Las correcciones manuales validan la pertenencia de la carpeta a la raíz
  consultando los padres en Drive, sin depender de un sondeo almacenado.
- El panel descarga el `.txt`, pide confirmar su revisión y envía las
  raíces revisadas al iniciar el descubrimiento.

**Validación:** 23 pruebas focalizadas frontend y 5 pruebas del servicio
backend aprobadas; build frontend compilado sin warnings.

### Entrada — 2026-12-10 — Motor de búsqueda RP y bitácoras por agencia

**Estado:** motor y pantallas implementados; pendiente validar contra las
raíces y archivos reales de Drive.

- Añadí clasificación determinista para Excel `.xlsx` y PDF, con alias,
casos especiales, selección conservadora de agencia, periodo de carpeta,
validación de razón social/fecha/folio y resolución de duplicados.
- El sondeo del motor descarga un CSV en modo de solo lectura y no escribe
en MongoDB. La ejecución persistente procesa ambas raíces en un worker,
mantiene la idempotencia por ID de Drive y actualiza
`DocumentAgencyAssignment.documents.rp`.
- Los archivos que requieren revisión, duplicados y bitácoras reemplazadas
se registran en `archivos_revision_motor`. Cada archivo recorrido queda
incluido en el CSV de una ejecución persistente.
- Si la coincidencia exacta no encuentra una agencia, compara frases con
texto sin acentos, en mayúsculas y con espacios normalizados (incluidos
`_`). Solo persiste una coincidencia difusa única con puntuación superior
a 75%; los porcentajes, candidatos principales y casos bajo el umbral
quedan visibles en el CSV/revisión. Los archivos `ignored` continúan
obedeciendo los filtros de entrada, independientemente de la similitud.
- El panel developer permite ejecutar ambos modos y descarga el resultado
CSV al concluir la ejecución persistente. La ficha de agencia incorpora
el apartado **Bitácoras**, visible a `admin` y `developer`, con los libros
Excel anuales y los PDF por periodo.
- Validación: 18 pruebas focalizadas backend y 70 pruebas focalizadas
frontend aprobadas; `npm run build` frontend compiló correctamente.
Todavía no se ejecutó el motor con la cuenta autorizada ni se verificaron
los resultados contra las rutas reales de Drive.

### Entrada — 2026-12-10 — Ajuste de tokens y filtro de Excel RP

- El motor separa nombres por espacios, `_` y puntuación, repara acentos
  mal codificados y filtra tokens de tipo (`RP`), año, marca y sucursal.
- Los `.xlsx` de la raíz de bitácoras se procesan aunque no digan
  `Bitácora`, si indican RP por `RP` o `Residuos Peligrosos`; los nombres
  sin indicador de tipo se dejan en revisión. Se excluyen los identificados
  solo como RME. Si falta el año, se muestra la agencia candidata y el
  porcentaje en revisión, sin inventar el año. Si el nombre contiene ambos
  módulos, queda pendiente.
- La puntuación compara tokens de marca (35%) y sucursal (65%); solo una
  candidata única con más de 75% se asigna automáticamente. Los archivos
  descartados muestran el motivo en el CSV.
- Validación focalizada posterior al ajuste: 18 pruebas backend aprobadas;
  las cuatro suites frontend (70 pruebas) siguen aprobadas. El cambio no
  modificó archivos del frontend.

### Entrada — 2026-12-10 — Ajustes con CSV revisado manualmente

- El CSV `motor-busqueda-preview-RP-20261210-175137761.csv` mostró dos
  problemas: el nombre de agencia incluía la ciudad al final y la
  comparación de razón social exigía coincidencia literal pese a sufijos
  societarios o carpetas abreviadas. Se normalizan esos casos; también se
  agregaron las referencias `UNI` → Universidad y `Pape` → Monclova (KIA),
  se prioriza la marca de vehículo sobre tokens de grupo como `CLEBER` y
  una nave única tiene prioridad sobre la marca comercial.
- El motor ahora muestra la agencia candidata para archivos RME en modo
  de solo lectura, pero conserva su exclusión del guardado de documentos RP.
  Los `.xlsx` RME no se insertan como libros RP.
- Reproducción del CSV contra el snapshot de 84 agencias de
  `src/scripts/agencies.json` y sus 354 archivos: 236 asignados, 32
  reemplazados, 1 duplicado, 81 ignorados (79 RME fuera del guardado RP y
  2 extensiones no admitidas) y 4 pendientes legítimos (3 sin año y un PDF
  sin folio). Las 78 filas RME con agencia manualmente indicada encontraron
  la misma agencia en el snapshot.
- Validación focalizada final: 22 pruebas backend aprobadas; las cuatro
  suites frontend (70 pruebas) ya aprobadas previamente no requieren
  cambios para este ajuste. La reproducción usa el snapshot del repositorio;
  falta regenerar la vista previa contra el catálogo vivo de MongoDB.

### Entrada — 2026-12-10 — Periodos y razones sociales de soportes

- Se reconocen periodos de carpetas/nombres con meses abreviados y años de
  dos dígitos, fechas PDF compactas `ddmmaa` y folios `COT###`.
- La razón social en la ruta o el nombre acota agencias sin sustituir la
  coincidencia de sucursal; se añadieron alias observados en el CSV de
  agencias y los ejemplos manuales.
- La vista previa y el worker reportan en consola el avance de lectura de
  Drive. La vista previa mantiene su descarga CSV de solo lectura y el reporte
  persistente continúa disponible al terminar la ejecución.
- Los ejemplos se reprodujeron contra `agencies.csv`. “GWM Vasconcelos”
  queda pendiente porque el catálogo proporcionado solo registra GWM Linda
  Vista y GWM Tampico; no se asigna a una sucursal distinta por aproximación.

### Entrada — 2026-12-10 — Variantes LYP y rutas de enero/abril

- Se normalizan errores y variantes de `LAMINADO YP`/`LYP`, la razón social
  abreviada `PLAZA AUTO`, `GPE2Q` y el error `VAZCONCELOS`.
- Se verificaron los ocho nombres corregidos con el catálogo de agencias:
  Honda LYP, Nave 2, Nissan Guadalupe/LYP, BYD Vasconcelos y Toyota LYP,
  incluidos folios y fechas compactas cuando aparecen.
