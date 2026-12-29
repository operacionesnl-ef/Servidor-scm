# Nuevo motor de búsqueda y clasificación de archivos por agencia
## Especificación técnica y funcional – EFCORE

**Objetivo:** desarrollar un motor de búsqueda en Node.js que localice, identifique, clasifique y relacione archivos de Google Drive con las agencias registradas en MongoDB.

El motor no utilizará inteligencia artificial. Todas las decisiones se tomarán mediante reglas de programación, normalización de cadenas, expresiones regulares, coincidencias exactas, validaciones y prioridades configuradas.

---

# 1. Arquitectura general

El motor trabajará con dos carpetas raíz de Google Drive:

| Tipo | Carpeta raíz | Archivos admitidos |
|---|---|---|
| excelBitacoras | BITACORAS RP Y RME | `.xlsx` |
| pdfSoporte | SOPORTE (REMISION) | `.pdf` |

Las carpetas se recorrerán recursivamente, sin importar cuántos niveles de subcarpetas existan.

La identificación de la agencia dependerá principalmente del nombre del archivo y del catálogo de agencias de MongoDB.

## Flujo de procesamiento

1. Obtener las agencias registradas en MongoDB.
2. Obtener los IDs de las dos carpetas raíz de Google Drive.
3. Recorrer todos sus archivos y subcarpetas.
4. Aplicar los filtros de entrada.
5. Normalizar los nombres.
6. Identificar la agencia candidata.
7. Resolver coincidencias, alias y casos especiales.
8. Validar la razón social cuando sea PDF.
9. Identificar el periodo.
10. Detectar duplicados.
11. Resolver bitácoras repetidas por año.
12. Registrar resultados y archivos pendientes de revisión.
13. Guardar las relaciones en MongoDB.

El procesamiento debe ser independiente para cada archivo. Un archivo que no pueda clasificarse no debe detener los demás.

---

# 2. Filtro de entrada

Antes de intentar identificar una agencia, se debe determinar si el archivo pertenece a alguno de los dos grupos permitidos.

## 2.1 Bitácoras Excel

Condiciones obligatorias:

- Encontrarse dentro de `BITACORAS RP Y RME`.
- Extensión `.xlsx`.
- Los libros que indiquen explícitamente `RME` sin indicar `RP` se excluyen del guardado RP, pero la vista previa sí muestra la agencia candidata y su porcentaje para validar la relación.
- Los demás Excel de esta raíz se evalúan como candidatos RP, aunque el nombre no contenga `bitacora`; se reconoce el tipo por `RP`, `bitacora` o `residuos peligrosos`.
- Si no aparece ningún indicador de tipo, se sugiere la agencia pero el archivo queda en revisión y no se asigna automáticamente.
- Si el nombre contiene a la vez `RP` y `RME`, queda para revisión por módulo ambiguo.
- El nombre se normaliza sin acentos, en mayúsculas y con espacios y `_` como separadores antes de extraer tokens.
- Debe contener exactamente uno de los años permitidos: 2025, 2026 o 2027 para asignarse automáticamente. El año puede estar separado por `_`.

Ejemplos:

| Archivo | Resultado |
|---|---|
| Bitacora 2026 Honda Sendero.xlsx | Admitir |
| BITÁCORA 2025 Nissan La Fe.xlsx | Admitir |
| BitÃ¡cora de RP 2026_Nissan Linda Vista.xlsx | Admitir |
| RP 2026_HYUNDAI LAS TORRES.xlsx | Admitir |
| Bitacora 2026 2027 Honda.xlsx | Revisión |
| Bitacora de RME 2026 Honda.xlsx | Ignorar |
| Bitacora de RP y RME 2026 Honda.xlsx | Revisión: módulo ambiguo |
| BMW CLEBER.xlsx | Revisión: tipo y año no identificados; mostrar la agencia candidata sin asignar |
| Bitacora Honda 2024.xlsx | Ignorar |
| Bitacora Honda 2026.pdf | Ignorar |

Si aparecen dos años distintos, el archivo no debe asignarse automáticamente.
Si no aparece un año permitido, queda pendiente de revisión y puede mostrar
la mejor agencia candidata, pero no se le inventa un año. Un año fuera de
2025-2027 se ignora.

## 2.2 PDF de soporte

Condiciones obligatorias:

- Encontrarse dentro de `SOPORTE (REMISION)`.
- Extensión `.pdf`.
- Identificar un periodo mediante una carpeta, el nombre del archivo o ambos.

Ejemplos de carpetas:

- Septiembre 2026
- Octubre 2026
- Noviembre 2026
- Febrero 26
- Mayo 26

Los nombres completos y abreviaturas de los meses deben admitir acentos y
cualquier combinación de mayúsculas y minúsculas. Se aceptan años de dos o
cuatro dígitos; un año de dos dígitos se interpreta como `20xx`. Si Drive no
tiene una carpeta mensual, se puede obtener el periodo de etiquetas como
`ABR26` o `MAY26` en el nombre del archivo.

No se deben aceptar archivos PDF directamente en la raíz ni archivos que no
tengan un periodo identificable en carpeta o nombre.

**Importante:** el recorrido debe realizarse sobre todos los descendientes de la carpeta raíz, no solamente sobre sus carpetas inmediatas.

---

# 3. Normalización de nombres

Se implementará una función central de normalización que se utilizará tanto para los archivos como para las agencias y las razones sociales.

## 3.1 Limpieza inicial

Aplicar en este orden:

1. Convertir a mayúsculas.
2. Eliminar acentos y reparar caracteres acentuados mal codificados.
3. Eliminar caracteres de acentuación aislados, incluyendo `´`.
4. Normalizar signos y separadores.
5. Convertir guiones, guiones bajos y signos de puntuación en espacios.
6. Eliminar espacios repetidos.
7. Eliminar espacios al inicio y al final.

Ejemplo:

`S_VALOR M TOYOYA FLETEROS 88472 6-10-26`

Resultado normalizado:

` s valor m toyoya fleteros 88472 6 10 26`

## 3.2 Diccionario de alias

Aplicar las siguientes equivalencias:

| Alias detectado | Equivalencia |
|---|---|
| lyp | laminado y pintura (se conserva como token canónico `LYP` para comparar el nombre completo o su abreviatura) |
| yp | y pintura |
| kai | KIA |
| bwm | BMW |
| zeeker | ZEEKR |
| sem | seminuevos |
| barargan | Barragán |
| Plaza Auto | Plaza Automotores |
| gpe | guadalupe |
| gpe2q | guadalupe 2Q |
| vazconcelos | vasconcelos |
| carr | carretera |
| lindavista | linda vista |
| nave1 | nave 1 |
| nave2 | nave 2 |
| nave3 | nave 3 |
| lexxus | lexus |
| toyoya | toyota |
| fletero | fleteros |
| uni | universidad |
| pape | Monclova (sucursal KIA) |

Las variantes `LAMINADO YP`, `LAMINADO Y P`, `LAMINADOYP`, `LAMINAOD YP`
y `LAMINAOYP` se normalizan al token canónico `LYP`. `YP` aislado conserva
su significado de `Y PINTURA`; se interpreta como `LYP` cuando aparece
asociado a una variante de `LAMINADO`.

Los alias deben aplicarse como palabras completas, no como coincidencias parciales.

Ejemplo:

`TOYOYA FLETEROS` → `TOYOTA FLETEROS`

`NAVE2` → `NAVE 2`

No se debe modificar indiscriminadamente el nombre original del archivo. La normalización es exclusivamente para las búsquedas y comparaciones.

Se deben conservar siempre:

- Nombre original.
- Nombre normalizado.
- Nombre con alias aplicados.

---

# 4. Catálogo de agencias

El catálogo principal será MongoDB.

Cada agencia deberá aportar, como mínimo:

- `agencyId`
- `nombre`
- `marca`
- `sucursal`
- `entidadFederativa`
- `razonSocial`

Los campos `marca` y `sucursal` deben utilizarse para generar una estructura de búsqueda normalizada.

Se recomienda construir el catálogo una sola vez al comenzar una ejecución.

No se debe depender de que el nombre comercial de una agencia coincida exactamente con el nombre de su razón social.

## 4.1 Marcas propias

Las siguientes categorías deben tratarse como marcas independientes:

- Seminuevos.
- Nave 1.
- Nave 2.
- Nave 3.
- Las demás naves registradas como agencias propias.

Tienen prioridad sobre una marca comercial que pudiera aparecer dentro del mismo nombre.

Ejemplo:

`Taller LyP Nave 2`

Debe buscar primero la agencia cuya marca o denominación propia corresponda a `Nave 2`, en lugar de intentar asignarla a una agencia de otra marca.

