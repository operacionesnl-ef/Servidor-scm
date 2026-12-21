'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  classifyEntry,
  calculateAgencySimilarity,
  createSearchReport,
  identifyAgency,
  normalizeWithAliases,
  parseFolderPeriod,
  parsePdfDateAndFolio,
} = require('../src/services/documentSearchEngine');

const agencies = [
  {
    _id: 'nissan-la-fe',
    nombre: 'Nissan La Fe',
    marca: 'Nissan',
    entidadFederativa: 'Nuevo León',
    razonSocial: 'Nissan La Fe SA de CV',
  },
  {
    _id: 'nissan-guadalupe',
    nombre: 'Nissan Guadalupe',
    marca: 'Nissan',
    entidadFederativa: 'Nuevo León',
    razonSocial: 'Nissan Guadalupe SA de CV',
  },
  {
    _id: 'toyota-fleteros',
    nombre: 'Toyota Fleteros',
    marca: 'Toyota',
    entidadFederativa: 'Nuevo León',
    razonSocial: 'Toyota Fleteros SA de CV',
  },
  {
    _id: 'honda-miramar',
    nombre: 'Honda Miramar',
    marca: 'Honda',
    entidadFederativa: 'Tamaulipas',
    razonSocial: 'Honda Miramar SA de CV',
  },
  { _id: 'hyundai-las-torres', nombre: 'Hyundai Las Torres', marca: 'Hyundai', entidadFederativa: 'Nuevo León' },
  { _id: 'bmw-cleber', nombre: 'BMW Cleber', marca: 'BMW', entidadFederativa: 'Nuevo León' },
  { _id: 'honda-lyp', nombre: 'Honda Laminado y Pintura', marca: 'Honda', entidadFederativa: 'Nuevo León' },
];

function entry(overrides = {}) {
  const name = overrides.name || 'Bitacora 2026 Nissan La Fe.xlsx';
  return {
    itemType: 'file',
    rootType: 'excelBitacoras',
    driveId: 'drive-1',
    name,
    path: `BITACORAS RP Y RME/${name}`,
    parentFolderId: 'folder-1',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    driveModifiedTime: '2026-12-10T10:00:00.000Z',
    ...overrides,
  };
}

test('normalizes accented names and applies aliases as complete words', () => {
  assert.equal(normalizeWithAliases('TOYOYA_FLETERO Nave2 GPE'), 'TOYOTA FLETEROS NAVE 2 GUADALUPE');
  assert.equal(normalizeWithAliases('Nave20'), 'NAVE20');
  assert.equal(normalizeWithAliases('NISSAN_LA_FÉ'), 'NISSAN LA FE');
  assert.equal(normalizeWithAliases('BitÃ¡cora de RP 2026'), 'BITACORA DE RP 2026');
  assert.equal(normalizeWithAliases('Honda L&P'), 'HONDA LYP');
  assert.equal(
    normalizeWithAliases('KAI BWM ZEEKER SEM BARARGAN NAVE1 NAVE3'),
    'KIA BMW ZEEKR SEMINUEVOS BARRAGAN NAVE 1 NAVE 3',
  );
  assert.equal(
    normalizeWithAliases('HONDA LAMINAOD YP LAMINAOYP LAMINADO Y P PLAZA AUTO GPE2Q VAZCONCELOS'),
    'HONDA LYP LYP LYP PLAZA AUTOMOTORES GUADALUPE 2Q VASCONCELOS',
  );
});

test('identifies branches exactly, resolves configured special cases, and avoids ambiguous brands', () => {
  assert.equal(identifyAgency('Bitacora 2026 Nissan La Fe.xlsx', agencies).agency._id, 'nissan-la-fe');
  assert.equal(identifyAgency('Bitacora 2026 Honda Tampico.xlsx', agencies).agency._id, 'honda-miramar');
  const ambiguousBrand = identifyAgency('Bitacora 2026 Nissan.xlsx', agencies);
  assert.notEqual(ambiguousBrand.status, 'matched');
  assert.equal(ambiguousBrand.candidates.length, 3);
});

test('uses the highest fuzzy agency score only above 75 percent', () => {
  const fuzzy = identifyAgency('Bitacora 2026 NISSAN_LA_FEE.xlsx', agencies);
  assert.equal(fuzzy.status, 'matched');
  assert.equal(fuzzy.agency._id, 'nissan-la-fe');
  assert.ok(fuzzy.similarityPercent > 75);

  const borderline = identifyAgency('NISSAN_LA', agencies);
  assert.ok(calculateAgencySimilarity('NISSAN_LA', agencies[0]) <= 75);
  assert.ok(borderline.similarityPercent <= 75);
  assert.notEqual(borderline.status, 'matched');
  assert.ok(calculateAgencySimilarity('NISSAN_LA_FEE', agencies[0]) > 75);
});

