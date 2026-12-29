# Guía de implementación – Autogenerador de Bitácora RME

## 1. Qué encontré en tus archivos

**Plantilla RME.xlsx** (hoja `plantilla`)
- Logotipo (`image1.png`) anclado en B2:C5 (en el ejemplo está combinado B2:C5).
- Combinadas: `D2:I2` (título), `D3:I3`, `D4:I4`, `G7:H7`, y la firma `F14:H14` / `F15:H15`.
- Placeholders ya listos: `{razon_social}` (D3), `{sucursal}` (D4), `{mes_año}` (G7), y la fila 10 con
  `{punto} {fecha} {nombre} {cantidad} {almacenamiento} {salida} {empresa} {tratamiento}` (B10:I10).
- Encabezados en B9:I9; fila 10 con alto 43.5 y filas siguientes 14.25.
- "Nombre y firma del responsable técnico" está en F15 (debajo de la fila de datos).
- archivo plantilla: C:\Users\PC\Documents\Software\EnriromentFactor\Servidor-scm\src\formatosGeneradores\bitacoras\templates\Bitacora de RME (Basura comun) {ano} - {sucursal}.xlsx

**Bitácora Honda Nuevo Laredo 2026** (hojas `2026`, `enero` … `octubre`)
- La hoja `2026` acumula 50 renglones (semanas de todo el año); cada hoja de mes tiene solo las semanas de ese mes (4–5 renglones).
- Constantes en todos los renglones: `TODA LA PLANTA`, `BASURA CONVENCIONAL`, `CONTENEDOR DE 3m3`, `TRISA COMERCIAL S.A DE C.V` (transportista y tratamiento).
- Cantidad: entero aleatorio entre **~250 y ~350 kg**.
- La firma se **desplaza hacia abajo** según el número de renglones (F17/F18 en meses, F61/F62 en el año) y el área de impresión cambia con ella (`B2:I17`, `B2:I62`…).
- G7 en el ejemplo se llena con texto (`septiembre`); en el año queda vacío.

### Detalles que conviene que confirmes
1. **Columna C (Fecha de generación) está vacía en el ejemplo**; las fechas semanales están en **G (Fecha de salida)**, siempre **martes 06:00** (serial `.25`). Tú describes la fecha de generación como la semanal. Decidir: ¿C y G llevan la misma fecha, o C = G − N días? Mi propuesta: **ambas = la fecha semanal** (parámetro configurable).
2. **Semanas saltadas por festivos**: en el ejemplo se omitieron 3 martes (3-feb, 17-mar, 17-nov) y se pasó a +14 días. La regla no es "saltar si el día cae en festivo" (esos martes no son feriados), sino que son **semanas con lunes festivo/puente** (5-feb, 16-mar, 16-nov son lunes feriados oficiales). Hay que definir la regla: *"si hay festivo en la semana (o el lunes previo), se omite esa semana"*, o bien tener una **lista explícita de fechas a omitir** (más simple y auditable). Recomiendo la lista explícita + regla opcional.
3. Cambio de mes: una semana pertenece al mes de su fecha. Un mes puede tener 3, 4 o 5 renglones (o 3 si se saltó una).

## 2. Stack recomendado

**Python 3 + openpyxl** (+ Pillow para conservar el logotipo). Es lo más directo para clonar una plantilla con celdas combinadas, estilos e imagen.
`pip install openpyxl pillow`  (en esta máquina no pude instalarlo desde aquí; hazlo en la tuya).

Alternativa si quieren una interfaz: envolverlo en una app **Streamlit** o un formulario web simple (sección 8).

## 3. Entradas (archivo `config.json` por agencia)

```json
{
  "razon_social": "Plaza Automotores, S.A. de C.V.",
  "sucursal": "Sucursal HONDA Nuevo Laredo",
  "anio": 2026,
  "fecha_inicio": "2026-01-06",
  "hora": "06:00",
  "kg_min": 250, "kg_max": 350,
  "fijos": {
    "punto": "TODA LA PLANTA",
    "nombre": "BASURA CONVENCIONAL",
    "almacenamiento": "CONTENEDOR DE 3m3",
    "empresa": "TRISA COMERCIAL S.A DE C.V",
    "tratamiento": "TRISA COMERCIAL S.A DE C.V"
  },
  "fechas_omitir": ["2026-02-03", "2026-03-17", "2026-11-17"],
  "festivos": ["2026-01-01", "2026-02-02", "2026-03-16", "2026-05-01", "2026-09-16", "2026-11-16", "2026-12-25"],
  "meses_a_generar": [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
  "semilla": null
}
```
Así el mismo script sirve para cualquier agencia: solo cambia el JSON.

## 4. Algoritmo de fechas

