'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const ExcelJS = require('exceljs');
const {
  buildControlRows, buildRawCsv, classifyCategoryFolder, extractFolderId, matchCategory, scanEnvironmentTree,
} = require('../src/services/environmentControlScanner');
const { buildEnvironmentControlWorkbook } = require('../src/formatosGeneradores/medioAmbiente/environmentControlWorkbook');

const FOLDER = 'application/vnd.google-apps.folder';
const tree = {
  root: [{ id: 'm1', name: 'BYD', mimeType: FOLDER }],
  m1: [{ id: 'c1', name: 'CD. CHIHUAHUA', mimeType: FOLDER }],
  c1: [
    { id: 'k1', name: 'COA FEDERAL (VENCIDO)', mimeType: FOLDER },
    { id: 'k2', name: 'PLAN DE MANEJO RME (NO APLICA)', mimeType: FOLDER },
    { id: 'k3', name: 'Registro RP-NRA', mimeType: FOLDER },
    { id: 'k4', name: 'Carpeta rara', mimeType: FOLDER },
    { id: 'k5', name: 'COA ESTATAL', mimeType: FOLDER },
  ],
  k1: [{ id: 'f1', name: 'a.pdf', mimeType: 'application/pdf', modifiedTime: '2025-01-01' }],
  k3: [{ id: 's1', name: '2025', mimeType: FOLDER }],
  s1: [{ id: 'f2', name: 'b.pdf', mimeType: 'application/pdf', modifiedTime: '2025-02-01' }],
};
const fakeDrive = {
  files: {
    get: async () => ({ data: { id: 'root', name: 'MEDIO AMBIENTE', mimeType: FOLDER } }),
    list: async ({ q }) => ({ data: { files: tree[q.match(/^'([^']+)'/)[1]] || [] } }),
  },
};

test('extractFolderId reads Drive URLs and raw IDs', () => {
  assert.equal(extractFolderId('https://drive.google.com/drive/folders/1AbC_dEf-123?usp=sharing'), '1AbC_dEf-123');
  assert.equal(extractFolderId('https://drive.google.com/open?id=1AbC_dEf-123'), '1AbC_dEf-123');
  assert.equal(extractFolderId('hola'), '');
});

test('classifyCategoryFolder applies NA > VENCIDO > files rules', () => {
  assert.deepEqual(classifyCategoryFolder('RIA (NO APLICA)', 5), { value: 'NA', flag: 'NO_APLICA' });
  assert.deepEqual(classifyCategoryFolder('RIA (VENCIDO)', 5), { value: 0.5, flag: 'VENCIDA' });
  assert.deepEqual(classifyCategoryFolder('LICENCIA DE USO DE SUELO (VENCIDA)', 1), { value: 0.5, flag: 'VENCIDA' });
  assert.deepEqual(classifyCategoryFolder('COA X (vencidas)', 0), { value: 0.5, flag: 'VENCIDA' });
  assert.deepEqual(classifyCategoryFolder('COA FEDERAL (NA)', 0), { value: 'NA', flag: 'NO_APLICA' });
  assert.deepEqual(classifyCategoryFolder('REGISTRO RME (NA)', 1), { value: 'NA', flag: 'NO_APLICA' });
  assert.deepEqual(classifyCategoryFolder('RIA', 2), { value: 1, flag: 'OK' });
  assert.deepEqual(classifyCategoryFolder('RIA', 0), { value: 0, flag: 'VACIA' });
});

test('matchCategory ignores flags, accents and braces', () => {
  assert.equal(matchCategory('{REGISTRO RP-NRA)').key, 'registroRp');
  assert.equal(matchCategory('Licencia de uso del suelo (VENCIDO)').key, 'licenciaSuelo');
  assert.equal(matchCategory('Estudio de Emisiones a la Atmósfera').key, 'estudioEmisiones');
  assert.equal(matchCategory('otra cosa'), null);
});

test('matchCategory tolerates the real-world name variants and typos', () => {
  const cases = {
    'ESTUDIO DESCARGA DE AGUAS': 'estudioAgua',
    'PERNMISO DESCARGA DE AGUA RESIDUAL': 'permisoAgua',
    'PERMISO DESCARGA AGUA RESIDUAL': 'permisoAgua',
    'PERMISO DESCARGAS DE AGUA': 'permisoAgua',
    'ESTUDIO DE EMOSIONES A LA ATMOSFERA': 'estudioEmisiones',
    'ESTUDIO EMISIONES A LA ATMOSFERA': 'estudioEmisiones',
    'ESTUDIO EMISIONES ATMOSFERA': 'estudioEmisiones',
    'LICENCIA D EUSO DE SUELO': 'licenciaSuelo',
    'LICENCIA DE USO DE SUELO (VENCIDA)': 'licenciaSuelo',
    'LICENCIA FUNCIONAMIENTO EMISIONES': 'licenciaFuncionamiento',
    'LICENCIA FUNCIONAMIENTO LYP': 'licenciaFuncionamiento',
    'IMPACTO AMBIENTAL': 'ria',
    'COA FEDERAL (NA)': 'coaFederal',
    'REGISTRO RME (NA)': 'registroRme',
  };
  for (const [name, key] of Object.entries(cases)) assert.equal(matchCategory(name)?.key, key, name);
  assert.equal(matchCategory('Baja de operacion'), null);
});

test('scan + rows: marca+ciudad branch, missing categories are 0, nested files count', async () => {
  const { entries } = await scanEnvironmentTree(fakeDrive, 'root');
  const { rows, annotations, summary } = buildControlRows(entries);
  assert.equal(rows.length, 1);
  const [row] = rows;
  assert.equal(row.sucursal, 'BYD CD. CHIHUAHUA');
  assert.equal(row.values.coaFederal, 0.5);
  assert.equal(row.values.planRme, 'NA');
  assert.equal(row.values.registroRp, 1);
  assert.equal(row.values.coaEstatal, 0);
  assert.equal(row.values.ria, 0);
  assert.equal(row.values.estudioEmisiones, 0);
  assert.equal(row.values.licenciaFuncionamiento, 0);
  assert.equal(summary.unmatchedFolders, 1);
  assert.equal(annotations.get('k4').flag, 'SIN_CATEGORIA');
  const csv = buildRawCsv(entries, annotations);
  assert.match(csv, /COA FEDERAL \(VENCIDO\)/);
  assert.equal(csv.trim().split('\r\n').length, entries.length + 1);
});

test('workbook fills the user template, clones the model row and extends the traffic light', async () => {
  const rows = [
    { estado: 'SONORA', ciudad: 'HERMOSILLO', sucursal: 'HONDA HERMOSILLO', values: { coaEstatal: 'NA', ria: 1 } },
    { estado: 'CHIHUAHUA', ciudad: 'CD. JUAREZ', sucursal: 'BYD CD. JUAREZ', values: { coaEstatal: 1 } },
  ];
  const buffer = await buildEnvironmentControlWorkbook(rows);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  assert.equal(ws.getCell('A2').value, 'CHIHUAHUA');
  assert.equal(ws.getCell('C2').value, 'BYD CD. JUAREZ');
  assert.equal(ws.getCell('D2').value, 1);
  assert.equal(ws.getCell('E2').value, 0);
  assert.equal(ws.getCell('D3').value, 'NA');
  assert.equal(ws.getCell('O3').value, 1);
  assert.equal(ws.conditionalFormattings[0].ref, 'D2:O3');
  assert.equal(ws.getCell('A2').value === '{estado}', false);
});