test('reports the best low-similarity candidate without assigning it automatically', () => {
  const result = classifyEntry(entry({ name: 'Bitacora 2026 NISSAN_LA.xlsx' }), agencies);
  assert.equal(result.status, 'pending_review');
  assert.ok(result.reasons.includes('AGENCIA_SIMILITUD_INSUFICIENTE'));
  assert.ok(result.agencySimilarityPercent > 0);
  assert.ok(result.candidates.some((candidate) => candidate.nombre === 'Nissan La Fe'));
});

test('removes city suffixes from agency names before comparing branch tokens', () => {
  const catalog = [
    {
      _id: 'nissan-linda-vista',
      nombre: 'Nissan Linda Vista MONTERREY',
      marca: 'NISSAN',
      ciudad: 'MONTERREY',
      entidadFederativa: 'NUEVO LEON',
    },
    {
      _id: 'nissan-laminado',
      nombre: 'Nissan Laminado Y Pintura SAN NICOLAS',
      marca: 'NISSAN',
      ciudad: 'SAN NICOLAS',
      entidadFederativa: 'NUEVO LEON',
    },
    {
      _id: 'nissan-la-fe',
      nombre: 'Nissan La Fe SAN NICOLAS',
      marca: 'NISSAN',
      ciudad: 'SAN NICOLAS',
      entidadFederativa: 'NUEVO LEON',
    },
    {
      _id: 'hyundai-las-torres',
      nombre: 'HYUNDAI Las Torres SAN PEDRO',
      marca: 'HYUNDAI',
      ciudad: 'SAN PEDRO',
      entidadFederativa: 'NUEVO LEON',
    },
    {
      _id: 'hyundai-sendero',
      nombre: 'HYUNDAI Sendero SAN NICOLAS',
      marca: 'HYUNDAI',
      ciudad: 'SAN NICOLAS',
      entidadFederativa: 'NUEVO LEON',
    },
  ];

  const lindaVista = identifyAgency('Bitácora de RP 2026_Nissan Linda Vista.xlsx', catalog);
  assert.equal(lindaVista.status, 'matched');
  assert.equal(lindaVista.agency._id, 'nissan-linda-vista');
  assert.equal(lindaVista.similarityPercent, 100);

  const lasTorres = identifyAgency('RP 2026_HYUNDAI LAS TORRES.xlsx', catalog);
  assert.equal(lasTorres.status, 'matched');
  assert.equal(lasTorres.agency._id, 'hyundai-las-torres');

  const sendero = identifyAgency('Bitacora de Residuos Peligrosos HYUNDAI SENDERO.xlsx', catalog);
  assert.equal(sendero.status, 'matched');
  assert.equal(sendero.agency._id, 'hyundai-sendero');
});

test('matches known city suffixes without city metadata and keeps them for location resolution', () => {
  const catalog = [
    { _id: 'nissan-linda-vista', nombre: 'Nissan Linda Vista MONTERREY', marca: 'NISSAN' },
    { _id: 'nissan-lyp', nombre: 'Nissan Laminado y Pintura SAN NICOLAS', marca: 'NISSAN' },
    { _id: 'toyota-sendero', nombre: 'Toyota Sendero SAN NICOLAS', marca: 'TOYOTA' },
    { _id: 'kia-saltillo', nombre: 'KIA Saltillo SALTILLO', marca: 'KIA' },
    { _id: 'byd-linda-vista', nombre: 'BYD Linda Vista GUADALUPE', marca: 'BYD' },
    { _id: 'honda-vasconcelos', nombre: 'Honda Vasconcelos SAN PEDRO', marca: 'HONDA' },
  ];
  const cases = [
    ['Bitacora de RP 2026 Nissan Linda Vista.xlsx', 'nissan-linda-vista'],
    ['Bitacora de RP 2026 NISSAN LYP.xlsx', 'nissan-lyp'],
    ['S_VALOR M TOYOTA SENDERO 93552 21-10-26.pdf', 'toyota-sendero'],
    ['Bitacora de RME 2026 KIA Saltillo.xlsx', 'kia-saltillo'],
    ['Bitacora de RP 2026 BYD Linda Vista.xlsx', 'byd-linda-vista'],
    ['Bitacora de RP 2026 Honda Vasconcelos.xlsx', 'honda-vasconcelos'],
  ];

  for (const [fileName, expectedId] of cases) {
    const result = identifyAgency(fileName, catalog);
    assert.equal(result.status, 'matched', fileName);
    assert.equal(result.agency._id, expectedId, fileName);
    assert.equal(result.similarityPercent, 100, fileName);
  }

  const rmeOnly = classifyEntry(entry({
    name: 'Bitacora de RME (Basura comun) 2026 - Sucursal Toyota Sendero.xlsx',
  }), catalog);
  assert.equal(rmeOnly.status, 'matched');
  assert.equal(rmeOnly.documentModule, 'rme');
  assert.equal(rmeOnly.year, 2026);
  assert.equal(rmeOnly.agencyName, 'Toyota Sendero SAN NICOLAS');

  const sameBranch = [
    {
      _id: 'sendero-nl',
      nombre: 'Toyota Sendero SAN NICOLAS',
      marca: 'TOYOTA',
      entidadFederativa: 'Nuevo León',
    },
    {
      _id: 'sendero-coahuila',
      nombre: 'Toyota Sendero SALTILLO',
      marca: 'TOYOTA',
      entidadFederativa: 'Coahuila',
    },
  ];
  assert.equal(identifyAgency('Bitacora Toyota Sendero SALTILLO', sameBranch).agency._id, 'sendero-coahuila');
  assert.equal(identifyAgency('Bitacora Toyota Sendero', sameBranch).agency._id, 'sendero-nl');

  const branchNamedForCity = [
    { _id: 'kia-saltillo-branch', nombre: 'KIA Saltillo', marca: 'KIA' },
  ];
  assert.equal(identifyAgency('Bitacora 2026 KIA Saltillo', branchNamedForCity).agency._id, 'kia-saltillo-branch');
});

