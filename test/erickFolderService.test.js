'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildErickFolder, getMissingFiles } = require('../src/services/erickFolderService');
const { isTransientGoogleDriveError } = require('../src/services/googleDriveService');

const FOLDER = 'application/vnd.google-apps.folder';

/** Drive en memoria con lo que usa el servicio; `copy` hereda appProperties como el real. */
function createDrive(tree) {
  const files = new Map();
  const add = (parentId, [name, value]) => {
    const id = value.id || `${parentId}/${name}`;
    if (value.id) files.set(id, { name, mimeType: 'application/xlsx', md5Checksum: 'v1', parents: [parentId], ...value });
    else {
      files.set(id, { id, name, mimeType: FOLDER, parents: [parentId] });
      Object.entries(value).forEach((entry) => add(id, entry));
    }
  };
  Object.entries(tree).forEach((entry) => add('root', entry));
  const live = () => [...files.values()].filter((file) => !file.trashed);
  let nextId = 0;
  const create = (values) => {
    const file = { ...values, id: `new-${nextId += 1}` };
    files.set(file.id, file);
    return { data: file };
  };
  const pathOf = (file) => {
    const parent = files.get(file.parents[0]);
    return parent ? `${pathOf(parent)}/${file.name}` : file.name;
  };
  return {
    files: {
      list: async ({ q }) => {
        const [, parentId] = q.match(/^'([^']+)' in parents/);
        const name = q.match(/name = '([^']+)'/)?.[1];
        return { data: { files: live().filter((file) => file.parents.includes(parentId)
          && (!name || file.name.toLowerCase() === name.toLowerCase())) } };
      },
      get: async ({ fileId }) => {
        if (!files.has(fileId)) throw Object.assign(new Error('Not found'), { response: { status: 404 } });
        return { data: files.get(fileId) };
      },
      create: async ({ requestBody }) => create(requestBody),
      copy: async ({ fileId, requestBody }) => {
        const source = files.get(fileId);
        const appProperties = Object.fromEntries(Object.entries({ ...source.appProperties, ...requestBody.appProperties })
          .filter(([, value]) => value !== null));
        return create({ ...source, ...requestBody, appProperties });
      },
      update: async ({ fileId, requestBody }) => {
        files.set(fileId, { ...files.get(fileId), ...requestBody });
        return { data: files.get(fileId) };
      },
    },
    raw: files,
    erick: () => live().filter((file) => file.mimeType !== FOLDER).map(pathOf)
      .filter((path) => path.startsWith('Carpeta Erick/')).sort(),
  };
}

const agencies = [
  { _id: 'a1', nombre: 'BYD Juárez', marca: 'BYD' },
  { _id: 'a2', nombre: 'Kia Norte', marca: 'KIA' },
];
const records = (a1, a2 = {}) => new Map([['a1', { archivos: a1 }], ['a2', { archivos: a2 }]]);
const originals = () => ({
  'Servicios EF': {
    'Recorridos Seguridad': { 2026: {
      diciembre: { BYD: { 'REP.xlsx': { id: 'rep-sys', appProperties: { efcoreGeneratedReportId: 'REP-1' } } } },
      noviembre: { BYD: { 'viejo.xlsx': { id: 'old' } } },
    } },
  },
  Agencias: { 'FOR.pdf': { id: 'for-drive' }, 'REP.xlsx': { id: 'rep-drive' }, 'REV.pdf': { id: 'rev-drive' } },
});
const run = (drive, recordsByAgency) => buildErickFolder(drive, {
  rootFolderId: 'root', period: '2026-12', agencies, recordsByAgency,
});

test('copies only the principal file of each format, leaving the originals untouched', async () => {
  const drive = createDrive(originals());
  const before = structuredClone([...drive.raw.entries()]);
  const both = {
    driveId: 'rep-drive', nombre: 'REP.xlsx', systemReportId: 'REP-1', systemDriveId: 'rep-sys', generatedExcelStatus: 'ready',
  };
  const recordsByAgency = records({ archivo2: { driveId: 'for-drive' }, archivo3: both }, { archivo4: { driveId: 'rev-drive' } });
  const result = await run(drive, recordsByAgency);

  assert.deepEqual(drive.erick(), [
    'Carpeta Erick/Diciembre/Servicios EF/Recorrido de extintores/2026/diciembre/KIA/REV.pdf',
    'Carpeta Erick/Diciembre/Servicios EF/Recorridos Medio Ambiente/2026/diciembre/BYD/FOR.pdf',
    'Carpeta Erick/Diciembre/Servicios EF/Recorridos Seguridad/2026/diciembre/BYD/REP.xlsx',
  ]);
  assert.equal(result.copied, 3);
  assert.deepEqual(result.failures, []);
  before.forEach(([id, file]) => assert.deepEqual(drive.raw.get(id), file));
  const repCopies = () => [...drive.raw.values()].filter((file) => !file.trashed
    && ['rep-sys', 'rep-drive'].includes(file.appProperties?.efcoreErickSourceId));
  assert.deepEqual(repCopies().map((file) => file.appProperties.efcoreErickSourceId), ['rep-sys']);
  assert.equal(repCopies()[0].appProperties.efcoreGeneratedReportId, undefined);

  // Si el usuario elige la otra fuente, la copia anterior se cambia por esa.
  recordsByAgency.get('a1').fuentesPrincipales = { archivo3: 'drive' };
  await run(drive, recordsByAgency);
  assert.deepEqual(repCopies().map((file) => file.appProperties.efcoreErickSourceId), ['rep-drive']);
});

