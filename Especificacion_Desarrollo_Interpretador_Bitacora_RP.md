# Especificación de desarrollo: Interpretador y editor de Bitácoras de Residuos Peligrosos (RP)

**Estado:** especificación funcional y técnica inicial  
**Módulo:** Bitácoras RP por agencia  
**Documento fuente:** plantilla de Bitácora de RP y archivo de ejemplo 2026 de KIA Saltillo  
**Objetivo:** desarrollar un interpretador que lea libros Excel existentes, recupere sus registros y permita consultarlos y editarlos desde un formulario React, guardando los cambios en el mismo archivo de Google Drive.

---

## 1. Objetivo general

Desarrollar un módulo de Bitácoras de Residuos Peligrosos (RP) en el que el archivo Excel sea el documento principal de almacenamiento y conservación del formato oficial.

El usuario no deberá capturar la información directamente en una cuadrícula de veinte columnas. En su lugar, utilizará un formulario en React. Cuando abra un archivo existente, el backend interpretará la hoja mensual, recuperará los valores de las celdas y los convertirá a una estructura JSON que React pueda mostrar y editar.
Al entrar al modo formulario y al cambiar el periodo seleccionado, la hoja mensual se cargará automáticamente, sin requerir una acción adicional para abrir el mes.
La plantilla maestra se almacena en el backend; cuando falte una hoja mensual, el backend copiará la hoja desde esa plantilla al libro anual, aunque este no tenga una hoja `Plantilla` o `COPIA`.

Al guardar, el backend escribirá los cambios en las celdas correspondientes del mismo libro Excel, conservando en la medida técnicamente posible su formato, combinaciones, bordes, alturas, anchos, fórmulas y demás elementos que no formen parte de los datos modificados.

El módulo también deberá crear el archivo anual cuando no exista y crear una hoja mensual a partir de la plantilla cuando el año ya exista, pero el mes todavía no.

### Resultado esperado

El sistema debe cubrir tres operaciones principales:

1. **Interpretar:** Excel → detección de estructura → JSON → formulario React.
2. **Modificar:** formulario React → validación → actualización de celdas del Excel.
3. **Generar:** plantilla → nuevo archivo anual o nueva hoja mensual.

La arquitectura debe permitir incorporar posteriormente una bitácora RME con su propio perfil de campos y reglas, reutilizando los servicios comunes de libros, hojas, Drive, interpretación y guardado.

---

## 2. Archivos de referencia revisados

Se utilizaron los dos archivos proporcionados para definir esta primera versión del interpretador:

- `Bitácora de RP 2026_KIA Saltillo_ArchivoEjemploReferencia.xlsx`
- `Bitácora de RP {año}_{sucursal}_Plantilla.xlsx` ubicado en: C:\Users\PC\Documents\Software\EnriromentFactor\Servidor-scm\src\formatosGeneradores\bitacoras\templates\Bitácora de RP {año}_{sucursal}_Plantilla.xlsx

### 2.1 Plantilla

El archivo de plantilla contiene una hoja llamada `Plantilla`, con rango utilizado aproximado `A1:X23`.

Características observadas:

- El título está en `C1` y contiene el marcador `BITÁCORA DE RESIDUOS PELIGROSOS - {mes} {año}`.
- Los encabezados principales están en la fila 8.
- Los códigos CPR se encuentran en la fila 12.
- Los registros comienzan en la fila 13.
- La plantilla reserva diez filas para registros, de la 13 a la 22.
- La fila 23 contiene la etiqueta `Total` en la columna C y la etiqueta `Nombre del responsable técnico de la bitácora` en la zona F:U.
- El espacio para capturar el nombre del responsable técnico está una fila debajo de su etiqueta.

### 2.2 Archivo de ejemplo 2026

El archivo de ejemplo contiene trece hojas:

- Una hoja llamada `COPIA `, que no corresponde a un mes y debe conservarse como hoja no mensual.
- Doce hojas mensuales, de `Enero` a `Diciembre`.

Datos observados en las hojas mensuales:

| Hoja | Filas con registros identificados | Fila de `Total` |
|---|---:|---:|
| Enero | 13–15 (3 registros) | 18 |
| Febrero | 13–14 (2 registros) | 18 |
| Marzo | 13–14 (2 registros) | 18 |
| Abril | 13–14 (2 registros) | 17 |
| Mayo | Sin registros | 18 |
| Junio | Sin registros | 18 |
| Julio | Sin registros | 18 |
| Agosto | Sin registros | 18 |
| Septiembre | Sin registros | 18 |
| Octubre | Sin registros | 18 |
| Noviembre | Sin registros | 17 |
| Diciembre | Sin registros | 18 |

En las hojas con datos, las fechas de ingreso y salida están almacenadas como valores numéricos seriales de Excel. El interpretador debe convertirlas correctamente a fechas para React y volver a escribirlas como fechas reales de Excel.

### 2.3 Conclusiones de la revisión

1. La estructura visual de la plantilla y las hojas mensuales coincide en sus columnas principales.
2. El número de filas disponibles cambia entre hojas.
3. La posición de la fila `Total` no es fija: se observó en las filas 17, 18 y 23, según la hoja y la plantilla.
4. Por lo anterior, está prohibido asumir que el bloque de cierre siempre comienza en una fila fija.
5. La hoja `COPIA ` del ejemplo no debe mostrarse como un mes ni eliminarse durante la interpretación.
6. En los archivos revisados se identificó la etiqueta `Total`, pero no se confirmó una fórmula o una celda de resultado numérico asociado. El cálculo y la ubicación de ese total quedan pendientes de definición.

---

## 3. Alcance funcional

### Incluido