test('uses manually confirmed abbreviations and selects the actual make before a dealer-group token', () => {
  const catalog = [
    { _id: 'kia-monclova', nombre: 'KIA Monclova', marca: 'KIA', ciudad: 'MONCLOVA' },
    { _id: 'kia-victoria', nombre: 'KIA Victoria', marca: 'KIA', ciudad: 'VICTORIA' },
    { _id: 'honda-universidad', nombre: 'Honda Universidad SAN NICOLAS', marca: 'HONDA', ciudad: 'SAN NICOLAS' },
    { _id: 'honda-gonzalitos', nombre: 'Honda Gonzalitos MONTERREY', marca: 'HONDA', ciudad: 'MONTERREY' },
    { _id: 'honda-saltillo-lyp', nombre: 'Honda Saltillo y LYP', marca: 'HONDA', ciudad: 'SALTILLO' },
    { _id: 'bmw-calzada', nombre: 'BMW Calzada SAN PEDRO', marca: 'BMW', ciudad: 'SAN PEDRO' },
    { _id: 'cleber-seminuevos', nombre: 'CLEBER Seminuevos Barragan SAN NICOLAS', marca: 'CLEBER', ciudad: 'SAN NICOLAS' },
  ];

  assert.equal(identifyAgency('Bitácora de RP 2026_KIA Pape.xlsx', catalog).agency._id, 'kia-monclova');
  assert.equal(identifyAgency('Bitacora_RP_Honda_UNI_migrada_2026.xlsx', catalog).agency._id, 'honda-universidad');
  assert.equal(identifyAgency('Bitacora de RP 2026_Honda Saltillo.xlsx', catalog).agency._id, 'honda-saltillo-lyp');
  assert.equal(identifyAgency('Bitácora de RP 2026_BMW CLEBER.xlsx', catalog).agency._id, 'bmw-calzada');
});

test('prioritizes the uniquely registered own Nave agency for RP and PDF names', () => {
  const catalog = [
    { _id: 'nave-1', nombre: 'Taller de Laminado y Pintura Nave 1 MONTERREY', marca: 'CLEBER', ciudad: 'MONTERREY' },
    { _id: 'nave-2', nombre: 'Taller de Laminado y Pintura Nave 2 MONTERREY', marca: 'CLEBER', ciudad: 'MONTERREY' },
    { _id: 'nave-3', nombre: 'Taller de Laminado y Pintura Nave 3 MONTERREY', marca: 'CLEBER', ciudad: 'MONTERREY' },
  ];
  assert.equal(identifyAgency('Bitacora de RP 2026 Taller LyP Nave 2.xlsx', catalog).agency._id, 'nave-2');
  assert.equal(identifyAgency('S_LAMINADO YP NAVE 2 93840 23-10-26.pdf', catalog).agency._id, 'nave-2');

  const pdf = classifyEntry(entry({
    rootType: 'pdfSoporte',
    name: 'S_LAMINADO YP NAVE 2 93840 23-10-26.pdf',
    path: 'SOPORTE (REMISION)/RP/2026/octubre 2026/LAMINADO Y PINTURA/S_LAMINADO YP NAVE 2 93840 23-10-26.pdf',
    mimeType: 'application/pdf',
  }), catalog.map((agency) => ({
    ...agency,
    razonSocial: 'Laminado y pintura Cleber, S.A. de C.V.',
  })));
  assert.equal(pdf.status, 'matched');
  assert.equal(pdf.agencyId, 'nave-2');
});

