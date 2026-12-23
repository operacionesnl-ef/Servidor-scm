'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');
const { COLLECTIONS, describeDatabase } = require('../src/services/databaseCatalog');

function listFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? listFiles(file) : [file];
  });
}

test('every registered collection is described in the catalog', () => {
  listFiles(path.join(__dirname, '../src'))
    .filter((file) => /[\\/]models[\\/][^\\/]+\.js$/.test(file))
    .forEach((file) => require(file));
  const missing = mongoose.modelNames()
    .map((name) => mongoose.model(name).collection.name)
    .filter((name) => !COLLECTIONS[name]);
  assert.deepEqual(missing, []);
});

test('the overview separates used, expected empty, obsolete and unknown collections', async () => {
  const documents = {
    agencies: 76, authsessions: 0, sentemails: 0, plantillas_formularios: 0, otra: 3, 'system.views': 1,
  };
  const overview = await describeDatabase({
    listCollections: () => ({ toArray: async () => Object.keys(documents).map((name) => ({ name })) }),
    collection: (name) => ({ estimatedDocumentCount: async () => documents[name] }),
  });
  assert.deepEqual(overview.summary, {
    collections: 5, inUse: 1, emptyExpected: 1, obsolete: 2, unclassified: 1,
  });
  assert.match(overview.collections.find(({ name }) => name === 'authsessions').note, /se limpia sola/);
});
