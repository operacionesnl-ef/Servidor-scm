'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  createRpSupportCaptureService,
  findDetectedSupport,
  normalizeFileId,
} = require('../src/formatosGeneradores/bitacoras/rpSupportCaptureService');

const AGENCY_ID = '6ac12ba1f589ef023e77e2d2';

function createModel(initial) {
  const state = {
    assignment: initial === null ? null : {
      agencyId: AGENCY_ID,
      documents: {
        rp: {
          manifestsByPeriod: [
            { period: '2026-11', files: [{ fileId: 'pdf-1', folio: '103981' }] },
            { period: '2026-10', files: [{ fileId: 'pdf-2', folio: '103500' }] },
          ],
          supportCaptures: [],
          ...(initial || {}),
        },
      },
      history: [],
    },
    updates: [],
  };
  const Model = {
    findOne() {
      return {
        select() { return this; },
        lean: async () => (state.assignment ? structuredClone(state.assignment) : null),
      };
    },
    async updateOne(filter, update) {
      state.updates.push({ filter, update });
      const rp = state.assignment.documents.rp;
      const neFileId = filter['documents.rp.supportCaptures.fileId']?.$ne;
      if (neFileId && rp.supportCaptures.some((entry) => entry.fileId === neFileId)) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      if (update.$push?.['documents.rp.supportCaptures']) {
        rp.supportCaptures.push(update.$push['documents.rp.supportCaptures']);
      }
      if (update.$pull?.['documents.rp.supportCaptures']) {
        const { fileId } = update.$pull['documents.rp.supportCaptures'];
        rp.supportCaptures = rp.supportCaptures.filter((entry) => entry.fileId !== fileId);
      }
      const history = update.$push?.history;
      if (history) state.assignment.history.push(history);
      return { matchedCount: 1, modifiedCount: 1 };
    },
  };
  return { Model, state };
}

const user = { _id: '650000000000000000000001', nombre: 'Daniela Captura' };
const now = new Date('2026-12-21T16:00:00.000Z');

test('marks a detected support as captured with author, period and history', async () => {
  const { Model, state } = createModel();
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });

  const result = await setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-1', captured: true, user, now });

  assert.equal(result.captured, true);
  assert.equal(result.changed, true);
  assert.deepEqual(result.capture, {
    fileId: 'pdf-1',
    folio: '103981',
    period: '2026-11',
    capturedAt: now.toISOString(),
    capturedByName: 'Daniela Captura',
  });
  assert.equal(state.assignment.documents.rp.supportCaptures.length, 1);
  assert.equal(state.assignment.history[0].action, 'rp_support_captured');
});

test('marking twice is idempotent and keeps the original author', async () => {
  const { Model, state } = createModel();
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });
  await setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-1', captured: true, user, now });

  const again = await setRpSupportCapture({
    agencyId: AGENCY_ID, fileId: 'pdf-1', captured: true, user: { nombre: 'Otra persona' }, now: new Date(),
  });

  assert.equal(again.changed, false);
  assert.equal(again.capture.capturedByName, 'Daniela Captura');
  assert.equal(state.assignment.documents.rp.supportCaptures.length, 1);
  assert.equal(state.updates.length, 1);
});

test('concurrent marks never duplicate the entry thanks to the $ne guard', async () => {
  const { Model, state } = createModel();
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });

  await Promise.all([
    setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-2', captured: true, user, now }),
    setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-2', captured: true, user, now }),
  ]);

  assert.equal(state.assignment.documents.rp.supportCaptures.length, 1);
  assert.ok(state.updates.every((item) => item.filter['documents.rp.supportCaptures.fileId'].$ne === 'pdf-2'));
});

test('unmarking removes the entry and a second unmark is a no-op', async () => {
  const { Model, state } = createModel({
    supportCaptures: [{ fileId: 'pdf-1', folio: '103981', period: '2026-11' }],
  });
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });

  const first = await setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-1', captured: false, user, now });
  const second = await setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-1', captured: false, user, now });

  assert.deepEqual([first.changed, second.changed], [true, false]);
  assert.equal(state.assignment.documents.rp.supportCaptures.length, 0);
  assert.equal(state.assignment.history[0].action, 'rp_support_uncaptured');
  assert.equal(state.assignment.history[0].details.folio, '103981');
});

test('a support the engine no longer detects can be unmarked but not marked', async () => {
  const { Model, state } = createModel({
    supportCaptures: [{ fileId: 'gone', folio: '1', period: '2025-01' }],
  });
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });

  await assert.rejects(
    setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'unknown', captured: true, user }),
    (error) => error.code === 'RP_SUPPORT_NOT_FOUND' && error.status === 404,
  );
  const cleaned = await setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'gone', captured: false, user });
  assert.equal(cleaned.changed, true);
  assert.equal(state.assignment.documents.rp.supportCaptures.length, 0);
});

test('rejects invalid agency, file ids and non-boolean flags before touching the database', async () => {
  const { Model, state } = createModel();
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });

  await assert.rejects(
    setRpSupportCapture({ agencyId: 'nope', fileId: 'pdf-1', captured: true }),
    (error) => error.status === 404,
  );
  for (const fileId of ['', '   ', 'a/b', 'a b', 'x'.repeat(257), null]) {
    await assert.rejects(
      setRpSupportCapture({ agencyId: AGENCY_ID, fileId, captured: true }),
      (error) => error.code === 'RP_VALIDATION_ERROR',
      `fileId ${JSON.stringify(fileId)}`,
    );
  }
  for (const captured of ['true', 1, undefined, null]) {
    await assert.rejects(
      setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-1', captured }),
      (error) => error.code === 'RP_VALIDATION_ERROR',
    );
  }
  assert.equal(state.updates.length, 0);
});

test('missing assignment is a 404', async () => {
  const { Model } = createModel(null);
  const { setRpSupportCapture } = createRpSupportCaptureService({ Model });
  await assert.rejects(
    setRpSupportCapture({ agencyId: AGENCY_ID, fileId: 'pdf-1', captured: true }),
    (error) => error.code === 'ASSIGNMENT_NOT_FOUND',
  );
});

test('helpers locate supports across periods and normalize ids', () => {
  const assignment = { documents: { rp: { manifestsByPeriod: [
    { period: '2026-01', files: [{ fileId: 'a' }] },
    { period: '2026-02', files: [{ fileId: 'b', folio: '9' }] },
  ] } } };
  assert.deepEqual(findDetectedSupport(assignment, 'b'), { fileId: 'b', folio: '9', period: '2026-02' });
  assert.equal(findDetectedSupport(assignment, 'z'), null);
  assert.equal(findDetectedSupport({}, 'a'), null);
  assert.equal(normalizeFileId('  1AbC-_x  '), '1AbC-_x');
});

test('the schema keeps supportCaptures apart from engine-managed manifestsByPeriod', () => {
  const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
  const path = DocumentAgencyAssignment.schema.path('documents.rp.supportCaptures');
  assert.ok(path, 'documents.rp.supportCaptures must exist');
  const doc = new DocumentAgencyAssignment({ agencyId: AGENCY_ID });
  assert.deepEqual(doc.documents.rp.supportCaptures.toObject(), []);
});