test('accepts RP-prefixed workbooks, repairs mojibake, and suggests an agency for missing-year files', () => {
  const rpPrefix = classifyEntry(entry({
    name: 'RP 2026_HYUNDAI LAS TORRES.xlsx',
    path: 'BITACORAS RP Y RME/RP 2026_HYUNDAI LAS TORRES.xlsx',
  }), agencies);
  assert.equal(rpPrefix.status, 'matched');
  assert.equal(rpPrefix.agencyId, 'hyundai-las-torres');

  const mojibake = classifyEntry(entry({
    name: 'BitÃ¡cora de RP 2026_Nissan La Fe.xlsx',
  }), agencies);
  assert.equal(mojibake.status, 'matched');
  assert.equal(mojibake.agencyId, 'nissan-la-fe');

  const missingYear = classifyEntry(entry({ name: 'BMW CLEBER.xlsx' }), agencies);
  assert.equal(missingYear.status, 'pending_review');
  assert.equal(missingYear.agencyId, 'bmw-cleber');
  assert.ok(missingYear.reasons.includes('BITACORA_ANIO_NO_IDENTIFICADO'));
  assert.ok(missingYear.reasons.includes('TIPO_DOCUMENTAL_NO_IDENTIFICADO'));

  const lyp = classifyEntry(entry({ name: 'Bitacora de RP 2026 Honda L&P.xlsx' }), agencies);
  assert.equal(lyp.status, 'matched');
  assert.equal(lyp.agencyId, 'honda-lyp');
});

test('does not use Nuevo León when a filename contains a conflicting catalog location', () => {
  const sameBranch = [
    { _id: 'branch-nl', nombre: 'Toyota Sendero', marca: 'Toyota', entidadFederativa: 'Nuevo León' },
    { _id: 'branch-coahuila', nombre: 'Toyota Sendero', marca: 'Toyota', entidadFederativa: 'Coahuila' },
  ];
  assert.equal(identifyAgency('Bitacora Toyota Sendero', sameBranch).agency._id, 'branch-nl');
  assert.equal(identifyAgency('Bitacora Toyota Sendero Coahuila', sameBranch).agency._id, 'branch-coahuila');
  assert.equal(identifyAgency('Bitacora Toyota Sendro Coahuila', sameBranch).agency._id, 'branch-coahuila');
});

test('parses Spanish folder periods and validates a PDF date and its preceding folio', () => {
  assert.deepEqual(parseFolderPeriod(
    'SOPORTE (REMISION)/Nissan La Fe SA de CV/Octubre 2026/folio 88472 6-10-26.pdf',
  ), { period: '2026-10', year: 2026, month: 10 });
  assert.deepEqual(parsePdfDateAndFolio('S_VALOR M TOYOYA FLETEROS 88472 6-10-26.pdf'), {
    date: '2026-10-06',
    folio: '88472',
    hasDate: true,
    valid: true,
  });
  assert.equal(parsePdfDateAndFolio('S_VALOR M TOYOTA 88472 31-02-26.pdf').valid, false);
});

test('recovers month, year, compact dates, and COT folios from PDF paths and names', () => {
  assert.deepEqual(parseFolderPeriod(
    'SOPORTES (REMISION)\\CONTENEDOR\\FEBRERO 26\\S_LAMINADO YP-NAVE1 FEB26.pdf',
  ), { period: '2026-02', year: 2026, month: 2 });
  assert.deepEqual(parseFolderPeriod(
    'SOPORTES (REMISION)/CONTENEDOR/documento ABR26.pdf',
  ), { period: '2026-04', year: 2026, month: 4 });
  assert.deepEqual(parseFolderPeriod(
    'SOPORTES (REMISION)/RP/2026/archivo 190626.pdf',
  ), { period: '2026-06', year: 2026, month: 6 });
  assert.deepEqual(parsePdfDateAndFolio('s_RELEVANCIA M KAI CUMBRES 48936 190626.pdf'), {
    date: '2026-06-19',
    folio: '48936',
    hasDate: true,
    valid: true,
  });
  assert.deepEqual(parsePdfDateAndFolio('s_RELEVANCIA M KAI CUMBRES 48936 190626(1).pdf'), {
    date: '2026-06-19',
    folio: '48936',
    hasDate: true,
    valid: true,
  });
  assert.deepEqual(parsePdfDateAndFolio('549332 PENTA M H LAS TORRES 020126.pdf'), {
    date: '2026-01-02',
    folio: '549332',
    hasDate: true,
    valid: true,
  });
  assert.deepEqual(parsePdfDateAndFolio('S_LAMINADO YP NAVE3 COT629 MAY26.pdf'), {
    date: null,
    folio: 'COT629',
    hasDate: false,
    valid: true,
  });

  const directRootPdf = classifyEntry(entry({
    rootType: 'pdfSoporte',
    name: 'S_VALOR M TOYOTA FLETEROS COT629 MAY26.pdf',
    path: 'SOPORTES (REMISION)/S_VALOR M TOYOTA FLETEROS COT629 MAY26.pdf',
    ancestorFolderIds: ['pdf-root'],
    mimeType: 'application/pdf',
  }), agencies);
  assert.equal(directRootPdf.period, '2026-05');
  assert.equal(directRootPdf.status, 'pending_review');
  assert.ok(directRootPdf.reasons.includes('PDF_EN_RAIZ'));
});