## 4.2 Coincidencia marca + sucursal

Esta será la regla principal.

Se deberá identificar la marca y la sucursal y buscar una coincidencia exacta contra el catálogo.

Ejemplos:

| Nombre detectado | Agencia esperada |
|---|---|
| TOYOTA SENDERO | Toyota Sendero |
| NISSAN LA FE | Nissan La Fe |
| NISSAN GUADALUPE | Nissan Guadalupe |
| BMW CALZADA | BMW Calzada |
| TOYOTA FLETEROS | Toyota Fleteros |

No utilizar coincidencias parciales para decidir entre sucursales.

Por ejemplo, encontrar `NISSAN` no es suficiente para seleccionar automáticamente Nissan La Fe.

## 4.3 Marca única

Cuando el nombre no contiene sucursal, se permitirá asignar por marca solamente si existe una única agencia registrada para esa marca.

Ejemplos:

- BMW: si solamente existe una agencia BMW, se asigna.
- Lexus: si solamente existe una agencia Lexus, se asigna.

Si existen varias agencias de una marca, se requiere identificar su sucursal.

## 4.4 Prioridad por estado

Cuando existan agencias con la misma marca y sucursal en diferentes estados:

1. Buscar coincidencia de ciudad o estado en el nombre.
2. Si se identifica una ubicación, seleccionar la agencia compatible.
3. Si no existe ninguna ubicación explícita, dar prioridad a Nuevo León.
4. Si todavía existen varias candidatas, enviar a revisión.

No utilizar Nuevo León para resolver automáticamente una coincidencia ambigua que tenga información geográfica contradictoria.

## 4.5 Casos especiales obligatorios

Estos casos deben configurarse como reglas explícitas:

| Nombre detectado | Agencia asignada |
|---|---|
| HONDA TAMPICO | HONDA Miramar |
| HONDA SALTILLO Y LYP | HONDA Saltillo y LYP |
| GEELY VASCONCELOS | ZEEKR Geely Vasconcelos |

Las reglas especiales deben tener prioridad sobre la identificación genérica.

La tabla debe ser configurable para agregar futuros casos sin modificar la lógica principal.

---

# 5. Identificación de agencia y resolución de ambigüedades

La función principal será:

`identifyAgency(fileName, agencies, fileType)`

Debe devolver uno de estos resultados:

- `matched`: una agencia identificada.
- `ambiguous`: más de una agencia candidata.
- `not_found`: ninguna agencia candidata.

La búsqueda debe seguir este orden:

1. Normalizar a mayúsculas, quitar acentos y separar tokens por espacios, `_` y puntuación.
2. Aplicar alias, incluidos los alias de varias palabras como `L&P`.
3. Identificación de marcas propias.
4. Aplicación de casos especiales.
5. Identificación de marca comercial.
6. Identificación de sucursal.
7. Comparación exacta marca + sucursal.
8. Si no existe coincidencia exacta, comparar tokens de marca y sucursal con el catálogo y calcular una puntuación porcentual; ponderar marca al 35% y sucursal al 65%.
9. Resolver por ubicación las candidatas con mayor puntuación.
10. Asignar por similitud solo si la candidata única con mayor puntuación supera 75%.

Para agencias cuyo nombre termina con una ubicación, quitar ese sufijo del
nombre base y de los tokens de sucursal, aunque el campo `ciudad` del catálogo
esté vacío. Las terminaciones confirmadas actualmente son `MONTERREY`,
`SAN NICOLAS`, `SAN PEDRO`, `GUADALUPE` y `SALTILLO`; la ubicación seguirá
disponible para desambiguar cuando también aparezca en el archivo. No quitar
una ubicación si eso elimina la marca o deja la agencia sin sucursal:
`Nissan Linda Vista MONTERREY` se compara como marca `Nissan` y sucursal
`Linda Vista`, mientras que `KIA Saltillo` conserva `Saltillo` como sucursal.
Si el nombre contiene `Nave 1`, `Nave 2`, etc. y existe una sola agencia
registrada para esa nave, la nave tiene prioridad como marca propia aunque el
archivo no incluya la marca comercial.

**Regla fundamental:** mantener las coincidencias exactas y reglas especiales; la coincidencia difusa solo asigna una candidata única con puntuación superior a 75%. Los empates, puntuaciones de 75% o inferiores y las ambigüedades geográficas quedan pendientes. El CSV debe mostrar la mejor puntuación y las agencias candidatas para facilitar la revisión.

