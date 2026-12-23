const assert = require('node:assert/strict');
const { afterEach, beforeEach, test } = require('node:test');
const MailLog = require('../src/models/Maillog');
const MailJob = require('../src/models/MailJob');
const Template = require('../src/models/Template');
const { getMailLogs, getMailLogById } = require('../src/controllers/maillogController');

function createResponse() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

// El listado consulta de qué clase es cada envío; por omisión, ninguno es de inspección.
const originalJobFind = MailJob.find;
const originalTemplateFind = Template.find;
const lean = (documents) => ({ select() { return this; }, lean: async () => documents });

beforeEach(() => {
  MailJob.find = () => lean([]);
  Template.find = () => lean([]);
});

afterEach(() => {
  MailJob.find = originalJobFind;
  Template.find = originalTemplateFind;
});

test('history list is scoped to the authenticated sender and returns paginated recipient results', async () => {
  const originalCount = MailLog.countDocuments;
  const originalFind = MailLog.find;
  const found = [{
    _id: '507f1f77bcf86cd799439011',
    sentBy: 'ana@example.com',
    templateKey: 'monthly',
    templateName: 'Reporte mensual',
    asuntoResuelto: 'Reporte de septiembre',
    recipients: [
      { agencyId: '507f1f77bcf86cd799439012', agencyName: 'Agencia Norte', correo: 'norte@example.com', status: 'sent' },
      { agencyId: '507f1f77bcf86cd799439013', agencyName: 'Agencia Sur', correo: 'sur@example.com', status: 'failed', error: 'Buzón lleno' },
    ],
    totalEnviados: 1,
    totalFallidos: 1,
    batchStatus: 'completed-with-errors',
    createdAt: new Date('2026-09-30T12:00:00.000Z'),
  }];
  let countFilter;
  let findFilter;
  MailLog.countDocuments = async (filter) => { countFilter = filter; return 1; };
  MailLog.find = (filter) => {
    findFilter = filter;
    return {
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      select: async () => found,
    };
  };

  try {
    const response = createResponse();
    await getMailLogs({
      user: { correo: 'ana@example.com' },
      query: {
        page: '1',
        limit: '20',
        search: 'Norte',
        from: '2026-09-01',
        to: '2026-09-30',
        batchStatus: 'completed-with-errors',
      },
    }, response);

    assert.equal(response.statusCode, 200);
    assert.equal(countFilter.sentBy, 'ana@example.com');
    assert.equal(findFilter.sentBy, 'ana@example.com');
    assert.equal(findFilter.batchStatus, 'completed-with-errors');
    assert.equal(findFilter.$or.some((clause) => clause.recipients?.$elemMatch?.agencyName), true);
    assert.equal(findFilter.createdAt.$gte.toISOString(), '2026-09-01T00:00:00.000Z');
    assert.equal(findFilter.createdAt.$lt.toISOString(), '2026-10-01T00:00:00.000Z');
    assert.equal(response.body.data[0].recipientCount, 2);
    assert.equal(response.body.data[0].recipients[1].error, 'Buzón lleno');
    assert.equal(response.body.data[0].batchStatus, 'completed-with-errors');
  } finally {
    MailLog.countDocuments = originalCount;
    MailLog.find = originalFind;
  }
});

