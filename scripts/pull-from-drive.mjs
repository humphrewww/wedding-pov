/**
 * Pulls all Wedding POV photos & Guestbook from your live Google Apps Script / Google Drive
 * wedding deployment into your local folder: `data/uploads/<Roll Folder>/<Filename>.jpg`
 *
 * Usage:
 *   npm run pull:drive
 *
 * Reads `VITE_APPS_SCRIPT_URL` (or `GOOGLE_APPS_SCRIPT_URL`), optional `VITE_APPS_SCRIPT_SECRET`
 * (or `GOOGLE_APPS_SCRIPT_SECRET`), and `ADMIN_PIN` (default `2026`) from `.env.production` / `.env`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';

// Load `.env` and `.env.production` (if present)
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(process.cwd(), '.env.production'), override: false });

const SCRIPT_URL = (
  process.env.VITE_APPS_SCRIPT_URL ||
  process.env.GOOGLE_APPS_SCRIPT_URL ||
  ''
).trim();
const SHARED_SECRET = (
  process.env.VITE_APPS_SCRIPT_SECRET ||
  process.env.GOOGLE_APPS_SCRIPT_SECRET ||
  ''
).trim();
const ADMIN_PIN = (process.env.ADMIN_PIN || '2026').trim();
const OUT_DIR = path.resolve(process.cwd(), 'data', 'uploads');

if (!SCRIPT_URL) {
  console.error(
    'Missing VITE_APPS_SCRIPT_URL (or GOOGLE_APPS_SCRIPT_URL) in .env.production or .env.'
  );
  process.exit(1);
}

async function callScript(action, payload = {}) {
  const res = await fetch(SCRIPT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    redirect: 'follow',
    body: JSON.stringify({
      action,
      secret: SHARED_SECRET || undefined,
      ...payload,
    }),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`Apps Script returned non-JSON (HTTP ${res.status}): ${text.slice(0, 180)}`);
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `Apps Script error (${res.status})`);
  }
  return json;
}

function sanitizeSegment(name, fallback = 'Guest') {
  const cleaned = String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .slice(0, 64);
  return cleaned || fallback;
}

async function fileExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  console.log('Connecting to Google Drive Wedding POV backend…');
  const login = await callScript('adminLogin', { pin: ADMIN_PIN });
  const overview = await callScript('adminOverview', { token: login.token });

  await fs.mkdir(OUT_DIR, { recursive: true });

  const guestMap = new Map(overview.guests.map((g) => [g.guestId, g]));
  let downloaded = 0;
  let skipped = 0;

  console.log(
    `Found ${overview.photos.length} photos across ${overview.guests.filter((g) => g.shotCount > 0).length} guest rolls.`
  );

  for (const photo of overview.photos) {
    const guest = guestMap.get(photo.guestId);
    const padRoll = String(photo.rollNumber).padStart(2, '0');
    const folderName = sanitizeSegment(
      `Roll ${padRoll} - ${guest?.guestName || photo.guestName || `Guest ${padRoll}`}`,
      `Roll ${padRoll}`
    );
    const folderPath = path.join(OUT_DIR, folderName);
    await fs.mkdir(folderPath, { recursive: true });

    const destPath = path.join(folderPath, sanitizeSegment(photo.filename, `${photo.id}.jpg`));
    if (await fileExists(destPath)) {
      skipped++;
      continue;
    }

    process.stdout.write(`  Downloading ${folderName}/${photo.filename}… `);
    const imgRes = await callScript('photoData', {
      token: login.token,
      photoId: photo.id,
    });
    const buf = Buffer.from(imgRes.base64Data, 'base64');
    await fs.writeFile(destPath, buf);
    downloaded++;
    console.log(`saved (${Math.round(buf.byteLength / 1024)} KB)`);
  }

  // Write Wedding-Guestbook.txt locally too
  const lines = [
    `${overview.config.coupleNames} — Wedding POV Film Rolls Guestbook`,
    `Event Date: ${overview.config.eventDate}`,
    `Total Photos: ${overview.photos.length}`,
    '====================================================================',
    '',
  ];
  for (const g of overview.guests
    .filter((r) => r.shotCount > 0)
    .sort((a, b) => a.rollNumber - b.rollNumber)) {
    const label = g.guestName || `Guest #${String(g.rollNumber).padStart(2, '0')}`;
    lines.push(`Roll #${String(g.rollNumber).padStart(2, '0')} — ${label} (${g.shotCount}/${g.maxShots} shots)`);
    if (g.guestNote) lines.push(`  Note: "${g.guestNote}"`);
    lines.push('');
  }
  await fs.writeFile(path.join(OUT_DIR, 'Wedding-Guestbook.txt'), lines.join('\n'), 'utf8');

  console.log(`\nDone! Downloaded: ${downloaded}, Already local: ${skipped}`);
  console.log(`Local folder: ${OUT_DIR}`);
}

main().catch((err) => {
  console.error('Pull failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