Si no existe una coincidencia inequívoca, el archivo debe quedar pendiente de revisión.

---

# 6. Validación de razón social para PDF

Además de identificar la agencia por el nombre y la ruta del archivo, los PDF
requieren una segunda validación cuando el catálogo y el nombre/ruta permiten
identificar una razón social.

La razón social puede aparecer en una carpeta o en el nombre del archivo. Se
utiliza para acotar las agencias de esa empresa; la sucursal todavía debe
coincidir con el catálogo antes de asignar el archivo.

Proceso:

1. Identificar la agencia mediante el nombre del PDF.
2. Obtener su `razonSocial` desde MongoDB.
3. Buscar la razón social en los segmentos de carpeta y el nombre del PDF.
4. Normalizar ambos valores.
5. Compararlos utilizando las equivalencias permitidas.
6. Si son compatibles, continuar.
7. Si no son compatibles, enviar a revisión.

No utilizar la razón social para asignar una sucursal por sí sola. Si aparece
una razón social incompatible con la agencia identificada, enviar a revisión;
si no hay razón social reconocible en la ruta o el nombre, no marcar una
incompatibilidad por falta de ese dato.

La comparación debe admitir diferencias de acentos, signos, espacios y alias, pero no debe aceptar automáticamente razones sociales diferentes por compartir algunas palabras.

Al comparar razones sociales, quitar sufijos societarios como `S.A. de C.V.`
o `S. de R.L. de C.V.`. Aceptar un nombre de carpeta corto cuando sea un
fragmento completo y consecutivo de la razón social canónica, por ejemplo
`LAMINADO Y PINTURA` dentro de `LAMINADO Y PINTURA CLEBER`.

---

# 7. Identificación del periodo

## 7.1 Bitácoras

El año se obtiene exclusivamente del nombre del archivo.

Formatos admitidos:

- 2025
- 2026
- 2027

No se debe intentar obtener el año desde la fecha de modificación de Google Drive.

Cada bitácora corresponde a una agencia y un año.

No tiene mes.

## 7.2 PDF

El periodo se obtiene primero de la carpeta y, si falta allí, del nombre del
PDF. Se aceptan meses completos o abreviados y años de dos o cuatro dígitos.
Por ejemplo, `FEBRERO 26`, `MAYO 26`, `ABR26` y `MAY26` representan febrero o
mayo de 2026. Si una carpeta contiene solamente el mes, se usa el año de otra
carpeta de la ruta o de una fecha válida del archivo.

Ejemplo:

`SOPORTE (REMISION)/Razón Social/Octubre 2026/archivo.pdf`

Periodo:

`2026-10`

Posteriormente se debe buscar una fecha en el nombre del archivo.

Formatos admitidos:

`d-m-aa` y `ddmmaa`

Ejemplos:

- 6-10-26
- 19-11-26
- 26-10-26
- 190626
- 020126

Las fechas compactas se interpretan como día, mes y año (`190626` =
`2026-06-19`).

La fecha debe validarse como una fecha real.

### Validación cruzada

La fecha del nombre debe coincidir con el mes y año de la carpeta.

| Carpeta | Fecha del archivo | Resultado |
|---|---|---|
| Octubre 2026 | 6-10-26 | Aceptar |
| Octubre 2026 | 26-10-26 | Aceptar |
| Octubre 2026 | 19-11-26 | Revisión |
| Noviembre 2026 | 4-11-26 | Aceptar |

Si no coinciden, el archivo no debe asignarse.

### PDF sin fecha

Si el nombre no contiene una fecha válida:

- Se conserva el periodo de la carpeta.
- El campo `fecha` queda vacío o `null`.
- El archivo puede asignarse si las demás validaciones son correctas.

No se debe inventar una fecha utilizando `createdTime` o `modifiedTime`.

---

# 8. Identificación de folios

En los PDF, el folio es el último número identificable antes de la fecha,
aunque haya texto entre ambos.

Ejemplos:

| Archivo | Folio |
|---|---|
| S_VALOR M TOYOYA FLETEROS 88472 6-10-26 | 88472 |
| S_INNOVACION M BMW 103779 19-11-26 | 103779 |
| S_VALOR MP TOYOTA SENDERO 98591 4-11-26(1) | 98591 |

