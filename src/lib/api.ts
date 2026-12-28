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

export async function getPublicEvent(): Promise<PublicEventState> {
  const res = await fetch('/api/event', { cache: 'no-store' });
  return parseJson<PublicEventState>(res);
}

export async function initGuestRoll(
  guestId?: string,
  guestName?: string
): Promise<InitGuestResponse> {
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
  const res = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin }),
  });
  return parseJson<{ ok: boolean; token: string }>(res);
}

export async function getAdminOverview(token: string): Promise<AdminOverviewResponse> {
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
  const res = await fetch(`/api/admin/guests/${encodeURIComponent(guestId)}/reset`, {
    method: 'POST',
    headers: { 'x-admin-token': token },
  });
  return parseJson<{ guest: GuestRoll }>(res);
}

export function getExportZipUrl(token: string): string {
  return `/api/admin/export/zip?token=${encodeURIComponent(token)}`;
}
