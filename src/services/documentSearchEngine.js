'use strict';

const MONTHS = new Map([
  ['enero', 1],
  ['ene', 1],
  ['febrero', 2],
  ['feb', 2],
  ['marzo', 3],
  ['mar', 3],
  ['abril', 4],
  ['abr', 4],
  ['mayo', 5],
  ['may', 5],
  ['junio', 6],
  ['jun', 6],
  ['julio', 7],
  ['jul', 7],
  ['agosto', 8],
  ['ago', 8],
  ['septiembre', 9],
  ['setiembre', 9],
  ['sep', 9],
  ['set', 9],
  ['octubre', 10],
  ['oct', 10],
  ['noviembre', 11],
  ['nov', 11],
  ['diciembre', 12],
  ['dic', 12],
]);

const ALIASES = new Map([
  ['LYP', 'LYP'],
  ['YP', 'Y PINTURA'],
  ['KAI', 'KIA'],
  ['BWM', 'BMW'],
  ['ZEEKER', 'ZEEKR'],
  ['SEM', 'SEMINUEVOS'],
  ['BARARGAN', 'BARRAGAN'],
  ['GPE', 'GUADALUPE'],
  ['CARR', 'CARRETERA'],
  ['LINDAVISTA', 'LINDA VISTA'],
  ['NAVE1', 'NAVE 1'],
  ['NAVE2', 'NAVE 2'],
  ['NAVE3', 'NAVE 3'],
  ['LEXXUS', 'LEXUS'],
  ['TOYOYA', 'TOYOTA'],
  ['FLETERO', 'FLETEROS'],
  ['UNI', 'UNIVERSIDAD'],
  ['PAPE', 'MONCLOVA'],
]);

const SPECIAL_CASES = [
  { source: 'HONDA TAMPICO', target: 'HONDA MIRAMAR' },
  { source: 'HONDA SALTILLO Y LAMINADO Y PINTURA', target: 'HONDA SALTILLO Y LAMINADO Y PINTURA' },
  { source: 'GEELY VASCONCELOS', target: 'ZEEKR GEELY VASCONCELOS' },
];

const AGENCY_SIMILARITY_THRESHOLD = 75;
const FILE_NOISE_TOKENS = new Set([
  'BITACORA',
  'BITACORAS',
  'RP',
  'RME',
  'DE',
  'COPIA',
  'ACTUALIZADO',
  'ACTUALIZADA',
  'MIGRADA',
  'MIGRADO',
  'ENERO',
  'FEBRERO',
  'MARZO',
  'ABRIL',
  'MAYO',
  'JUNIO',
  'JULIO',
  'AGOSTO',
  'SEPTIEMBRE',
  'SETIEMBRE',
  'OCTUBRE',
  'NOVIEMBRE',
  'DICIEMBRE',
]);
const AGENCY_LABEL_TOKENS = new Set(['AGENCIA', 'SUCURSAL', 'DE', 'DEL', 'EL', 'LA', 'LAS', 'LOS', 'Y']);
const AGENCY_NAME_LOCATION_SUFFIXES = [
  'SAN NICOLAS',
  'SAN PEDRO',
  'MONTERREY',
  'GUADALUPE',
  'SALTILLO',
];
const MONTH_PATTERN = [...MONTHS.keys()]
  .sort((a, b) => b.length - a.length)
  .join('|');