- Localizar el archivo anual de RP de una agencia en Google Drive.
- Leer el libro completo y enumerar sus hojas.
- Identificar hojas mensuales y excluir hojas auxiliares como `Plantilla` o `COPIA` de la navegación mensual.
- Detectar el diseño de la hoja y comprobar sus encabezados.
- Identificar el inicio de registros y localizar dinámicamente el bloque de cierre.
- Recuperar registros completos y parcialmente capturados.
- Convertir los valores de las celdas a un modelo JSON normalizado.
- Mostrar y editar los registros desde un formulario React.
- Agregar y eliminar registros sin sobrescribir el bloque de cierre.
- Crear hojas mensuales desde la plantilla.
- Crear un archivo anual desde la plantilla cuando no exista.
- Guardar los cambios en el mismo archivo de Drive.
- Detectar cambios externos y evitar sobrescrituras silenciosas.
- Conservar el formato original de Excel.
- Mantener metadatos mínimos del archivo y la sincronización en MongoDB.

### Fuera del alcance inicial

- Implementar todavía el formato RME.
- Rediseñar o cambiar el formato oficial de Excel.
- Convertir el rango en una tabla estructurada convencional de Excel.
- Definir reglas regulatorias nuevas sobre los residuos o sus códigos CPR.
- Calcular un total numérico hasta confirmar la celda y la regla de cálculo.
- Crear catálogos automáticos de residuos, envases, prestadores o autorizaciones sin una fuente de datos aprobada.

---

## 4. Estructura del Excel y mapeo de columnas

### 4.1 Distribución general

| Elemento | Ubicación | Regla |
|---|---|---|
| Título de la bitácora | `C1:V1` | El valor principal está en `C1`; sustituir `{mes}` y `{año}` al crear una hoja. |
| Encabezados principales | Fila 8 | Contienen los nombres de las columnas y los textos normativos. |
| Códigos CPR | `F12:O12` | C, R, E, T, Te, Th, Tt, I, B, M. |
| Inicio de registros | Fila 13 | Primera fila de datos. |
| Columnas de cada registro | `C:V` | Veinte columnas por registro. |
| Bloque de cierre | Variable | Se identifica por la etiqueta `Total` en la columna C y el texto del responsable técnico en la zona F:U. |
| Nombre del responsable | F:U, una fila debajo de la etiqueta | Leer y escribir en el área de captura situada debajo del texto. |

### 4.2 Mapeo oficial de los campos

Cada fila de datos ocupa `C:V`.

| Columna | Propiedad JSON | Tipo | Regla de lectura/escritura |
|---|---|---|---|
| C | `wasteName` | string | Nombre del residuo peligroso. |
| D | `containerType` | string | Tipo de envase. |
| E | `quantityKg` | number o null | Cantidad generada en kilogramos. |
| F | `hazardCodes.C` | boolean | CPR C. |
| G | `hazardCodes.R` | boolean | CPR R. |
| H | `hazardCodes.E` | boolean | CPR E. |
| I | `hazardCodes.T` | boolean | CPR T. |
| J | `hazardCodes.Te` | boolean | CPR Te. |
| K | `hazardCodes.Th` | boolean | CPR Th. |
| L | `hazardCodes.Tt` | boolean | CPR Tt. |
| M | `hazardCodes.I` | boolean | CPR I. |
| N | `hazardCodes.B` | boolean | CPR B. |
| O | `hazardCodes.M` | boolean | CPR M. |
| P | `generationArea` | string | Área o proceso de generación. |
| Q | `entryDate` | date string o null | Fecha de ingreso al almacén. |
| R | `exitDate` | date string o null | Fecha de salida del almacén. |
| S | `nextManagementPhase` | string | Fase de manejo siguiente a la salida. |
| T | `serviceProviderName` | string | Nombre, denominación o razón social del prestador. |
| U | `authorizationNumber` | string | Número de autorización. No convertir a número. |
| V | `manifestNumber` | string | Número de manifiesto. No convertir a número. |

**Nota de coordenadas:** el código `M` se encuentra en la columna O (`O12`). La referencia `012` debe interpretarse como una errata de escritura, no como una columna distinta.

### 4.3 Reglas de los códigos CPR

- En el formulario, cada código CPR se representa mediante un control seleccionable.
- Al leer el Excel, una marca `X` (mayúscula o minúscula) representa `true`.
- Una celda vacía representa `false`.
- Al guardar, `true` se escribe como `X` y `false` se escribe como celda vacía.
- Si aparece un valor diferente de `X` o vacío, no debe convertirse silenciosamente. Se debe conservar el valor original para diagnóstico y mostrar una advertencia de dato no reconocido.
- Los diez códigos deben estar siempre presentes en el modelo JSON, aunque todos estén desmarcados.

### 4.4 Tipos y normalización de valores

- Los campos de texto se leen como texto y se mantienen como texto.
- `quantityKg` debe ser numérico o `null`. Si el valor no puede interpretarse de forma segura, se conserva como dato inválido para revisión y no se reemplaza automáticamente por cero.
- `authorizationNumber` y `manifestNumber` siempre deben tratarse como texto para conservar ceros iniciales, guiones, espacios y paréntesis.
- Las fechas deben normalizarse a `YYYY-MM-DD` en JSON. Al escribir, se deben guardar como valores de fecha de Excel y aplicar el formato de celda existente.
- La conversión de fechas seriales debe respetar el sistema de fechas del libro (1900 o 1904); no utilizar una conversión manual que ignore esta configuración.
- Los campos vacíos se representan como `null` en JSON, excepto los booleanos CPR, que utilizan `false`.
- No eliminar ni corregir automáticamente el contenido textual del usuario. La normalización de espacios se puede utilizar para comparar encabezados, pero no debe cambiar el dato original sin una acción explícita.

---

## 5. Modelo de datos JSON

El frontend no debe depender de las coordenadas del Excel. El backend debe traducir las celdas al modelo de datos y devolver también metadatos de origen para poder guardar los cambios en la ubicación correcta.

### 5.1 Modelo de un registro

