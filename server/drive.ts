import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { google, type drive_v3 } from 'googleapis';
import type { DriveMode, DriveStatusSummary, GuestRoll, PhotoRecord } from '../shared/types.js';
import {
  UPLOADS_DIR,
  formatDriveSubfolderName,
  store,
  type StoredPhoto,
} from './store.js';

const DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file'];

function hasOAuthClientEnv(): boolean {
  return Boolean(
    process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()
  );
}

function hasServiceAccountEnv(): boolean {
  return Boolean(
    process.env.GOOGLE_SERVICE_ACCOUNT_PATH?.trim() ||
      process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()
  );
}

export function getActiveDriveMode(): DriveMode {
  const config = store.getConfig();
  const secrets = store.getSecrets();

  if (hasOAuthClientEnv() && secrets.googleRefreshToken) {
    return 'google-oauth';
  }
  if (hasServiceAccountEnv()) {
    return 'google-service-account';
  }
  if (config.appsScriptUrl) {
    return 'apps-script';
  }
  return 'local-only';
}

export function getDriveStatusSummary(): DriveStatusSummary {
  const mode = getActiveDriveMode();
  const config = store.getConfig();
  const secrets = store.getSecrets();
  const photos = store.getAllPhotos();

  let syncedCount = 0;
  let pendingCount = 0;
  let errorCount = 0;
  for (const p of photos) {
    if (p.driveStatus === 'synced') syncedCount++;
    else if (p.driveStatus === 'error') errorCount++;
    else pendingCount++;
  }

  const labelMap: Record<DriveMode, string> = {
    'google-oauth': 'Google Drive (OAuth Connected)',
    'google-service-account': 'Google Drive (Service Account)',
    'apps-script': 'Google Drive (Apps Script Bridge)',
    'local-only': 'Local Server Drive (Fallback Active)',
  };

  return {
    mode,
    configured: mode !== 'local-only',
    label: labelMap[mode],
    folderId: config.driveFolderId || undefined,
    folderUrl:
      config.driveFolderUrl ||
      (config.driveFolderId
        ? `https://drive.google.com/drive/folders/${config.driveFolderId}`
        : undefined),
    oauthAvailable: hasOAuthClientEnv(),
    oauthConnected: hasOAuthClientEnv() && Boolean(secrets.googleRefreshToken),
    appsScriptConfigured: Boolean(config.appsScriptUrl),
    serviceAccountConfigured: hasServiceAccountEnv(),
    syncedCount,
    pendingCount,
    errorCount,
    totalPhotos: photos.length,
  };
}

function createOAuthClient(redirectUri?: string) {
  return new google.auth.OAuth2(
    process.env.GOOGLE_CLIENT_ID?.trim(),
    process.env.GOOGLE_CLIENT_SECRET?.trim(),
    redirectUri
  );
}

export function getGoogleAuthUrl(redirectUri: string): string {
  if (!hasOAuthClientEnv()) {
    throw new Error('GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are not set in .env');
  }
  const client = createOAuthClient(redirectUri);
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: DRIVE_SCOPES,
  });
}

export async function exchangeGoogleAuthCode(
  code: string,
  redirectUri: string
): Promise<{ refreshTokenSaved: boolean; folderUrl?: string }> {
  const client = createOAuthClient(redirectUri);
  const { tokens } = await client.getToken(code);
  if (!tokens.refresh_token) {
    const existing = store.getSecrets().googleRefreshToken;
    if (!existing) {
      throw new Error(
        'Google did not return a refresh_token. Revoke previous app access in your Google Account and reconnect.'
      );
    }
  } else {
    await store.updateConfig({ googleRefreshToken: tokens.refresh_token });
  }

  // Ensure root wedding folder exists immediately
  const drive = await getGoogleDriveClient();
  let folderUrl: string | undefined;
  if (drive) {
    const rootId = await ensureRootDriveFolder(drive);
    folderUrl = `https://drive.google.com/drive/folders/${rootId}`;
  }
  return { refreshTokenSaved: true, folderUrl };
}

