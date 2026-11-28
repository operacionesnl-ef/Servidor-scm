'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { generarConstancia } = require('./generardc3');

const datosPrueba = {
  NOMBRE: 'PERSONA DE PRUEBA',
  PUESTO: 'SUPERVISOR DE MANTENIMIENTO INDUSTRIAL',
  OCUPACION: "datosPrueba.PUESTO",
  RAZON_SOCIAL: 'EMPRESA FICTICIA S.A. DE C.V.',
  NOMBRE_CURSO: 'NOM-024-STPS-2001 - Riesgos por exposición a vibraciones en los centros de trabajo - (Prevención de Riesgos de Trabajo)',
  DURACION_HORAS: 'VALOR IGNORADO',
  AREA_TEMATICA: 'SEGURIDAD E HIGIENE',
  AGENTE_CAPACITADOR: 'VALOR IGNORADO',
  CURP: 'XEXX010101MNEXXXA4',
  RFC: 'XAXX010101000',
  FECHA_INICIO: '2026-01-01',
  FECHA_FIN: '2026-12-31',
};

async function main() {
  const templatePath = path.join(__dirname, '../templates/DC3_Plantilla.pdf');
  const outputPath = path.resolve(
    process.argv[2] || path.join(__dirname, 'constancias', 'DC3_PRUEBA.pdf'),
  );
  const templateBytes = await fs.readFile(templatePath);
  const pdfBytes = await generarConstancia(datosPrueba, templateBytes);

  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, pdfBytes);
  console.log(`Constancia de prueba generada: ${outputPath}`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error('No se pudo generar la constancia de prueba:', error);
    process.exitCode = 1;
  });
}