```json
{
  "recordKey": "row-13",
  "sourceRow": 13,
  "wasteName": "Aceite automotriz (CVE 1722)",
  "containerType": "Pipa",
  "quantityKg": 3500,
  "hazardCodes": {
    "C": false,
    "R": false,
    "E": false,
    "T": true,
    "Te": false,
    "Th": false,
    "Tt": false,
    "I": true,
    "B": false,
    "M": false
  },
  "generationArea": "TALLER",
  "entryDate": "2026-01-07",
  "exitDate": "2026-01-08",
  "nextManagementPhase": "TRANSPORTE / s/d",
  "serviceProviderName": "Manejo y Transporte de Residuos S.A. de C.V.",
  "authorizationNumber": "05-30-PS-1-333D-2020 / 05-27-PS-II-02D-09-2008",
  "manifestNumber": "114884 (G902)",
  "warnings": []
}
```

`recordKey` y `sourceRow` son metadatos de trabajo del interpretador; no son columnas nuevas del Excel. El archivo original no contiene un identificador único por registro. La clave inicial puede derivarse de la fila de origen y debe actualizarse cuando se inserten o compacten filas.

### 5.2 Modelo de una hoja mensual

```json
{
  "agencyId": "agency_id",
  "year": 2026,
  "month": 1,
  "sheetName": "Enero",
  "responsibleTechnicalName": null,
  "records": [],
  "layout": {
    "profile": "rp-v1",
    "dataStartRow": 13,
    "footerRow": 18,
    "recordsEndRow": 17,
    "templateSheetName": null
  },
  "drive": {
    "fileId": "google_drive_file_id",
    "version": "drive_version_or_revision",
    "modifiedTime": "ISO_DATE"
  },
  "warnings": []
}
```

### 5.3 Metadatos del libro anual

MongoDB debe conservar únicamente los metadatos necesarios para localizar y controlar el archivo, sin sustituir al Excel como fuente principal de los registros.

```json
{
  "agencyId": "agency_id",
  "documentType": "RP",
  "year": 2026,
  "googleDriveFileId": "google_drive_file_id",
  "googleDriveFolderId": "google_drive_folder_id",
  "templateFileId": "template_file_id",
  "templateVersion": 1,
  "lastModifiedBy": "user_id",
  "lastSyncAt": "ISO_DATE",
  "driveVersion": "drive_version_or_revision"
}
```

Los nombres y tipos definitivos deben adaptarse a los modelos y convenciones que ya existan en el backend.

---

## 6. Motor de interpretación de Excel

El interpretador será independiente de React y estará compuesto por procesos específicos.

### 6.1 Detección del libro y sus hojas

1. Abrir el archivo Excel descargado de Drive.
2. Enumerar todas las hojas.
3. Clasificar cada hoja como:
   - hoja mensual;
   - plantilla o copia de referencia;
   - hoja auxiliar/desconocida.
4. Reconocer los nombres de los meses en español, ignorando diferencias de mayúsculas, acentos y espacios laterales.
5. No asumir que una hoja es mensual únicamente por su posición dentro del libro.
6. No eliminar ni renombrar hojas que no sean mensuales.
7. Para nombres como `Enero 2026`, validar el año del nombre y el título de la hoja antes de clasificarla.

La detección de meses debe ser configurable para poder aceptar nombres como `Enero`, `enero`, `Enero 2026` o formatos equivalentes que se encuentren en archivos históricos.

### 6.2 Detección del diseño

La hoja debe pasar una validación estructural antes de extraer datos.

Comprobaciones mínimas:

- `C1` contiene el título esperado o un texto compatible con la bitácora RP.
- La fila 8 contiene los encabezados principales.
- La fila 12 contiene los códigos CPR en `F:O`.
- Los encabezados de columnas coinciden con el perfil RP esperado.
- La primera fila de datos corresponde a la fila 13.
- Se puede localizar el bloque de cierre.

La detección debe utilizar dos mecanismos complementarios:

1. **Coordenadas esperadas:** posiciones conocidas del formato.
2. **Validación por texto:** comparación de encabezados y etiquetas, normalizando acentos, mayúsculas, saltos de línea y espacios solo para comparar.

Si las coordenadas y los textos no coinciden, el interpretador debe devolver un error de estructura incompatible o una advertencia de revisión. No debe escribir cambios en una hoja cuya estructura no se haya reconocido.

### 6.3 Detección dinámica del bloque de cierre

No utilizar una fila fija para el cierre.

Procedimiento:

1. Buscar en la columna C, desde la fila 13 hacia abajo, una celda cuyo texto normalizado sea `Total`.
2. Verificar que en esa misma fila exista, dentro de la zona F:U, la etiqueta `Nombre del responsable técnico de la bitácora`.
3. La fila encontrada será `footerRow`.
4. El área de registros termina en `footerRow - 1`.
5. El nombre del responsable se recupera del área F:U situada en `footerRow + 1`.
6. Si el área está combinada, leer y escribir en la celda ancla superior izquierda del rango combinado.
7. Si falta la etiqueta o la fila de `Total`, detener la escritura y devolver un error de estructura no reconocida; no adivinar la posición.

La detección se debe apoyar en el texto, no en el rango utilizado de la hoja, porque un archivo puede conservar formato aplicado en filas que no contienen datos.

### 6.4 Extracción de registros

- Comenzar en la fila 13.
- Leer las columnas C:V de cada fila hasta llegar a `footerRow - 1`.
- No detener la lectura al encontrar una fila vacía.
- Una fila completamente vacía dentro de C:V se ignora como registro, pero no detiene el recorrido.
- Si una fila tiene al menos una celda con información, se recupera como registro, incluso si está parcialmente llenada.
- Los datos parciales se devuelven con sus campos vacíos y con advertencias cuando corresponda.
- No descartar registros por falta de nombre de residuo, cantidad, fechas u otros campos. La obligatoriedad final de esos campos se aplicará al guardar, según las reglas de validación que se definan.

### 6.5 Normalización de fechas

El archivo de ejemplo contiene fechas almacenadas como seriales de Excel. El proceso debe:

1. Detectar el valor y formato de la celda.
2. Convertirlo utilizando el sistema de fechas configurado en el libro.
3. Entregar al frontend una fecha ISO `YYYY-MM-DD`.
4. Al guardar, escribir una fecha real de Excel y no una cadena de texto.
5. Conservar el formato visual de fecha de la celda.

Si una celda contiene texto no interpretable como fecha, no debe corregirse automáticamente; se debe devolver el valor para revisión y advertir al usuario.

### 6.6 Resultado de la interpretación

El servicio debe devolver:

- datos del año, mes, agencia y hoja;
- lista de registros;
- nombre del responsable técnico;
- número de fila inicial;
- fila de cierre detectada;
- fila final disponible para datos;
- identificador y versión del archivo de Drive;
- advertencias de celdas o encabezados no reconocidos.

---

## 7. Gestión de años, archivos y meses

### 7.1 Organización lógica en Drive

La estructura recomendada es una carpeta de bitácoras RP dentro de la carpeta de cada agencia, con un archivo por año.

Ejemplo:

```text
Agencia/
└── Bitácoras RP/
    ├── Bitácora de RP 2026_KIA Saltillo.xlsx
    └── Bitácora de RP 2027_KIA Saltillo.xlsx
```

La carpeta y el archivo deben localizarse preferentemente mediante sus IDs de Google Drive guardados en MongoDB. El nombre del archivo sirve como convención de lectura y búsqueda secundaria, no como identificador único.

**Nombre sugerido para el archivo generado:**

`Bitácora de RP {año}_{sucursal}.xlsx`

En archivos nuevos, `{sucursal}` corresponde al nombre completo de la sucursal almacenado en `Agency.nombre`; no se debe sustituir por `fileNameCode`, que es una clave de nomenclatura.

El nombre definitivo debe ajustarse a la convención ya utilizada en Drive y evitar crear duplicados si ya existe un archivo registrado para esa agencia y año.

### 7.2 Matriz de comportamiento

| Estado | Acción |
|---|---|
| Existe el archivo anual y la hoja mensual | Descargar, interpretar y devolver registros. |
| Existe el archivo anual, pero no la hoja mensual | Duplicar la hoja base/plantilla, actualizar el título y guardar el nuevo mes. |
| No existe el archivo anual | Crear una copia del archivo maestro y preparar la hoja del mes solicitado. |
| El archivo anual registrado fue eliminado o está en la papelera de Drive | Crear un archivo anual de reemplazo desde la plantilla en la misma carpeta y marcar como faltante la referencia anterior. |
| Existe la hoja mensual y está vacía | Abrirla como formulario vacío; no volver a crearla. |
| Existe una hoja con nombre no mensual (`COPIA`, `Plantilla`, etc.) | Conservarla y excluirla de la lista de meses. |
| El archivo existe pero no tiene una hoja base reconocible | No crear una hoja improvisada; devolver error de plantilla no encontrada. |

### 7.3 Creación de un archivo anual

1. Comprobar si ya existe un archivo anual asociado a la agencia y al año.
2. Si no existe, copiar el archivo maestro de plantilla en la carpeta de la agencia.
3. Registrar el nuevo `fileId` en MongoDB.
4. Abrir la copia y localizar la hoja `Plantilla` o la hoja de referencia configurada.
5. Crear la hoja mensual solicitada duplicando la hoja de referencia.
6. Mantener la hoja base como referencia técnica del libro. No mostrarla como mes en la interfaz.
7. No borrar la hoja base durante la creación del mes.
8. Actualizar el título de la hoja mensual y guardar el libro.

### 7.4 Creación de un mes

1. Validar el año y el mes solicitados.
2. Buscar si la hoja mensual ya existe.
3. Si existe, abrirla; no duplicarla.
4. Si no existe, duplicar la hoja base configurada (`Plantilla` o una hoja de referencia reconocida).
5. Asignar el nombre del mes usando la convención de hojas existente.
6. Actualizar el título en `C1` sustituyendo `{mes}` y `{año}`.
7. Mantener la estructura, estilos, bordes, celdas combinadas, anchos, alturas y formatos.
8. Guardar el archivo anual existente.
9. Volver a interpretar la hoja recién creada para confirmar que puede ser leída por el mismo motor.
10. Ordenar las hojas mensuales de enero a diciembre y conservar las hojas auxiliares después de ellas.

No utilizar como plantilla una hoja mensual que ya tenga registros. Se debe utilizar siempre la hoja maestra o de referencia.

### 7.5 Convención del nombre de las hojas

Para archivos nuevos se recomienda utilizar los nombres de los meses en español, por ejemplo `Enero`, `Febrero`, etc., tal como aparece en el ejemplo de 2026.

El interpretador también debe reconocer variaciones históricas, como el mes acompañado del año, sin renombrar automáticamente las hojas existentes.

---

## 8. Crecimiento dinámico de la tabla

### 8.1 Principio general

El bloque `Total` y el responsable técnico debe permanecer visualmente debajo del último registro. En hojas nuevas se ocultan las filas de captura de la plantilla que no se utilizan; al agregar más registros, se vuelven a mostrar las filas necesarias, conservando el formato de la plantilla.

No se debe asumir que la tabla tiene diez filas para siempre. La plantilla actual reserva diez espacios, pero el archivo debe poder crecer cuando se necesiten más.

### 8.2 Agregar un registro

1. El frontend agrega el registro al arreglo JSON de la hoja.
2. Al guardar, el backend vuelve a comprobar la versión del archivo y reinterpreta la hoja para asegurar que la estructura no cambió.
3. Localiza `footerRow`.
4. Determina las filas de datos disponibles entre la fila 13 y `footerRow - 1`.
5. Si existe espacio suficiente, utiliza la siguiente fila de datos disponible.
6. Si no existe espacio, inserta una fila inmediatamente antes de `footerRow`.
7. Copia a la fila nueva el formato de una fila de datos válida: estilos, bordes, alineación, formato numérico, formato de fecha y altura.
8. Escribe los valores del registro en C:V.
9. Desplaza el bloque de cierre de manera que permanezca completo y en la misma secuencia lógica.
10. Oculta las filas de captura que queden vacías y muestra las filas ocupadas.
11. Actualiza `footerRow` y vuelve a validar la hoja.

