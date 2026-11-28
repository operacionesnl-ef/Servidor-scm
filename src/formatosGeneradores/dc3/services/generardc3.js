const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const fs   = require('fs');
const path = require('path');

// ── Rutas ────────────────────────────────────────────────────────────────────
const PLANTILLA  = path.join(__dirname, '../templates/DC3_Plantilla.pdf');
const DATOS_PATH = path.join(__dirname, './datos.json');
const OUTPUT_DIR = path.join(__dirname, 'constancias');

const DC3_CONSTANTS = Object.freeze({
  DURACION_HORAS: '8 horas',
  AGENTE_CAPACITADOR: 'Héctor Arturo Moreno Chapa STPS: MOCH581215NP4',
});

const CAMPOS = {
  NOMBRE:             { x: 45,  y: 639, maxW: 520, size: 10 },
  OCUPACION:          { x: 324, y: 605, maxW: 240, size: 9  },
  PUESTO:             { x: 42,  y: 580, maxW: 520, size: 9  },
  RAZON_SOCIAL:       { x: 45,  y: 520, maxW: 520, size: 10 },
  NOMBRE_CURSO:       { x: 45,  y: 427, maxW: 543, size: 9, singleLineSize: 11, maxLines: 2, lineHeight: 12 },
  DURACION_HORAS:     { x: 45,  y: 392, maxW: 120, size: 10 },
  AREA_TEMATICA:      { x: 45,  y: 362, maxW: 520, size: 9  },
  AGENTE_CAPACITADOR: { x: 45,  y: 335, maxW: 520, size: 9  },
};

const CASILLAS = {
  // Ajusta la posición x/y de cada carácter de forma independiente (puntos PDF).
  curp: {
    posiciones: [
      { x: 34, y: 605 }, { x: 50, y: 605 }, { x: 66, y: 605 },
      { x: 82, y: 605 }, { x: 96, y: 605 }, { x: 112, y: 605 },
      { x: 125, y: 605 }, { x: 140, y: 605 }, { x: 154, y: 605 },
      { x: 170, y: 605 }, { x: 183, y: 605 }, { x: 198, y: 605 },
      { x: 212, y: 605 }, { x: 228, y: 605 }, { x: 244, y: 605 },
      { x: 258, y: 605 }, { x: 272, y: 605 }, { x: 286, y: 605 },
    ],
    size: 8,
  },
  rfc: {
    posiciones: [
      { x: 54, y: 488 }, { x: 76, y: 488 }, { x: 94, y: 488 },
      { x: 113, y: 488 }, { x: 133, y: 488 }, { x: 150, y: 488 },
      { x: 170, y: 488 }, { x: 188, y: 488 }, { x: 204, y: 488 },
      { x: 220, y: 488 }, { x: 238, y: 488 }, { x: 256, y: 488 },
      { x: 274, y: 488 },
    ],
    size: 8.5,
  },
  fechaInicio: {
    posiciones: [
      { x: 258, y: 392 }, { x: 272, y: 392 }, { x: 288, y: 392 },
      { x: 304, y: 392 }, { x: 322, y: 392 }, { x: 342, y: 392 },
      { x: 362, y: 392 }, { x: 384, y: 392 },
    ],
    size: 10,
    extraBold: true,
  },
  fechaFin: {
    posiciones: [
      { x: 428, y: 392 }, { x: 446, y: 392 }, { x: 464, y: 392 },
      { x: 486, y: 392 }, { x: 504, y: 392 }, { x: 526, y: 392 },
      { x: 546, y: 392 }, { x: 570, y: 392 },
    ],
    size: 10,
    extraBold: true,
  },
};

// ── Helpers ──────────────────────────────────────────────────────────────────
const NEGRO  = rgb(0, 0, 0);