test('uses agency legal names and filename aliases to classify the supplied PDF examples', () => {
  const catalog = [
    { _id: 'kia-cumbres', nombre: 'KIA Cumbres MONTERREY', marca: 'KIA', ciudad: 'MONTERREY', razonSocial: 'Relevancia Motriz, S.A. de C.V.' },
    { _id: 'nave-1', nombre: 'Taller de Laminado y Pintura Nave 1 MONTERREY', marca: 'CLEBER', ciudad: 'MONTERREY', razonSocial: 'Laminado y pintura cleber, S.A. de C.V.' },
    { _id: 'nave-3', nombre: 'Taller de Laminado y Pintura Nave 3 MONTERREY', marca: 'CLEBER', ciudad: 'MONTERREY', razonSocial: 'Laminado y pintura cleber, S.A. de C.V.' },
    { _id: 'zeekr', nombre: 'ZEEKR Geely Vasconcelos SAN PEDRO', marca: 'GEELY', ciudad: 'SAN PEDRO', razonSocial: 'Inteligencia Motriz, S.A. de C.V.' },
    { _id: 'bmw-calzada', nombre: 'BMW Calzada SAN PEDRO', marca: 'BMW', ciudad: 'SAN PEDRO', razonSocial: 'Innovación Motriz, S.A. de C.V.' },
    { _id: 'hyundai-las-torres', nombre: 'HYUNDAI Las Torres SAN PEDRO', marca: 'HYUNDAI', ciudad: 'SAN PEDRO', razonSocial: 'Penta Motriz, S.A. de C.V.' },
    { _id: 'cleber-barragan', nombre: 'CLEBER Seminuevos Barragán SAN NICOLAS', marca: 'CLEBER', ciudad: 'SAN NICOLAS', razonSocial: 'Cleber Seminuevos, S.A. de C.V.' },
    { _id: 'cleber-fleteros', nombre: 'CLEBER Seminuevos Fleteros MONTERREY', razonSocial: 'Cleber Seminuevos, S.A. de C.V.' },
    { _id: 'gwm-linda-vista', nombre: 'GWM Linda Vista MONTERREY', marca: 'GWM', ciudad: 'MONTERREY', razonSocial: 'Fortaleza Motriz, S.A. de C.V.' },
    { _id: 'gwm-tampico', nombre: 'GWM Tampico', marca: 'GWM', ciudad: 'TAMPICO', razonSocial: 'Fortaleza Motriz, S.A. de C.V.' },
    { _id: 'nissan-guadalupe', nombre: 'Nissan Guadalupe', marca: 'NISSAN', ciudad: 'GUADALUPE', razonSocial: 'Autotal, S.A. de C.V.' },
    { _id: 'nissan-la-fe', nombre: 'Nissan La Fe SAN NICOLAS', marca: 'NISSAN', ciudad: 'SAN NICOLAS', razonSocial: 'Autotal, S.A. de C.V.' },
  ];
  const examples = [
    ['SOPORTES (REMISION)/RP/2026/JUNIO 2026/RELEVANCIA MOTRIZ/s_RELEVANCIA M KAI CUMBRES 48936 190626.pdf', 'kia-cumbres', '2026-06', '48936', '2026-06-19'],
    ['SOPORTES (REMISION)/CONTENEDOR/FEBRERO 26/S_LAMINADO YP-NAVE1 FEB26.pdf', 'nave-1', '2026-02', '', null],
    ['SOPORTES (REMISION)/CONTENEDOR/MAYO 26/S_LAMINADO YP NAVE3 COT629 MAY26.pdf', 'nave-3', '2026-05', 'COT629', null],
    ['SOPORTES (REMISION)/CONTENEDOR/MAYO 26/S_INTELIGENCIA M ZEEKER COT622 MAY26.pdf', 'zeekr', '2026-05', 'COT622', null],
    ['SOPORTES (REMISION)/RP/2026/MARZO 2026/INNOVACION MOTRIZ/S_INNOVACION M BWM P 567317 12-3-26.pdf', 'bmw-calzada', '2026-03', '567317', '2026-03-12'],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/1QUINCENA ENERO/549332 PENTA M H LAS TORRES 020126.pdf', 'hyundai-las-torres', '2026-01', '549332', '2026-01-02'],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/2QUINCENA ENERO/PENTA M-LAS TORRES 2Q ENE26.pdf', 'hyundai-las-torres', '2026-01', '', null],
    ['SOPORTES (REMISION)/CONTENEDOR/MAYO 26/S_CLEBER SEM BARRAGAN COT618 MAY26.pdf', 'cleber-barragan', '2026-05', 'COT618', null],
    ['SOPORTES (REMISION)/CONTENEDOR/MAYO 26/S_CLEBER SEM FLETEROS COT617 MAY26.pdf', 'cleber-fleteros', '2026-05', 'COT617', null],
    ['SOPORTES (REMISION)/RP/2026/ABRIL 2026/CLEBER SEMINUEVOS/s_CLEBER SEMI BARARGAN 567977 1-4-26.pdf', 'cleber-barragan', '2026-04', '567977', '2026-04-01'],
    ['SOPORTES (REMISION)/CONTENEDOR/MAYO 26/S_AUTOTAL GPE COT635 MAY26.pdf', 'nissan-guadalupe', '2026-05', 'COT635', null],
  ];

  for (const [path, agencyId, period, folio, date] of examples) {
    const name = path.split('/').pop();
    const result = classifyEntry(entry({
      rootType: 'pdfSoporte',
      name,
      path,
      mimeType: 'application/pdf',
    }), catalog);
    assert.equal(result.agencyId, agencyId, name);
    assert.equal(result.period, period, name);
    assert.equal(result.folio, folio, name);
    assert.equal(result.date, date, name);
    assert.ok(!result.reasons.includes('RAZON_SOCIAL_INCOMPATIBLE'), name);
  }

  const missingBranch = classifyEntry(entry({
    rootType: 'pdfSoporte',
    name: 'S_FORTALEZA M-GWM VASCONCELOS COT620 FEB26.pdf',
    path: 'SOPORTES (REMISION)/CONTENEDOR/FEBRERO 26/S_FORTALEZA M-GWM VASCONCELOS COT620 FEB26.pdf',
    mimeType: 'application/pdf',
  }), catalog);
  assert.equal(missingBranch.agencyId, '');
  assert.ok(missingBranch.reasons.includes('AGENCIA_SIMILITUD_INSUFICIENTE')
    || missingBranch.reasons.includes('AGENCIA_NO_IDENTIFICADA'));
});