async function getGoogleDriveClient(): Promise<drive_v3.Drive | null> {
  const mode = getActiveDriveMode();
  if (mode === 'google-oauth') {
    const secrets = store.getSecrets();
    const client = createOAuthClient();
    client.setCredentials({ refresh_token: secrets.googleRefreshToken });
    return google.drive({ version: 'v3', auth: client });
  }

  if (mode === 'google-service-account') {
    let credentials: Record<string, unknown> | undefined;
    if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim()) {
      credentials = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON.trim());
    } else if (process.env.GOOGLE_SERVICE_ACCOUNT_PATH?.trim()) {
      const keyRaw = await fs.readFile(process.env.GOOGLE_SERVICE_ACCOUNT_PATH.trim(), 'utf8');
      credentials = JSON.parse(keyRaw);
    }
    const auth = new google.auth.GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/drive'],
    });
    return google.drive({ version: 'v3', auth });
  }

  return null;
}

async function ensureRootDriveFolder(drive: drive_v3.Drive): Promise<string> {
  const config = store.getConfig();
  if (config.driveFolderId) {
    return config.driveFolderId;
  }

  const folderName = config.driveFolderName || 'Wedding POV Film Rolls';
  const escaped = folderName.replace(/'/g, "\\'");
  const existing = await drive.files.list({
    q: `mimeType='application/vnd.google-apps.folder' and name='${escaped}' and trashed=false`,
    fields: 'files(id, name, webViewLink)',
    pageSize: 1,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });

  if (existing.data.files && existing.data.files.length > 0 && existing.data.files[0].id) {
    const found = existing.data.files[0];
    await store.updateConfig({
      driveFolderId: found.id!,
      driveFolderUrl:
        found.webViewLink || `https://drive.google.com/drive/folders/${found.id!}`,
    });
    return found.id!;
  }

  const created = await drive.files.create({
    requestBody: {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
    },
    fields: 'id, webViewLink',
    supportsAllDrives: true,
  });

  if (!created.data.id) {
    throw new Error('Failed to create root Wedding folder in Google Drive');
  }

  await store.updateConfig({
    driveFolderId: created.data.id,
    driveFolderUrl:
      created.data.webViewLink ||
      `https://drive.google.com/drive/folders/${created.data.id}`,
  });

  return created.data.id;
}

async function ensureGuestSubfolder(
  drive: drive_v3.Drive,
  rootFolderId: string,
  guest: GuestRoll
): Promise<string> {
  if (guest.driveSubfolderId) {
    return guest.driveSubfolderId;
  }

  const folderName = formatDriveSubfolderName(guest.rollNumber, guest.guestName);
  const escaped = folderName.replace(/'/g, "\\'");
  const existing = await drive.files.list({
    q: `'${rootFolderId}' in parents and mimeType='application/vnd.google-apps.folder' and name='${escaped}' and trashed=false`,
    fields: 'files(id)',
    pageSize: 1,
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });

  if (existing.data.files && existing.data.files[0]?.id) {
    const id = existing.data.files[0].id;
    await store.updateGuest(guest.guestId, { driveSubfolderId: id });
    return id;
  }

  const created = await drive.files.create({
    requestBody: {
      name: folderName,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [rootFolderId],
    },
    fields: 'id',
    supportsAllDrives: true,
  });

  if (!created.data.id) {
    throw new Error('Failed to create guest subfolder in Google Drive');
  }

  await store.updateGuest(guest.guestId, { driveSubfolderId: created.data.id });
  return created.data.id;
}

export async function renameGuestDriveSubfolder(guest: GuestRoll): Promise<void> {
  if (!guest.driveSubfolderId) return;
  const drive = await getGoogleDriveClient();
  if (!drive) return;

  try {
    const newName = formatDriveSubfolderName(guest.rollNumber, guest.guestName);
    await drive.files.update({
      fileId: guest.driveSubfolderId,
      requestBody: { name: newName },
      supportsAllDrives: true,
    });
  } catch (err) {
    console.warn('[drive] Could not rename guest Drive subfolder:', err);
  }
}

export async function uploadPhotoToDrive(
  photo: StoredPhoto,
  guest: GuestRoll
): Promise<PhotoRecord> {
  const mode = getActiveDriveMode();

  if (mode === 'local-only') {
    const updated = await store.updatePhotoDriveStatus(photo.id, {
      driveStatus: 'local_only',
      driveError: undefined,
    });
    return updated || photo;
  }

  const filePath = path.join(UPLOADS_DIR, photo.relativePath);
  const buffer = await fs.readFile(filePath);
  const description = [
    `Guest POV: ${photo.guestName} (Roll #${String(photo.rollNumber).padStart(2, '0')})`,
    `Exposure: ${photo.shotNumber}/${guest.maxShots}`,
    `Film Stock: ${photo.filmStyle}`,
    photo.caption ? `Caption: ${photo.caption}` : '',
    guest.guestNote ? `Guestbook Note: ${guest.guestNote}` : '',
    `Captured: ${photo.capturedAt}`,
  ]
    .filter(Boolean)
    .join('\n');

  try {
    if (mode === 'apps-script') {
      const config = store.getConfig();
      const secrets = store.getSecrets();
      const response = await fetch(config.appsScriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        redirect: 'follow',
        body: JSON.stringify({
          secret: secrets.appsScriptSecret || undefined,
          rootFolderName: config.driveFolderName || 'Wedding POV Film Rolls',
          guestFolderName: formatDriveSubfolderName(guest.rollNumber, guest.guestName),
          filename: photo.filename,
          mimeType: photo.mimeType,
          description,
          base64Data: buffer.toString('base64'),
        }),
      });

      const text = await response.text();
      let json: {
        ok?: boolean;
        error?: string;
        fileId?: string;
        webViewLink?: string;
        rootFolderId?: string;
        rootFolderUrl?: string;
      };
      try {
        json = JSON.parse(text);
      } catch {
        throw new Error(
          `Apps Script returned non-JSON (HTTP ${response.status}). Check deployment permissions ("Anyone").`
        );
      }

      if (!response.ok || !json.ok) {
        throw new Error(json.error || `Apps Script upload failed (HTTP ${response.status})`);
      }

      if (json.rootFolderId && !config.driveFolderId) {
        await store.updateConfig({
          driveFolderId: json.rootFolderId,
          driveFolderUrl:
            json.rootFolderUrl || `https://drive.google.com/drive/folders/${json.rootFolderId}`,
        });
      }

      const updated = await store.updatePhotoDriveStatus(photo.id, {
        driveStatus: 'synced',
        driveFileId: json.fileId,
        driveWebViewLink: json.webViewLink,
        driveError: undefined,
      });
      return updated || photo;
    }

    // Google Drive API (OAuth2 or Service Account)
    const drive = await getGoogleDriveClient();
    if (!drive) {
      throw new Error('Google Drive client unavailable');
    }

    const rootFolderId = await ensureRootDriveFolder(drive);
    const guestFolderId = await ensureGuestSubfolder(drive, rootFolderId, guest);

    const uploaded = await drive.files.create({
      requestBody: {
        name: photo.filename,
        parents: [guestFolderId],
        description,
      },
      media: {
        mimeType: photo.mimeType,
        body: Readable.from(buffer),
      },
      fields: 'id, webViewLink',
      supportsAllDrives: true,
    });

    const updated = await store.updatePhotoDriveStatus(photo.id, {
      driveStatus: 'synced',
      driveFileId: uploaded.data.id || undefined,
      driveWebViewLink:
        uploaded.data.webViewLink ||
        (uploaded.data.id
          ? `https://drive.google.com/file/d/${uploaded.data.id}/view`
          : undefined),
      driveError: undefined,
    });
    return updated || photo;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[drive] Upload failed for ${photo.id}:`, message);
    const updated = await store.updatePhotoDriveStatus(photo.id, {
      driveStatus: 'error',
      driveError: message.slice(0, 260),
    });
    return updated || photo;
  }
}

export async function syncPendingPhotosToDrive(): Promise<{
  attempted: number;
  synced: number;
  failed: number;
  mode: DriveMode;
}> {
  const mode = getActiveDriveMode();
  if (mode === 'local-only') {
    return { attempted: 0, synced: 0, failed: 0, mode };
  }

  const allPhotos = store.getAllPhotos();
  const pending = allPhotos.filter((p) => p.driveStatus !== 'synced');
  let synced = 0;
  let failed = 0;

  for (const photo of pending) {
    const guest = store.getGuest(photo.guestId);
    if (!guest) continue;
    const result = await uploadPhotoToDrive(photo, guest);
    if (result.driveStatus === 'synced') synced++;
    else failed++;
  }

  return {
    attempted: pending.length,
    synced,
    failed,
    mode,
  };
}
