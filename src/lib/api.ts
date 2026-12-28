import type {
  DriveMode,
  DriveStatusSummary,
  EventConfig,
  FilmStyle,
  GalleryResponse,
  GuestRoll,
  PhotoRecord,
  PublicEventState,
} from '../../shared/types';

export interface InitGuestResponse {
  guest: GuestRoll;
  photos: PhotoRecord[];
  canPreview: boolean;
  driveMode: DriveMode;
}

export interface UploadPhotoResponse {
  photo: PhotoRecord;
  guest: GuestRoll;
  duplicate: boolean;
  driveMode: DriveMode;
}

export interface AdminOverviewResponse {
  config: EventConfig;
  stats: {
    totalPhotos: number;
    totalGuests: number;
    completedRolls: number;
  };
  drive: DriveStatusSummary;
  guests: GuestRoll[];
  photos: PhotoRecord[];
  suggestedBaseUrl: string;
  lanUrls: string[];
}

const APPS_SCRIPT_URL = (import.meta.env.VITE_APPS_SCRIPT_URL || '').trim();
const APPS_SCRIPT_SECRET = (import.meta.env.VITE_APPS_SCRIPT_SECRET || '').trim();

export function isServerlessMode(): boolean {
  return Boolean(APPS_SCRIPT_URL);
}

const photoDataCache = new Map<string, string>();

async function parseJson<T>(res: Response): Promise<T> {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message =
      (data as { error?: string }).error || `Request failed (${res.status})`;
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

/**
 * Sends a CORS-preflight-free JSON POST to Google Apps Script Web App.
 * Using `text/plain;charset=utf-8` avoids browser OPTIONS preflight (which GAS rejects).
 */
async function callAppsScript<T>(
  action: string,
  payload: Record<string, unknown> = {}
): Promise<T> {
  const body = JSON.stringify({
    action,
    secret: APPS_SCRIPT_SECRET || undefined,
    ...payload,
  });

  const res = await fetch(APPS_SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    redirect: 'follow',
    body,
  });

  const text = await res.text();
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(
      `Apps Script returned non-JSON (HTTP ${res.status}). Ensure Web App access is set to "Anyone".`
    );
  }

  if (!res.ok || data.ok === false) {
    const err = new Error(
      String(data.error || `Request failed (${res.status})`)
    ) as Error & { status?: number };
    err.status = typeof data.status === 'number' ? data.status : res.status;
    throw err;
  }

  return data as T;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to encode photo for upload'));
    reader.readAsDataURL(blob);
  });
}

export async function fetchPhotoDataUrl(
  photoId: string,
  options?: { token?: string; guestId?: string }
): Promise<string> {
  const cacheKey = `${photoId}:${options?.token ? 'adm' : options?.guestId || 'pub'}`;
  const cached = photoDataCache.get(cacheKey);
  if (cached) return cached;

  if (!isServerlessMode()) {
    const params = new URLSearchParams();
    if (options?.token) params.set('token', options.token);
    if (options?.guestId) params.set('guestId', options.guestId);
    const qs = params.toString();
    return `/api/photos/${encodeURIComponent(photoId)}/image${qs ? `?${qs}` : ''}`;
  }

  const res = await callAppsScript<{ dataUrl: string }>('photoData', {
    photoId,
    token: options?.token,
    guestId: options?.guestId,
  });
  photoDataCache.set(cacheKey, res.dataUrl);
  return res.dataUrl;
}

export async function getPublicEvent(): Promise<PublicEventState> {
  if (isServerlessMode()) {
    return callAppsScript<PublicEventState>('event');
  }
  const res = await fetch('/api/event', { cache: 'no-store' });
  return parseJson<PublicEventState>(res);
}

export async function initGuestRoll(
  guestId?: string,
  guestName?: string
): Promise<InitGuestResponse> {
  if (isServerlessMode()) {
    return callAppsScript<InitGuestResponse>('initGuest', { guestId, guestName });
  }
  const res = await fetch('/api/guests/init', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ guestId, guestName }),
  });
  return parseJson<InitGuestResponse>(res);
}

