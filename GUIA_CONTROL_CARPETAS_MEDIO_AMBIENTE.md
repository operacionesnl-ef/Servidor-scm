# Control de carpetas Medio Ambiente — Guía de uso e implementación

Plantilla de salida (la tuya, copiada sin cambios): `src/formatosGeneradores/medioAmbiente/templates/Control Carpeta Medio Ambiente_Plantilla.xlsx`

Estructura de la plantilla (hoja `Hoja1`): fila 1 = encabezados (azul `002060`, categorías en vertical 90°, alto 102); **fila 2 = fila modelo** con los marcadores `{estado}`, `{ciudad}`, `{sucursal}` y `0` en D:O; semáforo (icon set) en `D2:O2` con 0 = rojo, ≥0.1 = ámbar, 1 = verde (`NA` no lleva icono). El generador clona la fila 2 por cada sucursal y amplía el semáforo y el autofiltro.

## 1. Estructura de Drive

```
MEDIO AMBIENTE                     <- URL que se captura en el panel
└─ MARCA
   └─ CIUDAD
      ├─ COA ESTATAL
      ├─ COA FEDERAL
      ├─ ESTUDIO DESCARGA DE AGUA RESIDUAL
      ├─ LICENCIA DE USO DEL SUELO
      ├─ PERMISO DESCARGA DE AGUA RESIDUAL
      ├─ PLAN DE MANEJO RME
      ├─ PLAN DE MANEJO RP
      ├─ REGISTRO RME
      ├─ REGISTRO RP-NRA
      └─ RIA
```

Sucursal = `MARCA + " " + CIUDAD` (primero marca, luego ciudad).

## 1.1 Carpeta de Drive → columna de la plantilla

| Carpeta en Drive (se busca por nombre) | Columna (celda) |
|---|---|
| COA ESTATAL | D `COA ESTATAL` |
| COA FEDERAL | E `COA FEDERAL` |
| — (no existe en Drive) | F `ESTUDIO DE EMISIONES A LA ATMOSFERA` |
| ESTUDIO DESCARGA DE AGUA RESIDUAL | G `ESTUDIO DESCARGA DE AGUA` |
| — (no existe en Drive) | H `LICENCIA FUNCIONAMIENTO` |
| LICENCIA DE USO DEL SUELO | I `LICENCIA DE USO DE SUELO` |
| PERMISO DESCARGA DE AGUA RESIDUAL | J `PERMISO DESCARGA DE AGUA RESIDUAL` |
| PLAN DE MANEJO RME | K `PLAN DE MANEJO RME` |
| PLAN DE MANEJO RP | L `PLAN DE MANEJO RP` |
| REGISTRO RME | M `REGISTRO RME` |
| REGISTRO RP-NRA | N `REGISTRO RP` |
| RIA | O `RIA` |

Si una categoría no tiene carpeta (típico en ESTUDIO DE EMISIONES, LICENCIA FUNCIONAMIENTO y RIA), el valor es **0**. Si algún día existe esa carpeta, se detecta sola por nombre. Las columnas se localizan por el **texto del encabezado**, no por posición, así que puedes reordenar o añadir columnas en la plantilla.

## 2. Reglas de valor por celda (por orden de prioridad)

| # | Condición sobre la carpeta de la categoría | Valor |
|---|---|---|
| 1 | Nombre con `(NA)` o `(NO APLICA)` | `NA` |
| 2 | Nombre con vencido/vencida/vencidos/vencidas (con o sin archivos) | `0.5` (ámbar) |
| 3 | Tiene al menos un archivo (recursivo) | `1` (verde) |
| 4 | No existe o está vacía | `0` (rojo) |

El reconocimiento del nombre tolera errores de dedo y plurales (PERNMISO, EMOSIONES, AGUAS, DESCARGAS, D EUSO…) y variantes (IMPACTO AMBIENTAL = RIA). Las reglas están en `environmentControlCategories.js`.