test('files with the same name in one brand folder are told apart by agency', async () => {
  const drive = createDrive({ Agencias: { 'REV.pdf': { id: 'r1' }, Otra: { 'REV.pdf': { id: 'r2' } } } });
  await buildErickFolder(drive, {
    rootFolderId: 'root',
    period: '2026-12',
    agencies: agencies.map((agency) => ({ ...agency, marca: 'BYD' })),
    recordsByAgency: records({ archivo4: { driveId: 'r1' } }, { archivo4: { driveId: 'r2' } }),
  });
  assert.deepEqual(drive.erick().map((path) => path.split('/').at(-1)).sort(), ['REV (Kia Norte).pdf', 'REV.pdf']);
});

test('running it again keeps current copies, renews changed ones and retires those that no longer apply', async () => {
  const drive = createDrive(originals());
  await run(drive, records({ archivo2: { driveId: 'for-drive' } }, { archivo4: { driveId: 'rev-drive' } }));
  const brandFolder = [...drive.raw.values()].find((file) => file.name === 'KIA');
  drive.raw.set('manual', { id: 'manual', name: 'nota.txt', mimeType: 'text/plain', parents: [brandFolder.id] });
  drive.raw.get('for-drive').md5Checksum = 'v2';

  const result = await run(drive, records({ archivo2: { driveId: 'for-drive' } }));

  assert.deepEqual(
    [result.copied, result.unchanged, result.replaced],
    [0, 0, 1],
  );
  assert.deepEqual(drive.erick().map((path) => path.split('/').at(-1)), ['nota.txt', 'FOR.pdf']);
  assert.equal(drive.raw.get('rev-drive').trashed, undefined);
});

test('a file that cannot be read is reported, does not stop the rest and keeps its previous copy', async () => {
  const drive = createDrive(originals());
  const files = records({ archivo2: { driveId: 'for-drive', nombre: 'FOR.pdf' } }, { archivo4: { driveId: 'rev-drive' } });
  await run(drive, files);
  drive.raw.delete('for-drive');
  const result = await run(drive, files);

  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].agencyName, 'BYD Juárez');
  assert.equal(result.failures[0].code, 'FOR');
  assert.match(result.failures[0].error, /ya no existe/);
  assert.equal(drive.erick().length, 2);
});

test('fails without creating folders when the period has nothing to copy', async () => {
  const drive = createDrive({});
  await assert.rejects(run(drive, new Map()), /No hay archivos/);
  assert.equal(drive.raw.size, 0);
});

test('counts what active agencies are missing: ANX is optional and reports not due are skipped', () => {
  const missing = getMissingFiles([
    { ...agencies[0], reviewPeriods: { ambiental: { startPeriod: '2026-11', intervalMonths: 2 } } },
    agencies[1],
  ], records(
    { archivo3: { systemReportId: 'REP-1', mode: 'system' }, archivo4: { driveId: 'x' } },
    { archivo2: { driveId: 'a' }, archivo3: { driveId: 'b' }, archivo4: { driveId: 'c' } },
  ), '2026-12');
  assert.deepEqual(missing, [
    { agencyId: 'a1', name: 'BYD Juárez', files: [{ code: 'REP', reason: 'not_generated' }] },
  ]);
});

test('treats the Drive 403 rate limit as transient', () => {
  const error = Object.assign(new Error('Rate'), {
    response: { status: 403, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } },
  });
  assert.equal(isTransientGoogleDriveError(error), true);
});

test('the finished notice names what could not be copied', () => {
  const { buildProcessNotice } = require('../src/services/processNotifications');
  const notice = buildProcessNotice('erick', {
    period: '2026-12', status: 'completed_with_issues', copied: 3, replaced: 1, unchanged: 2,
    failures: ['ANX', 'FOR'].map((code) => ({
      agencyId: 'a1', agencyName: 'BYD Juárez', code, name: 'x.pdf', error: 'Ya no está en Drive.',
    })),
  });
  assert.equal(notice.title, 'Carpeta Erick generada con pendientes (12/2026)');
  assert.match(notice.message, /6 archivos en la carpeta\. Con problemas: BYD Juárez \(ANX, FOR\)\. Motivo: Ya no está en Drive\./);
  assert.equal(notice.actionUrl, '/archivos?periodo=2026-12&agencia=a1');
});

test('the bell shows the progress while it runs and leaves the result to the notice', () => {
  const { buildNotificationFeed } = require('../src/utils/notificationUtils');
  const feed = buildNotificationFeed({
    agencies: [], announcements: [], refreshJobs: [], mailJobs: [], userId: 'u', period: { year: 2026, month: 12 },
    erickFolderJobs: [{ _id: 'j', period: '2026-10', status: 'processing', total: 10, completed: 4, createdAt: new Date() }],
  });
  assert.equal(feed.counts.activeProcesses, 1);
  assert.equal(feed.items[0].title, 'Carpeta Erick');
  assert.equal(feed.items[0].summary, 'En curso: 4/10 · 10/2026');
});
