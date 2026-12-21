'use strict';

const { google } = require('googleapis');

const DRIVE_FULL_ACCESS_SCOPE = 'https://www.googleapis.com/auth/drive';
const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const DRIVE_METADATA_READ_SCOPE = 'https://www.googleapis.com/auth/drive.metadata.readonly';
const DRIVE_READ_ONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const DRIVE_OAUTH_SCOPES = [DRIVE_FULL_ACCESS_SCOPE];

function getGoogleDriveOAuthConfig() {
  const {
    GOOGLE_OAUTH_CLIENT_ID,
    GOOGLE_OAUTH_CLIENT_SECRET,
    GOOGLE_OAUTH_REDIRECT_URI,
    GOOGLE_OAUTH_REFRESH_TOKEN,
    GOOGLE_DRIVE_REFRESH_TOKEN,
    GOOGLE_DRIVE_ROOT_FOLDER_ID,
    GOOGLE_DRIVE_ROOT_FOLDER_NAME,
    DRIVE_WATCH_WEBHOOK_URL,
  } = process.env;

  return {
    clientId: GOOGLE_OAUTH_CLIENT_ID,
    clientSecret: GOOGLE_OAUTH_CLIENT_SECRET,
    redirectUri: GOOGLE_OAUTH_REDIRECT_URI,
    refreshToken: GOOGLE_OAUTH_REFRESH_TOKEN || GOOGLE_DRIVE_REFRESH_TOKEN,
    refreshTokenSource: GOOGLE_OAUTH_REFRESH_TOKEN
      ? 'GOOGLE_OAUTH_REFRESH_TOKEN'
      : GOOGLE_DRIVE_REFRESH_TOKEN
        ? 'GOOGLE_DRIVE_REFRESH_TOKEN'
        : '',
    rootFolderId: GOOGLE_DRIVE_ROOT_FOLDER_ID,
    rootFolderName: GOOGLE_DRIVE_ROOT_FOLDER_NAME,
    watchWebhookUrl: DRIVE_WATCH_WEBHOOK_URL,
  };
}

function createGoogleDriveOAuthClient(config = getGoogleDriveOAuthConfig()) {
  if (!config.clientId || !config.clientSecret || !config.redirectUri) {
    throw new Error('Falta configurar el cliente OAuth de Google Drive.');
  }
  return new google.auth.OAuth2(config.clientId, config.clientSecret, config.redirectUri);
}

function createGoogleDriveClient(config = getGoogleDriveOAuthConfig()) {
  if (!config.refreshToken) {
    throw new Error('Google Drive aún no está autorizado. Configura GOOGLE_OAUTH_REFRESH_TOKEN.');
  }
  const oauthClient = createGoogleDriveOAuthClient(config);
  oauthClient.setCredentials({ refresh_token: config.refreshToken });
  return google.drive({ version: 'v3', auth: oauthClient, timeout: 120_000 });
}

module.exports = {
  DRIVE_FULL_ACCESS_SCOPE,
  DRIVE_FILE_SCOPE,
  DRIVE_METADATA_READ_SCOPE,
  DRIVE_OAUTH_SCOPES,
  DRIVE_READ_ONLY_SCOPE,
  createGoogleDriveClient,
  createGoogleDriveOAuthClient,
  getGoogleDriveOAuthConfig,
};
