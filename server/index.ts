import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import QRCode from 'qrcode';
import archiver from 'archiver';
import type { FilmStyle, GalleryResponse, PublicEventState } from '../shared/types.js';
import { UPLOADS_DIR, formatDriveSubfolderName, store } from './store.js';
import {
  exchangeGoogleAuthCode,
  getActiveDriveMode,
  getDriveStatusSummary,
  getGoogleAuthUrl,
  renameGuestDriveSubfolder,
  syncPendingPhotosToDrive,
  uploadPhotoToDrive,
} from './drive.js';

const PORT = Number(process.env.PORT || 3001);
const ADMIN_PIN = (process.env.ADMIN_PIN || '2026').trim();
const SESSION_SECRET = crypto
  .createHash('sha256')
  .update(`wedding-pov:${ADMIN_PIN}:${process.cwd()}`)
  .digest('hex');

function issueAdminToken(): string {
  const issuedAt = Date.now().toString(36);
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(issuedAt)
    .digest('hex');
  return `${issuedAt}.${sig}`;
}

function isValidAdminToken(token?: string | null): boolean {
  if (!token) return false;
  if (token === ADMIN_PIN) return true;
  const [issuedAt, sig] = token.split('.');
  if (!issuedAt || !sig) return false;
  const expected = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(issuedAt)
    .digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  } catch {
    return false;
  }
}

function extractAdminToken(req: Request): string | undefined {
  const headerToken = req.header('x-admin-token') || req.header('x-admin-pin');
  if (headerToken) return headerToken.trim();
  const auth = req.header('authorization');
  if (auth && auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  if (typeof req.query.token === 'string') {
    return req.query.token.trim();
  }
  return undefined;
}

function paramString(value: string | string[] | undefined): string {
  return Array.isArray(value) ? value[0] || '' : value || '';
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (!isValidAdminToken(extractAdminToken(req))) {
    res.status(401).json({ error: 'Couple admin PIN required' });
    return;
  }
  next();
}

function getRequestBaseUrl(req: Request): string {
  const configured = store.getConfig().publicBaseUrl;
  if (configured) return configured.replace(/\/+$/, '');
  const proto = (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = (req.header('x-forwarded-host') || req.get('host') || `localhost:${PORT}`)
    .split(',')[0]
    .trim();
  return `${proto}://${host}`;
}

function getLocalLanUrls(): string[] {
  const interfaces = os.networkInterfaces();
  const urls: string[] = [];
  for (const entries of Object.values(interfaces)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family === 'IPv4' && !entry.internal) {
        urls.push(`http://${entry.address}:${PORT}`);
      }
    }
  }
  return urls;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 18 * 1024 * 1024, // 18 MB max per smartphone frame
  },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) {
      cb(null, true);
    } else {
      cb(new Error('Only image files are allowed'));
    }
  },
});

const app = express();
app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Health check
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    driveMode: getActiveDriveMode(),
    stats: store.getStats(),
  });
});

// Public event state
app.get('/api/event', (_req, res) => {
  const cfg = store.getConfig();
  const mode = getActiveDriveMode();
  const payload: PublicEventState = {
    config: {
      coupleNames: cfg.coupleNames,
      eventDate: cfg.eventDate,
      eventSubtitle: cfg.eventSubtitle,
      maxShotsPerGuest: cfg.maxShotsPerGuest,
      revealUnlocked: cfg.revealUnlocked,
      revealMessage: cfg.revealMessage,
      allowGuestPreviewBeforeReveal: cfg.allowGuestPreviewBeforeReveal,
      defaultFilmStyle: cfg.defaultFilmStyle,
      dateStampEnabled: cfg.dateStampEnabled,
    },
    stats: store.getStats(),
    driveMode: mode,
    driveConfigured: mode !== 'local-only',
  };
  res.json(payload);
});