La extracción debe realizarse antes de la fecha.

El sufijo `(1)` no forma parte del folio.

Si no hay fecha diaria, se puede extraer un folio con formato `COT` más
dígitos, por ejemplo `COT629`; no se debe inferir el folio de otros números
del nombre.

Si no existe un número identificable antes de la fecha, el archivo debe marcarse para revisión por folio no identificado.

---

# 9. Detección de duplicados

## 9.1 Duplicados de PDF

La combinación para detectar duplicados será:

`agencyId + folio + fecha`

Se deben comparar todos los archivos del mismo periodo.

Reglas:

1. Si existe un archivo sin `(1)` y otro con `(1)`, conservar el que no tiene `(1)`.
2. Marcar el archivo con `(1)` como duplicado.
3. No guardar el duplicado en el arreglo de soportes.
4. Conservar el registro del archivo duplicado para auditoría.

Ejemplo:

| Archivo | Resultado |
|---|---|
| S_VALOR M TOYOTA SENDERO 98591 4-11-26.pdf | Conservar |
| S_VALOR M TOYOTA SENDERO 98591 4-11-26(1).pdf | Duplicado |

Si aparecen varios archivos con el mismo folio y fecha sin `(1)`, no seleccionar arbitrariamente. Enviar el grupo a revisión.

La marca `(1)` debe detectarse como sufijo de duplicado y no como parte del nombre o del folio.

## 9.2 Duplicados de bitácoras

La combinación será:

`agencyId + año`

Si existen varias bitácoras:

- Comparar `modifiedTime`.
- Conservar la más recientemente modificada.
- Marcar las anteriores como reemplazadas.
- No agregar varias bitácoras al mismo año.

Ejemplo:

| Archivo | modifiedTime | Resultado |
|---|---|---|
| Bitacora Honda 2026.xlsx | 10/12/2026 09:00 | Reemplazada |
| Bitacora Honda 2026 actualizado.xlsx | 10/12/2026 10:30 | Conservar |

Si dos archivos tienen el mismo `modifiedTime`, el caso debe quedar identificado para revisión, evitando una selección arbitraria.

---

# 10. Idempotencia y reejecución

La identificación del archivo en Google Drive debe realizarse mediante su ID.

El `driveId` será el identificador único de cada archivo.

Antes de insertar una relación:

1. Buscar si el `driveId` ya existe en la agencia.
2. Si existe, comprobar si corresponde a la misma relación.
3. Si la relación no cambió, no realizar ninguna operación.
4. Si cambió la información de clasificación, actualizar la relación correspondiente.
5. Si ya no es válido, registrar el cambio para su revisión.

La ejecución repetida del motor no debe producir:

- Bitácoras repetidas.
- PDF repetidos.
- Relaciones duplicadas.
- Registros adicionales innecesarios.

La búsqueda debe ser incremental cuando sea posible, pero debe permitir una reconstrucción completa bajo demanda.

---

# 11. Estructura de almacenamiento en MongoDB

Los archivos se almacenarán dentro del documento de cada agencia.

## 11.1 Bitácoras

Ruta:

`archivos.bitacoras.{año}`

Ejemplo:

```javascript
archivos: {
  bitacoras: {
    "2026": {
      driveId: "ID_DRIVE",
      nombre: "Bitacora 2026 Honda Sendero.xlsx",
      ruta: "BITACORAS RP Y RME/Honda/Bitacora 2026.xlsx"
    }
  }
}
```

Solo puede existir una bitácora vigente por agencia y año.

## 11.2 Soportes PDF

Ruta:

`archivos.soportes.{año-mes}[]`

Ejemplo:

```javascript
archivos: {
  soportes: {
    "2026-10": [
      {
        driveId: "ID_DRIVE_1",
        nombre: "S_VALOR M TOYOTA SENDERO 98591 4-11-26.pdf",
        ruta: "SOPORTE (REMISION)/Razon Social/Octubre 2026/archivo.pdf",
        fecha: "2026-10-04",
        folio: "98591"
      }
    ]
  }
}
```

Cada periodo puede contener múltiples soportes.

No sustituir los PDF anteriores cuando se encuentre uno nuevo.

La inserción debe comprobar el `driveId` antes de agregar un elemento.

---

# 12. Archivos pendientes de revisión

Los archivos que no cumplan todas las reglas deben conservarse en un registro de revisión independiente.

