'use strict';

const path = require('node:path');
const ExcelJS = require('exceljs');
const { ENVIRONMENT_CATEGORIES } = require('./environmentControlCategories');

const TEMPLATE_PATH = path.join(__dirname, 'templates', 'Control Carpeta Medio Ambiente_Plantilla.xlsx');

const normalizeHeader = (value) => String(value ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();

function compareRows(a, b) {
  return (a.estado || '').localeCompare(b.estado || '', 'es')
    || a.ciudad.localeCompare(b.ciudad, 'es')
    || a.sucursal.localeCompare(b.sucursal, 'es');
}

// Llena la plantilla del usuario: clona la fila 2 (fila modelo) por sucursal.
async function buildEnvironmentControlWorkbook(rows, { templatePath = TEMPLATE_PATH } = {}) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);
  const sheet = workbook.worksheets[0];

  const columnByHeader = new Map();
  sheet.getRow(1).eachCell((cell, number) => columnByHeader.set(normalizeHeader(cell.value), number));
  const estadoCol = columnByHeader.get('ESTADO');
  const ciudadCol = columnByHeader.get('CIUDAD');
  const sucursalCol = columnByHeader.get('SUCURSAL');
  if (!estadoCol || !ciudadCol || !sucursalCol) {
    throw new Error('La plantilla debe tener las columnas Estado, Ciudad y SUCURSAL.');
  }
  const categoryColumns = ENVIRONMENT_CATEGORIES
    .map((category) => ({ key: category.key, column: columnByHeader.get(normalizeHeader(category.column)) }))
    .filter((item) => item.column);
  const valueColumns = categoryColumns.map((item) => item.column);
  const firstValueCol = Math.min(...valueColumns);
  const lastValueCol = Math.max(...valueColumns);
  const lastCol = Math.max(...columnByHeader.values());

  const model = sheet.getRow(2);
  const modelHeight = model.height;
  const styles = [];
  model.eachCell({ includeEmpty: true }, (cell, number) => { styles[number] = cell.style; });

  const sorted = [...rows].sort(compareRows);
  sorted.forEach((item, index) => {
    const row = sheet.getRow(2 + index);
    if (modelHeight) row.height = modelHeight;
    for (let number = 1; number <= lastCol; number += 1) {
      const cell = row.getCell(number);
      if (styles[number]) cell.style = styles[number];
      cell.value = null;
    }
    row.getCell(estadoCol).value = item.estado || '';
    row.getCell(ciudadCol).value = item.ciudad;
    row.getCell(sucursalCol).value = item.sucursal;
    for (const { key, column } of categoryColumns) {
      row.getCell(column).value = item.values?.[key] ?? 0;
    }
  });

  const lastRow = Math.max(2, 1 + sorted.length);
  const letter = (n) => sheet.getColumn(n).letter;
  const range = `${letter(firstValueCol)}2:${letter(lastValueCol)}${lastRow}`;
  if (sheet.conditionalFormattings.length) sheet.conditionalFormattings[0].ref = range;
  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: lastRow, column: lastCol } };
  return workbook.xlsx.writeBuffer();
}

module.exports = { buildEnvironmentControlWorkbook, TEMPLATE_PATH };