test('identifies Honda LYP, Nissan GPE/LYP, Nave 2, BYD Vasconcelos, and Toyota LYP PDF variants', () => {
  const catalog = [
    { _id: 'honda-lyp-mty', nombre: 'Honda Laminado y Pintura MONTERREY', marca: 'HONDA', ciudad: 'MONTERREY', entidadFederativa: 'NUEVO LEON', razonSocial: 'Plaza Automotores, S.A. de C.V.' },
    { _id: 'honda-lyp-juarez', nombre: 'Honda Laminado y Pintura CD. JUAREZ', marca: 'HONDA', ciudad: 'CD. JUAREZ', entidadFederativa: 'CHIHUAHUA', razonSocial: 'Plaza Automotores, S.A. de C.V.' },
    { _id: 'honda-saltillo-lyp', nombre: 'Honda Saltillo y LYP', marca: 'HONDA', ciudad: 'SALTILLO', entidadFederativa: 'COAHUILA', razonSocial: 'Plaza Automotores, S.A. de C.V.' },
    { _id: 'nave-2', nombre: 'Taller de Laminado y Pintura Nave 2 MONTERREY', marca: 'CLEBER', ciudad: 'MONTERREY', entidadFederativa: 'NUEVO LEON', razonSocial: 'Laminado y pintura cleber, S.A. de C.V.' },
    { _id: 'nissan-guadalupe', nombre: 'Nissan Guadalupe', marca: 'NISSAN', ciudad: 'GUADALUPE', entidadFederativa: 'NUEVO LEON', razonSocial: 'Autotal, S.A. de C.V.' },
    { _id: 'nissan-lyp', nombre: 'Nissan Laminado y Pintura SAN NICOLAS', marca: 'NISSAN', ciudad: 'SAN NICOLAS', entidadFederativa: 'NUEVO LEON', razonSocial: 'Autotal, S.A. de C.V.' },
    { _id: 'byd-vasconcelos', nombre: 'BYD Vasconcelos SAN PEDRO', marca: 'BYD', ciudad: 'SAN PEDRO', entidadFederativa: 'NUEVO LEON', razonSocial: 'Evolución Motriz, S.A. de C.V.' },
    { _id: 'toyota-lyp', nombre: 'Toyota Laminado y Pintura MONTERREY', marca: 'TOYOTA', ciudad: 'MONTERREY', entidadFederativa: 'NUEVO LEON', razonSocial: 'Valor Motriz, S. de R.L. de C.V.' },
  ];
  const examples = [
    ['SOPORTES (REMISION)/RP/2026/ABRIL 2026/PLAZA AUTOMOTORES/S_PLAZA AUTO HONDA LAMINAOD YP 568070 070426.pdf', 'honda-lyp-mty', '2026-04', '568070', '2026-04-07'],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/1QUINCENA ENERO/552007 LAMINADO Y P NAVE2 090126.pdf', 'nave-2', '2026-01', '552007', '2026-01-09'],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/2QUINCENA ENERO/AUTOTAL-NISSAN GPE2Q ENE26.pdf', 'nissan-guadalupe', '2026-01', '', null],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/2QUINCENA ENERO/AUTOTAL-NISSAN LAMINADO YP 2Q ENE26.pdf', 'nissan-lyp', '2026-01', '', null],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/2QUINCENA ENERO/EVOLUCION M- VAZCONCELOS 2Q ENE26.pdf', 'byd-vasconcelos', '2026-01', '', null],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/2QUINCENA ENERO/PLAZA AUTO-LAMINADO YP 2QENE26.pdf', 'honda-lyp-mty', '2026-01', '', null],
    ['SOPORTES (REMISION)/RP/2026/ENERO 2026/2QUINCENA ENERO/VALOR M-TOYOTA LAMINADOYP 2Q ENE26.pdf', 'toyota-lyp', '2026-01', '', null],
    ['SOPORTES (REMISION)/RP/2026/MAYO 2026/PLAZA AUTOMOTORES/s_PLAZA AUTO HONDA LAMINAOYP 35797 12-5-26.pdf', 'honda-lyp-mty', '2026-05', '35797', '2026-05-12'],
  ];

  for (const [path, agencyId, period, folio, date] of examples) {
    const name = path.split('/').pop();
    const result = classifyEntry(entry({
      rootType: 'pdfSoporte',
      name,
      path,
      mimeType: 'application/pdf',
    }), catalog);
    assert.equal(result.agencyId, agencyId, name);
    assert.equal(result.period, period, name);
    assert.equal(result.folio, folio, name);
    assert.equal(result.date, date, name);
    assert.ok(!result.reasons.includes('RAZON_SOCIAL_INCOMPATIBLE'), name);
  }
});

