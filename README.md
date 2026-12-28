# Wedding POV — 10-Shot Disposable Film Camera Web App

A mobile-first wedding web application for **Android and iOS** smartphones. Guests scan a table QR code, launch straight into a 10-shot disposable film camera with no app install or login, and every captured moment automatically uploads to your **Google Drive** (and can be accessed locally on your computer too).

## Highlights

- **Scan QR → Straight to Camera (`/c` & `/`)**:
  - Live in-browser rear/selfie camera viewfinder (`getUserMedia`) with **Kodak 400** warm film, **Ilford B&W**, and **Natural** modes, retro glowing amber date stamp (`'26 12 28`), optical crop zoom, hardware LED torch / selfie screen flash, and synthesized mechanical shutter sound.
  - Automatic native smartphone camera fallback (`<input type="file" accept="image/*" capture="environment">`) for non-HTTPS local Wi-Fi testing or when browser camera permission is blocked.
- **Strict 10-Shot Disposable Roll Limit**:
  - Enforced on both the guest's device (IndexedDB + localStorage) and the backend (`409 Conflict` on shot #11), with an offline-resilient retry queue for spotty venue reception.
- **100% Free Firebase Hosting + Google Drive Serverless Mode (Spark Plan — No Credit Card!)**:
  - Deploy the frontend to **Firebase Hosting** (`https://your-wedding.web.app`) for free with global HTTPS and zero cold-start sleep.
  - Uses `docs/google-apps-script.gs` on your free personal Gmail Google Drive as the serverless backend — saving photos directly into per-guest subfolders (`Wedding POV Film Rolls/Roll 01 - Aunt Maria/POV_01_....jpg`).
  - Access photos **both on Google Drive and Locally** via Google Drive for Desktop, Google Drive's folder Download, or `npm run pull:drive` (mirrors every guest roll + `Wedding-Guestbook.txt` directly into `data/uploads/`).
- **Delayed "Film Reveal" & Wedding POV Gallery (`/gallery`)**:
  - Photos stay private in darkroom mode until the couple unlocks the Reveal from `/admin`.
  - Guests browse **All Moments** or **By Guest POV** (each guest's 10-shot film roll + personal wish).
- **Couple Admin & Printable QR Studio (`/admin`)**:
  - Protected by `ADMIN_PIN` (default `2026`).
  - Print-ready 5×7 Wedding Table Tent Card, client-side QR PNG/SVG downloads, live Film Reveal switch, Couple's Private Archive, and Guestbook / ZIP export.

---

## Deploy 100% Free: Firebase Hosting (Spark Plan) + Google Drive

Zero credit card required, permanent HTTPS URL, zero sleep!

### Step 1 — Deploy the Free Google Drive Backend (~2 mins)
1. Open [script.google.com](https://script.google.com/) and click **New project**.
2. Replace everything in `Code.gs` with the full contents of `docs/google-apps-script.gs`.
3. *(Recommended)* Change `DEFAULT_ADMIN_PIN` (from `'2026'`) and `DEFAULT_COUPLE_NAMES` at the top of `Code.gs`.
4. Click **Deploy → New deployment → Type: Web app**:
   - **Execute as:** `Me`
   - **Who has access:** `Anyone`
5. Authorize Google Drive access when prompted and copy the **Web App URL** (ends with `/exec`).

### Step 2 — Configure `.env.production`
Copy `.env.production.example` to `.env.production` and paste your Web App URL:

```env
VITE_APPS_SCRIPT_URL=https://script.google.com/macros/s/YOUR_DEPLOYMENT_ID/exec
```

### Step 3 — Deploy to Firebase Hosting (Free Spark Plan)
1. Create a free Firebase project at [console.firebase.google.com](https://console.firebase.google.com/) (stay on the **Spark / Free** plan — no billing card needed).
2. Copy `.firebaserc.example` to `.firebaserc` and replace `YOUR_FIREBASE_PROJECT_ID` with your Firebase Project ID.
3. Install Firebase CLI (once) and deploy:

```bash
npm install -g firebase-tools
firebase login
npm run deploy:firebase
```

Your live HTTPS wedding app is now at `https://YOUR_PROJECT_ID.web.app`!
- Open `https://YOUR_PROJECT_ID.web.app/admin` → sign in with your PIN → open **QR Code Card** → print or download your QR code!

---

## Accessing Photos BOTH on Google Drive & Locally

1. **Google Drive (Real Time):** Open the `Wedding POV Film Rolls` folder in your Google Drive (or click **Open Google Drive Folder** in Couple Admin). Every guest gets their own subfolder (`Roll 01 - Aunt Maria/`).
2. **Local Copy via 1 Command (`npm run pull:drive`):**
   Run this anytime during or after the wedding (reads `VITE_APPS_SCRIPT_URL` from `.env.production` and `ADMIN_PIN` from `.env` or defaults to `2026`):
   ```bash
   npm run pull:drive
   ```
   It downloads every new guest photo + `Wedding-Guestbook.txt` directly into `data/uploads/` on your computer (skipping photos already downloaded!).
3. **Automatic Real-Time Local Mirror:** Install **Google Drive for Desktop** on Windows/Mac — your `Wedding POV Film Rolls` folder automatically mirrors onto your local hard drive as guests shoot.

---

## Local Development & Self-Hosted Node Mode

When `VITE_APPS_SCRIPT_URL` is **not** set (i.e. normal local dev or self-hosted Express), the app runs with the built-in Node/Express backend and saves every photo locally in `data/uploads/` (with optional Google Drive sync via Apps Script, OAuth2, or Service Account):

```bash
npm install
npm run dev      # Frontend :5173 + Express API :3001
```

Or production local server:

```bash
npm run build
npm start        # Single server on http://localhost:3001
```

- **Guest Camera:** `http://localhost:3001/c`
- **POV Gallery:** `http://localhost:3001/gallery`
- **Couple Admin:** `http://localhost:3001/admin` (Default PIN: `2026`)