// Guest roll init / resume
app.post('/api/guests/init', async (req, res) => {
  try {
    const guestId = typeof req.body?.guestId === 'string' ? req.body.guestId : undefined;
    const guestName = typeof req.body?.guestName === 'string' ? req.body.guestName : undefined;
    const guest = await store.getOrCreateGuest(guestId, guestName);
    const cfg = store.getConfig();
    const canPreview = cfg.revealUnlocked || cfg.allowGuestPreviewBeforeReveal;
    const photos = store.getPhotosByGuest(guest.guestId).map((p) => ({
      ...p,
      url: canPreview ? `${p.url}?guestId=${encodeURIComponent(guest.guestId)}` : '',
    }));

    res.json({
      guest,
      photos,
      canPreview,
      driveMode: getActiveDriveMode(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to initialize roll' });
  }
});

// Update guest roll metadata (name, guestbook note, finish early)
app.patch('/api/guests/:guestId', async (req, res) => {
  try {
    const { guestId } = req.params;
    const existing = store.getGuest(guestId);
    if (!existing) {
      res.status(404).json({ error: 'Guest film roll not found' });
      return;
    }

    let cleanedName: string | undefined;
    if (typeof req.body?.guestName === 'string') {
      const trimmed = req.body.guestName.trim();
      if (trimmed.length < 2) {
        res.status(400).json({ error: 'Please enter your name (at least 2 characters).' });
        return;
      }
      cleanedName = trimmed;
    }

    const updated = await store.updateGuest(guestId, {
      guestName: cleanedName,
      guestNote: typeof req.body?.guestNote === 'string' ? req.body.guestNote : undefined,
      completed: typeof req.body?.completed === 'boolean' ? req.body.completed : undefined,
    });

    if (updated && cleanedName && updated.driveSubfolderId) {
      void renameGuestDriveSubfolder(updated);
    }

    res.json({ guest: updated });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to update guest' });
  }
});

// Upload a single film frame (strictly enforces 10-shot cap!)
app.post('/api/guests/:guestId/photos', upload.single('photo'), async (req, res) => {
  try {
    const guestId = paramString(req.params.guestId);
    if (!req.file) {
      res.status(400).json({ error: 'Missing photo file in form-data field "photo"' });
      return;
    }

    const rawStyle = typeof req.body?.filmStyle === 'string' ? req.body.filmStyle : 'kodak';
    const filmStyle: FilmStyle =
      rawStyle === 'bw' || rawStyle === 'natural' ? rawStyle : 'kodak';
    const caption = typeof req.body?.caption === 'string' ? req.body.caption : '';
    const capturedAt = typeof req.body?.capturedAt === 'string' ? req.body.capturedAt : undefined;
    const clientShotId =
      typeof req.body?.clientShotId === 'string' ? req.body.clientShotId : undefined;
    const width = req.body?.width ? Number(req.body.width) || undefined : undefined;
    const height = req.body?.height ? Number(req.body.height) || undefined : undefined;

    const { photo, guest, duplicate } = await store.addPhoto({
      guestId,
      filmStyle,
      caption,
      buffer: req.file.buffer,
      mimeType: req.file.mimetype || 'image/jpeg',
      width,
      height,
      capturedAt,
      clientShotId,
    });

    const syncedPhoto = duplicate ? photo : await uploadPhotoToDrive(photo, guest);
    const cfg = store.getConfig();
    const canPreview = cfg.revealUnlocked || cfg.allowGuestPreviewBeforeReveal;

    res.status(duplicate ? 200 : 201).json({
      photo: {
        ...syncedPhoto,
        url: canPreview ? `${syncedPhoto.url}?guestId=${encodeURIComponent(guest.guestId)}` : '',
      },
      guest,
      duplicate,
      driveMode: getActiveDriveMode(),
    });
  } catch (err) {
    const status = (err as Error & { statusCode?: number }).statusCode || 500;
    res.status(status).json({
      error: err instanceof Error ? err.message : 'Photo upload failed',
    });
  }
});

// Serve protected photo image (enforces Film Reveal lock unless Admin or allowed guest preview)
app.get('/api/photos/:photoId/image', (req, res) => {
  const photo = store.getPhoto(req.params.photoId);
  if (!photo) {
    res.status(404).json({ error: 'Photo not found' });
    return;
  }

  const cfg = store.getConfig();
  const isAdmin = isValidAdminToken(extractAdminToken(req));
  const requesterGuestId = typeof req.query.guestId === 'string' ? req.query.guestId : '';
  const isOwnerPreviewAllowed =
    cfg.allowGuestPreviewBeforeReveal && requesterGuestId === photo.guestId;

  if (!cfg.revealUnlocked && !isAdmin && !isOwnerPreviewAllowed) {
    res.status(403).json({
      error: 'Film Reveal is currently locked by the couple. Photos are safely developing!',
    });
    return;
  }

  const diskPath = path.join(UPLOADS_DIR, photo.relativePath);
  if (!fs.existsSync(diskPath)) {
    res.status(404).json({ error: 'Photo file missing on disk' });
    return;
  }

  res.setHeader('Content-Type', photo.mimeType || 'image/jpeg');
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.sendFile(diskPath);
});

// Guest POV Gallery endpoint (respects Delayed Film Reveal toggle!)
app.get('/api/gallery', (req, res) => {
  const cfg = store.getConfig();
  const isAdmin = isValidAdminToken(extractAdminToken(req));
  const unlocked = cfg.revealUnlocked || isAdmin;
  const stats = store.getStats();

  if (!unlocked) {
    const lockedPayload: GalleryResponse = {
      revealUnlocked: false,
      revealMessage: cfg.revealMessage,
      coupleNames: cfg.coupleNames,
      eventDate: cfg.eventDate,
      stats,
      rolls: [],
      photos: [],
    };
    res.json(lockedPayload);
    return;
  }

  const tokenQuery = isAdmin ? `?token=${encodeURIComponent(extractAdminToken(req) || '')}` : '';
  const photos = store.getAllPhotos().map((p) => ({
    ...p,
    url: `${p.url}${tokenQuery}`,
  }));

  const photosByGuest = new Map<string, typeof photos>();
  for (const p of photos) {
    const list = photosByGuest.get(p.guestId) || [];
    list.push(p);
    photosByGuest.set(p.guestId, list);
  }

  const rolls = store
    .getAllGuests()
    .filter((g) => g.shotCount > 0)
    .map((g) => ({
      ...g,
      photos: (photosByGuest.get(g.guestId) || []).sort((a, b) => a.shotNumber - b.shotNumber),
    }));

  const payload: GalleryResponse = {
    revealUnlocked: cfg.revealUnlocked,
    revealMessage: cfg.revealMessage,
    coupleNames: cfg.coupleNames,
    eventDate: cfg.eventDate,
    stats,
    rolls,
    photos,
  };
  res.json(payload);
});

// QR Code generator pointing directly to the camera launch route (/c)
app.get('/api/qr', async (req, res) => {
  try {
    const customBase =
      typeof req.query.baseUrl === 'string' && req.query.baseUrl.trim()
        ? req.query.baseUrl.trim().replace(/\/+$/, '')
        : getRequestBaseUrl(req);
    const targetUrl = `${customBase}/c?src=qr`;
    const format = req.query.format === 'png' ? 'png' : 'svg';

    if (format === 'png') {
      const pngBuffer = await QRCode.toBuffer(targetUrl, {
        type: 'png',
        width: 1024,
        margin: 2,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#1F1B18',
          light: '#FAF6F0',
        },
      });
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Content-Disposition', 'inline; filename="wedding-pov-camera-qr.png"');
      res.send(pngBuffer);
      return;
    }

    const svg = await QRCode.toString(targetUrl, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#1F1B18',
        light: '#FAF6F0',
      },
    });
    res.setHeader('Content-Type', 'image/svg+xml');
    res.send(svg);
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate QR' });
  }
});