test('checks PDF legal-name compatibility and sends period/date mismatches to review', () => {
  const result = classifyEntry(entry({
    rootType: 'pdfSoporte',
    name: 'S_VALOR M NISSAN LA FE 88472 6-11-26.pdf',
    path: 'SOPORTE (REMISION)/Nissan La Fe SA de CV/Octubre 2026/archivo.pdf',
    mimeType: 'application/pdf',
  }), agencies);
  assert.equal(result.status, 'pending_review');
  assert.ok(result.reasons.includes('FECHA_NO_COINCIDE'));
  assert.ok(!result.reasons.includes('FOLIO_NO_IDENTIFICADO'));

  const incompatibleLegalName = classifyEntry(entry({
    rootType: 'pdfSoporte',
    name: 'S_VALOR M NISSAN LA FE 88472 6-10-26.pdf',
    path: 'SOPORTE (REMISION)/Toyota Fleteros SA de CV/Octubre 2026/S_VALOR M NISSAN LA FE 88472 6-10-26.pdf',
    mimeType: 'application/pdf',
  }), agencies);
  assert.equal(incompatibleLegalName.agencyId, 'nissan-la-fe');
  assert.ok(incompatibleLegalName.reasons.includes('RAZON_SOCIAL_INCOMPATIBLE'));
});