function dibujarCasillas(page, valor, config, font) {
  const caracteres = String(valor).toUpperCase().replace(/\s/g, '');
  if (caracteres.length > config.posiciones.length) {
    throw new Error(`El valor "${valor}" excede el número de casillas disponibles`);
  }

  for (const [indice, caracter] of Array.from(caracteres).entries()) {
    const posicion = config.posiciones[indice];
    const textoAncho = font.widthOfTextAtSize(caracter, config.size);
    // Slightly offset duplicate strokes make date digits heavier with built-in fonts.
    const horizontalOffsets = config.extraBold ? [-0.18, 0.18] : [0];

    for (const offset of horizontalOffsets) {
      page.drawText(caracter, {
        x: posicion.x - textoAncho / 2 + offset,
        y: posicion.y,
        size: config.size,
        font,
        color: NEGRO,
      });
    }
  }
}

function fechaEnDigitos(fecha, campo) {
  const coincidencia = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(fecha));
  if (!coincidencia) {
    throw new Error(`${campo} debe tener el formato AAAA-MM-DD`);
  }
  const parsedDate = new Date(`${coincidencia[1]}-${coincidencia[2]}-${coincidencia[3]}T00:00:00.000Z`);
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== String(fecha)) {
    throw new Error(`${campo} no es una fecha válida`);
  }
  return `${coincidencia[1]}${coincidencia[2]}${coincidencia[3]}`;
}

function dividirEnLineas(texto, font, size, maxWidth, maxLines, campo) {
  const words = texto.split(/\s+/);
  const lines = [];
  let line = '';

  for (const word of words) {
    if (font.widthOfTextAtSize(word, size) > maxWidth) {
      throw new Error(`${campo} contiene una palabra que excede el espacio disponible`);
    }
    const candidate = line ? `${line} ${word}` : word;
    if (!line || font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) {
    throw new Error(`${campo} excede el máximo de ${maxLines} renglones`);
  }
  return lines;
}

/** Nombre de archivo de salida: DC3_NOMBRE_COMPLETO.pdf */
function nombreArchivo(nombre) {
  const normalizedName = String(nombre ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9\s]/g, '')
    .trim()
    .split(/\s+/).join('_');
  if (!normalizedName) throw new Error('El nombre del participante es obligatorio para nombrar el PDF.');
  return `DC3_${normalizedName}.pdf`;
}

