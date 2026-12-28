# Wedding POV — 10-Shot Disposable Film Camera Web App

A mobile-first wedding web application for **Android and iOS** smartphones. Guests scan a table QR code, launch straight into a 10-shot disposable film camera with no app install or login, and every captured moment automatically uploads to your **Google Drive** (with a local server drive fallback and one-click ZIP export).

## Highlights

- **Scan QR → Straight to Camera (`/c` & `/`)**:
  - Live in-browser rear/selfie camera viewfinder (`getUserMedia`) with Kodak 400 warm film, Ilford B&W, and Natural modes, retro glowing amber date stamp, zoom, hardware torch / selfie screen flash, and tactile shutter click sound.
  - Automatic native smartphone camera fallback (`<input type="file" accept="image/*" capture="environment">`) for iOS/Android devices over non-HTTPS local Wi-Fi or when browser camera permission is declined.
- **Strict 10-Shot Disposable Roll Limit**:
  - Enforced on both the guest's device (IndexedDB + localStorage) and the server (`409 Conflict` on shot #11).
  - Offline-resilient IndexedDB upload queue automatically retries if venue cell signal drops.
- **Google Drive Upload + Local Drive Fallback**:
  - Organizes uploads automatically into per-guest POV subfolders (e.g., `Wedding POV Film Rolls/Roll 01 - Aunt Maria/POV_01_....jpg`).
  - Works immediately with built-in local storage (`data/uploads/`) and supports **3 Google Drive modes**:
    1. **Google Apps Script Bridge (Easiest — works with any free personal Gmail, no GCP required)** using `docs/google-apps-script.gs`.
    2. **Google Drive OAuth2** (one-click "Connect Google Drive" in Couple Admin).
    3. **Google Service Account** (for Google Workspace Shared Drives).
- **Delayed "Film Reveal" & Wedding POV Gallery (`/gallery`)**:
  - Keeps guest photos locked in darkroom mode during the wedding until the couple flips the **Unlock Film Reveal** switch.
  - Browse either **All Moments** or **By Guest POV** (each guest's 10-shot film roll + personal wedding note).
- **Couple Admin & Printable QR Studio (`/admin`)**:
  - Protected by `ADMIN_PIN` (default `2026`).
  - Includes a print-ready 5×7 Wedding Table Tent Card, downloadable QR PNG/SVG, live Reveal toggle, Drive Sync button, Couple's Private Archive, and streaming `.ZIP` export with `Wedding-Guestbook.txt`.

## Quick Start

```bash
npm install
npm run dev
```

- Frontend (Vite): `http://localhost:5173`
- Backend API: `http://localhost:3001`
- Couple Admin: `http://localhost:5173/admin` (Default PIN: `2026`)

### Production Build & Run

```bash
npm run build
npm start
```

Everything is served from a single Express server on `http://localhost:3001` (or `$PORT`).

## Connecting Google Drive

Copy `.env.example` to `.env` and configure any ONE option:

### Option A — Google Apps Script Bridge (Recommended for Personal Gmail, ~2 mins)
1. Open [script.google.com](https://script.google.com/) and create a new project.
2. Copy the code from `docs/google-apps-script.gs` into `Code.gs`.
3. Click **Deploy → New deployment → Web app** (`Execute as: Me`, `Who has access: Anyone`).
4. Copy the Web App URL (ending in `/exec`) and paste it into **Couple Admin → Google Drive** (or `GOOGLE_APPS_SCRIPT_URL` in `.env`).
5. Click **Sync Pending to Google Drive** to push any photos already taken!

### Option B — Direct Google Drive OAuth2
1. Create an OAuth 2.0 Web Client in Google Cloud Console with the Google Drive API enabled.
2. Add `<YOUR_APP_URL>/api/admin/google/callback` as an Authorized Redirect URI.
3. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env`.
4. Open **Couple Admin → Google Drive** and click **Connect Google Drive (OAuth2)**.

### Option C — Google Workspace Shared Drive (Service Account)
Set `GOOGLE_SERVICE_ACCOUNT_PATH` (or `GOOGLE_SERVICE_ACCOUNT_JSON`) and `GOOGLE_DRIVE_FOLDER_ID` (the Shared Drive folder shared with the service account email) in `.env`.

## Smartphone HTTPS Note (Android & iOS)

iOS Safari and Android Chrome require **HTTPS** for the in-browser live camera viewfinder (`getUserMedia`).
- When deployed to any HTTPS host (Render, Railway, Fly.io, Vercel/VPS behind Nginx, or Cloudflare Tunnel / `ngrok http 3001`), scanning the QR code launches the live viewfinder immediately.
- If testing over plain HTTP on local Wi-Fi, the app automatically switches to the native smartphone camera trigger (`capture="environment"`) so you can still take and upload all 10 shots from iPhone and Android!