Se recomienda crear una colección:

`archivos_revision_motor`

Estructura sugerida:

```javascript
{
  driveId: "ID_DRIVE",
  nombre: "archivo.pdf",
  ruta: "ruta/completa/archivo.pdf",
  tipo: "pdfSoporte",
  estado: "pendiente",
  motivo: "AGENCIA_AMBIGUA",
  candidatos: [],
  datosDetectados: {
    agencia: null,
    folio: null,
    fecha: null,
    periodo: null
  },
  fechaRevision: null,
  fechaDeteccion: new Date(),
  ejecucionId: "ID_EJECUCION"
}
```

## Motivos de revisión

| Código | Descripción |
|---|---|
| AGENCIA_NO_IDENTIFICADA | No se encontró una agencia compatible |
| AGENCIA_AMBIGUA | Existen varias agencias candidatas |
| AGENCIA_SIMILITUD_INSUFICIENTE | La mejor candidata no supera 75% |
| RAZON_SOCIAL_INCOMPATIBLE | La carpeta no corresponde a la razón social |
| PDF_EN_RAIZ | El PDF está directamente en la carpeta raíz |
| PERIODO_NO_IDENTIFICADO | No se encontró un periodo válido |
| FECHA_NO_COINCIDE | La fecha no coincide con la carpeta |
| FECHA_INVALIDA | La fecha no es válida |
| FOLIO_NO_IDENTIFICADO | No se pudo obtener el folio |
| BITACORA_ANIO_AMBIGUO | Se detectaron varios años |
| BITACORA_ANIO_NO_IDENTIFICADO | No se encontró año; requiere revisión sin asignación automática |
| MODULO_DOCUMENTAL_AMBIGUO | El nombre indica RP y RME |
| DUPLICADO_PDF | El archivo está duplicado |
| BITACORA_REEMPLAZADA | Existe una bitácora más reciente |
| DUPLICADO_SIN_PRIORIDAD | Existen duplicados sin criterio de selección |

Los archivos ignorados por no cumplir el filtro de entrada no necesitan generar registros de revisión.

Los archivos duplicados y reemplazados deben tener un registro de auditoría, aunque no se asignen como archivos vigentes.

---

# 13. Organización del código

Se recomienda separar las responsabilidades en módulos independientes.

```text
motorArchivos/
│
├── index.js
│
├── config/
│   ├── carpetasRaiz.js
│   ├── alias.js
│   ├── casosEspeciales.js
│   └── reglas.js
│
├── services/
│   ├── driveScanner.js
│   ├── agencyCatalog.js
│   ├── fileClassifier.js
│   ├── agencyMatcher.js
│   ├── periodParser.js
│   ├── folioParser.js
│   ├── duplicateResolver.js
│   ├── fileReview.js
│   └── agencyFileStorage.js
│
├── utils/
│   ├── normalizeText.js
│   ├── pathUtils.js
│   └── dateUtils.js
│
└── reports/
    └── executionReport.js
```

## Responsabilidad de cada módulo

**index.js**

Coordina las ejecuciones del motor.

**driveScanner.js**

Recorre las dos carpetas raíz, obtiene los archivos y subcarpetas recursivamente y conserva sus metadatos.

**agencyCatalog.js**

Obtiene las agencias de MongoDB y construye el catálogo normalizado.

**fileClassifier.js**

Determina si un archivo es bitácora, PDF o debe ignorarse.

**agencyMatcher.js**

Identifica la agencia, aplica alias, marcas propias, sucursales y casos especiales.

**periodParser.js**

Obtiene el año de las bitácoras y el periodo de los PDF.

**folioParser.js**

Extrae el folio de los PDF.

**duplicateResolver.js**

Resuelve duplicados de PDF y bitácoras.

**fileReview.js**

Registra los archivos pendientes de revisión y sus motivos.

**agencyFileStorage.js**

Actualiza las relaciones dentro de los documentos de agencias.

**executionReport.js**

Genera estadísticas y resultados de cada ejecución.

---

# 14. Metadatos necesarios de Google Drive

El motor debe solicitar los siguientes campos:

```javascript
{
  id,
  name,
  mimeType,
  modifiedTime,
  createdTime,
  parents,
  webViewLink
}
```

Los campos esenciales son:

- `id`: identificación única del archivo.
- `name`: nombre original.
- `mimeType`: identificación del tipo de archivo.
- `modifiedTime`: selección de la bitácora más reciente.
- `parents`: recorrido y reconstrucción de la ruta.