// ── Generador de una constancia ───────────────────────────────────────────────
async function generarConstancia(datos, plantillaBytes) {
  if (!datos || typeof datos !== 'object') throw new TypeError('Los datos DC3 deben ser un objeto.');
  const datosConstancia = { ...datos, ...DC3_CONSTANTS, OCUPACION: datos.PUESTO };
  const requiredFields = [
    'NOMBRE', 'PUESTO', 'RAZON_SOCIAL', 'NOMBRE_CURSO', 'DURACION_HORAS',
    'AREA_TEMATICA', 'AGENTE_CAPACITADOR', 'CURP', 'RFC', 'FECHA_INICIO', 'FECHA_FIN',
  ];
  for (const field of requiredFields) {
    if (datosConstancia[field] === undefined || datosConstancia[field] === null || String(datosConstancia[field]).trim() === '') {
      throw new Error(`${field} es obligatorio`);
    }
  }
  const curp = String(datosConstancia.CURP).toUpperCase().replace(/\s/g, '');
  if (curp.length !== CASILLAS.curp.posiciones.length) {
    throw new Error('CURP debe tener exactamente 18 caracteres');
  }
  const rfc = String(datosConstancia.RFC).toUpperCase().replace(/\s/g, '');
  if (![12, 13].includes(rfc.length)) {
    throw new Error('RFC debe tener 12 o 13 caracteres');
  }
  fechaEnDigitos(datosConstancia.FECHA_INICIO, 'FECHA_INICIO');
  fechaEnDigitos(datosConstancia.FECHA_FIN, 'FECHA_FIN');

  const pdfDoc = await PDFDocument.load(plantillaBytes);
  const page   = pdfDoc.getPages()[0];
  const bold   = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  for (const [clave, cfg] of Object.entries(CAMPOS)) {
    const valor = datosConstancia[clave];
    if (valor === undefined || valor === null || valor === '') continue;
    const texto = String(valor).trim();
    const maxWidth = Math.min(cfg.maxW, page.getWidth() - cfg.x - 24);
    let fontSize = cfg.size;
    let lines = [texto];
    if (cfg.maxLines) {
      const singleLineSize = cfg.singleLineSize || cfg.size;
      if (bold.widthOfTextAtSize(texto, singleLineSize) <= maxWidth) {
        fontSize = singleLineSize;
      } else {
        lines = dividirEnLineas(texto, bold, cfg.size, maxWidth, cfg.maxLines, clave);
      }
    } else if (bold.widthOfTextAtSize(texto, cfg.size) > maxWidth) {
      throw new Error(`${clave} excede el espacio disponible en la plantilla`);
    }
    const lineHeight = cfg.lineHeight || fontSize * 1.2;
    const firstLineY = cfg.y + ((lines.length - 1) * lineHeight) / 2;
    for (const [index, line] of lines.entries()) {
      page.drawText(line, {
        x:     cfg.x,
        y:     firstLineY - index * lineHeight,
        size:  fontSize,
        font:  bold,
        color: NEGRO,
      });
    }
  }

  if (datosConstancia.CURP) {
    dibujarCasillas(page, curp, CASILLAS.curp, bold);
  }

  if (datosConstancia.RFC) {
    dibujarCasillas(page, rfc, CASILLAS.rfc, bold);
  }

  if (datosConstancia.FECHA_INICIO) {
    dibujarCasillas(page, fechaEnDigitos(datosConstancia.FECHA_INICIO, 'FECHA_INICIO'), CASILLAS.fechaInicio, bold);
  }
  if (datosConstancia.FECHA_FIN) {
    dibujarCasillas(page, fechaEnDigitos(datosConstancia.FECHA_FIN, 'FECHA_FIN'), CASILLAS.fechaFin, bold);
  }

  return pdfDoc.save();
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  // Validar plantilla
  if (!fs.existsSync(PLANTILLA)) {
    console.error(`❌ No se encontró la plantilla: ${PLANTILLA}`);
    process.exit(1);
  }

  // Validar datos
  if (!fs.existsSync(DATOS_PATH)) {
    console.error(`❌ No se encontró: ${DATOS_PATH}`);
    process.exit(1);
  }

  // Crear carpeta de salida
  if (!fs.existsSync(OUTPUT_DIR)) {
    fs.mkdirSync(OUTPUT_DIR, { recursive: true });
    console.log(`📁 Carpeta creada: ${OUTPUT_DIR}`);
  }

  const plantillaBytes = fs.readFileSync(PLANTILLA);
  let participantes    = JSON.parse(fs.readFileSync(DATOS_PATH, 'utf8'));

  // Filtro --fila N
  const filaIdx = process.argv.indexOf('--fila');
  if (filaIdx !== -1) {
    const n = parseInt(process.argv[filaIdx + 1], 10);
    if (isNaN(n) || n < 1 || n > participantes.length) {
      console.error(`❌ --fila debe ser un número entre 1 y ${participantes.length}`);
      process.exit(1);
    }
    participantes = [participantes[n - 1]];
    console.log(`🎯 Generando solo fila ${n}: ${participantes[0].NOMBRE}`);
  }

  console.log(`🚀 Generando ${participantes.length} constancia(s)…\n`);

  const errores = [];
  let ok = 0;

  for (const p of participantes) {
    try {
      const pdfBytes = await generarConstancia(p, plantillaBytes);
      const archivo  = path.join(OUTPUT_DIR, nombreArchivo(p.NOMBRE));
      fs.writeFileSync(archivo, pdfBytes);
      console.log(`  ✅ ${p.NOMBRE}  →  ${path.basename(archivo)}`);
      ok++;
    } catch (err) {
      console.error(`  ❌ ${p.NOMBRE}: ${err.message}`);
      errores.push({ nombre: p.NOMBRE, error: err.message });
    }
  }

  console.log(`\n${'─'.repeat(50)}`);
  console.log(`✅ ${ok} constancia(s) en: ${OUTPUT_DIR}`);
  if (errores.length) {
    console.log(`⚠️  ${errores.length} error(es):`);
    errores.forEach(e => console.log(`  ❌ ${e.nombre}: ${e.error}`));
  }
}

if (require.main === module) {
  main().catch(err => { console.error('Error fatal:', err); process.exit(1); });
}

module.exports = { DC3_CONSTANTS, generarConstancia, nombreArchivo };