test('developer can list reports sent by all users', async () => {
  const originalCount = MailLog.countDocuments;
  const originalFind = MailLog.find;
  let countFilter;
  let findFilter;
  MailLog.countDocuments = async (filter) => { countFilter = filter; return 0; };
  MailLog.find = (filter) => {
    findFilter = filter;
    return {
      sort() { return this; },
      skip() { return this; },
      limit() { return this; },
      select: async () => [],
    };
  };

  try {
    const response = createResponse();
    await getMailLogs({
      user: { correo: 'developer@example.com', rol: 'developer' },
      query: { page: '1', limit: '20' },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(countFilter, {});
    assert.deepEqual(findFilter, {});
  } finally {
    MailLog.countDocuments = originalCount;
    MailLog.find = originalFind;
  }
});

test('history distinguishes uncertain and not-sent recipients and exposes safe resumable results', async () => {
  const originalCount = MailLog.countDocuments;
  const originalFind = MailLog.find;
  const now = new Date();
  const found = [{
    _id: '507f1f77bcf86cd799439011',
    mailJobId: '507f1f77bcf86cd799439014',
    mailJobStatus: 'failed',
    sentBy: 'ana@example.com',
    templateKey: 'monthly',
    templateName: 'Reporte mensual',
    recipients: [
      { agencyId: '507f1f77bcf86cd799439012', agencyName: 'Agencia Norte', correo: 'norte@example.com', status: 'sent' },
      { agencyId: '507f1f77bcf86cd799439013', agencyName: 'Agencia Sur', correo: 'sur@example.com', status: 'unknown' },
      { agencyId: '507f1f77bcf86cd799439015', agencyName: 'Agencia Centro', correo: 'centro@example.com', status: 'cancelled' },
      { agencyId: '507f1f77bcf86cd799439016', agencyName: 'Agencia Este', correo: 'este@example.com', status: 'failed', retryable: true },
    ],
    batchStatus: 'interrupted',
    createdAt: now,
    updatedAt: now,
  }];
  MailLog.countDocuments = async () => 1;
  MailLog.find = () => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    select: async () => found,
  });

  try {
    const response = createResponse();
    await getMailLogs({
      user: { correo: 'ana@example.com' },
      query: { page: '1', limit: '20' },
    }, response);

    assert.equal(response.body.data[0].batchStatus, 'interrupted');
    assert.equal(response.body.data[0].canResume, true);
    assert.equal(response.body.data[0].totalInciertos, 1);
    assert.equal(response.body.data[0].totalCancelados, 1);
    assert.equal(response.body.data[0].totalFallidos, 1);
    assert.equal(response.body.data[0].recipients[1].status, 'unknown');

    const adminResponse = createResponse();
    await getMailLogs({
      user: { correo: 'developer@example.com', rol: 'developer' },
      query: { page: '1', limit: '20' },
    }, adminResponse);
    assert.equal(adminResponse.body.data[0].canResume, false);
  } finally {
    MailLog.countDocuments = originalCount;
    MailLog.find = originalFind;
  }
});

test('history supports selecting multiple batch states', async () => {
  const originalCount = MailLog.countDocuments;
  const originalFind = MailLog.find;
  let countFilter;
  MailLog.countDocuments = async (filter) => { countFilter = filter; return 0; };
  MailLog.find = () => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    select: async () => [],
  });

  try {
    const response = createResponse();
    await getMailLogs({
      user: { correo: 'ana@example.com' },
      query: { page: '1', limit: '20', batchStatus: 'failed,interrupted' },
    }, response);

    assert.equal(response.statusCode, 200);
    assert.deepEqual(countFilter.batchStatus, { $in: ['failed', 'interrupted'] });
  } finally {
    MailLog.countDocuments = originalCount;
    MailLog.find = originalFind;
  }
});

test('organizer can list reports sent by all users', async () => {
  const originalCount = MailLog.countDocuments;
  const originalFind = MailLog.find;
  let countFilter;
  MailLog.countDocuments = async (filter) => { countFilter = filter; return 0; };
  MailLog.find = (filter) => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    select: async () => { assert.deepEqual(filter, {}); return []; },
  });
  try {
    const response = createResponse();
    await getMailLogs({
      user: { correo: 'organizador@example.com', rol: 'organizador' },
      query: { page: '1', limit: '20' },
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(countFilter, {});
  } finally {
    MailLog.countDocuments = originalCount;
    MailLog.find = originalFind;
  }
});

test('history rejects invalid page size and status before querying the database', async () => {
  const originalCount = MailLog.countDocuments;
  MailLog.countDocuments = async () => { throw new Error('Should not query on invalid filters'); };

  try {
    const response = createResponse();
    await getMailLogs({
      user: { correo: 'ana@example.com' },
      query: { page: '1', limit: '1000', batchStatus: 'unknown' },
    }, response);
    assert.equal(response.statusCode, 400);
    assert.match(response.body.message, /limit debe ser/);
  } finally {
    MailLog.countDocuments = originalCount;
  }
});

