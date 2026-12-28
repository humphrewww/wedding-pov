import React, { useCallback, useEffect, useState } from 'react';
import QRCode from 'qrcode';
import {
  Camera,
  Check,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Film,
  FolderArchive,
  Images,
  Link2,
  Lock,
  LogOut,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Save,
  Sliders,
  Trash2,
  Unlock,
  UploadCloud,
} from 'lucide-react';
import type { EventConfig, FilmStyle } from '../../shared/types';
import {
  adminLogin,
  deleteAdminPhoto,
  disconnectGoogleDrive,
  getAdminOverview,
  getExportZipUrl,
  getGoogleOAuthUrl,
  isServerlessMode,
  resetGuestRollAdmin,
  triggerDriveSync,
  updateAdminConfig,
  type AdminOverviewResponse,
} from '../lib/api';
import { PhotoImg } from '../components/PhotoImg';
import {
  clearStoredAdminToken,
  getStoredAdminToken,
  saveStoredAdminToken,
} from '../lib/offlineQueue';

interface AdminViewProps {
  onNavigate: (path: string) => void;
}

type AdminTab = 'reveal' | 'qr' | 'drive' | 'photos';

export const AdminView: React.FC<AdminViewProps> = ({ onNavigate }) => {
  const [token, setToken] = useState<string | undefined>(() => getStoredAdminToken());
  const [pinInput, setPinInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [loggingIn, setLoggingIn] = useState(false);

  const [overview, setOverview] = useState<AdminOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<AdminTab>('reveal');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  // Editable Event Config form
  const [form, setForm] = useState<Partial<EventConfig>>({});
  const [appsScriptSecretInput, setAppsScriptSecretInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [syncingDrive, setSyncingDrive] = useState(false);

  // QR Studio Base URL + Client-Side QR Data (works identically on Firebase Hosting & Local Server!)
  const [qrBaseUrl, setQrBaseUrl] = useState('');
  const [qrSvgDataUrl, setQrSvgDataUrl] = useState('');
  const [qrPngDataUrl, setQrPngDataUrl] = useState('');
  const [copiedLink, setCopiedLink] = useState(false);

  const serverless = isServerlessMode();

  // Couple Gallery Filter
  const [selectedGuestFilter, setSelectedGuestFilter] = useState<string>('all');

  const notify = useCallback((msg: string) => {
    setStatusMsg(msg);
    window.setTimeout(() => {
      setStatusMsg((curr) => (curr === msg ? null : curr));
    }, 3600);
  }, []);

  const loadOverview = useCallback(
    async (activeToken: string) => {
      setLoading(true);
      try {
        const res = await getAdminOverview(activeToken);
        setOverview(res);
        setForm(res.config);
        setQrBaseUrl(
          res.config.publicBaseUrl ||
            (typeof window !== 'undefined' ? window.location.origin : res.suggestedBaseUrl)
        );
      } catch (err) {
        const status = (err as Error & { status?: number }).status;
        if (status === 401) {
          clearStoredAdminToken();
          setToken(undefined);
          setOverview(null);
        } else {
          notify(err instanceof Error ? err.message : 'Failed to load admin overview');
        }
      } finally {
        setLoading(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    if (!token) return;
    void loadOverview(token);
  }, [token, loadOverview]);

  // Show OAuth callback status if redirected from Google
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('driveConnected') === '1') {
      notify('Google Drive connected! Your Wedding POV folder is ready.');
      setActiveTab('drive');
      window.history.replaceState({}, '', '/admin');
    } else if (params.get('driveError')) {
      notify(`Google Drive connection error: ${params.get('driveError')}`);
      setActiveTab('drive');
      window.history.replaceState({}, '', '/admin');
    }
  }, [notify]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoggingIn(true);
    setAuthError(null);
    try {
      const res = await adminLogin(pinInput);
      saveStoredAdminToken(res.token);
      setToken(res.token);
      setPinInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Invalid PIN');
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = () => {
    clearStoredAdminToken();
    setToken(undefined);
    setOverview(null);
  };

  const handleToggleReveal = async () => {
    if (!token || !overview) return;
    setSaving(true);
    try {
      const next = !overview.config.revealUnlocked;
      const res = await updateAdminConfig(token, { revealUnlocked: next });
      setOverview((prev) =>
        prev ? { ...prev, config: res.config, drive: res.drive } : prev
      );
      setForm(res.config);
      notify(
        next
          ? 'Film Reveal UNLOCKED — guests can now view the Wedding POV Gallery!'
          : 'Film Reveal LOCKED — gallery returned to Darkroom Mode.'
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Could not update reveal state');
    } finally {
      setSaving(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSaving(true);
    try {
      const patch: Partial<EventConfig> & { appsScriptSecret?: string } = {
        coupleNames: form.coupleNames,
        eventDate: form.eventDate,
        eventSubtitle: form.eventSubtitle,
        maxShotsPerGuest: Number(form.maxShotsPerGuest || 10),
        revealMessage: form.revealMessage,
        allowGuestPreviewBeforeReveal: Boolean(form.allowGuestPreviewBeforeReveal),
        defaultFilmStyle: form.defaultFilmStyle as FilmStyle,
        dateStampEnabled: Boolean(form.dateStampEnabled),
        publicBaseUrl: form.publicBaseUrl,
        driveFolderName: form.driveFolderName,
        driveFolderId: form.driveFolderId,
        appsScriptUrl: form.appsScriptUrl,
      };
      if (appsScriptSecretInput.trim()) {
        patch.appsScriptSecret = appsScriptSecretInput.trim();
      }

      const res = await updateAdminConfig(token, patch);
      setOverview((prev) =>
        prev ? { ...prev, config: res.config, drive: res.drive } : prev
      );
      setForm(res.config);
      setAppsScriptSecretInput('');
      if (res.config.publicBaseUrl) {
        setQrBaseUrl(res.config.publicBaseUrl);
      }
      notify('Settings saved!');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to save settings');
    } finally {
      setSaving(false);
    }
  };

  const handleDriveSync = async () => {
    if (!token) return;
    setSyncingDrive(true);
    try {
      const res = await triggerDriveSync(token);
      notify(
        res.attempted === 0
          ? 'All photos are already synced (or Google Drive is not configured yet).'
          : `Synced ${res.synced}/${res.attempted} photos to Google Drive${res.failed ? ` (${res.failed} failed)` : ''}.`
      );
      await loadOverview(token);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Drive sync failed');
    } finally {
      setSyncingDrive(false);
    }
  };

  const handleConnectGoogleOAuth = async () => {
    if (!token) return;
    try {
      const { url } = await getGoogleOAuthUrl(token);
      window.location.href = url;
    } catch (err) {
      notify(err instanceof Error ? err.message : 'OAuth is not configured in .env');
    }
  };

  const handleDisconnectGoogle = async () => {
    if (!token) return;
    try {
      await disconnectGoogleDrive(token);
      notify('Google Drive OAuth disconnected.');
      await loadOverview(token);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Disconnect failed');
    }
  };

  const handleDeletePhoto = async (photoId: string, refundShot: boolean) => {
    if (!token) return;
    try {
      await deleteAdminPhoto(token, photoId, refundShot);
      notify(refundShot ? 'Photo deleted & 1 shot refunded to guest.' : 'Photo deleted.');
      await loadOverview(token);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const handleResetGuest = async (guestId: string, label: string) => {
    if (!token) return;
    if (!window.confirm(`Reset all photos and give ${label} a fresh 10-shot roll?`)) return;
    try {
      await resetGuestRollAdmin(token, guestId);
      notify(`Reset film roll for ${label}.`);
      await loadOverview(token);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Reset failed');
    }
  };

  const cleanQrBase = qrBaseUrl.trim().replace(/\/+$/, '');
  const cameraScanUrl = `${cleanQrBase || window.location.origin}/c?src=qr`;

  // Generate crisp SVG + 1024px PNG QR codes client-side (zero server dependency!)
  useEffect(() => {
    let active = true;
    async function renderQr() {
      try {
        const [svg, png] = await Promise.all([
          QRCode.toString(cameraScanUrl, {
            type: 'svg',
            margin: 2,
            errorCorrectionLevel: 'M',
            color: { dark: '#1F1B18', light: '#FAF6F0' },
          }),
          QRCode.toDataURL(cameraScanUrl, {
            width: 1024,
            margin: 2,
            errorCorrectionLevel: 'M',
            color: { dark: '#1F1B18', light: '#FAF6F0' },
          }),
        ]);
        if (!active) return;
        setQrSvgDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
        setQrPngDataUrl(png);
      } catch {
        // ignore invalid transient URL
      }
    }
    void renderQr();
    return () => {
      active = false;
    };
  }, [cameraScanUrl]);

  const downloadGuestbookTxt = () => {
    if (!overview) return;
    const lines = [
      `${overview.config.coupleNames} — Wedding POV Guestbook`,
      `Event Date: ${overview.config.eventDate}`,
      `Total Photos: ${overview.photos.length} across ${overview.guests.filter((g) => g.shotCount > 0).length} guests`,
      '====================================================================',
      '',
    ];
    for (const g of overview.guests
      .filter((r) => r.shotCount > 0)
      .sort((a, b) => a.rollNumber - b.rollNumber)) {
      const name = g.guestName || `Guest #${String(g.rollNumber).padStart(2, '0')}`;
      lines.push(
        `Roll #${String(g.rollNumber).padStart(2, '0')} — ${name} (${g.shotCount}/${g.maxShots} shots)`
      );
      if (g.guestNote) lines.push(`  Note: "${g.guestNote}"`);
      lines.push('');
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'Wedding-Guestbook.txt';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const copyScanUrl = async () => {
    try {
      await navigator.clipboard.writeText(cameraScanUrl);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      notify('Copy failed — select URL manually');
    }
  };

  // PIN Login Gate
  if (!token) {
    return (
      <div className="editorial-page">
        <nav className="editorial-nav">
          <div className="editorial-nav-inner">
            <a
              href="/c"
              className="brand-mark"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('/c');
              }}
            >
              <div>
                <div className="brand-mark-title">Wedding POV</div>
                <div className="brand-mark-sub">Couple Admin &amp; QR Studio</div>
              </div>
            </a>
            <div className="nav-pills">
              <button type="button" className="nav-pill" onClick={() => onNavigate('/c')}>
                <Camera size={14} />
                Camera
              </button>
              <button type="button" className="nav-pill" onClick={() => onNavigate('/gallery')}>
                <Images size={14} />
                POV Gallery
              </button>
            </div>
          </div>
        </nav>

        <main className="editorial-container" style={{ maxWidth: 440, paddingTop: 54 }}>
          <form className="admin-card" onSubmit={handleLogin}>
            <div style={{ textAlign: 'center', marginBottom: 18 }}>
              <div
                style={{
                  width: 54,
                  height: 54,
                  borderRadius: '50%',
                  background: 'var(--paper-soft)',
                  border: '1px solid var(--paper-border)',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: 'var(--accent)',
                  marginBottom: 12,
                }}
              >
                <Lock size={22} />
              </div>
              <h2 style={{ justifyContent: 'center' }}>Couple Admin Sign In</h2>
              <p className="admin-card-sub" style={{ marginBottom: 0 }}>
                Unlock the Film Reveal toggle, printable QR wedding table card, Google Drive sync,
                and private photo archive.
              </p>
            </div>

            <div className="field" style={{ marginBottom: 14 }}>
              <label htmlFor="admin-pin">Couple PIN</label>
              <input
                id="admin-pin"
                type="password"
                inputMode="numeric"
                placeholder="Enter PIN (default: 2026)"
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                autoFocus
                required
              />
            </div>

            {authError && (
              <div
                style={{
                  background: '#fdeceb',
                  color: '#b3382a',
                  padding: '9px 12px',
                  borderRadius: 10,
                  fontSize: 13,
                  marginBottom: 12,
                }}
              >
                {authError}
              </div>
            )}

            <button
              type="submit"
              className="btn-primary"
              style={{ width: '100%' }}
              disabled={loggingIn}
            >
              {loggingIn ? 'Unlocking…' : 'Open Couple Dashboard'}
            </button>

            <p
              style={{
                fontSize: 12,
                color: 'var(--ink-muted)',
                textAlign: 'center',
                marginTop: 14,
                marginBottom: 0,
              }}
            >
              Default PIN is <code>2026</code> (change via <code>ADMIN_PIN</code> in <code>.env</code>).
            </p>
          </form>
        </main>
      </div>
    );
  }

  const filteredPhotos =
    overview?.photos.filter((p) =>
      selectedGuestFilter === 'all' ? true : p.guestId === selectedGuestFilter
    ) || [];

  return (
    <div className="editorial-page">
      <nav className="editorial-nav no-print">
        <div className="editorial-nav-inner">
          <a
            href="/c"
            className="brand-mark"
            onClick={(e) => {
              e.preventDefault();
              onNavigate('/c');
            }}
          >
            <div>
              <div className="brand-mark-title">
                {overview?.config.coupleNames || 'Wedding POV'}
              </div>
              <div className="brand-mark-sub">Couple Admin &amp; QR Studio</div>
            </div>
          </a>

          <div className="nav-pills">
            <button type="button" className="nav-pill" onClick={() => onNavigate('/c')}>
              <Camera size={14} />
              <span>Test Camera</span>
            </button>
            <button type="button" className="nav-pill" onClick={() => onNavigate('/gallery')}>
              <Images size={14} />
              <span>POV Gallery</span>
            </button>
            <button type="button" className="nav-pill" onClick={handleLogout} title="Sign out">
              <LogOut size={14} />
            </button>
          </div>
        </div>
      </nav>

      <main className="editorial-container">
        {statusMsg && (
          <div
            className="no-print"
            style={{
              background: '#1f1b18',
              color: '#faf6f0',
              padding: '12px 16px',
              borderRadius: 14,
              marginBottom: 16,
              fontSize: 13.5,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 10,
            }}
          >
            <span>{statusMsg}</span>
            <button
              type="button"
              onClick={() => setStatusMsg(null)}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#eccb8a',
                fontWeight: 600,
              }}
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Admin Navigation Tabs */}
        <div
          className="no-print"
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            marginBottom: 18,
          }}
        >
          <div className="tabs-bar" style={{ marginBottom: 0 }}>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'reveal' ? 'active' : ''}`}
              onClick={() => setActiveTab('reveal')}
            >
              <Sliders size={14} />
              Reveal &amp; Event
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'qr' ? 'active' : ''}`}
              onClick={() => setActiveTab('qr')}
            >
              <QrCode size={14} />
              QR Code Card
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'drive' ? 'active' : ''}`}
              onClick={() => setActiveTab('drive')}
            >
              <Cloud size={14} />
              Google Drive
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === 'photos' ? 'active' : ''}`}
              onClick={() => setActiveTab('photos')}
            >
              <Film size={14} />
              Private Archive ({overview?.photos.length ?? 0})
            </button>
          </div>

          <button
            type="button"
            className="btn-secondary"
            onClick={() => void loadOverview(token)}
            disabled={loading}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>

        {!overview ? (
          <div className="admin-card">Loading couple dashboard…</div>
        ) : (
          <>
            {/* =====================================================
                TAB 1: DELAYED FILM REVEAL & EVENT SETTINGS
               ===================================================== */}
            {activeTab === 'reveal' && (
              <>
                <div
                  className={`reveal-banner ${
                    overview.config.revealUnlocked ? 'unlocked' : 'locked'
                  }`}
                >
                  <div style={{ maxWidth: 620 }}>
                    <div
                      style={{
                        fontFamily: 'var(--font-mono)',
                        fontSize: 11,
                        letterSpacing: '0.14em',
                        textTransform: 'uppercase',
                        color: overview.config.revealUnlocked ? '#1f7a44' : '#f29f58',
                        marginBottom: 6,
                      }}
                    >
                      {overview.config.revealUnlocked
                        ? 'Gallery Live · Film Reveal Unlocked'
                        : 'Darkroom Mode · Film Reveal Locked'}
                    </div>
                    <h2 style={{ fontFamily: 'var(--font-serif)', fontSize: 30, margin: '0 0 6px' }}>
                      {overview.config.revealUnlocked
                        ? 'Guests Can Browse Everyone’s Wedding POVs'
                        : 'Guest Photos Are Safely Hidden Until You Reveal'}
                    </h2>
                    <p
                      style={{
                        margin: 0,
                        fontSize: 13.5,
                        lineHeight: 1.5,
                        opacity: 0.85,
                      }}
                    >
                      {overview.config.revealUnlocked
                        ? 'Everyone with the link can now see the developed Wedding POV Gallery and browse each guest’s 10-shot roll.'
                        : 'Just like real disposable cameras, guests can shoot and upload their 10 frames during the wedding without spoiling the gallery. You can always preview photos in the Private Archive tab.'}
                    </p>
                  </div>

                  <button
                    type="button"
                    className={overview.config.revealUnlocked ? 'btn-secondary' : 'gold-btn'}
                    onClick={() => void handleToggleReveal()}
                    disabled={saving}
                  >
                    {overview.config.revealUnlocked ? (
                      <>
                        <Lock size={16} />
                        Lock Back Into Darkroom
                      </>
                    ) : (
                      <>
                        <Unlock size={16} />
                        Unlock Film Reveal Now
                      </>
                    )}
                  </button>
                </div>

                <div className="stats-row">
                  <div className="stat-card">
                    <div className="stat-value">{overview.stats.totalPhotos}</div>
                    <div className="stat-label">Total POV Shots</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-value">{overview.stats.totalGuests}</div>
                    <div className="stat-label">Active Guest Rolls</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-value">{overview.stats.completedRolls}</div>
                    <div className="stat-label">Completed Rolls</div>
                  </div>
                  <div className="stat-card">
                    <div className="stat-value">
                      {overview.drive.syncedCount}/{overview.drive.totalPhotos}
                    </div>
                    <div className="stat-label">Google Drive Synced</div>
                  </div>
                </div>

                <form className="admin-card" onSubmit={handleSaveConfig}>
                  <h2>Wedding &amp; Disposable Camera Settings</h2>
                  <p className="admin-card-sub">
                    Customize the wedding names shown on the camera viewfinder, the shot limit per
                    guest, and the darkroom waiting message.
                  </p>

                  <div className="form-grid">
                    <div className="field">
                      <label htmlFor="couple-names">Couple Names</label>
                      <input
                        id="couple-names"
                        type="text"
                        value={form.coupleNames || ''}
                        onChange={(e) => setForm({ ...form, coupleNames: e.target.value })}
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="event-date">Wedding Date</label>
                      <input
                        id="event-date"
                        type="date"
                        value={form.eventDate || ''}
                        onChange={(e) => setForm({ ...form, eventDate: e.target.value })}
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="max-shots">Shots Per Guest Roll</label>
                      <input
                        id="max-shots"
                        type="number"
                        min={1}
                        max={50}
                        value={form.maxShotsPerGuest ?? 10}
                        onChange={(e) =>
                          setForm({ ...form, maxShotsPerGuest: Number(e.target.value) })
                        }
                      />
                    </div>

                    <div className="field">
                      <label htmlFor="default-stock">Default Film Stock</label>
                      <select
                        id="default-stock"
                        value={form.defaultFilmStyle || 'kodak'}
                        onChange={(e) =>
                          setForm({ ...form, defaultFilmStyle: e.target.value as FilmStyle })
                        }
                      >
                        <option value="kodak">Kodak 400 (Warm Disposable Film)</option>
                        <option value="bw">Ilford HP5 (Classic B&amp;W)</option>
                        <option value="natural">Natural (No Filter)</option>
                      </select>
                    </div>
                  </div>

                  <div className="field" style={{ marginTop: 14 }}>
                    <label htmlFor="event-subtitle">Table Card Subtitle</label>
                    <input
                      id="event-subtitle"
                      type="text"
                      value={form.eventSubtitle || ''}
                      onChange={(e) => setForm({ ...form, eventSubtitle: e.target.value })}
                    />
                  </div>

                  <div className="field" style={{ marginTop: 14 }}>
                    <label htmlFor="reveal-msg">Darkroom Waiting Message (While Locked)</label>
                    <textarea
                      id="reveal-msg"
                      rows={2}
                      value={form.revealMessage || ''}
                      onChange={(e) => setForm({ ...form, revealMessage: e.target.value })}
                    />
                  </div>

                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 10,
                      marginTop: 16,
                      padding: '14px 16px',
                      borderRadius: 14,
                      background: 'var(--paper-bg)',
                      border: '1px solid var(--paper-border)',
                    }}
                  >
                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        fontSize: 13.5,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(form.dateStampEnabled)}
                        onChange={(e) => setForm({ ...form, dateStampEnabled: e.target.checked })}
                      />
                      <span>
                        Enable retro orange quartz date stamp (<code>&apos;26 12 28</code>) by
                        default
                      </span>
                    </label>

                    <label
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        fontSize: 13.5,
                        cursor: 'pointer',
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(form.allowGuestPreviewBeforeReveal)}
                        onChange={(e) =>
                          setForm({ ...form, allowGuestPreviewBeforeReveal: e.target.checked })
                        }
                      />
                      <span>
                        Allow each guest to peek at their own 10 shots before the full Reveal
                        (leave unchecked for true disposable-camera mystery!)
                      </span>
                    </label>
                  </div>

                  <div style={{ marginTop: 18 }}>
                    <button type="submit" className="btn-primary" disabled={saving}>
                      <Save size={15} />
                      {saving ? 'Saving…' : 'Save Wedding Settings'}
                    </button>
                  </div>
                </form>
              </>
            )}

            {/* =====================================================
                TAB 2: QR CODE STUDIO & PRINTABLE TABLE CARD
               ===================================================== */}
            {activeTab === 'qr' && (
              <div className="admin-card">
                <div className="no-print">
                  <h2>
                    <QrCode size={22} color="#b2833d" />
                    QR Code Studio &amp; Printable Table Card
                  </h2>
                  <p className="admin-card-sub">
                    Guests scan this QR code with their iPhone or Android camera — it opens directly
                    into their 10-shot wedding camera with zero app install or sign-in.
                  </p>
                </div>

                <div className="qr-studio-grid">
                  {/* Left Controls (hidden on print) */}
                  <div className="no-print" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div className="field">
                      <label htmlFor="qr-base-url">Public Wedding App URL</label>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <input
                          id="qr-base-url"
                          type="url"
                          style={{ flex: 1 }}
                          value={qrBaseUrl}
                          onChange={(e) => {
                            setQrBaseUrl(e.target.value);
                            setForm((prev) => ({ ...prev, publicBaseUrl: e.target.value }));
                          }}
                          placeholder="https://your-wedding-app.com"
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          disabled={saving}
                          onClick={async () => {
                            if (!token) return;
                            setSaving(true);
                            try {
                              const res = await updateAdminConfig(token, {
                                publicBaseUrl: cleanQrBase,
                              });
                              setOverview((prev) =>
                                prev ? { ...prev, config: res.config } : prev
                              );
                              setForm(res.config);
                              notify('Public QR URL saved!');
                            } catch (err) {
                              notify(err instanceof Error ? err.message : 'Save failed');
                            } finally {
                              setSaving(false);
                            }
                          }}
                        >
                          <Save size={14} />
                          Save
                        </button>
                      </div>
                      <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                        QR destination: <code>{cameraScanUrl}</code>
                      </span>
                    </div>

                    {overview.lanUrls.length > 0 && (
                      <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                        <div style={{ fontWeight: 700, marginBottom: 6 }}>
                          Detected Local Wi-Fi URLs (for testing on your phone):
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          {overview.lanUrls.map((u) => (
                            <button
                              key={u}
                              type="button"
                              className="btn-secondary"
                              style={{ padding: '5px 10px', fontSize: 12 }}
                              onClick={() => setQrBaseUrl(u)}
                            >
                              {u}
                            </button>
                          ))}
                        </div>
                        <p style={{ marginTop: 8, lineHeight: 1.45 }}>
                          <strong>Tip for iOS &amp; Android live viewfinder:</strong> Mobile
                          browsers require <strong>HTTPS</strong> for the in-browser viewfinder.
                          When deployed (Render/Railway/Cloudflare Tunnel/ngrok), HTTPS is automatic.
                          Over local Wi-Fi HTTP, the app seamlessly uses your phone&apos;s native
                          camera trigger!
                        </p>
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => window.print()}
                      >
                        <Printer size={15} />
                        Print Wedding Table Card
                      </button>

                      <a
                        href={qrPngDataUrl || '#'}
                        download="wedding-pov-camera-qr.png"
                        className="btn-secondary"
                      >
                        <Download size={15} />
                        Download QR PNG
                      </a>

                      <a
                        href={qrSvgDataUrl || '#'}
                        download="wedding-pov-camera-qr.svg"
                        className="btn-secondary"
                      >
                        <Download size={15} />
                        Download QR SVG
                      </a>

                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => void copyScanUrl()}
                      >
                        {copiedLink ? <Check size={15} /> : <Copy size={15} />}
                        {copiedLink ? 'Copied!' : 'Copy Camera URL'}
                      </button>
                    </div>
                  </div>

                  {/* Right: Printable 5x7 Table Tent Card */}
                  <div className="table-card-preview">
                    <div className="table-card-inner">
                      <div className="table-card-kicker">Disposable Wedding Camera</div>
                      <h3 className="table-card-couple">{overview.config.coupleNames}</h3>
                      <p className="table-card-sub">
                        {overview.config.eventSubtitle || 'Capture our wedding through your eyes'}
                      </p>

                      <div className="table-card-qr">
                        {qrSvgDataUrl && (
                          <img
                            src={qrSvgDataUrl}
                            alt="Scan to open 10-shot wedding camera"
                          />
                        )}
                      </div>

                      <div
                        style={{
                          fontFamily: 'var(--font-mono)',
                          fontSize: 11,
                          fontWeight: 700,
                          letterSpacing: '0.1em',
                          color: 'var(--accent-dark)',
                          textTransform: 'uppercase',
                        }}
                      >
                        Scan With Phone Camera · No App Needed
                      </div>

                      <div className="table-card-steps">
                        <div>
                          <strong>01 · SCAN</strong>
                          Point iPhone or Android camera
                        </div>
                        <div>
                          <strong>02 · SNAP {overview.config.maxShotsPerGuest}</strong>
                          Only {overview.config.maxShotsPerGuest} film frames per guest
                        </div>
                        <div>
                          <strong>03 · AUTO-DRIVE</strong>
                          Uploads straight to our POV album
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* =====================================================
                TAB 3: GOOGLE DRIVE UPLOAD & SYNC
               ===================================================== */}
            {activeTab === 'drive' && (
              <>
                <div className="admin-card">
                  <h2>
                    <Cloud size={22} color="#b2833d" />
                    Google Drive Connection &amp; Sync
                  </h2>
                  <p className="admin-card-sub">
                    Every photo is saved locally on the server first (zero data loss!), then
                    automatically uploaded to your Google Drive organized into per-guest POV folders
                    (e.g., <code>Roll 01 - Aunt Maria/POV_01.jpg</code>).
                  </p>

                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 14,
                      flexWrap: 'wrap',
                      padding: 16,
                      borderRadius: 14,
                      background: 'var(--paper-bg)',
                      border: '1px solid var(--paper-border)',
                      marginBottom: 18,
                    }}
                  >
                    <div>
                      <span
                        className={`status-pill ${
                          overview.drive.configured ? 'synced' : 'local'
                        }`}
                      >
                        {overview.drive.label}
                      </span>
                      <div style={{ fontSize: 13, color: 'var(--ink-muted)', marginTop: 8 }}>
                        Synced: <strong>{overview.drive.syncedCount}</strong> · Pending/Local:{' '}
                        <strong>{overview.drive.pendingCount}</strong> · Errors:{' '}
                        <strong>{overview.drive.errorCount}</strong>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {overview.drive.folderUrl && (
                        <a
                          href={overview.drive.folderUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn-secondary"
                        >
                          <ExternalLink size={14} />
                          Open Google Drive Folder
                        </a>
                      )}
                      {!serverless && (
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => void handleDriveSync()}
                          disabled={syncingDrive || !overview.drive.configured}
                        >
                          <UploadCloud size={15} />
                          {syncingDrive ? 'Syncing…' : 'Sync Pending to Google Drive'}
                        </button>
                      )}
                      {serverless ? (
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={downloadGuestbookTxt}
                        >
                          <Download size={15} />
                          Download Guestbook (.TXT)
                        </button>
                      ) : (
                        <a href={getExportZipUrl(token)} className="btn-secondary">
                          <FolderArchive size={15} />
                          Download All (.ZIP)
                        </a>
                      )}
                    </div>
                  </div>

                  {serverless ? (
                    <div
                      style={{
                        padding: 16,
                        borderRadius: 14,
                        background: '#edf7f1',
                        border: '1px solid #b7dfc6',
                        fontSize: 13.5,
                        lineHeight: 1.55,
                        color: '#1b4d32',
                      }}
                    >
                      <strong>Firebase Hosting + Google Drive Serverless Mode Active!</strong>
                      <br />
                      Every guest shot uploads directly into your Google Drive folder (organized by
                      guest roll). To also access all photos <strong>locally on your computer</strong>
                      :
                      <ul style={{ margin: '8px 0 0', paddingLeft: 20 }}>
                        <li>
                          Install <strong>Google Drive for Desktop</strong> so the folder syncs
                          automatically to your PC, OR
                        </li>
                        <li>
                          Right-click the folder in Google Drive → <strong>Download</strong> (ZIP),
                          OR
                        </li>
                        <li>
                          Run <code>npm run pull:drive</code> in your project folder to pull every
                          guest roll &amp; <code>Wedding-Guestbook.txt</code> directly into{' '}
                          <code>data/uploads/</code>.
                        </li>
                      </ul>
                    </div>
                  ) : (
                    <>

                  {/* Option 1: Zero-GCP Google Apps Script Bridge */}
                  <form onSubmit={handleSaveConfig} style={{ marginBottom: 22 }}>
                    <h3 style={{ margin: '0 0 6px', fontSize: 16 }}>
                      Option A (Fastest · Free Personal Gmail): Google Apps Script Bridge
                    </h3>
                    <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                      No Google Cloud Console required! Paste the script from{' '}
                      <code>docs/google-apps-script.gs</code> into{' '}
                      <a href="https://script.google.com" target="_blank" rel="noreferrer">
                        script.google.com
                      </a>
                      , deploy as Web App (Execute as: Me, Access: Anyone), and paste the{' '}
                      <code>/exec</code> URL below.
                    </p>

                    <div className="form-grid">
                      <div className="field">
                        <label htmlFor="drive-folder-name">Google Drive Root Folder Name</label>
                        <input
                          id="drive-folder-name"
                          type="text"
                          value={form.driveFolderName || ''}
                          onChange={(e) => setForm({ ...form, driveFolderName: e.target.value })}
                          placeholder="Wedding POV Film Rolls"
                        />
                      </div>

                      <div className="field">
                        <label htmlFor="apps-script-url">Google Apps Script Web App URL</label>
                        <input
                          id="apps-script-url"
                          type="url"
                          value={form.appsScriptUrl || ''}
                          onChange={(e) => setForm({ ...form, appsScriptUrl: e.target.value })}
                          placeholder="https://script.google.com/macros/s/.../exec"
                        />
                      </div>

                      <div className="field">
                        <label htmlFor="apps-script-secret">
                          Optional Bridge Secret{' '}
                          {overview.config.appsScriptSecretConfigured ? '(Saved ✓)' : ''}
                        </label>
                        <input
                          id="apps-script-secret"
                          type="password"
                          value={appsScriptSecretInput}
                          onChange={(e) => setAppsScriptSecretInput(e.target.value)}
                          placeholder="Leave blank to keep existing"
                        />
                      </div>

                      <div className="field">
                        <label htmlFor="drive-folder-id">
                          Optional Existing Drive Folder ID (OAuth / Service Account)
                        </label>
                        <input
                          id="drive-folder-id"
                          type="text"
                          value={form.driveFolderId || ''}
                          onChange={(e) => setForm({ ...form, driveFolderId: e.target.value })}
                          placeholder="Auto-created if left blank"
                        />
                      </div>
                    </div>

                    <div style={{ marginTop: 14 }}>
                      <button type="submit" className="btn-primary" disabled={saving}>
                        <Save size={15} />
                        {saving ? 'Saving…' : 'Save Google Drive Settings'}
                      </button>
                    </div>
                  </form>

                  {/* Option 2: Direct Google Drive OAuth2 */}
                  <div
                    style={{
                      paddingTop: 18,
                      borderTop: '1px solid var(--paper-border)',
                    }}
                  >
                    <h3 style={{ margin: '0 0 6px', fontSize: 16 }}>
                      Option B: Direct Google Drive OAuth2 / Service Account
                    </h3>
                    <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                      Set <code>GOOGLE_CLIENT_ID</code> and <code>GOOGLE_CLIENT_SECRET</code> in{' '}
                      <code>.env</code> for one-click OAuth2 personal Drive connection (or{' '}
                      <code>GOOGLE_SERVICE_ACCOUNT_PATH</code> for a Google Workspace Shared Drive).
                    </p>

                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                      {overview.drive.oauthConnected ? (
                        <button
                          type="button"
                          className="btn-danger"
                          onClick={() => void handleDisconnectGoogle()}
                        >
                          Disconnect Google OAuth2
                        </button>
                      ) : overview.drive.oauthAvailable ? (
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={() => void handleConnectGoogleOAuth()}
                        >
                          <Link2 size={15} />
                          Connect Google Drive (OAuth2)
                        </button>
                      ) : (
                        <span className="status-pill local">
                          Add GOOGLE_CLIENT_ID &amp; GOOGLE_CLIENT_SECRET to .env to enable OAuth2
                        </span>
                      )}

                      {overview.drive.serviceAccountConfigured && (
                        <span className="status-pill synced">Service Account Key Detected ✓</span>
                      )}
                    </div>
                  </div>
                    </>
                  )}
                </div>
              </>
            )}

            {/* =====================================================
                TAB 4: COUPLE'S PRIVATE ARCHIVE & GUEST ROLLS
               ===================================================== */}
            {activeTab === 'photos' && (
              <>
                <div className="admin-card">
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      flexWrap: 'wrap',
                      marginBottom: 14,
                    }}
                  >
                    <div>
                      <h2>Couple&apos;s Private Photo Archive</h2>
                      <p className="admin-card-sub" style={{ marginBottom: 0 }}>
                        Always visible to the couple — even while the Guest Film Reveal is locked.
                      </p>
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <select
                        value={selectedGuestFilter}
                        onChange={(e) => setSelectedGuestFilter(e.target.value)}
                        style={{
                          padding: '9px 12px',
                          borderRadius: 10,
                          border: '1px solid var(--paper-border)',
                          background: 'var(--paper-bg)',
                          fontSize: 13,
                        }}
                      >
                        <option value="all">
                          All Guests ({overview.photos.length} photos)
                        </option>
                        {overview.guests
                          .filter((g) => g.shotCount > 0)
                          .map((g) => (
                            <option key={g.guestId} value={g.guestId}>
                              Roll #{String(g.rollNumber).padStart(2, '0')} —{' '}
                              {g.guestName || `Guest #${g.rollNumber}`} ({g.shotCount}/{g.maxShots})
                            </option>
                          ))}
                      </select>

                      {serverless ? (
                        overview.drive.folderUrl ? (
                          <a
                            href={overview.drive.folderUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="btn-primary"
                          >
                            <ExternalLink size={15} />
                            Open Google Drive Folder
                          </a>
                        ) : null
                      ) : (
                        <a href={getExportZipUrl(token)} className="btn-primary">
                          <FolderArchive size={15} />
                          Export All (.ZIP)
                        </a>
                      )}
                    </div>
                  </div>

                  {/* Guest Rolls Table */}
                  {overview.guests.filter((g) => g.shotCount > 0).length > 0 && (
                    <div
                      style={{
                        display: 'flex',
                        gap: 8,
                        overflowX: 'auto',
                        paddingBottom: 12,
                        marginBottom: 16,
                      }}
                    >
                      {overview.guests
                        .filter((g) => g.shotCount > 0)
                        .map((g) => {
                          const label =
                            g.guestName || `Guest #${String(g.rollNumber).padStart(2, '0')}`;
                          return (
                            <div
                              key={g.guestId}
                              style={{
                                minWidth: 210,
                                background: 'var(--paper-bg)',
                                border: '1px solid var(--paper-border)',
                                borderRadius: 12,
                                padding: '10px 12px',
                                flexShrink: 0,
                              }}
                            >
                              <div
                                style={{
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 8,
                                }}
                              >
                                <strong style={{ fontSize: 13 }}>{label}</strong>
                                <span
                                  style={{
                                    fontFamily: 'var(--font-mono)',
                                    fontSize: 11,
                                    color: 'var(--accent)',
                                  }}
                                >
                                  {g.shotCount}/{g.maxShots}
                                </span>
                              </div>
                              {g.guestNote && (
                                <div
                                  style={{
                                    fontSize: 11.5,
                                    fontStyle: 'italic',
                                    color: 'var(--ink-muted)',
                                    marginTop: 4,
                                  }}
                                >
                                  &ldquo;{g.guestNote}&rdquo;
                                </div>
                              )}
                              <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  style={{ padding: '4px 9px', fontSize: 11 }}
                                  onClick={() => setSelectedGuestFilter(g.guestId)}
                                >
                                  Filter
                                </button>
                                <button
                                  type="button"
                                  className="btn-danger"
                                  style={{ padding: '4px 9px', fontSize: 11 }}
                                  onClick={() => void handleResetGuest(g.guestId, label)}
                                >
                                  <RotateCcw size={11} />
                                  Reset Roll
                                </button>
                              </div>
                            </div>
                          );
                        })}
                    </div>
                  )}

                  {filteredPhotos.length === 0 ? (
                    <div style={{ textAlign: 'center', padding: 36, color: 'var(--ink-muted)' }}>
                      No photos uploaded yet. Open the Camera or scan your QR code to test!
                    </div>
                  ) : (
                    <div className="photo-grid">
                      {filteredPhotos.map((photo) => (
                        <div key={photo.id} className="photo-card" style={{ cursor: 'default' }}>
                          <div className="photo-frame">
                            <PhotoImg
                              photo={photo}
                              alt={`${photo.guestName} #${photo.shotNumber}`}
                              adminToken={token}
                              preferPrivateFetch={!overview.config.revealUnlocked}
                            />
                          </div>
                          <div className="photo-meta">
                            <span className="photo-guest">{photo.guestName}</span>
                            <span className="photo-shot-tag">
                              #{String(photo.shotNumber).padStart(2, '0')}
                            </span>
                          </div>
                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 6,
                              marginTop: 8,
                            }}
                          >
                            <span
                              className={`status-pill ${
                                photo.driveStatus === 'synced'
                                  ? 'synced'
                                  : photo.driveStatus === 'error'
                                    ? 'error'
                                    : 'local'
                              }`}
                              title={photo.driveError || photo.driveStatus}
                            >
                              {photo.driveStatus === 'synced'
                                ? 'Drive ✓'
                                : photo.driveStatus === 'error'
                                  ? 'Sync Error'
                                  : 'Local Drive'}
                            </span>

                            <div style={{ display: 'flex', gap: 5 }}>
                              {photo.driveWebViewLink && (
                                <a
                                  href={photo.driveWebViewLink}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="btn-secondary"
                                  style={{ padding: '5px 8px', fontSize: 11 }}
                                  title="Open in Google Drive"
                                >
                                  <ExternalLink size={12} />
                                </a>
                              )}
                              <button
                                type="button"
                                className="btn-danger"
                                style={{ padding: '5px 8px' }}
                                title="Delete photo and refund 1 shot to guest"
                                onClick={() => void handleDeletePhoto(photo.id, true)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        )}
      </main>
    </div>
  );
};