### 8.3 Filas vacías intermedias

- La lectura no se detiene ante filas vacías.
- Para el guardado, se recomienda compactar los registros en orden desde la fila 13, sin dejar huecos entre registros, siempre que el usuario no solicite conservar deliberadamente la posición original.
- Antes de compactar, todos los datos de las filas interpretadas deben estar recuperados.
- Nunca se debe sobrescribir una fila que contenga información ajena al registro sin haberla identificado.

### 8.4 Eliminar un registro

La eliminación debe realizarse desde el arreglo de registros, no borrando indiscriminadamente la fila del Excel.

Al guardar:

1. Excluir el registro eliminado del arreglo final.
2. Escribir los registros restantes de forma consecutiva a partir de la fila 13.
3. Limpiar únicamente los valores de las filas de datos que ya no se utilizan.
4. Ocultar las filas de captura vacías y volver a mostrar las filas requeridas al crecer la lista.
5. Conservar el formato de las filas y desplazar o mantener el bloque de cierre según el tamaño final.
6. No limpiar ni modificar columnas o filas fuera del rango administrado por el módulo.

Este comportamiento evita dejar huecos innecesarios y reduce el riesgo de eliminar los estilos de la hoja.

### 8.5 Límites y protección

- Definir un límite técnico configurable para prevenir libros anormalmente grandes o peticiones maliciosas.
- No establecer un límite funcional de diez registros; diez es únicamente la capacidad inicial de la plantilla actual.
- Si se alcanza el límite técnico, devolver un error claro y no modificar el archivo.

---

## 9. Formulario en React

### 9.1 Objetivo de la interfaz

React debe presentar los datos como formularios y registros editables, no como una tabla horizontal extensa de veinte columnas.

El usuario debe poder abrir un mes, consultar sus registros, abrir uno para editarlo, agregar uno nuevo y guardar los cambios.

### 9.2 Distribución sugerida

**Encabezado mensual**

- Agencia.
- Año.
- Mes.
- Estado de sincronización/guardado.

**Información general**

- Nombre del responsable técnico de la bitácora.

**Listado de registros**

Cada registro se presenta como tarjeta o fila compacta con información resumida, por ejemplo:

- nombre del residuo;
- cantidad generada;
- área o proceso;
- fecha de ingreso y salida;
- estado de captura, si existen campos pendientes.

Al seleccionarlo, se abre el formulario de edición.

**Formulario del registro**

Se divide en cuatro grupos:

1. **Generación del residuo:** nombre, tipo de envase y cantidad.
2. **Características CPR:** C, R, E, T, Te, Th, Tt, I, B y M.
3. **Almacenamiento:** área/proceso, fecha de ingreso y fecha de salida.
4. **Manejo y prestador del servicio:** fase siguiente, razón social, autorización y manifiesto.

**Acciones**

- Agregar registro.
- Editar registro.
- Eliminar registro con confirmación.
- Guardar cambios.
- Consultar la vista del Excel original.

### 9.3 Comportamiento del formulario

- Al abrir un mes, cargar automáticamente los registros recuperados del Excel.
- Al editar un registro, precargar todos sus campos.
- Al agregar un registro, abrir el mismo formulario vacío.
- Mantener el estado de cambios pendientes hasta confirmar el guardado.
- Mostrar los errores de validación junto al campo correspondiente.
- Mostrar advertencias de datos históricos sin impedir su consulta.
- No modificar datos históricos únicamente por haber abierto el formulario.
- El responsable técnico se edita como información de la hoja, no como propiedad de cada registro.

### 9.4 Vista del Excel

Debe existir una opción para consultar el documento con su presentación original. Esta vista es de consulta y debe reflejar los datos guardados en Drive.

La edición estructurada se realiza desde el formulario. Si se integra un visor/editor Excel en React, no debe convertirse en una segunda fuente de verdad ni permitir cambios que el backend no pueda interpretar y validar.

---

## 10. Guardado, sincronización y recuperación

### 10.1 Fuente principal

El libro Excel de Google Drive es la fuente principal de los registros.

MongoDB almacena metadatos para localizar y controlar el archivo. No es necesario duplicar permanentemente todos los registros de la hoja en MongoDB para el funcionamiento inicial.

### 10.2 Guardado manual y automático

Se debe soportar:

- guardado manual mediante una acción visible;
- autoguardado con debounce, evitando enviar una petición por cada pulsación;
- indicador de cambios pendientes;
- indicador de guardado en curso;
- confirmación de guardado exitoso;
- mensaje de error y conservación de los cambios locales si falla la operación.

El intervalo de debounce debe ser configurable y probarse con el tamaño real de los libros. La operación de guardado debe enviar un conjunto coherente de cambios y no una secuencia de escrituras por campo.

### 10.3 Secuencia de guardado

1. React valida los datos que se van a enviar.
2. React envía el mes y el estado final de registros al backend.
3. El backend obtiene el libro y comprueba su versión actual en Drive.
4. Compara la versión actual con la versión que React recibió al cargar el mes.
5. Si el archivo cambió externamente, rechaza la escritura y solicita recargar o resolver el conflicto.
6. Si no cambió, descarga/abre la versión vigente y revalida la estructura de la hoja.
7. Aplica las modificaciones sobre el libro existente.
8. Actualiza el mismo archivo de Drive utilizando su `fileId`; no crea un archivo anual nuevo.
9. Obtiene la nueva versión y fecha de modificación.
10. Devuelve el resultado a React y actualiza el estado local.

### 10.4 Recuperación de cambios

Para evitar pérdida de cambios ante una interrupción:

