'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { google } = require('googleapis');
const {
  DRIVE_FULL_ACCESS_SCOPE,
  DRIVE_FILE_SCOPE,
  DRIVE_METADATA_READ_SCOPE,
} = require('../src/config/googleDrive');
const GoogleDriveOAuthState = require('../src/models/GoogleDriveOAuthState');
const { completeGoogleDriveAuthorization } = require('../src/controllers/googleDriveController');

test('returns the refresh token under the environment variable used by the backend', async (context) => {
  const envKeys = [
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'GOOGLE_OAUTH_REDIRECT_URI',
    'GOOGLE_DRIVE_ROOT_FOLDER_NAME',
  ];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFindOneAndDelete = GoogleDriveOAuthState.findOneAndDelete;
  const originalGetToken = google.auth.OAuth2.prototype.getToken;
  const originalGetTokenInfo = google.auth.OAuth2.prototype.getTokenInfo;
  const originalDrive = google.drive;
  context.after(() => {
    envKeys.forEach((key) => {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    });
    GoogleDriveOAuthState.findOneAndDelete = originalFindOneAndDelete;
    google.auth.OAuth2.prototype.getToken = originalGetToken;
    google.auth.OAuth2.prototype.getTokenInfo = originalGetTokenInfo;
    google.drive = originalDrive;
  });

  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret';
  process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://api.example.com/api/google-drive/callback';
  process.env.GOOGLE_DRIVE_ROOT_FOLDER_NAME = 'EFCORE_STORAGE_APP';
  GoogleDriveOAuthState.findOneAndDelete = async () => ({ stateHash: 'used-state' });
  google.auth.OAuth2.prototype.getToken = async () => ({
    tokens: { access_token: 'access-token', refresh_token: 'new-refresh-token' },
  });
  google.auth.OAuth2.prototype.getTokenInfo = async () => ({
    scopes: [DRIVE_FULL_ACCESS_SCOPE],
  });
  google.drive = () => ({
    files: {
      list: async () => ({
        data: { files: [{ id: 'root-folder', name: 'EFCORE_STORAGE_APP' }] },
      }),
    },
  });

  const response = {
    set() { return this; },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  await completeGoogleDriveAuthorization({
    query: { code: 'authorization-code', state: 'valid-state' },
    user: { _id: 'admin-id' },
  }, response, (error) => { throw error; });

  assert.equal(response.payload.environment.GOOGLE_OAUTH_REFRESH_TOKEN, 'new-refresh-token');
  assert.equal(response.payload.environment.GOOGLE_DRIVE_REFRESH_TOKEN, undefined);
});

test('does not return a refresh token when full Drive access was not granted', async (context) => {
  const envKeys = [
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'GOOGLE_OAUTH_REDIRECT_URI',
  ];
  const previousEnv = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
  const originalFindOneAndDelete = GoogleDriveOAuthState.findOneAndDelete;
  const originalGetToken = google.auth.OAuth2.prototype.getToken;
  const originalGetTokenInfo = google.auth.OAuth2.prototype.getTokenInfo;
  context.after(() => {
    envKeys.forEach((key) => {
      if (previousEnv[key] === undefined) delete process.env[key];
      else process.env[key] = previousEnv[key];
    });
    GoogleDriveOAuthState.findOneAndDelete = originalFindOneAndDelete;
    google.auth.OAuth2.prototype.getToken = originalGetToken;
    google.auth.OAuth2.prototype.getTokenInfo = originalGetTokenInfo;
  });

  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id';
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret';
  process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://api.example.com/api/google-drive/callback';
  GoogleDriveOAuthState.findOneAndDelete = async () => ({ stateHash: 'used-state' });
  google.auth.OAuth2.prototype.getToken = async () => ({
    tokens: { access_token: 'access-token', refresh_token: 'new-refresh-token' },
  });
  google.auth.OAuth2.prototype.getTokenInfo = async () => ({
    scopes: [DRIVE_FILE_SCOPE, DRIVE_METADATA_READ_SCOPE],
  });

  const response = {
    set() { return this; },
    status(statusCode) {
      this.statusCode = statusCode;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
  };
  await completeGoogleDriveAuthorization({
    query: { code: 'authorization-code', state: 'valid-state' },
    user: { _id: 'admin-id' },
  }, response, (error) => { throw error; });

  assert.equal(response.statusCode, 403);
  assert.deepEqual(response.payload.missingScopes, [DRIVE_FULL_ACCESS_SCOPE]);
  assert.equal(response.payload.environment, undefined);
});