test('matches PDF corporate folders after removing Mexican legal-entity suffixes', () => {
  const agency = {
    _id: 'lexus',
    nombre: 'LEXUS MONTERREY',
    marca: 'LEXUS',
    ciudad: 'SAN PEDRO',
    razonSocial: 'Valor Motriz Premium, S. de R.L. de C.V.',
  };
  const result = classifyEntry(entry({
    rootType: 'pdfSoporte',
    name: 'S_VALOR MP LEXXUS 96240 29-10-26.pdf',
    path: "SOPORTE (REMISION)/RP'S/2026/octubre 2026/VALOR MOTRIZ PREMIUM/S_VALOR MP LEXXUS 96240 29-10-26.pdf",
    mimeType: 'application/pdf',
  }), [agency]);

  assert.equal(result.status, 'matched');
  assert.equal(result.agencyId, 'lexus');
  assert.equal(result.agencySimilarityPercent, 100);
});

test('selects the most recently modified workbook and flags older copies as replaced', () => {
  const report = createSearchReport([
    entry({ driveId: 'old', driveModifiedTime: '2026-12-01T10:00:00Z' }),
    entry({ driveId: 'new', name: 'Bitacora 2026 Nissan La Fe actualizada.xlsx', driveModifiedTime: '2026-12-02T10:00:00Z' }),
  ], agencies);
  assert.equal(report.results.find((result) => result.driveId === 'old').status, 'replaced');
  assert.equal(report.results.find((result) => result.driveId === 'new').status, 'matched');
  assert.equal(report.summary.bitacorasAssigned, 1);
});

test('keeps the original PDF and flags its (1) copy as a duplicate', () => {
  const pdfEntry = (driveId, name) => entry({
    driveId,
    rootType: 'pdfSoporte',
    name,
    path: `SOPORTE (REMISION)/Toyota Fleteros SA de CV/Octubre 2026/${name}`,
    mimeType: 'application/pdf',
  });
  const report = createSearchReport([
    pdfEntry('original', 'S_VALOR M TOYOYA FLETEROS 88472 6-10-26.pdf'),
    pdfEntry('copy', 'S_VALOR M TOYOYA FLETEROS 88472 6-10-26(1).pdf'),
  ], agencies);
  assert.equal(report.results.find((result) => result.driveId === 'original').status, 'matched');
  assert.equal(report.results.find((result) => result.driveId === 'copy').status, 'duplicate');
});

test('requires a unique year and keeps RME-only workbooks out of the RP list', () => {
  const report = createSearchReport([
    entry({ driveId: 'ambiguous', name: 'Bitacora 2026 2027 Nissan La Fe.xlsx' }),
    entry({ driveId: 'no-year', name: 'Bitacora Nissan La Fe.xlsx' }),
    entry({ driveId: 'wrong-extension', name: 'Bitacora 2026 Nissan La Fe.pdf' }),
    entry({ driveId: 'old-year', name: 'Bitacora 2024 Nissan La Fe.xlsx' }),
    entry({ driveId: 'rme', name: 'Bitacora de RME 2026 Nissan La Fe.xlsx' }),
  ], agencies);
  assert.ok(report.results.find((result) => result.driveId === 'ambiguous').reasons
    .includes('BITACORA_ANIO_AMBIGUO'));
  assert.equal(report.results.find((result) => result.driveId === 'no-year').status, 'pending_review');
  assert.equal(report.results.find((result) => result.driveId === 'old-year').status, 'ignored');
  assert.ok(report.results.find((result) => result.driveId === 'old-year').reasons
    .includes('BITACORA_ANIO_NO_PERMITIDO'));
  assert.ok(report.results.find((result) => result.driveId === 'no-year').reasons
    .includes('BITACORA_ANIO_NO_IDENTIFICADO'));
  assert.ok(report.results.find((result) => result.driveId === 'wrong-extension').reasons
    .includes('EXTENSION_NO_ADMITIDA'));
  const rme = report.results.find((result) => result.driveId === 'rme');
  assert.equal(rme.status, 'matched');
  assert.equal(rme.documentModule, 'rme');
  assert.equal(rme.agencyName, 'Nissan La Fe');
});

test('does not treat an RP and an RME workbook of the same year as duplicates', () => {
  const report = createSearchReport([
    entry({ driveId: 'rp', name: 'Bitacora de RP 2026 Nissan La Fe.xlsx', driveModifiedTime: '2026-01-01T00:00:00Z' }),
    entry({ driveId: 'rme', name: 'Bitacora de RME (Basura comun) 2026 - Nissan La Fe.xlsx', driveModifiedTime: '2026-01-01T00:00:00Z' }),
  ], agencies);
  const byId = Object.fromEntries(report.results.map((result) => [result.driveId, result]));
  assert.equal(byId.rp.status, 'matched');
  assert.equal(byId.rp.documentModule, 'rp');
  assert.equal(byId.rme.status, 'matched');
  assert.equal(byId.rme.documentModule, 'rme');
});