- Mantener temporalmente un borrador local mientras existan cambios pendientes.
- Identificar el borrador por usuario, agencia, archivo, año y mes.
- Al volver a abrir la pantalla, comprobar si existe un borrador local más reciente que la última versión guardada.
- Permitir recuperar o descartar el borrador.
- El borrador nunca debe reemplazar automáticamente una versión del Excel sin mostrar el conflicto cuando el archivo haya cambiado externamente.

Si posteriormente se requiere recuperación entre dispositivos, agregar borradores temporales en MongoDB con expiración y control de versión. Estos borradores no sustituyen al Excel como documento oficial.

### 10.5 Concurrencia

Dos usuarios podrían editar la misma hoja al mismo tiempo.

Requisitos:

- Controlar la versión del archivo recibida durante la carga.
- Comparar la versión antes de escribir.
- Evitar la estrategia de descargar una versión antigua y sobrescribir el archivo actualizado por otra persona.
- Serializar las escrituras por archivo anual o por `fileId`.
- Si existe conflicto, conservar los cambios locales y ofrecer recargar el documento; no descartar cambios silenciosamente.
- Registrar el usuario y la fecha de cada guardado en la bitácora de auditoría existente, si está disponible.

### 10.6 Protección del formato

El guardado debe modificar los valores necesarios sin reconstruir desde cero el libro completo.

Debe conservar:

- celdas combinadas;
- bordes y rellenos;
- tipografías y alineaciones;
- anchos de columnas y alturas de filas;
- formatos de fecha y número;
- fórmulas existentes;
- impresión y configuración de página;
- hojas auxiliares y contenido ajeno al módulo.

Antes de seleccionar o actualizar la librería de Excel del backend, realizar pruebas de ida y vuelta con los dos archivos adjuntos. La librería debe demostrar que puede leer, duplicar hojas, insertar filas y guardar el libro sin perder los elementos que utiliza esta plantilla.

---

## 11. Arquitectura propuesta del backend

La implementación se debe adaptar a la estructura existente del backend Node.js/Express y a sus convenciones actuales.

Estructura lógica sugerida:

```text
rp-bitacora/
│
├── controllers/
│   └── rpBitacoraController.js
│
├── routes/
│   └── rpBitacoraRoutes.js
│
├── services/
│   ├── rpDriveService.js
│   ├── rpWorkbookService.js
│   ├── rpInterpreterService.js
│   ├── rpSheetService.js
│   ├── rpRecordService.js
│   └── rpTemplateService.js
│
├── interpreters/
│   ├── rpLayoutDetector.js
│   ├── rpDataExtractor.js
│   ├── rpDataNormalizer.js
│   └── rpDataWriter.js
│
├── schemas/
│   └── rpBitacoraSchema.js
│
└── constants/
    └── rpBitacoraConfig.js
```

### 11.1 Responsabilidades

| Módulo | Responsabilidad |
|---|---|
| `rpBitacoraController` | Recibir solicitudes, validar parámetros y devolver respuestas. |
| `rpBitacoraRoutes` | Declarar rutas HTTP y aplicar los middlewares existentes. |
| `rpDriveService` | Localizar, descargar, copiar y actualizar archivos de Drive. |
| `rpWorkbookService` | Abrir y administrar el libro completo. |
| `rpInterpreterService` | Coordinar detección, extracción y normalización. |
| `rpLayoutDetector` | Validar encabezados, columnas, fila inicial y bloque de cierre. |
| `rpDataExtractor` | Leer los valores de las celdas de una hoja. |
| `rpDataNormalizer` | Convertir valores de Excel al modelo JSON. |
| `rpDataWriter` | Escribir el arreglo final de registros y los datos generales. |
| `rpSheetService` | Localizar y administrar hojas mensuales. |
| `rpRecordService` | Aplicar altas, ediciones y bajas de registros. |
| `rpTemplateService` | Crear archivos y hojas desde la plantilla maestra. |
| `rpBitacoraSchema` | Definir validaciones y estructura de los datos. |
| `rpBitacoraConfig` | Configurar coordenadas, nombres, encabezados y límites. |

### 11.2 Perfil de estructura

No dispersar coordenadas y textos de encabezados por todos los servicios. Deben concentrarse en un perfil versionado, por ejemplo `rp-v1`.

El perfil debe definir:

- celda del título;
- fila de encabezados;
- fila CPR y sus códigos;
- primera fila de datos;
- columnas de los campos;
- texto de detección del cierre;
- columna de búsqueda de `Total`;
- texto de búsqueda del responsable;
- posición del nombre del responsable respecto a la etiqueta;
- hoja base de plantilla;
- formatos esperados.

Si el formato cambia en el futuro, se podrá agregar `rp-v2` sin sobrescribir las reglas necesarias para interpretar documentos antiguos.

### 11.3 Librería de manipulación de Excel

La librería del backend debe evaluarse por su capacidad real de:

- leer los valores y formatos de celdas;
- leer las combinaciones de celdas;
- copiar hojas dentro de un libro;
- insertar filas preservando estilos;
- conservar fórmulas y formatos;
- conservar hojas auxiliares;
- guardar el libro sin perder elementos del documento.

No asumir que el paquete de visor/editor utilizado en React sustituye al motor de lectura y escritura del backend. La prueba de compatibilidad debe hacerse con los dos archivos reales antes de fijar la dependencia definitiva.

---

## 12. API propuesta

Los nombres de rutas son sugeridos y deben adaptarse al prefijo y estilo REST existente.

### 12.1 Consultar años y meses disponibles

`GET /api/agencies/:agencyId/rp/bitacoras`

Respuesta esperada:

```json
{
  "agencyId": "agency_id",
  "years": [
    {
      "year": 2026,
      "fileId": "google_drive_file_id",
      "months": [
        { "month": 1, "name": "Enero", "exists": true, "hasRecords": true },
        { "month": 2, "name": "Febrero", "exists": true, "hasRecords": true }
      ]
    }
  ]
}
```