// ============================
// COUPLE ADMIN API
// ============================

app.post('/api/admin/login', (req, res) => {
  const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
  if (!pin || pin !== ADMIN_PIN) {
    res.status(401).json({ error: 'Incorrect Couple PIN' });
    return;
  }
  res.json({
    ok: true,
    token: issueAdminToken(),
  });
});

app.get('/api/admin/overview', requireAdmin, (req, res) => {
  const token = extractAdminToken(req) || '';
  const tokenQuery = `?token=${encodeURIComponent(token)}`;
  const photos = store.getAllPhotos().map((p) => ({
    ...p,
    url: `${p.url}${tokenQuery}`,
  }));
  const guests = store.getAllGuests();

  res.json({
    config: store.getConfig(),
    stats: store.getStats(),
    drive: getDriveStatusSummary(),
    guests,
    photos,
    suggestedBaseUrl: getRequestBaseUrl(req),
    lanUrls: getLocalLanUrls(),
  });
});

app.patch('/api/admin/config', requireAdmin, async (req, res) => {
  try {
    const body = req.body || {};
    const updated = await store.updateConfig({
      coupleNames: typeof body.coupleNames === 'string' ? body.coupleNames.trim().slice(0, 80) : undefined,
      eventDate: typeof body.eventDate === 'string' ? body.eventDate.trim().slice(0, 32) : undefined,
      eventSubtitle:
        typeof body.eventSubtitle === 'string' ? body.eventSubtitle.trim().slice(0, 140) : undefined,
      maxShotsPerGuest:
        typeof body.maxShotsPerGuest === 'number' ? body.maxShotsPerGuest : undefined,
      revealUnlocked:
        typeof body.revealUnlocked === 'boolean' ? body.revealUnlocked : undefined,
      revealMessage:
        typeof body.revealMessage === 'string' ? body.revealMessage.trim().slice(0, 300) : undefined,
      allowGuestPreviewBeforeReveal:
        typeof body.allowGuestPreviewBeforeReveal === 'boolean'
          ? body.allowGuestPreviewBeforeReveal
          : undefined,
      defaultFilmStyle:
        body.defaultFilmStyle === 'kodak' ||
        body.defaultFilmStyle === 'bw' ||
        body.defaultFilmStyle === 'natural'
          ? body.defaultFilmStyle
          : undefined,
      dateStampEnabled:
        typeof body.dateStampEnabled === 'boolean' ? body.dateStampEnabled : undefined,
      publicBaseUrl:
        typeof body.publicBaseUrl === 'string'
          ? body.publicBaseUrl.trim().replace(/\/+$/, '')
          : undefined,
      driveFolderName:
        typeof body.driveFolderName === 'string'
          ? body.driveFolderName.trim().slice(0, 80) || 'Wedding POV Film Rolls'
          : undefined,
      driveFolderId:
        typeof body.driveFolderId === 'string' ? body.driveFolderId.trim() : undefined,
      appsScriptUrl:
        typeof body.appsScriptUrl === 'string' ? body.appsScriptUrl.trim() : undefined,
      appsScriptSecret:
        typeof body.appsScriptSecret === 'string' ? body.appsScriptSecret : undefined,
    });

    res.json({
      config: updated,
      drive: getDriveStatusSummary(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to save config' });
  }
});

app.post('/api/admin/drive/sync', requireAdmin, async (_req, res) => {
  try {
    const result = await syncPendingPhotosToDrive();
    res.json({
      ...result,
      drive: getDriveStatusSummary(),
    });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Drive sync failed' });
  }
});

app.get('/api/admin/google/auth-url', requireAdmin, (req, res) => {
  try {
    const redirectUri = `${getRequestBaseUrl(req)}/api/admin/google/callback`;
    const url = getGoogleAuthUrl(redirectUri);
    res.json({ url, redirectUri });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'OAuth not configured' });
  }
});

app.get('/api/admin/google/callback', async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!code) {
    res.status(400).send('Missing Google OAuth authorization code.');
    return;
  }
  try {
    const redirectUri = `${getRequestBaseUrl(req)}/api/admin/google/callback`;
    await exchangeGoogleAuthCode(code, redirectUri);
    res.redirect('/admin?driveConnected=1');
  } catch (err) {
    const msg = encodeURIComponent(err instanceof Error ? err.message : 'OAuth failed');
    res.redirect(`/admin?driveError=${msg}`);
  }
});

