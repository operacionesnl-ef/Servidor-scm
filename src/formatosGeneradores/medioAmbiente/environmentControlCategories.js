'use strict';

// Cada categoría = una columna de la plantilla (por texto de encabezado) y las reglas con las
// que se reconoce su carpeta en Drive. Una carpeta coincide si contiene TODOS los tokens de
// alguna regla en `all` y ninguno de `none`. Los tokens se corrigen contra
// ENVIRONMENT_VOCABULARY (errores de dedo y plurales: PERNMISO, EMOSIONES, AGUAS, DESCARGAS...).
// Categorías sin carpeta en Drive quedan en 0.
const ENVIRONMENT_CATEGORIES = [
  { key: 'coaEstatal', column: 'COA ESTATAL', all: [['coa', 'estatal']] },
  { key: 'coaFederal', column: 'COA FEDERAL', all: [['coa', 'federal']] },
  {
    key: 'estudioEmisiones',
    column: 'ESTUDIO DE EMISIONES A LA ATMOSFERA',
    all: [['emisiones'], ['atmosfera']],
    none: ['licencia', 'funcionamiento'],
  },
  { key: 'estudioAgua', column: 'ESTUDIO DESCARGA DE AGUA', all: [['estudio', 'descarga', 'agua']] },
  { key: 'licenciaFuncionamiento', column: 'LICENCIA FUNCIONAMIENTO', all: [['licencia', 'funcionamiento']] },
  { key: 'licenciaSuelo', column: 'LICENCIA DE USO DE SUELO', all: [['licencia', 'suelo']] },
  { key: 'permisoAgua', column: 'PERMISO DESCARGA DE AGUA RESIDUAL', all: [['permiso', 'descarga', 'agua']] },
  { key: 'planRme', column: 'PLAN DE MANEJO RME', all: [['plan', 'manejo', 'rme']] },
  { key: 'planRp', column: 'PLAN DE MANEJO RP', all: [['plan', 'manejo', 'rp']] },
  { key: 'registroRme', column: 'REGISTRO RME', all: [['registro', 'rme']] },
  { key: 'registroRp', column: 'REGISTRO RP', all: [['registro', 'rp'], ['registro', 'nra']] },
  { key: 'ria', column: 'RIA', all: [['ria'], ['impacto', 'ambiental']] },
];

const ENVIRONMENT_VOCABULARY = [
  'agua', 'ambiental', 'atmosfera', 'coa', 'descarga', 'emisiones', 'estatal', 'estudio', 'federal',
  'funcionamiento', 'impacto', 'licencia', 'manejo', 'nra', 'permiso', 'plan', 'registro', 'rme',
  'suelo', 'uso',
];

module.exports = { ENVIRONMENT_CATEGORIES, ENVIRONMENT_VOCABULARY };