**Fecha de inicio (dato obligatorio al arrancar el año):** el usuario captura una fecha cualquiera (ej. jueves 3 de diciembre, o martes 6 de enero) y de ahí se recorre todo el año sumando 7 días. El día de la semana **se deduce de esa fecha**, no se configura aparte: si inicia en jueves, todas las semanas caen en jueves. La primera fecha es la primera fila de la hoja anual (si cae antes del 1 de enero o ya no pertenece al año, se respeta tal cual; las hojas de mes solo toman las fechas de su mes). Si la fecha de inicio cae en festivo/omitida, se salta a la siguiente semana.

```python
from datetime import date, timedelta
import random

def semanas(cfg):
    d = date.fromisoformat(cfg["fecha_inicio"])  # define el día de la semana de todo el año
    omitir  = set(cfg["fechas_omitir"])
    festivos = set(cfg["festivos"])
    fin = date(cfg["anio"], 12, 31)
    while d <= fin:
        if d.isoformat() not in omitir and not hay_festivo(d, festivos):
            yield d
        d += timedelta(days=7)

def hay_festivo(d, festivos):
    # regla opcional: festivo el mismo día o el lunes de esa semana
    lunes = d - timedelta(days=d.weekday())
    return d.isoformat() in festivos or lunes.isoformat() in festivos
```
- Si prefieren **solo saltar cuando el propio día cae en festivo**, deja `hay_festivo` como `d.isoformat() in festivos` y usa `fechas_omitir` para los casos de puente.
- Cantidad: `random.randint(kg_min, kg_max)`. Con `semilla` fija el resultado es reproducible (útil para regenerar sin que cambien los números).
- Importante: **genera la lista de renglones UNA sola vez** y úsala para la hoja del año y para las hojas de mes, así las cantidades coinciden entre ambas.

```python
renglones = [{"fecha": datetime.combine(d, time(6,0)), "kg": random.randint(...)} for d in semanas(cfg)]
por_mes = {m: [r for r in renglones if r["fecha"].month == m] for m in cfg["meses_a_generar"]}
```

## 5. Construcción de una hoja (misma función para año y mes)

Función única `llenar_hoja(ws, cfg, titulo_mes, filas)`:

1. **Copiar la plantilla**: cargar `Plantilla RME.xlsx` y duplicar `plantilla` con `wb.copy_worksheet()`. `copy_worksheet` **no copia imágenes**: vuelve a insertar el logo con `Image("logo.png")` anclado en `B2` (extráelo de `xl/media/image1.png` dentro del xlsx) y respeta el ancho/alto original.
2. **Encabezado**: reemplazar `{razon_social}` → D3, `{sucursal}` → D4, `{mes_año}` → G7 (`"enero 2026"` en meses, `"2026"` en la hoja anual).
3. **Tabla**: para cada fila `i` (0..n-1) escribir en la fila `10+i`:
   - B=punto, C=fecha, D=nombre, E=kg, F=almacenamiento, G=fecha salida, H=empresa, I=tratamiento.
   - Para `i>0`, **copiar el estilo de la fila 10** celda por celda (`copy(cell._style)`) y fijar alto de fila (la fila 10 es de 43.5 por tratarse de encabezado de datos; en el ejemplo las siguientes miden 14.25 – ajusta según veas el resultado).
   - Formato de fecha `dd/mm/yyyy` (o `dd/mm/yyyy hh:mm` si quieren conservar las 6:00).
4. **Reubicar la firma**: la plantilla tiene la firma en `F14:H14` (línea) y `F15:H15` (texto) para 1 renglón. Antes de escribir:
   - `ws.unmerge_cells("F14:H14")`, `ws.unmerge_cells("F15:H15")`, mover/limpiar esas celdas;
   - recrearlas en `fila_fin + 4` y `fila_fin + 5` (`fila_fin = 9 + n`), copiando estilo y volviendo a combinar `F:H`.
5. **Área de impresión**: `ws.print_area = f"B2:I{fila_firma_texto}"`; orientación vertical, ajustar a 1 página de ancho (`ws.page_setup.fitToWidth = 1`, `ws.sheet_properties.pageSetUpPr.fitToPage = True`).
6. **Nombre de hoja**: `"2026"` para el año; `"enero"`, `"febrero"`… para meses (minúsculas, como el ejemplo).
7. Eliminar la hoja `plantilla` al final.

> Tip: la hoja anual en el ejemplo tiene 50 renglones y se imprime en varias páginas; activa `ws.print_title_rows = "9:9"` para repetir el encabezado de la tabla en cada página.

## 6. Flujo de generación

```
cargar config  →  calcular semanas (menos omitidas/festivos)  →  asignar kg aleatorios
   →  crear hoja "2026" con TODAS las semanas hasta el último mes pedido
   →  por cada mes pedido: crear hoja del mes con sus semanas
   →  guardar "Bitacora de RME (<tipo residuo>) <año> - <sucursal>.xlsx"
```
Para el uso **mes a mes** ("va agregando meses a esa hoja de año"): el script puede **abrir el libro existente**, agregar al final los renglones nuevos de la hoja `2026` (re-posicionando la firma) y crear la hoja del mes nuevo. Para eso, antes de insertar, localiza el último renglón con datos y la firma, bórrala y vuelve a colocarla.