### 12.2 Abrir e interpretar un mes

`GET /api/agencies/:agencyId/rp/bitacoras/:year/:month`

Debe localizar o preparar el libro/hoja conforme a las reglas de creación, interpretar la hoja y devolver el modelo JSON, sus advertencias y la versión del archivo.

### 12.3 Asegurar la existencia de un mes

`POST /api/agencies/:agencyId/rp/bitacoras/:year/:month/ensure`

Uso: crear el archivo anual o la hoja mensual si hace falta. La operación debe ser idempotente: llamarla varias veces no debe crear archivos u hojas duplicados.

### 12.4 Guardar un mes

`PUT /api/agencies/:agencyId/rp/bitacoras/:year/:month`

Cuerpo sugerido:

```json
{
  "expectedDriveVersion": "version_received_when_loaded",
  "responsibleTechnicalName": "Nombre del responsable",
  "records": []
}
```

Respuesta sugerida:

```json
{
  "success": true,
  "fileId": "google_drive_file_id",
  "driveVersion": "new_version",
  "lastSyncAt": "ISO_DATE",
  "recordsSaved": 3,
  "footerRow": 18
}
```

La respuesta real debe incluir errores claros y códigos HTTP consistentes para:

- archivo no encontrado;
- plantilla no encontrada;
- estructura no compatible;
- validación fallida;
- conflicto de versión;
- error de Drive;
- error al procesar o escribir el Excel.

### 12.5 Seguridad

- Validar que el usuario tenga acceso a la agencia solicitada.
- Aplicar los permisos y roles existentes en EFCORE.
- No aceptar `fileId` arbitrarios del frontend sin comprobar que pertenecen a la agencia autorizada.
- Validar año, mes, tamaños de petición y cantidad máxima de registros.
- Mantener la conexión y credenciales de Google Drive exclusivamente en backend.

---

## 13. Validaciones y manejo de errores

| Caso | Comportamiento esperado |
|---|---|
| No se localiza el archivo anual | Crear copia del archivo maestro si la plantilla está configurada. |
| No se localiza el mes | Crear hoja desde plantilla. |
| Ya existe el mes | Abrirlo; no duplicarlo. |
| No se identifica el título | Marcar estructura no compatible. |
| No coinciden los encabezados | No escribir y reportar el encabezado discrepante. |
| No se encuentra `Total` | No adivinar el cierre; detener la escritura. |
| No se encuentra la etiqueta del responsable | Marcar estructura incompleta y solicitar revisión. |
| Hay filas vacías intermedias | Continuar la lectura hasta el cierre. |
| Hay un registro parcial | Recuperarlo y mostrar advertencias. |
| CPR contiene un valor distinto de X | Conservar el dato y marcarlo como no reconocido. |
| Fecha con valor no interpretable | Conservar el valor original y marcar advertencia. |
| Cantidad no numérica | No sustituir por cero; marcar validación. |
| Hay más registros que filas disponibles | Insertar filas antes del cierre. |
| Cambió el archivo en Drive | Rechazar el guardado y solicitar resolver conflicto. |
| Falla el guardado | Mantener los cambios locales y permitir reintentar. |
| Existe una hoja `COPIA` o `Plantilla` | Conservarla y no mostrarla como un mes. |

Los errores deben indicar el archivo, hoja, coordenada y causa cuando sea posible. No deben incluir credenciales ni tokens.

---

## 14. Reglas de integridad del documento

1. Nunca escribir fuera del rango de datos definido y del campo del responsable, salvo operaciones explícitas de creación de hoja o inserción de filas.
2. Nunca modificar las hojas auxiliares por el simple hecho de interpretar un libro.
3. No borrar hojas existentes.
4. No reemplazar el libro con una reconstrucción simplificada.
5. No escribir sobre la fila de cierre.
6. No usar una fila fija para el cierre.
7. No eliminar registros parcialmente llenados durante la lectura.
8. No convertir números de autorización o manifiesto a tipos numéricos.
9. No transformar fechas a texto dentro de Excel.
10. No calcular el total ni escribirlo en una celda hasta que se defina la ubicación y el criterio.
11. Guardar siempre sobre el `fileId` anual correspondiente, no crear un archivo nuevo por cada guardado.
12. Confirmar la nueva versión del archivo después de cada escritura.

---

## 15. Plan de desarrollo

El orden recomendado reduce riesgos: primero asegurar la interpretación y escritura del Excel, después desarrollar la interfaz.

| Etapa | Desarrollo | Entregable |
|---|---|---|
| 1 | Perfil `rp-v1` y modelo JSON | Esquema y mapeo de celdas centralizados. |
| 2 | Detector de estructura | Identificación de encabezados, CPR y cierre. |
| 3 | Extractor y normalizador | Lectura de los registros de archivos reales a JSON. |
| 4 | Pruebas con históricos | Evidencia de recuperación de Enero–Abril y meses vacíos de 2026. |
| 5 | Detector de años y meses | Clasificación de hojas mensuales y auxiliares. |
| 6 | Creación de archivos y hojas | Generación anual y mensual desde la plantilla. |
| 7 | Escritor de registros | Actualización de celdas, inserción y eliminación lógica. |
| 8 | Integración con Google Drive | Lectura y guardado en el mismo archivo. |
| 9 | Formulario React | Consulta y edición de registros y responsable técnico. |
| 10 | Guardado automático y recuperación | Debounce, borrador, control de versiones y manejo de conflictos. |
| 11 | Pruebas integrales | Validación de formato, datos, permisos y concurrencia. |

**Primer entregable obligatorio:** un servicio o script de prueba que abra los dos archivos de referencia, interprete correctamente sus hojas y genere un reporte JSON de lectura sin modificar los originales.

---

## 16. Casos de prueba obligatorios

### 16.1 Interpretación