test('mail-log detail is scoped to regular users but accessible to developers', async () => {
  const originalFindOne = MailLog.findOne;
  let query;
  MailLog.findOne = async (filter) => {
    query = filter;
    return null;
  };

  try {
    const userResponse = createResponse();
    await getMailLogById({
      user: { correo: 'other@example.com', rol: 'user' },
      params: { id: '507f1f77bcf86cd799439011' },
    }, userResponse);
    assert.deepEqual(query, { _id: '507f1f77bcf86cd799439011', sentBy: 'other@example.com' });
    assert.equal(userResponse.statusCode, 404);

    const developerResponse = createResponse();
    await getMailLogById({
      user: { correo: 'developer@example.com', rol: 'developer' },
      params: { id: '507f1f77bcf86cd799439011' },
    }, developerResponse);
    assert.deepEqual(query, { _id: '507f1f77bcf86cd799439011' });
    assert.equal(developerResponse.statusCode, 404);

    await getMailLogById({
      user: { correo: 'organizador@example.com', rol: 'organizador' },
      params: { id: '507f1f77bcf86cd799439011' },
    }, createResponse());
    assert.deepEqual(query, { _id: '507f1f77bcf86cd799439011' });
  } finally {
    MailLog.findOne = originalFindOne;
  }
});

test('history tells inspection mails apart and lists the files each agency received', async () => {
  const originalCount = MailLog.countDocuments;
  const originalFind = MailLog.find;
  const base = { sentBy: 'ana@example.com', batchStatus: 'completed', createdAt: new Date(), year: 2026, month: 12 };
  const recipient = { agencyId: '507f1f77bcf86cd799439012', agencyName: 'Agencia Norte', correo: 'norte@example.com', status: 'sent' };
  const found = [
    { ...base, _id: '507f1f77bcf86cd799439021', mailJobId: '507f1f77bcf86cd799439031', templateKey: 'recorrido', templateName: 'Recorrido', recipients: [recipient] },
    {
      ...base,
      _id: '507f1f77bcf86cd799439022',
      mailJobId: '507f1f77bcf86cd799439032',
      templateKey: 'ambiental',
      templateName: 'Ambiental',
      recipients: [{ ...recipient, attachedFiles: [{ code: 'FOR', driveId: 'drive-1', nombre: 'FOR-12.xlsx' }] }],
    },
    // Sin proceso ni plantilla: registro antiguo cuya plantilla se borró.
    { ...base, _id: '507f1f77bcf86cd799439023', templateKey: 'borrada', templateName: 'Borrada', recipients: [recipient] },
  ];
  let jobFilter;
  let templateFilter;
  let selected;
  MailLog.countDocuments = async () => 3;
  MailLog.find = () => ({
    sort() { return this; },
    skip() { return this; },
    limit() { return this; },
    select: async (fields) => { selected = fields; return found; },
  });
  MailJob.find = (filter) => { jobFilter = filter; return lean([{ _id: '507f1f77bcf86cd799439031' }]); };
  Template.find = (filter) => { templateFilter = filter; return lean([{ key: 'ambiental', archivosIndividuales: ['FOR'] }]); };

  try {
    const response = createResponse();
    await getMailLogs({ user: { correo: 'ana@example.com' }, query: {} }, response);

    assert.equal(response.statusCode, 200);
    const [inspection, environmental, old] = response.body.data;
    assert.deepEqual([inspection.isInspection, inspection.fileCodes], [true, []]);
    assert.deepEqual([environmental.isInspection, environmental.fileCodes], [false, ['FOR']]);
    assert.deepEqual([old.isInspection, old.fileCodes], [false, []]);
    assert.deepEqual(environmental.recipients[0].attachedFiles, [{ code: 'FOR', driveId: 'drive-1', nombre: 'FOR-12.xlsx' }]);
    assert.deepEqual(old.recipients[0].attachedFiles, []);
    assert.match(selected, /recipients\.attachedFiles/);
    assert.deepEqual(jobFilter._id.$in, ['507f1f77bcf86cd799439031', '507f1f77bcf86cd799439032']);
    assert.deepEqual(templateFilter.key.$in, ['recorrido', 'ambiental', 'borrada']);
  } finally {
    MailLog.countDocuments = originalCount;
    MailLog.find = originalFind;
  }
});