**Supuestos que debes confirmar** (tu texto era ambiguo):
- Vencida → `0.5` (el semáforo de tu plantilla pinta ámbar de 0.1 a <1).
- Tu Excel de ejemplo anterior tenía valores parciales (`0.5`, `0.1`); el semáforo de la plantilla los admite (ámbar), pero el sondeo automático solo produce `1`, `0` y `NA`. Los valores parciales serían una edición manual.
- Estado (CHIHUAHUA, etc.) no existe en Drive: se toma de `Agency.entidadFederativa` cuando la sucursal empata con una agencia.

## 3. Flujo de uso en el panel

1. Admin/developer pega el **URL de la carpeta MEDIO AMBIENTE** → el backend extrae el `folderId` y lo guarda.
2. Botón **Sondeo crudo**: recorre todo el árbol y genera el reporte de datos crudos (archivo aparte, no va en tu plantilla): una fila por carpeta de categoría con nombre real, flag detectado, # archivos, ruta, ID y URL. Sirve para revisar nombres raros antes de calcular.
3. Botón **Generar control**: aplica las reglas y llena tu plantilla (una fila por sucursal, hoja `Hoja1`).
4. Descargar `.xlsx` o ver la tabla en el panel (filtros por estado/marca, semáforo 1/0/NA).
5. Cada sondeo posterior sobrescribe valores y `Último sondeo`; el historial queda en el job.

## 4. Implementación en tu backend

Reutiliza lo que ya existe: `createGoogleDriveClient` (`src/config/googleDrive.js`), el patrón de jobs de `DocumentDiscoveryJob` + `documentDiscoveryWorker.js`, `normalizeAgencyName` de `documentLocatorService.js`, y `exceljs` (ya en package.json).

### 4.1 Archivos nuevos

```
src/models/EnvironmentControlConfig.js      raíz + categorías configurables
src/models/EnvironmentControlJob.js         estado del sondeo (queued/processing/completed/failed)
src/models/EnvironmentControlRow.js         una fila por sucursal (resultado)
src/services/environmentControlScanner.js   sondeo + reglas
src/services/environmentControlWorker.js    cola (copiar patrón de documentDiscoveryWorker)
src/services/environmentControlWorkbook.js  llena la plantilla con las filas
src/formatosGeneradores/medioAmbiente/templates/   plantilla (ya copiada)
src/controllers/environmentControlController.js
src/routes/environmentControlRoutes.js      montar en index.js: /api/medio-ambiente
test/environmentControlScanner.test.js
```

### 4.2 Modelos (Mongoose)

```js
// EnvironmentControlConfig (key único 'medio_ambiente')
{
  key: 'medio_ambiente',
  rootFolderId: String, rootFolderName: String, rootUrl: String,
  categories: [{ key, column, match, active }],   // column = encabezado de la plantilla; match = texto de carpeta (null si no hay)
  configuredBy: ObjectId(User), configuredAt: Date,
}

// EnvironmentControlJob
{ owner, status, phase: 'raw'|'control', rootFolderId,
  progress: { scannedItems, errors, truncated },
  summary: { brands, cities, categoryFolders },
  rawReport: [ ...filas del sondeo crudo... ],   // o GridFS si crece
  error, startedAt, completedAt }

// EnvironmentControlRow  (index único: rootFolderId + marca + ciudad)
{ estado, marca, ciudad, sucursal, agencyId,
  values: { coaEstatal: 1|0|'NA', ... },
  detail: { coaEstatal: { folderId, folderName, files, flag, url }, ... },
  totalValidos, totalAplicables, cumplimiento, scannedAt, jobId }
```

### 4.3 Escáner (`environmentControlScanner.js`)

Árbol de profundidad fija (3 niveles) → **no uses `scanDriveRoot` genérico** (hace BFS de todo y guarda cada entrada). Es más barato recorrer por nivel y contar archivos solo en carpetas de categoría:

```js
const FOLDER = 'application/vnd.google-apps.folder';
const norm = (s) => String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toUpperCase().trim();

async function listChildren(drive, parentId) {           // paginado
  const out = []; let pageToken;
  do {
    const { data } = await drive.files.list({
      q: `'${parentId}' in parents and trashed = false`,
      fields: 'nextPageToken, files(id,name,mimeType,modifiedTime)',
      pageSize: 1000, pageToken,
      supportsAllDrives: true, includeItemsFromAllDrives: true,
    });
    out.push(...data.files); pageToken = data.nextPageToken;
  } while (pageToken);
  return out;
}

async function countFiles(drive, folderId) {              // recursivo, corta en el 1er archivo si solo importa >0
  let files = 0, folders = 0, latest = null;
  const stack = [folderId];
  while (stack.length) {
    for (const it of await listChildren(drive, stack.pop())) {
      if (it.mimeType === FOLDER) { folders++; stack.push(it.id); }
      else { files++; if (!latest || it.modifiedTime > latest) latest = it.modifiedTime; }
    }
  }
  return { files, folders, latest };
}

function classify(folderName, files) {                    // reglas §2
  const n = norm(folderName);
  if (n.includes('(NO APLICA)')) return { value: 'NA', flag: 'NO_APLICA' };
  if (n.includes('(VENCIDO)'))   return { value: 0,    flag: 'VENCIDO' };
  return { value: files > 0 ? 1 : 0, flag: files > 0 ? 'OK' : 'VACIA' };
}

function matchCategory(folderName, categories) {         // quita flags y compara
  const base = norm(folderName).replace(/\((NO APLICA|VENCIDO)\)/g, '').trim();
  return categories.find((c) => c.active && base === norm(c.match))
      || categories.find((c) => c.active && base.includes(norm(c.match)));
}
```

Recorrido: raíz → marcas → ciudades → categorías. Por cada ciudad crea una fila; categorías ausentes quedan en `0`. Si hay 2 carpetas que casan con la misma categoría, toma `NA` > `1` > `0` y regístralo en `detail` con aviso. Usa concurrencia limitada (p. ej. 4 ciudades en paralelo) y reutiliza `retryTransientGoogleDriveOperation` de `googleDriveService.js` para 429/5xx.

Cuidado: las carpetas hijo no categorizadas (nombres inesperados) deben ir al `rawReport` con `Categoría detectada` vacía para que las veas en el sondeo crudo.

### 4.4 Empate con agencias (para Estado)

```js
const key = (a) => normalizeAgencyName(`${a.marca || a.brand} ${a.ciudad}`);
// Map key -> agency; si hay match: estado = agency.entidadFederativa, agencyId = agency._id
```
Si no empata, `estado` queda vacío y el panel permite editarlo (guárdalo en la fila, no se pierde en el siguiente sondeo: al hacer upsert no sobrescribas `estado` si `estadoManual`).

### 4.5 Endpoints (`/api/medio-ambiente`, `requireAuth` + admin/developer como en documentLocatorRoutes)

| Método | Ruta | Acción |
|---|---|---|
| GET/PUT | `/configuracion` | leer / guardar URL raíz (parsea `folders/<id>`), categorías |
| POST | `/sondeo` `{phase:'raw'\|'control'}` | crea job y lo encola |
| GET | `/jobs/:id` | progreso |
| GET | `/sondeo/:id/reporte` | descarga crudo (.xlsx/.csv) |
| GET | `/control` | filas (filtros `estado`, `marca`, `q`) |
| PATCH | `/control/:id` | editar estado / override manual de una celda |
| GET | `/control/exportar` | `.xlsx` con la plantilla |

Parseo de URL: `/folders\/([a-zA-Z0-9_-]+)/` o `?id=`. Valida con `drive.files.get` que sea carpeta accesible (igual que `scanDriveRoot`).

### 4.6 Exportación (usa tu plantilla)

`environmentControlWorkbook.js` (mismo estilo que `rpWorkbookService.js`):