app.post('/api/admin/google/disconnect', requireAdmin, async (_req, res) => {
  await store.updateConfig({ googleRefreshToken: '' });
  res.json({ ok: true, drive: getDriveStatusSummary() });
});

app.delete('/api/admin/photos/:photoId', requireAdmin, async (req, res) => {
  const refundShot = req.query.refundShot === 'true';
  const ok = await store.deletePhoto(paramString(req.params.photoId), refundShot);
  if (!ok) {
    res.status(404).json({ error: 'Photo not found' });
    return;
  }
  res.json({ ok: true, stats: store.getStats() });
});

app.post('/api/admin/guests/:guestId/reset', requireAdmin, async (req, res) => {
  const guest = await store.resetGuestRoll(paramString(req.params.guestId));
  if (!guest) {
    res.status(404).json({ error: 'Guest not found' });
    return;
  }
  res.json({ guest, stats: store.getStats() });
});

// Download all photos as a ZIP archive grouped into Guest POV folders + Guestbook.txt
app.get('/api/admin/export/zip', requireAdmin, (_req, res) => {
  const cfg = store.getConfig();
  const guests = store.getAllGuests();
  const photos = store.getAllPhotos();

  const slug = cfg.coupleNames.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'Wedding';
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${slug}-POV-Film-Rolls.zip"`);

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', (err) => {
    console.error('[zip] Archive error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Failed to create ZIP archive' });
    }
  });
  archive.pipe(res);

  const guestMap = new Map(guests.map((g) => [g.guestId, g]));
  for (const photo of photos) {
    const diskPath = path.join(UPLOADS_DIR, photo.relativePath);
    if (!fs.existsSync(diskPath)) continue;
    const guest = guestMap.get(photo.guestId);
    const folder = guest
      ? formatDriveSubfolderName(guest.rollNumber, guest.guestName)
      : `Roll ${String(photo.rollNumber).padStart(2, '0')} - ${photo.guestName}`;
    archive.file(diskPath, { name: `${folder}/${photo.filename}` });
  }

  // Add a Wedding Guestbook summary text file
  const lines = [
    `${cfg.coupleNames} — Wedding POV Film Rolls Guestbook`,
    `Event Date: ${cfg.eventDate}`,
    `Total Photos: ${photos.length} across ${guests.filter((g) => g.shotCount > 0).length} guests`,
    '====================================================================',
    '',
  ];
  for (const g of guests.filter((r) => r.shotCount > 0).sort((a, b) => a.rollNumber - b.rollNumber)) {
    const name = g.guestName || `Guest #${String(g.rollNumber).padStart(2, '0')}`;
    lines.push(`Roll #${String(g.rollNumber).padStart(2, '0')} — ${name} (${g.shotCount}/${g.maxShots} shots)`);
    if (g.guestNote) {
      lines.push(`  Note: "${g.guestNote}"`);
    }
    lines.push('');
  }
  archive.append(lines.join('\n'), { name: 'Wedding-Guestbook.txt' });

  void archive.finalize();
});

// Serve built Vite SPA in production
const distDir = path.resolve(process.cwd(), 'dist');
if (fs.existsSync(distDir)) {
  app.use(express.static(distDir));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    res.sendFile(path.join(distDir, 'index.html'));
  });
}

// Error handler
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[server] Unhandled error:', err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

async function main() {
  await store.init();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`\n  Wedding POV Camera Server listening on http://localhost:${PORT}`);
    console.log(`  Couple Admin PIN: ${ADMIN_PIN}`);
    console.log(`  Drive Mode: ${getActiveDriveMode()}`);
    const lanUrls = getLocalLanUrls();
    if (lanUrls.length > 0) {
      console.log(`  LAN Access: ${lanUrls.join(', ')}`);
    }
    console.log('');
  });
}

void main();