function normalizeText(value) {
  return String(value || '')
    .replace(/\u00c3(?:\u00a1|\u0192\u00c2\u00a1)/g, 'a')
    .replace(/\u00c3(?:\u00a9|\u0192\u00c2\u00a9)/g, 'e')
    .replace(/\u00c3(?:\u00ad|\u0192\u00c2\u00ad)/g, 'i')
    .replace(/\u00c3(?:\u00b3|\u0192\u00c2\u00b3)/g, 'o')
    .replace(/\u00c3(?:\u00ba|\u0192\u00c2\u00ba)/g, 'u')
    .replace(/\u00c3(?:\u00b1|\u0192\u00c2\u00b1)/g, 'n')
    .replace(/\u00c3(?:\u00bc|\u0192\u00c2\u00bc)/g, 'u')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[´`']/g, '')
    .toLocaleUpperCase('es-MX')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function normalizeWithAliases(value) {
  return normalizeText(value)
    .replace(/\bPLAZA AUTO\b/g, 'PLAZA AUTOMOTORES')
    .replace(/\bVAZCONCELOS\b/g, 'VASCONCELOS')
    .replace(/\bGPE(?=[12]Q\b)/g, 'GPE ')
    .replace(/\bLAMINA(?:DO|OD|O|D)\s*(?:Y\s*)?P(?:INTURA)?\b/g, 'LYP')
    .replace(/\bL(?:\s+Y)?\s+P\b/g, 'LYP')
    .replace(/\b[A-Z0-9]+\b/g, (word) => ALIASES.get(word) || word)
    .replace(/\s+/g, ' ')
    .trim();
}

function getAgencyLocationNames(agency) {
  const locations = [agency.ciudad, agency.entidadFederativa]
    .filter(Boolean)
    .map(normalizeWithAliases);
  const nameTokens = normalizeWithAliases(agency.nombre).split(' ').filter(Boolean);
  const brandTokens = agency.marca || agency.brand
    ? normalizeWithAliases(agency.marca || agency.brand).split(' ').filter(Boolean)
    : [];
  const minimumNameTokens = brandTokens.length ? brandTokens.length + 1 : 2;
  for (const location of AGENCY_NAME_LOCATION_SUFFIXES) {
    const locationTokens = location.split(' ');
    const locationStart = nameTokens.length - locationTokens.length;
    if (locationStart >= minimumNameTokens
      && locationTokens.every((token, index) => nameTokens[locationStart + index] === token)) {
      locations.push(location);
    }
  }
  return [...new Set(locations.filter(Boolean))];
}

function removeLocationSuffix(tokens, locations, minimumRemainingTokens) {
  const locationTokens = locations
    .map((location) => normalizeWithAliases(location).split(' ').filter(Boolean))
    .filter((suffix) => suffix.length)
    .sort((a, b) => b.length - a.length);
  for (const suffix of locationTokens) {
    const start = tokens.length - suffix.length;
    if (start >= minimumRemainingTokens
      && suffix.every((token, index) => tokens[start + index] === token)) {
      return tokens.slice(0, start);
    }
  }
  return [...tokens];
}

function getNormalizedAgencyName(agency) {
  const tokens = normalizeWithAliases(agency.nombre)
    .split(' ')
    .filter(Boolean);
  const brandTokens = agency.marca || agency.brand
    ? normalizeWithAliases(agency.marca || agency.brand).split(' ').filter(Boolean)
    : [];
  return removeLocationSuffix(
    tokens,
    getAgencyLocationNames(agency),
    brandTokens.length ? brandTokens.length + 1 : 2,
  ).join(' ');
}

function containsPhrase(text, phrase) {
  return Boolean(phrase) && (` ${text} `).includes(` ${phrase} `);
}

function parseBitacoraYear(name) {
  const years = [...new Set(normalizeText(name).match(/\b20\d{2}\b/g) || [])];
  if (years.length > 1) return { year: null, reason: 'BITACORA_ANIO_AMBIGUO' };
  if (years.length === 1 && !['2025', '2026', '2027'].includes(years[0])) {
    return { year: null, reason: 'BITACORA_ANIO_NO_PERMITIDO', ignored: true };
  }
  if (years.length === 1) return { year: Number(years[0]), reason: '' };
  return { year: null, reason: 'BITACORA_ANIO_NO_IDENTIFICADO' };
}

function parseFolderPeriod(path) {
  const segments = String(path || '').split(/[\\/]/).filter(Boolean);
  const folders = segments.slice(0, -1);
  const fileName = segments[segments.length - 1] || '';
  const parseSegment = (segment) => {
    const normalized = normalizeText(segment).toLocaleLowerCase('es-MX');
    const match = normalized.match(new RegExp(`(?:^|[^a-z])(${MONTH_PATTERN})(?:\\s*)(20\\d{2}|\\d{2})(?!\\d)`));
    if (match) {
      const year = Number(match[2].length === 2 ? `20${match[2]}` : match[2]);
      return { month: MONTHS.get(match[1]), year };
    }
    const monthMatch = normalized.match(new RegExp(`(?:^|[^a-z])(${MONTH_PATTERN})(?:$|[^a-z])`));
    return monthMatch ? { month: MONTHS.get(monthMatch[1]), year: null } : null;
  };
  const toPeriod = ({ month, year }) => ({
    period: `${year}-${String(month).padStart(2, '0')}`,
    year,
    month,
  });
  const yearTokens = folders.flatMap((folder) => (
    normalizeText(folder).match(/\b20\d{2}\b/g) || []
  ));
  const pathYear = yearTokens.length ? Number(yearTokens[yearTokens.length - 1]) : null;
  const explicitFolderPeriod = folders
    .map(parseSegment)
    .filter((period) => period?.year)
    .pop();
  if (explicitFolderPeriod) return toPeriod(explicitFolderPeriod);

  const filePeriod = parseSegment(fileName);
  if (filePeriod?.year) return toPeriod(filePeriod);

  const parsedDate = parsePdfDateAndFolio(fileName);
  const folderMonth = folders.map(parseSegment).filter(Boolean).pop();
  if (folderMonth) {
    const year = folderMonth.year || pathYear || (parsedDate.date ? Number(parsedDate.date.slice(0, 4)) : null);
    if (year) return toPeriod({ ...folderMonth, year });
  }
  if (filePeriod) {
    const year = pathYear || (parsedDate.date ? Number(parsedDate.date.slice(0, 4)) : null);
    if (year) return toPeriod({ ...filePeriod, year });
  }
  if (parsedDate.date) {
    const [year, month] = parsedDate.date.split('-').map(Number);
    return toPeriod({ year, month });
  }
  return null;
}

function parsePdfDateAndFolio(name) {
  const withoutExtension = String(name || '')
    .replace(/\.[^.]+$/, '')
    .replace(/\s*\(\d+\)\s*$/, '');
  const separatedMatches = [...withoutExtension.matchAll(/(\d{1,2})-(\d{1,2})-(\d{2})(?!\d)/g)];
  const separatedMatch = separatedMatches[separatedMatches.length - 1];
  const compactMatch = withoutExtension.match(/(?:^|[^0-9])(\d{6})\s*$/);
  const match = separatedMatch || compactMatch;
  if (!match) {
    const folioMatch = withoutExtension.match(/\b(COT\d+)\b/i);
    return {
      date: null,
      folio: folioMatch ? folioMatch[1].toUpperCase() : null,
      hasDate: false,
      valid: true,
    };
  }
  const day = Number(separatedMatch ? match[1] : match[1].slice(0, 2));
  const month = Number(separatedMatch ? match[2] : match[1].slice(2, 4));
  const shortYear = separatedMatch ? match[3] : match[1].slice(4, 6);
  const year = 2000 + Number(shortYear);
  const candidate = new Date(Date.UTC(year, month - 1, day));
  const valid = candidate.getUTCFullYear() === year
    && candidate.getUTCMonth() === month - 1
    && candidate.getUTCDate() === day;
  const dateStart = separatedMatch
    ? match.index
    : match.index + match[0].lastIndexOf(match[1]);
  const precedingName = withoutExtension.slice(0, dateStart);
  const folioMatches = [...precedingName.matchAll(/\b(COT\d+|\d{4,})\b/gi)];
  const folioMatch = folioMatches[folioMatches.length - 1];
  return {
    date: valid ? `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null,
    folio: folioMatch ? folioMatch[1].toUpperCase() : null,
    hasDate: true,
    valid,
  };
}