## 7. Validaciones antes de guardar
- Ninguna fecha cae en `festivos` ni en `fechas_omitir`.
- Diferencia entre fechas consecutivas = 7 u 14 días.
- Todos los kg dentro de `[kg_min, kg_max]`.
- Suma de renglones de las hojas de mes = renglones de la hoja anual (para los meses generados).
- Placeholders `{...}` no quedan sin reemplazar (`assert "{" not in str(celda)`).
- Abrir el archivo con LibreOffice/Excel y revisar visualmente logo, combinadas y área de impresión.

## 8. Opciones de interfaz (elige una)
1. **Script CLI**: `python generar_rme.py config_honda_nl.json` → lo más rápido; un JSON por agencia.
2. **Streamlit** (recomendado para operaciones): formulario con razón social, sucursal, año, fecha de inicio, rango kg, meses, lista de festivos editable, y botón "Generar y descargar .xlsx".
3. **Macro VBA** dentro de Excel: viable pero más difícil de mantener y versionar.

## 9. Estructura de proyecto sugerida
```
rme-generador/
  plantilla/Plantilla RME.xlsx
  plantilla/logo.png
  configs/honda_nuevo_laredo.json
  generar_rme.py        # lectura de config, fechas, llenado, guardado
  tests/test_fechas.py  # casos de festivos y cambio de mes
  salida/
```

## 10. Pasos de trabajo
0. Capturar `fecha_inicio` (campo obligatorio; en Streamlit un `date_input`).
1. Resolver los 3 puntos de la sección 1 (fecha C vs G, regla de festivos, formato de fecha).
2. Extraer el logo de la plantilla y definir el `config.json`.
3. Implementar `semanas()` y validar contra el ejemplo: con los parámetros de Honda debe reproducir exactamente los mismos martes de 2026 (incluyendo los 3 saltos).
4. Implementar `llenar_hoja()` y comparar visualmente la salida con las hojas `2026` y `septiembre` del ejemplo.
5. Agregar el modo incremental (agregar un mes a un libro existente).
6. Empaquetar (CLI o Streamlit) y probar con 2 agencias distintas.

## 11. Preguntas abiertas
- ¿La fecha de generación (C) debe ir igual a la de salida (G) o con desfase?
- ¿Regla de festivos: saltar la semana completa si hay lunes festivo, o solo si el día mismo es festivo? ¿Lista de festivos oficial de México o por agencia?
- ¿El tipo de residuo cambia entre agencias (aceite, RP, etc.) o siempre "Basura convencional"? (se maneja con `fijos` en el config).
- ¿Quieren hora (06:00) visible en la fecha o solo día?

---

## 12. Implementación en este proyecto (Node + ExcelJS, no Python)

Se implementó dentro del backend existente, reutilizando el flujo de Drive de la Bitácora RP:

| Pieza | Archivo |
|---|---|
| Persistencia en Drive compartida RP/RME (bloqueo, versión, carpeta, alta/baja en la asignación) | `src/formatosGeneradores/bitacoras/bitacoraDriveStore.js` |
| Calendario semanal, festivos oficiales y kg reproducibles (funciones puras) | `rmeSchedule.js` |
| Clonado de la plantilla, relleno, reubicación de firma, lectura del libro | `rmeWorkbookService.js` |
| Crear / continuar el libro anual en Drive | `rmeBitacoraService.js` |
| Worker (procesador `RME` de `generationQueue`) | `rmeBitacoraWorker.js` |
| Endpoints | `rmeBitacoraController.js` → `/api/admin/documentos/asignaciones/:agencyId/rme-bitacoras…` |
| Estado del worker para admin | `GET /api/admin/generation-jobs` |

Respuestas adoptadas a la sección 11 (todas configurables por solicitud):
- **Fecha de generación (C):** igual a la de salida (G). Parámetro `fechaGeneracionOffsetDias` (0 por defecto).
- **Regla de festivos:** se omite la semana si su fecha es festivo **o** si el lunes de esa semana lo es; además `fechasOmitir` para puentes. Reproduce los 3 saltos del ejemplo Honda 2026. Festivos por defecto: art. 74 LFT (1 ene, 1.er lunes feb, 3.er lunes mar, 1 may, 16 sep, 3.er lunes nov, 25 dic y 1 oct cada 6 años).
- **Tipo de residuo:** `fijos` en la solicitud (por defecto "BASURA CONVENCIONAL", contenedor 3m3, TRISA).
- **Hora:** se guarda 06:00 en la celda pero se muestra solo `dd/mm/yyyy` (`mostrarHora: true` para verla).
- **kg:** `kgForDate(semilla, fecha)`; la semilla es `agencia:año`, por lo que regenerar no cambia las cantidades, y al continuar el libro se respetan las ya escritas.
- **Modo incremental:** si el libro del año existe, la solicitud solo agrega las semanas faltantes a la hoja anual y las hojas de mes que no existan; el día de la semana y los datos fijos se leen del propio libro.