- Leer la plantilla `Plantilla`.
- Leer la hoja `COPIA ` del archivo de ejemplo y clasificarla como auxiliar.
- Leer Enero y recuperar tres registros.
- Leer Febrero y recuperar dos registros.
- Leer Marzo y recuperar dos registros.
- Leer Abril y recuperar dos registros.
- Leer Mayo–Diciembre como hojas existentes sin registros.
- Recuperar los diez códigos CPR, incluidos los marcados y no marcados.
- Convertir correctamente las fechas seriales del archivo de ejemplo.
- Recuperar los números de autorización y manifiesto como texto.
- Detectar la fila de cierre variable.

### 16.2 Creación

- Crear un archivo anual cuando no exista.
- Crear un mes cuando el archivo anual ya exista.
- Intentar crear un mes que ya existe y comprobar que no se duplique.
- Crear un mes nuevo desde la hoja base, sin copiar registros históricos.
- Verificar que el título se actualice con mes y año.

### 16.3 Crecimiento y edición

- Agregar un registro en un mes con espacios disponibles.
- Agregar registros hasta superar las diez filas iniciales de la plantilla.
- Confirmar que el bloque de cierre se desplaza correctamente.
- Editar cada tipo de campo.
- Cambiar los diez códigos CPR.
- Eliminar un registro intermedio y comprobar que no queden datos residuales.
- Guardar con registros parcialmente llenados según las reglas de validación aprobadas.
- Confirmar que el responsable técnico se conserva y se actualiza en el área correcta.

### 16.4 Integridad y concurrencia

- Comparar el formato del libro antes y después de un guardado.
- Confirmar que las hojas no mensuales permanecen intactas.
- Simular que otro usuario modifica el archivo antes del guardado.
- Verificar que el sistema detecta el conflicto y no sobrescribe la versión externa.
- Simular error de Drive y comprobar que los cambios locales siguen disponibles.
- Confirmar que una segunda apertura después del guardado recupera los mismos datos.

---

## 17. Criterios de aceptación

El módulo se considera listo para uso cuando:

- Puede localizar el archivo anual de RP correcto para una agencia.
- Puede identificar hojas mensuales sin confundirlas con hojas auxiliares.
- Puede leer todos los registros de los archivos de referencia.
- Puede recuperar registros aunque existan filas vacías intermedias.
- Detecta dinámicamente la fila de cierre.
- Recupera y guarda el responsable técnico.
- Convierte fechas y códigos CPR correctamente.
- Permite agregar registros sin límite funcional de diez filas.
- Mantiene el bloque `Total` y el responsable debajo de los registros.
- Crea archivos y hojas desde la plantilla sin arrastrar datos de otros meses.
- Guarda sobre el mismo archivo de Drive.
- Detecta cambios externos antes de sobrescribir.
- Conserva el formato y las hojas auxiliares del libro.
- El formulario permite consultar, agregar, editar y eliminar registros.
- Los errores y advertencias son visibles y comprensibles.

---

## 18. Decisiones pendientes antes del cierre de implementación

Estos puntos no deben inventarse durante el desarrollo; deben quedar configurables o confirmarse con el responsable del formato.

### 18.1 Celda y cálculo del total

En los archivos revisados aparece la etiqueta `Total` en la columna C, pero no se observó una fórmula ni un resultado numérico claramente asociado.

Pendiente:

- confirmar si se debe calcular la suma de `quantityKg`;
- confirmar en qué celda debe mostrarse;
- confirmar si el total es por mes y si considera todos los registros.

Hasta entonces, conservar la etiqueta y cualquier contenido que ya exista, sin escribir un total nuevo.

### 18.2 Responsable técnico

La etiqueta aparece en la zona F:U, en la misma fila que `Total`; el valor debe leerse y escribirse una fila debajo.

Pendiente:

- confirmar si el nombre se captura en una celda combinada F:U o en otra combinación específica;
- confirmar si el nombre es propio de cada mes o si se debe proponer el último nombre capturado en meses anteriores.

Por seguridad, el valor debe almacenarse por hoja mensual. No copiar automáticamente el nombre de otro mes hasta que se confirme esa regla.

### 18.3 Nombre y ubicación del archivo anual

Confirmar la carpeta raíz de Drive. La búsqueda por nombre debe ser secundaria frente al ID de Drive almacenado.

### 18.4 Hoja base dentro del libro anual

La plantilla proporcionada contiene una hoja `Plantilla` y el archivo de ejemplo contiene una hoja `COPIA `. Confirmar si los libros nuevos deben conservar la hoja de referencia visible, oculta o con otro nombre. Mientras tanto, no eliminarla ni mostrarla como un mes.

### 18.5 Reglas de obligatoriedad

Definir qué campos serán obligatorios al guardar y cuáles pueden permanecer vacíos en registros históricos o nuevos.

La lectura debe seguir siendo tolerante con datos parciales, aunque las reglas de captura futura sean más estrictas.

---

## 19. Instrucción de implementación

Desarrollar el módulo por etapas, respetando esta especificación y las convenciones existentes del proyecto.

Antes de crear componentes de React:

1. Inspeccionar la estructura actual del backend y localizar los servicios existentes de Google Drive, autenticación, permisos y modelos de agencia.
2. Reutilizar esos servicios siempre que cubran las necesidades; evitar duplicar conexiones o mecanismos de autenticación.
3. Implementar el perfil `rp-v1` y el interpretador sin modificar los archivos originales.
4. Probar la lectura de ambos Excel de referencia y documentar el JSON resultante.
5. Implementar escritura sobre copias de prueba y comparar que el formato permanezca intacto.
6. Implementar creación de hojas y archivos.
7. Integrar la API con el formulario React.
8. Incorporar guardado automático, recuperación y control de concurrencia.

No pasar a la siguiente etapa si la anterior no supera sus pruebas. No reemplazar ni simplificar la estructura original del Excel para facilitar la implementación. El objetivo es adaptar el sistema al documento existente, no obligar al documento a adaptarse a una estructura nueva.