function findAgencyByTarget(target, agencies) {
  const normalizedTarget = normalizeWithAliases(target);
  const matches = agencies.filter((agency) => (
    getNormalizedAgencyName(agency) === normalizedTarget
    || containsPhrase(getNormalizedAgencyName(agency), normalizedTarget)
  ));
  return matches;
}

function levenshteinRatio(left, right) {
  if (left === right) return 100;
  if (!left || !right) return 0;
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    let diagonal = previous[0];
    previous[0] = leftIndex;
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      const above = previous[rightIndex];
      const substitutionCost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      previous[rightIndex] = Math.min(
        previous[rightIndex] + 1,
        previous[rightIndex - 1] + 1,
        diagonal + substitutionCost,
      );
      diagonal = above;
    }
  }
  return ((Math.max(left.length, right.length) - previous[right.length])
    / Math.max(left.length, right.length)) * 100;
}

function getAgencyTokenGroups(agency) {
  let nameTokens = normalizeWithAliases(agency.nombre)
    .split(' ')
    .filter((token) => token && !AGENCY_LABEL_TOKENS.has(token));
  const brandValue = agency.marca || agency.brand;
  const brandTokens = brandValue
    ? normalizeWithAliases(brandValue).split(' ').filter(Boolean)
    : [];
  const locations = getAgencyLocationNames(agency);
  nameTokens = removeLocationSuffix(
    nameTokens,
    locations,
    brandTokens.length ? brandTokens.length + 1 : 2,
  );
  let branchTokens = agency.sucursal
    ? normalizeWithAliases(agency.sucursal).split(' ').filter(Boolean)
    : [...nameTokens];
  if (!agency.sucursal && brandTokens.length) {
    branchTokens = removeTokenSequence(branchTokens, brandTokens);
  }
  branchTokens = removeLocationSuffix(branchTokens, locations, 1);

  if (!brandTokens.length || !branchTokens.length) {
    return { fullTokens: nameTokens, brandTokens: [], branchTokens: [] };
  }
  return {
    fullTokens: [...new Set([...brandTokens, ...branchTokens])],
    brandTokens,
    branchTokens,
  };
}

function getFilenameTokens(fileName) {
  const withoutExtension = String(fileName || '').replace(/\.[^.]+$/, '');
  return normalizeWithAliases(withoutExtension)
    .split(' ')
    .filter((token) => token
      && !FILE_NOISE_TOKENS.has(token)
      && !AGENCY_LABEL_TOKENS.has(token)
      && !/^202[567]$/.test(token));
}