```js
const wb = new ExcelJS.Workbook();
await wb.xlsx.readFile(TEMPLATE_PATH);          // 'Control Carpeta Medio Ambiente_Plantilla.xlsx'
const ws = wb.worksheets[0];
const colByHeader = {};                          // encabezado normalizado -> nº de columna
ws.getRow(1).eachCell((c, n) => { colByHeader[norm(c.value)] = n; });

const model = ws.getRow(2);                      // fila modelo
const styles = []; model.eachCell({ includeEmpty: true }, (c, n) => { styles[n] = c.style; });
const height = model.height;

rows.forEach((r, i) => {
  const row = ws.getRow(2 + i);
  row.height = height;
  styles.forEach((st, n) => { if (st) row.getCell(n).style = st; });
  row.getCell(colByHeader['ESTADO']).value = r.estado;
  row.getCell(colByHeader['CIUDAD']).value = r.ciudad;
  row.getCell(colByHeader['SUCURSAL']).value = r.sucursal;           // "MARCA CIUDAD"
  for (const cat of categories) {                                      // valor 1 | 0 | 'NA' | null
    const n = colByHeader[norm(cat.column)];
    if (n) row.getCell(n).value = r.values[cat.key] ?? null;
  }
});
const last = 1 + rows.length;
ws.conditionalFormattings[0].ref = `D2:O${last}`;   // extiende el semáforo
ws.autoFilter = { from: 'A1', to: `O${last}` };
return wb.xlsx.writeBuffer();
```

Notas (probado con tu plantilla): asigna celda por celda con `getCell` (no `row.values = [...]`, que desplaza columnas por el índice 1-based); si el rango de categorías cambia, calcula `D..` y `O` desde `colByHeader` en lugar de fijarlo. Marca la fila con los marcadores `{estado}`… solo como referencia: se sobrescriben. Ordena por Estado → Ciudad → Sucursal.

Si quieres además el reporte crudo, entrégalo como archivo aparte (`.csv`/`.xlsx` del `rawReport`) para no alterar tu plantilla.

### 4.7 Pruebas (`node --test`)

- `classify`: `(NO APLICA)` con archivos → NA; `(VENCIDO)` con archivos → 0; vacía → 0; normal con archivos → 1.
- `matchCategory`: acentos/mayúsculas, flags quitados.
- Escáner con `drive` falso (mismo estilo que `test/documentDiscoveryWorker`/`documentLocatorService.test.js`): árbol marca/ciudad con una categoría faltante → 0.
- Exportador: leer el xlsx generado y verificar fila/valores.

### 4.8 Permisos y límites

- Usa el mismo OAuth de `googleDrive.js` (scope de lectura suficiente); la cuenta conectada debe tener acceso a la carpeta.
- Costo: ~1 llamada por carpeta. 85 sucursales × 10 categorías ≈ 1,000–2,000 llamadas; corre como job en segundo plano con progreso, no en la petición HTTP.
- Autoprogramación opcional (como `rmeAutoScheduler.js`): sondeo semanal.

## 5. Orden de trabajo sugerido

1. Config + URL raíz + sondeo crudo (validar nombres reales de carpetas con el reporte).
2. Reglas + generación de filas + tabla en panel.
3. Exportación a la plantilla.
4. Edición manual de Estado/celdas, programación automática.


## 6. Estado actual de la implementación (ya desarrollado)

**Backend** (`Servidor-scm`): `src/formatosGeneradores/medioAmbiente/` (categorías + generador de Excel + plantilla), `src/services/environmentControlScanner.js`, `src/controllers/environmentControlController.js`, `src/routes/environmentControlRoutes.js` (montado en `/api/admin/medio-ambiente`), modelos `EnvironmentControlConfig` y `EnvironmentControlJob`, pruebas en `test/environmentControlScanner.test.js`.

| Método | Ruta | Rol |
|---|---|---|
| GET | `/configuracion` | admin/developer |
| PUT | `/configuracion` `{url}` | developer |
| POST | `/sondeos` (inicia el recorrido en segundo plano) | developer |
| GET | `/sondeos/ultimo` (progreso + último completado) | admin/developer |
| GET | `/sondeos/:id/reporte` (CSV crudo) | admin/developer |
| POST | `/excel` (usa el último sondeo completado) | admin/developer |

**Frontend** (`scm`): `src/features/developer/EnvironmentControlPanel.jsx`, montado en `DeveloperToolsPage.jsx`, con los 3 controles: URL de la carpeta padre, Descargar sondeo completo (CSV) y Generar Excel.

Detalles: un solo recorrido por Drive; duplicados de categoría → 1 > NA > 0; Estado desde `Agency.entidadFederativa` (marca+ciudad, nombre, o ciudad con estado único).