La ruta completa debe reconstruirse utilizando los IDs de las carpetas superiores.

No depender exclusivamente de un campo `folderPath` proporcionado por una función externa.

Para evitar consumo excesivo de Google Drive API, se recomienda:

- Utilizar paginación.
- No descargar los archivos durante la clasificación.
- Trabajar con metadatos.
- Construir un índice de carpetas por ID.
- Evitar consultar individualmente cada carpeta cuando ya se tienen sus descendientes.
- Implementar reintentos ante errores temporales.
- Registrar el estado de cada recorrido.

---

# 15. Reglas de ejecución y seguridad de datos

El motor debe contar con dos modalidades.

## Modo de prueba

No modifica MongoDB.

Realiza todo el procesamiento y genera un reporte de resultados.

Permite verificar:

- Agencias identificadas.
- Archivos sin agencia.
- Archivos ambiguos.
- Periodos detectados.
- Folios extraídos.
- Duplicados.
- Bitácoras reemplazadas.
- Razones de revisión.

## Modo de ejecución

Realiza las modificaciones en MongoDB.

Antes de guardar:

1. Validar nuevamente los resultados.
2. Comprobar que los archivos siguen existiendo.
3. Verificar los `driveId`.
4. Resolver los duplicados.
5. Aplicar actualizaciones de forma controlada.

Las operaciones de almacenamiento deben ser idempotentes.

Se recomienda procesar en lotes y registrar errores por archivo, evitando que una falla individual detenga toda la ejecución.

---

# 16. Casos de prueba obligatorios

Los siguientes casos deben convertirse en pruebas automatizadas.

## Bitácoras

| Entrada | Resultado esperado |
|---|---|
| Bitacora 2026 - Sucursal Nissan La Fe | Nissan La Fe / 2026 |
| Bitacora 2025 - Honda Saltillo y LYP | Honda Saltillo y LYP / 2025 |
| Bitacora 2026 - Sucursal HONDA Tampico | HONDA Miramar / 2026 |
| Bitacora 2026 - Taller LyP Nave 2 | Taller LyP Nave 2 / 2026 |
| Dos bitácoras de Nissan La Fe 2026 | Gana la más reciente |
| Bitácora con dos años diferentes | Revisión |
| Bitácora sin año | Revisión: sugerir agencia, sin asignar año |

## PDF

| Entrada | Resultado esperado |
|---|---|
| S_VALOR M TOYOYA FLETEROS 88472 6-10-26 | Toyota Fleteros / octubre 2026 |
| s_AUTOTAL NISSAN GPE 95770 26-10-26 | Nissan Guadalupe / octubre 2026 |
| S_INNOVACION M BMW 103779 19-11-26 | BMW Calzada / noviembre 2026 |
| S_VALOR MP LEXXUS 88756 | Lexus Monterrey / octubre 2026 / sin fecha |
| S_VALOR M TOYOTA SENDERO 98591 4-11-26(1) | Duplicado si existe el original |
| GEELY VASCONCELOS | ZEEKR Geely Vasconcelos, si supera las validaciones restantes |

## Pruebas adicionales

También se deben probar:

1. Archivos dentro de subcarpetas de varios niveles.
2. Diferencias de acentos y caracteres especiales.
3. Alias concatenados y separados.
4. Marcas con varias sucursales.
5. Marcas con una sola agencia.
6. Agencias con la misma marca y sucursal en distintos estados.
7. PDF con fecha inválida.
8. PDF con fecha de otro mes.
9. PDF con razón social incorrecta.
10. Varios PDF del mismo folio y fecha.
11. Dos bitácoras con distinto `modifiedTime`.
12. Dos bitácoras con el mismo `modifiedTime`.
13. Reejecución completa sin generar registros adicionales.
14. Archivos que cambian de nombre o ubicación.
15. Archivos nuevos que no estaban presentes en las 313 muestras originales.

---

# 17. Reporte de ejecución

Cada ejecución debe generar un resumen.

Ejemplo:

```javascript
{
  ejecucionId: "20261210-001",
  inicio: Date,
  fin: Date,
  estado: "completada",

  escaneo: {
    totalBitacoras: 0,
    totalPDF: 0,
    ignorados: 0
  },

  clasificacion: {
    agenciasIdentificadas: 0,
    bitacorasAsignadas: 0,
    soportesAsignados: 0,
    agenciasAmbiguas: 0,
    agenciasNoIdentificadas: 0
  },

  duplicados: {
    pdf: 0,
    bitacorasReemplazadas: 0
  },

  revision: {
    pendientes: 0,
    errores: 0
  }
}
```

Los valores son contadores de ejecución, no datos precargados.

---

# 18. Orden recomendado de desarrollo

Para evitar implementar todo al mismo tiempo, desarrollar en estas etapas:

### Etapa 1. Escaneo de Google Drive

- Configurar las dos carpetas raíz.
- Recorrer todos sus descendientes.
- Obtener metadatos y rutas.
- Aplicar filtros de entrada.
- Generar un listado de archivos admitidos.

### Etapa 2. Normalización y catálogo

- Crear la función de normalización.
- Configurar los alias.
- Obtener las agencias de MongoDB.
- Construir el catálogo normalizado.
- Configurar las marcas propias.

### Etapa 3. Identificación de agencias

- Crear el identificador de marca.
- Crear el identificador de sucursal.
- Implementar coincidencias exactas.
- Implementar prioridades por estado.
- Implementar casos especiales.
- Crear resultados de coincidencia, ambigüedad y ausencia.

### Etapa 4. Identificación de periodos y folios

- Extraer años de bitácoras.
- Identificar mes y año de carpetas PDF.
- Validar fechas de nombres.
- Extraer folios.
- Validar razones sociales.

### Etapa 5. Duplicados

- Resolver bitácoras por `modifiedTime`.
- Detectar duplicados PDF.
- Implementar prioridades de conservación.
- Registrar reemplazos y duplicados.

### Etapa 6. Almacenamiento

- Crear estructura `archivos.bitacoras`.
- Crear estructura `archivos.soportes`.
- Implementar comprobación por `driveId`.
- Implementar actualizaciones sin duplicaciones.
- Crear colección de revisión.

### Etapa 7. Pruebas y puesta en producción

- Ejecutar en modo de prueba.
- Comparar resultados contra las 313 relaciones conocidas.
- Corregir alias y casos especiales.
- Probar archivos nuevos.
- Ejecutar una segunda vez para comprobar idempotencia.
- Habilitar el modo de ejecución.

---

# 19. Criterios de aceptación

El motor se considerará listo cuando cumpla lo siguiente:

- Recorra las dos carpetas raíz independientemente de la profundidad.
- Identifique únicamente los dos tipos de archivo permitidos.
- Clasifique mediante reglas de código, sin IA.
- Identifique correctamente las agencias del catálogo.
- No asigne archivos con coincidencias ambiguas.
- Valide la razón social de los PDF.
- Detecte correctamente los periodos.
- Extraiga folios y fechas cuando existan.
- Conserve todos los PDF válidos de cada periodo.
- Seleccione la bitácora más recientemente modificada.
- Detecte duplicados.
- No duplique archivos al volver a ejecutarse.
- Registre los archivos que requieren revisión.
- Permita ejecutar pruebas sin modificar MongoDB.

**Resultado esperado:** cada agencia tendrá sus bitácoras organizadas por año y sus soportes PDF organizados por mes, con relaciones verificables mediante los IDs originales de Google Drive.

---

# 20. Consideraciones importantes para el desarrollo

1. Las 313 relaciones originales son una muestra de validación, no una lista cerrada de archivos.
2. Los alias deben mantenerse en configuración, separados del código principal.
3. Los casos especiales deben poder ampliarse sin modificar el algoritmo de coincidencia.
4. La identificación de agencias debe basarse en el catálogo actualizado de MongoDB.
5. Los archivos sin coincidencia inequívoca nunca deben asignarse automáticamente.
6. La fecha de modificación solo determina cuál bitácora gana; no determina el periodo documental.
7. Los PDF no deben sobrescribirse entre sí por compartir agencia y mes.
8. El motor debe distinguir entre archivos nuevos, archivos modificados, duplicados y archivos que ya fueron procesados.
9. El reporte de ejecución debe permitir rastrear por qué se asignó o rechazó cada archivo.
10. La lógica de clasificación debe ser independiente de la interfaz de React.

**Prioridad de implementación:** primero conseguir una identificación confiable de agencia y periodo en modo de prueba. El almacenamiento en MongoDB debe implementarse después de validar los resultados.