function weightedTokenSimilarity(expectedTokens, fileTokens) {
  if (!expectedTokens.length) return 0;
  const remainingTokens = [...fileTokens];
  const orderedTokens = [...expectedTokens].sort((a, b) => b.length - a.length);
  let weightedScore = 0;
  let totalWeight = 0;

  for (const token of orderedTokens) {
    const weight = Math.max(token.length, 1);
    let bestIndex = -1;
    let bestScore = 0;
    for (let index = 0; index < remainingTokens.length; index += 1) {
      const score = levenshteinRatio(token, remainingTokens[index]);
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    totalWeight += weight;
    if (bestIndex >= 0) {
      weightedScore += weight * bestScore;
      remainingTokens.splice(bestIndex, 1);
    }
  }
  return totalWeight ? weightedScore / totalWeight : 0;
}

function removeTokenSequence(tokens, sequence) {
  if (!sequence.length || sequence.length >= tokens.length) return [...tokens];
  for (let start = tokens.length - sequence.length; start >= 0; start -= 1) {
    if (sequence.every((token, offset) => tokens[start + offset] === token)) {
      return [...tokens.slice(0, start), ...tokens.slice(start + sequence.length)];
    }
  }
  return [...tokens];
}

function calculateAgencySimilarity(fileName, agency) {
  const fileTokens = getFilenameTokens(fileName);
  const { fullTokens, brandTokens, branchTokens } = getAgencyTokenGroups(agency);
  const score = brandTokens.length && branchTokens.length
    ? (weightedTokenSimilarity(brandTokens, fileTokens) * 0.35)
      + (weightedTokenSimilarity(branchTokens, fileTokens) * 0.65)
    : weightedTokenSimilarity(fullTokens, fileTokens);
  return Math.round(score * 100) / 100;
}

function rankAgencyCandidates(fileName, agencies) {
  return agencies
    .map((agency) => ({
      agency,
      similarityPercent: calculateAgencySimilarity(fileName, agency),
    }))
    .filter((candidate) => candidate.similarityPercent > 0)
    .sort((a, b) => b.similarityPercent - a.similarityPercent
      || String(a.agency.nombre).localeCompare(String(b.agency.nombre), 'es-MX'))
    .slice(0, 3);
}

function resolveAgencyLocations(candidates, fileName, allAgencies = candidates) {
  if (candidates.length <= 1) return candidates;
  const normalizedFileName = normalizeWithAliases(fileName);
  const locationMatches = candidates.filter((agency) => {
    const locations = getAgencyLocationNames(agency)
      .filter((value) => value.length >= 3);
    return locations.some((location) => containsPhrase(normalizedFileName, location));
  });
  if (locationMatches.length) return locationMatches;

  const explicitLocationPresent = allAgencies.some((agency) => {
    const locations = getAgencyLocationNames(agency)
      .filter((value) => value.length >= 3);
    return locations.some((location) => containsPhrase(normalizedFileName, location));
  });
  if (explicitLocationPresent) return candidates;

  const nuevoLeon = candidates.filter((agency) => (
    normalizeWithAliases(agency.entidadFederativa) === 'NUEVO LEON'
  ));
  return nuevoLeon.length ? nuevoLeon : candidates;
}

function getOwnNaveMatch(fileName, agencies) {
  const naveNumber = normalizeWithAliases(fileName).match(/\bNAVE ([1-9])\b/);
  if (!naveNumber) return null;
  const candidates = agencies.filter((agency) => (
    containsPhrase(normalizeWithAliases(agency.nombre), naveNumber[0])
  ));
  if (candidates.length === 1) {
    return {
      status: 'matched',
      agency: candidates[0],
      candidates: [{ agency: candidates[0], similarityPercent: 100 }],
      similarityPercent: 100,
    };
  }
  if (candidates.length > 1) {
    const ranked = rankAgencyCandidates(fileName, candidates);
    if (ranked[0]?.similarityPercent > AGENCY_SIMILARITY_THRESHOLD
      && ranked[0].similarityPercent > (ranked[1]?.similarityPercent || 0)) {
      return {
        status: 'matched',
        agency: ranked[0].agency,
        candidates: [ranked[0]],
        similarityPercent: ranked[0].similarityPercent,
      };
    }
    return {
      status: 'ambiguous',
      agency: null,
      candidates: ranked,
      similarityPercent: ranked[0]?.similarityPercent || 0,
    };
  }
  return null;
}

function identifyAgency(fileName, agencies, filePath = '') {
  const searchContext = `${fileName} ${filePath}`;
  const normalizedFileName = normalizeWithAliases(fileName);
  const normalizedContext = normalizeWithAliases(searchContext);
  const legalCandidates = getLegalEntityCandidates(searchContext, agencies);
  const hasFilenameAgencyName = agencies.some((agency) => (
    containsPhrase(normalizedFileName, getNormalizedAgencyName(agency))
  ));
  const hasContextAgencyName = agencies.some((agency) => (
    containsPhrase(normalizedContext, getNormalizedAgencyName(agency))
  ));
  const exactAgencyText = hasFilenameAgencyName ? normalizedFileName : normalizedContext;
  const hasExactAgencyName = hasFilenameAgencyName || hasContextAgencyName;
  const candidateAgencies = legalCandidates.length && !hasExactAgencyName
    ? legalCandidates
    : agencies;
  const ownNaveMatch = getOwnNaveMatch(searchContext, candidateAgencies);
  if (ownNaveMatch) return ownNaveMatch;

  for (const rule of SPECIAL_CASES) {
    if (containsPhrase(normalizedContext, normalizeWithAliases(rule.source))) {
      const specialMatches = findAgencyByTarget(rule.target, candidateAgencies);
      if (specialMatches.length) {
        const selected = resolveAgencyLocations(specialMatches, searchContext, candidateAgencies);
        const candidates = selected.map((agency) => ({ agency, similarityPercent: 100 }));
        if (selected.length === 1) {
          return {
            status: 'matched',
            agency: selected[0],
            candidates,
            similarityPercent: 100,
          };
        }
        return { status: 'ambiguous', agency: null, candidates, similarityPercent: 100 };
      }
    }
  }

  const nameMatches = candidateAgencies.map((agency) => {
    const normalizedName = getNormalizedAgencyName(agency);
    return { agency, normalizedName };
  }).filter(({ normalizedName }) => containsPhrase(exactAgencyText, normalizedName));

  const longestMatchLength = Math.max(0, ...nameMatches.map(({ normalizedName }) => normalizedName.length));
  let candidates = nameMatches
    .filter(({ normalizedName }) => normalizedName.length === longestMatchLength)
    .map(({ agency }) => agency);

  if (candidates.length) {
    candidates = resolveAgencyLocations(candidates, exactAgencyText, candidateAgencies);
    const scoredCandidates = candidates.map((agency) => ({ agency, similarityPercent: 100 }));
    return candidates.length === 1
      ? {
        status: 'matched',
        agency: candidates[0],
        candidates: scoredCandidates,
        similarityPercent: 100,
      }
      : { status: 'ambiguous', agency: null, candidates: scoredCandidates, similarityPercent: 100 };
  }

  if (legalCandidates.length) {
    const branchMatches = candidateAgencies.filter((agency) => {
      const branchTokens = getAgencyBranchTokens(agency);
      return branchTokens.length && containsPhrase(normalizedContext, branchTokens.join(' '));
    });
    if (branchMatches.length) {
      const selected = resolveAgencyLocations(branchMatches, normalizedContext, candidateAgencies);
      const branchCandidates = selected.map((agency) => ({ agency, similarityPercent: 100 }));
      if (selected.length === 1) {
        return {
          status: 'matched',
          agency: selected[0],
          candidates: branchCandidates,
          similarityPercent: 100,
        };
      }
      return { status: 'ambiguous', agency: null, candidates: branchCandidates, similarityPercent: 100 };
    }
    if (candidateAgencies.length === 1) {
      return {
        status: 'matched',
        agency: candidateAgencies[0],
        candidates: [{ agency: candidateAgencies[0], similarityPercent: 100 }],
        similarityPercent: 100,
      };
    }
  }

  const brands = candidateAgencies.filter((agency) => {
    const brand = normalizeWithAliases(agency.marca || agency.brand);
    return brand && containsPhrase(normalizedContext, brand);
  });
  const firstBrandMention = [...new Set(brands.map((agency) => normalizeWithAliases(agency.marca || agency.brand)))]
    .map((brand) => ({ brand, index: normalizedContext.indexOf(` ${brand} `) }))
    .filter(({ index }) => index >= 0)
    .sort((a, b) => a.index - b.index)[0];
  const leadingBrandAgencies = firstBrandMention
    ? brands.filter((agency) => normalizeWithAliases(agency.marca || agency.brand) === firstBrandMention.brand)
    : [];
  if (leadingBrandAgencies.length === 1) {
    return {
      status: 'matched',
      agency: leadingBrandAgencies[0],
      candidates: [{ agency: leadingBrandAgencies[0], similarityPercent: 100 }],
      similarityPercent: 100,
    };
  }

  const uniqueNameMatches = getUniqueAgencyNameMatches(searchContext, candidateAgencies);
  if (uniqueNameMatches.length === 1) {
    return {
      status: 'matched',
      agency: uniqueNameMatches[0],
      candidates: [{ agency: uniqueNameMatches[0], similarityPercent: 100 }],
      similarityPercent: 100,
    };
  }

  const rankedCandidates = rankAgencyCandidates(searchContext, candidateAgencies);
  if (!rankedCandidates.length) {
    return { status: 'not_found', agency: null, candidates: [], similarityPercent: 0 };
  }

  const topScore = rankedCandidates[0].similarityPercent;
  const topCandidates = rankedCandidates.filter((candidate) => candidate.similarityPercent === topScore);
  const topAgenciesAfterLocation = resolveAgencyLocations(
    topCandidates.map((candidate) => candidate.agency),
  normalizedContext,
  candidateAgencies,
  );
  const locationResolvedCandidates = topCandidates.filter((candidate) => (
    topAgenciesAfterLocation.includes(candidate.agency)
  ));
  if (topScore > AGENCY_SIMILARITY_THRESHOLD && locationResolvedCandidates.length === 1) {
    return {
      status: 'matched',
      agency: locationResolvedCandidates[0].agency,
      candidates: [locationResolvedCandidates[0]],
      similarityPercent: topScore,
    };
  }
  if (topScore > AGENCY_SIMILARITY_THRESHOLD && locationResolvedCandidates.length > 1) {
    return {
      status: 'ambiguous',
      agency: null,
      candidates: locationResolvedCandidates,
      similarityPercent: topScore,
    };
  }
  return {
    status: 'not_found',
    agency: null,
    candidates: rankedCandidates,
    similarityPercent: topScore,
  };
}

function normalizeLegalEntityName(value) {
  const tokens = normalizeWithAliases(value).split(' ').filter(Boolean);
  const legalSuffixes = [
    ['S', 'DE', 'R', 'L', 'DE', 'C', 'V'],
    ['S', 'A', 'P', 'I', 'DE', 'C', 'V'],
    ['A', 'S', 'DE', 'C', 'V'],
    ['S', 'A', 'DE', 'C', 'V'],
    ['S', 'DE', 'C', 'V'],
    ['S', 'DE', 'R', 'L'],
    ['S', 'A', 'P', 'I'],
    ['S', 'R', 'L'],
    ['S', 'A'],
  ];
  for (const suffix of legalSuffixes) {
    const start = tokens.length - suffix.length;
    if (start > 0 && suffix.every((token, index) => tokens[start + index] === token)) {
      return tokens.slice(0, start).join(' ');
    }
  }
  return tokens.join(' ');
}

function getLegalEntityReferenceScore(value, legalName) {
  const actualTokens = normalizeLegalEntityName(value).split(' ').filter(Boolean);
  const expectedTokens = normalizeLegalEntityName(legalName).split(' ').filter(Boolean);
  let bestScore = 0;
  for (let start = 0; start < actualTokens.length; start += 1) {
    let matchedTokens = 0;
    for (let offset = 0; offset < expectedTokens.length && start + offset < actualTokens.length; offset += 1) {
      const actual = actualTokens[start + offset];
      const expected = expectedTokens[offset];
      if (actual === expected || (actual.length === 1 && expected.startsWith(actual))) {
        matchedTokens += 1;
      } else {
        break;
      }
    }
    if (matchedTokens && expectedTokens[0].length >= 5) {
      const exactEntity = matchedTokens === expectedTokens.length
        && actualTokens[start + matchedTokens - 1] === expectedTokens[matchedTokens - 1];
      const score = (matchedTokens * 100) + (exactEntity ? 10 : 0);
      bestScore = Math.max(bestScore, score);
    }
  }
  return bestScore;
}

function getLegalEntityCandidates(context, agencies, includeAgencyNameOverlap = false) {
  const agencyBrandTokens = new Set(agencies.flatMap((agency) => (
    normalizeWithAliases(agency.marca || agency.brand).split(' ').filter(Boolean)
  )));
  const scored = agencies
    .filter((agency) => {
      if (!agency.razonSocial) return false;
      if (includeAgencyNameOverlap) return true;
      const legalName = normalizeLegalEntityName(agency.razonSocial);
      const agencyName = getNormalizedAgencyName(agency);
      return !containsPhrase(` ${legalName} `, agencyName)
        && !containsPhrase(` ${agencyName} `, legalName);
    })
    .map((agency) => ({
      agency,
      score: getLegalEntityReferenceScore(context, agency.razonSocial),
    }))
    .filter((candidate) => {
      if (!candidate.score) return false;
      const legalNameTokens = normalizeLegalEntityName(candidate.agency.razonSocial)
        .split(' ')
        .filter(Boolean);
      return candidate.score >= 200 || !agencyBrandTokens.has(legalNameTokens[0]);
    });
  if (!scored.length) return [];
  const bestScore = Math.max(...scored.map((candidate) => candidate.score));
  return scored
    .filter((candidate) => candidate.score === bestScore)
    .map((candidate) => candidate.agency);
}

function getAgencyBranchTokens(agency) {
  const { brandTokens, branchTokens } = getAgencyTokenGroups(agency);
  return brandTokens.length ? branchTokens : [];
}

function getUniqueAgencyNameMatches(context, agencies) {
  const normalizedContext = normalizeWithAliases(context);
  const agenciesByToken = new Map();
  const locationTokens = new Set(AGENCY_NAME_LOCATION_SUFFIXES
    .flatMap((location) => normalizeWithAliases(location).split(' ')));
  for (const agency of agencies) {
    for (const location of [agency.ciudad, agency.entidadFederativa].filter(Boolean)) {
      for (const token of normalizeWithAliases(location).split(' ')) {
        locationTokens.add(token);
      }
    }
  }
  for (const agency of agencies) {
    const tokens = getNormalizedAgencyName(agency).split(' ')
      .filter((token) => token.length >= 4
        && !AGENCY_LABEL_TOKENS.has(token)
        && !locationTokens.has(token));
    for (const token of tokens) {
      const matches = agenciesByToken.get(token) || new Set();
      matches.add(agency);
      agenciesByToken.set(token, matches);
    }
  }
  const matchingTokens = [...agenciesByToken.entries()]
    .filter(([token, matches]) => matches.size === 1 && containsPhrase(normalizedContext, token));
  const candidates = new Set(matchingTokens.flatMap(([, matches]) => [...matches]));
  return [...candidates];
}

function validatePdfLegalName(fileName, filePath, agency, agencies) {
  const folders = String(filePath || '').split(/[\\/]/).slice(1, -1);
  const folderCandidates = getLegalEntityCandidates(folders.join(' '), agencies, true);
  const legalCandidates = folderCandidates.length
    ? folderCandidates
    : getLegalEntityCandidates(fileName, agencies);
  if (!legalCandidates.length) return true;
  return legalCandidates.includes(agency);
}

function applyAgencyMatch(result, fileName, filePath, agencies) {
  const agencyMatch = identifyAgency(fileName, agencies, filePath);
  result.candidates = agencyMatch.candidates.map(({ agency, similarityPercent }) => ({
    agencyId: String(agency._id),
    nombre: agency.nombre,
    similarityPercent,
  }));
  result.agencySimilarityPercent = agencyMatch.similarityPercent;
  if (agencyMatch.status === 'matched') {
    result.agencyId = String(agencyMatch.agency._id);
    result.agencyName = agencyMatch.agency.nombre;
    if (result.fileType === 'pdfSoporte'
      && !validatePdfLegalName(fileName, filePath, agencyMatch.agency, agencies)) {
      result.reasons.push('RAZON_SOCIAL_INCOMPATIBLE');
    }
  } else if (agencyMatch.status === 'ambiguous') {
    result.reasons.push('AGENCIA_AMBIGUA');
  } else if (agencyMatch.candidates.length) {
    result.reasons.push('AGENCIA_SIMILITUD_INSUFICIENTE');
  } else {
    result.reasons.push('AGENCIA_NO_IDENTIFICADA');
  }
}

// Drive no siempre conserva la extensión en el nombre: se infiere del mimeType.
const MIME_TO_EXTENSION = {
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.google-apps.spreadsheet': 'xlsx',
  'application/pdf': 'pdf',
};

function resolveEntryExtension(entry) {
  const match = String(entry.name || '').toLocaleLowerCase('es-MX').match(/\.(xlsx|xlsm|xlsb|xls|csv|ods|pdf|docx?|pptx?|jpe?g|png|zip)$/);
  if (match) return match[1];
  return MIME_TO_EXTENSION[String(entry.mimeType || '').trim().toLowerCase()] || '';
}

function classifyEntry(entry, agencies) {
  const extension = resolveEntryExtension(entry);
  const result = {
    driveId: entry.driveId,
    rootType: entry.rootType,
    name: entry.name,
    path: entry.path,
    parentFolderId: entry.parentFolderId || '',
    mimeType: entry.mimeType || '',
    sizeBytes: entry.sizeBytes ?? null,
    driveModifiedTime: entry.driveModifiedTime || null,
    driveVersion: entry.driveVersion || '',
    webViewLink: entry.webViewLink || '',
    fileType: '',
    documentModule: '',
    status: 'ignored',
    agencyId: '',
    agencyName: '',
    agencySimilarityPercent: 0,
    period: '',
    year: null,
    folio: '',
    date: null,
    isCopy: false,
    candidates: [],
    reasons: [],
  };

  if (entry.rootType === 'excelBitacoras') {
    if (extension !== 'xlsx') {
      result.reasons.push('EXTENSION_NO_ADMITIDA');
      return result;
    }
    result.fileType = 'excelBitacoras';
    const normalizedName = normalizeWithAliases(entry.name);
    const hasRpMarker = /\bRP\b/.test(normalizedName);
    const hasRmeMarker = /\bRME\b/.test(normalizedName);
    const hasBitacoraMarker = /\bBITACORAS?\b/.test(normalizedName);
    const hasHazardousWasteMarker = containsPhrase(normalizedName, 'RESIDUOS PELIGROSOS');
    const isRpDocument = hasRpMarker || hasBitacoraMarker || hasHazardousWasteMarker;
    // Un libro anual "RME" sin marca RP pertenece al módulo RME; el resto sigue
    // siendo RP (incluidos los nombres ambiguos, que van a revisión).
    result.documentModule = hasRmeMarker && !hasRpMarker ? 'rme' : 'rp';
    if (hasRmeMarker && hasRpMarker) result.reasons.push('MODULO_DOCUMENTAL_AMBIGUO');
    if (result.documentModule === 'rp' && !isRpDocument) {
      result.reasons.push('TIPO_DOCUMENTAL_NO_IDENTIFICADO');
    }
    const year = parseBitacoraYear(entry.name);
    if (year.ignored) {
      result.reasons.push(year.reason);
      return result;
    }
    if (year.reason) result.reasons.push(year.reason);
    if (year.year) {
      result.year = year.year;
      result.period = String(year.year);
    }
  } else if (entry.rootType === 'pdfSoporte') {
    if (extension !== 'pdf') {
      result.reasons.push('EXTENSION_NO_ADMITIDA');
      return result;
    }
    result.fileType = 'pdfSoporte';
    if (entry.ancestorFolderIds?.length === 1) result.reasons.push('PDF_EN_RAIZ');
    const parsedDate = parsePdfDateAndFolio(entry.name);
    const period = parseFolderPeriod(entry.path);
    if (!period) result.reasons.push('PERIODO_NO_IDENTIFICADO');
    else {
      result.period = period.period;
      result.year = period.year;
    }
    result.date = parsedDate.date;
    result.folio = parsedDate.folio || '';
    result.isCopy = /\(1\)\s*\.pdf$/i.test(entry.name);
    if (parsedDate.hasDate && !parsedDate.valid) result.reasons.push('FECHA_INVALIDA');
    if (parsedDate.hasDate && parsedDate.valid && period
      && !parsedDate.date.startsWith(period.period)) {
      result.reasons.push('FECHA_NO_COINCIDE');
    }
    if (!parsedDate.folio) result.reasons.push('FOLIO_NO_IDENTIFICADO');
  } else {
    result.reasons.push('RAIZ_NO_ADMITIDA');
    return result;
  }

  applyAgencyMatch(result, entry.name, entry.path, agencies);

  result.status = result.reasons.length ? 'pending_review' : 'matched';
  return result;
}

function resolveDuplicates(results) {
  const eligible = results.filter((result) => result.status === 'matched');
  const workbookGroups = new Map();
  const pdfGroups = new Map();

  for (const result of eligible) {
    const key = result.fileType === 'excelBitacoras'
      ? `${result.documentModule}:${result.agencyId}:${result.year}`
      : `${result.agencyId}:${result.folio}:${result.date}`;
    const groups = result.fileType === 'excelBitacoras' ? workbookGroups : pdfGroups;
    const group = groups.get(key) || [];
    group.push(result);
    groups.set(key, group);
  }

  for (const group of workbookGroups.values()) {
    if (group.length < 2) continue;
    const ordered = [...group].sort((a, b) => (
      new Date(b.driveModifiedTime || 0).getTime() - new Date(a.driveModifiedTime || 0).getTime()
    ));
    if (new Date(ordered[0].driveModifiedTime || 0).getTime()
      === new Date(ordered[1].driveModifiedTime || 0).getTime()) {
      for (const result of group) {
        result.status = 'pending_review';
        result.reasons.push('DUPLICADO_SIN_PRIORIDAD');
      }
      continue;
    }
    for (const result of ordered.slice(1)) {
      result.status = 'replaced';
      result.reasons.push('BITACORA_REEMPLAZADA');
    }
  }

  for (const group of pdfGroups.values()) {
    if (group.length < 2) continue;
    const originals = group.filter((result) => !result.isCopy);
    if (originals.length === 1) {
      for (const result of group.filter((candidate) => candidate.isCopy)) {
        result.status = 'duplicate';
        result.reasons.push('DUPLICADO_PDF');
      }
    } else if (originals.length > 1) {
      for (const result of group) {
        result.status = 'pending_review';
        result.reasons.push('DUPLICADO_SIN_PRIORIDAD');
      }
    }
  }

  return results;
}

function createSearchReport(entries, agencies) {
  const results = entries
    .filter((entry) => entry.itemType === 'file')
    .map((entry) => classifyEntry(entry, agencies));
  resolveDuplicates(results);

  const summary = {
    scannedFiles: results.length,
    ignored: 0,
    assigned: 0,
    pendingReview: 0,
    duplicatePdfs: 0,
    replacedWorkbooks: 0,
    bitacorasAssigned: 0,
    pdfsAssigned: 0,
  };
  for (const result of results) {
    if (result.status === 'ignored') summary.ignored += 1;
    if (result.status === 'matched') {
      summary.assigned += 1;
      if (result.fileType === 'excelBitacoras') summary.bitacorasAssigned += 1;
      if (result.fileType === 'pdfSoporte') summary.pdfsAssigned += 1;
    }
    if (result.status === 'pending_review') summary.pendingReview += 1;
    if (result.status === 'duplicate') summary.duplicatePdfs += 1;
    if (result.status === 'replaced') summary.replacedWorkbooks += 1;
  }
  return { results, summary };
}

module.exports = {
  classifyEntry,
  calculateAgencySimilarity,
  createSearchReport,
  identifyAgency,
  normalizeText,
  normalizeWithAliases,
  parseBitacoraYear,
  parseFolderPeriod,
  parsePdfDateAndFolio,
  resolveDuplicates,
};