export async function updateGuestRoll(
  guestId: string,
  patch: { guestName?: string; guestNote?: string; completed?: boolean }
): Promise<{ guest: GuestRoll }> {
  if (isServerlessMode()) {
    return callAppsScript<{ guest: GuestRoll }>('updateGuest', {
      guestId,
      ...patch,
    });
  }
  const res = await fetch(`/api/guests/${encodeURIComponent(guestId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  return parseJson<{ guest: GuestRoll }>(res);
}

export async function uploadPhotoFrame(input: {
  guestId: string;
  blob: Blob;
  filmStyle: FilmStyle;
  caption?: string;
  width?: number;
  height?: number;
  capturedAt: string;
  clientShotId: string;
}): Promise<UploadPhotoResponse> {
  if (isServerlessMode()) {
    const base64Data = await blobToBase64(input.blob);
    return callAppsScript<UploadPhotoResponse>('uploadPhoto', {
      guestId: input.guestId,
      filmStyle: input.filmStyle,
      caption: input.caption || '',
      width: input.width,
      height: input.height,
      capturedAt: input.capturedAt,
      clientShotId: input.clientShotId,
      mimeType: input.blob.type || 'image/jpeg',
      base64Data,
    });
  }

  const form = new FormData();
  form.append('photo', input.blob, `${input.clientShotId}.jpg`);
  form.append('filmStyle', input.filmStyle);
  if (input.caption) form.append('caption', input.caption);
  if (input.width) form.append('width', String(input.width));
  if (input.height) form.append('height', String(input.height));
  form.append('capturedAt', input.capturedAt);
  form.append('clientShotId', input.clientShotId);

  const res = await fetch(`/api/guests/${encodeURIComponent(input.guestId)}/photos`, {
    method: 'POST',
    body: form,
  });
  return parseJson<UploadPhotoResponse>(res);
}

export async function getGallery(adminToken?: string): Promise<GalleryResponse> {
  if (isServerlessMode()) {
    return callAppsScript<GalleryResponse>('gallery', { token: adminToken });
  }
  const headers: Record<string, string> = {};
  if (adminToken) headers['x-admin-token'] = adminToken;
  const res = await fetch('/api/gallery', { headers, cache: 'no-store' });
  return parseJson<GalleryResponse>(res);
}

export function getQrUrl(format: 'svg' | 'png', baseUrl?: string): string {
  const params = new URLSearchParams({ format });
  if (baseUrl?.trim()) params.set('baseUrl', baseUrl.trim());
  return `/api/qr?${params.toString()}`;
}

// ============================
// COUPLE ADMIN API
// ============================

export async function adminLogin(pin: string): Promise<{ ok: boolean; token: string }> {
  if (isServerlessMode()) {
    return callAppsScript<{ ok: boolean; token: string }>('adminLogin', { pin });
  }
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  return parseJson<{ ok: boolean; token: string }>(res);
}

export async function getAdminOverview(token: string): Promise<AdminOverviewResponse> {
  if (isServerlessMode()) {
    return callAppsScript<AdminOverviewResponse>('adminOverview', { token });
  }
  const res = await fetch('/api/admin/overview', {
    headers: { 'x-admin-token': token },
    cache: 'no-store',
  });
  return parseJson<AdminOverviewResponse>(res);
}

export async function updateAdminConfig(
  token: string,
  patch: Partial<EventConfig> & { appsScriptSecret?: string }
): Promise<{ config: EventConfig; drive: DriveStatusSummary }> {
  if (isServerlessMode()) {
    return callAppsScript<{ config: EventConfig; drive: DriveStatusSummary }>(
      'adminUpdateConfig',
      { token, patch }
    );
  }
  const res = await fetch('/api/admin/config', {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      'x-admin-token': token,
    },
    body: JSON.stringify(patch),
  });
  return parseJson<{ config: EventConfig; drive: DriveStatusSummary }>(res);
}

export async function triggerDriveSync(token: string): Promise<{
  attempted: number;
  synced: number;
  failed: number;
  mode: DriveMode;
  drive: DriveStatusSummary;
}> {
  if (isServerlessMode()) {
    return callAppsScript('adminSyncDrive', { token });
  }
  const res = await fetch('/api/admin/drive/sync', {
    method: 'POST',
    headers: { 'x-admin-token': token },
  });
  return parseJson(res);
}

export async function getGoogleOAuthUrl(
  token: string
): Promise<{ url: string; redirectUri: string }> {
  const res = await fetch('/api/admin/google/auth-url', {
    headers: { 'x-admin-token': token },
  });
  return parseJson<{ url: string; redirectUri: string }>(res);
}

export async function disconnectGoogleDrive(
  token: string
): Promise<{ ok: boolean; drive: DriveStatusSummary }> {
  const res = await fetch('/api/admin/google/disconnect', {
    method: 'POST',
    headers: { 'x-admin-token': token },
  });
  return parseJson(res);
}

export async function deleteAdminPhoto(
  token: string,
  photoId: string,
  refundShot = false
): Promise<{ ok: boolean }> {
  if (isServerlessMode()) {
    return callAppsScript<{ ok: boolean }>('adminDeletePhoto', {
      token,
      photoId,
      refundShot,
    });
  }
  const res = await fetch(
    `/api/admin/photos/${encodeURIComponent(photoId)}?refundShot=${refundShot ? 'true' : 'false'}`,
    {
      method: 'DELETE',
      headers: { 'x-admin-token': token },
    }
  );
  return parseJson<{ ok: boolean }>(res);
}

export async function resetGuestRollAdmin(
  token: string,
  guestId: string
): Promise<{ guest: GuestRoll }> {
  if (isServerlessMode()) {
    return callAppsScript<{ guest: GuestRoll }>('adminResetGuest', {
      token,
      guestId,
    });
  }
  const res = await fetch(`/api/admin/guests/${encodeURIComponent(guestId)}/reset`, {
    method: 'POST',
    headers: { 'x-admin-token': token },
  });
  return parseJson<{ guest: GuestRoll }>(res);
}

export function getExportZipUrl(token: string): string {
  return `/api/admin/export/zip?token=${encodeURIComponent(token)}`;
}
