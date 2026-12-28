import React, { useEffect, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Grid,
  Lock,
  RefreshCw,
  Shield,
  Users,
  X,
} from 'lucide-react';
import type { GalleryResponse, GuestRoll, PhotoRecord } from '../../shared/types';
import { fetchPhotoDataUrl, getGallery, initGuestRoll, isServerlessMode } from '../lib/api';
import { getStoredGuestId } from '../lib/offlineQueue';
import { PhotoImg } from '../components/PhotoImg';

interface GalleryViewProps {
  onNavigate: (path: string) => void;
}

export const GalleryView: React.FC<GalleryViewProps> = ({ onNavigate }) => {
  const [data, setData] = useState<GalleryResponse | null>(null);
  const [myGuest, setMyGuest] = useState<GuestRoll | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<'all' | 'rolls'>('all');
  const [lightboxList, setLightboxList] = useState<PhotoRecord[]>([]);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [galleryRes, guestRes] = await Promise.all([
        getGallery(),
        getStoredGuestId() ? initGuestRoll(getStoredGuestId()).catch(() => null) : Promise.resolve(null),
      ]);
      setData(galleryRes);
      if (guestRes?.guest) {
        setMyGuest(guestRes.guest);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load gallery');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  // Keyboard nav for lightbox
  useEffect(() => {
    if (lightboxIndex === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLightboxIndex(null);
      if (e.key === 'ArrowRight') {
        setLightboxIndex((idx) => (idx === null ? null : (idx + 1) % lightboxList.length));
      }
      if (e.key === 'ArrowLeft') {
        setLightboxIndex((idx) =>
          idx === null ? null : (idx - 1 + lightboxList.length) % lightboxList.length
        );
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxIndex, lightboxList.length]);

  const openLightbox = (list: PhotoRecord[], idx: number) => {
    setLightboxList(list);
    setLightboxIndex(idx);
  };

  const handleDownloadPhoto = async (photo: PhotoRecord) => {
    try {
      const href = isServerlessMode()
        ? await fetchPhotoDataUrl(photo.id, { guestId: myGuest?.guestId })
        : photo.url;
      const a = document.createElement('a');
      a.href = href;
      a.download = photo.filename || 'wedding-pov.jpg';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      if (photo.driveWebViewLink) {
        window.open(photo.driveWebViewLink, '_blank', 'noopener,noreferrer');
      }
    }
  };

  const activePhoto = lightboxIndex !== null ? lightboxList[lightboxIndex] : null;
  const remaining = myGuest ? Math.max(0, myGuest.maxShots - myGuest.shotCount) : null;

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
              <div className="brand-mark-title">{data?.coupleNames || 'Wedding POV'}</div>
              <div className="brand-mark-sub">Guest Disposable Film Archive</div>
            </div>
          </a>

          <div className="nav-pills">
            <button type="button" className="nav-pill primary" onClick={() => onNavigate('/c')}>
              <Camera size={15} />
              <span>{remaining && remaining > 0 ? `Camera (${remaining} left)` : 'Open Camera'}</span>
            </button>
            <button type="button" className="nav-pill" onClick={() => onNavigate('/admin')}>
              <Shield size={14} />
              <span>Couple Admin</span>
            </button>
          </div>
        </div>
      </nav>

      <main className="editorial-container">
        {loading ? (
          <div className="editorial-hero">
            <div className="editorial-kicker">Loading Darkroom</div>
            <h1>Developing Wedding POVs…</h1>
          </div>
        ) : error || !data ? (
          <div className="editorial-hero">
            <h1>Could Not Load Gallery</h1>
            <p>{error || 'Please try refreshing.'}</p>
            <button
              type="button"
              className="btn-primary"
              style={{ marginTop: 18 }}
              onClick={() => void load()}
            >
              <RefreshCw size={15} />
              Retry
            </button>
          </div>
        ) : !data.revealUnlocked ? (
          <>
            <div className="editorial-hero">
              <div className="editorial-kicker">{data.eventDate} · Wedding Film Archive</div>
              <h1>{data.coupleNames}</h1>
              <p>Every guest receives 10 disposable film exposures to capture our day through their eyes.</p>
            </div>

            <div className="darkroom-card">
              <div className="darkroom-seal">
                <Lock size={28} />
              </div>
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  letterSpacing: '0.16em',
                  textTransform: 'uppercase',
                  color: 'var(--amber)',
                  marginBottom: 8,
                }}
              >
                Film Developing · Reveal Locked
              </div>
              <h2>The Film Reveal Is Coming Soon</h2>
              <p>{data.revealMessage}</p>

              {myGuest && (
                <div
                  style={{
                    background: 'rgba(255,255,255,0.06)',
                    border: '1px solid rgba(216,178,110,0.28)',
                    borderRadius: 16,
                    padding: '14px 16px',
                    marginBottom: 22,
                    fontSize: 13.5,
                  }}
                >
                  <strong style={{ color: '#eccb8a' }}>
                    Your Roll #{String(myGuest.rollNumber).padStart(2, '0')}
                    {myGuest.guestName ? ` (${myGuest.guestName})` : ''}:
                  </strong>{' '}
                  {myGuest.shotCount}/{myGuest.maxShots} shots safely uploaded to Drive.
                </div>
              )}

              <div style={{ display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>
                <button type="button" className="gold-btn" onClick={() => onNavigate('/c')}>
                  <Camera size={16} />
                  {remaining && remaining > 0
                    ? `Return to Camera (${remaining} Left)`
                    : 'View My Film Roll'}
                </button>
                <button
                  type="button"
                  className="ghost-dark-btn"
                  onClick={() => void load()}
                >
                  <RefreshCw size={14} />
                  Check Again
                </button>
              </div>
            </div>

            <div className="stats-row" style={{ maxWidth: 620, margin: '20px auto 0' }}>
              <div className="stat-card">
                <div className="stat-value">{data.stats.totalPhotos}</div>
                <div className="stat-label">Frames Captured</div>
              </div>
              <div className="stat-card">
                <div className="stat-value">{data.stats.totalGuests}</div>
                <div className="stat-label">Guest POVs</div>
              </div>
              <div className="stat-card">
                <div className="stat-value">{data.stats.completedRolls}</div>
                <div className="stat-label">Completed Rolls</div>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="editorial-hero">
              <div className="editorial-kicker">Film Reveal Unlocked · {data.eventDate}</div>
              <h1>{data.coupleNames} — Guest POVs</h1>
              <p>
                Relive the wedding through the eyes of every guest, 10 disposable film exposures at a
                time.
              </p>

              <div className="stats-row" style={{ maxWidth: 620, margin: '22px auto 0' }}>
                <div className="stat-card">
                  <div className="stat-value">{data.stats.totalPhotos}</div>
                  <div className="stat-label">Developed Photos</div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">{data.stats.totalGuests}</div>
                  <div className="stat-label">Guest Rolls</div>
                </div>
                <div className="stat-card">
                  <div className="stat-value">{data.stats.completedRolls}</div>
                  <div className="stat-label">Full 10-Shot Rolls</div>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'center' }}>
              <div className="tabs-bar">
                <button
                  type="button"
                  className={`tab-btn ${tab === 'all' ? 'active' : ''}`}
                  onClick={() => setTab('all')}
                >
                  <Grid size={14} />
                  All Moments ({data.photos.length})
                </button>
                <button
                  type="button"
                  className={`tab-btn ${tab === 'rolls' ? 'active' : ''}`}
                  onClick={() => setTab('rolls')}
                >
                  <Users size={14} />
                  By Guest POV ({data.rolls.length})
                </button>
              </div>
            </div>

            {data.photos.length === 0 ? (
              <div className="admin-card" style={{ textAlign: 'center', padding: 48 }}>
                <Film size={36} color="#b2833d" style={{ marginBottom: 12 }} />
                <h2 style={{ justifyContent: 'center' }}>No Photos Developed Yet</h2>
                <p className="admin-card-sub">
                  Be the first guest to scan the QR code and capture 10 wedding moments!
                </p>
                <button type="button" className="btn-primary" onClick={() => onNavigate('/c')}>
                  <Camera size={15} />
                  Open Camera
                </button>
              </div>
            ) : tab === 'all' ? (
              <div className="photo-grid">
                {data.photos.map((photo, idx) => (
                  <article
                    key={photo.id}
                    className="photo-card"
                    onClick={() => openLightbox(data.photos, idx)}
                  >
                    <div className="photo-frame">
                      <PhotoImg
                        photo={photo}
                        alt={`${photo.guestName} shot ${photo.shotNumber}`}
                        guestId={myGuest?.guestId}
                      />
                    </div>
                    <div className="photo-meta">
                      <span className="photo-guest">{photo.guestName}</span>
                      <span className="photo-shot-tag">
                        #{String(photo.shotNumber).padStart(2, '0')} · {photo.filmStyle.toUpperCase()}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div>
                {data.rolls.map((roll) => (
                  <section key={roll.guestId} className="roll-section">
                    <div className="roll-section-header">
                      <div>
                        <div className="editorial-kicker" style={{ marginBottom: 4 }}>
                          Roll #{String(roll.rollNumber).padStart(2, '0')} · {roll.shotCount}/
                          {roll.maxShots} Exposures
                        </div>
                        <h3 className="roll-section-title">
                          {roll.guestName || `Guest #${String(roll.rollNumber).padStart(2, '0')}`}
                        </h3>
                        {roll.guestNote && <p className="roll-quote">&ldquo;{roll.guestNote}&rdquo;</p>}
                      </div>
                    </div>

                    <div className="roll-strip-grid">
                      {roll.photos.map((photo, idx) => (
                        <div
                          key={photo.id}
                          className="photo-card"
                          style={{ padding: 7 }}
                          onClick={() => openLightbox(roll.photos, idx)}
                        >
                          <div className="photo-frame">
                            <PhotoImg
                              photo={photo}
                              alt={`${photo.guestName} #${photo.shotNumber}`}
                              guestId={myGuest?.guestId}
                            />
                          </div>
                          <div className="photo-meta" style={{ marginTop: 7 }}>
                            <span className="photo-shot-tag">
                              FRAME {String(photo.shotNumber).padStart(2, '0')}/{roll.maxShots}
                            </span>
                            <span className="photo-shot-tag" style={{ color: 'var(--ink-muted)' }}>
                              {photo.filmStyle}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </>
        )}
      </main>

      {/* Lightbox Viewer */}
      {activePhoto && lightboxIndex !== null && (
        <div className="lightbox-backdrop" onClick={() => setLightboxIndex(null)}>
          <div
            style={{ position: 'absolute', top: 18, right: 18, display: 'flex', gap: 10 }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="icon-chip"
              title="Download photo"
              onClick={() => void handleDownloadPhoto(activePhoto)}
            >
              <Download size={16} />
              <span>Save</span>
            </button>
            <button
              type="button"
              className="icon-chip"
              onClick={() => setLightboxIndex(null)}
              aria-label="Close lightbox"
            >
              <X size={18} />
            </button>
          </div>

          <div className="lightbox-img-wrap" onClick={(e) => e.stopPropagation()}>
            <PhotoImg
              photo={activePhoto}
              alt={`${activePhoto.guestName} POV`}
              guestId={myGuest?.guestId}
              loading="eager"
            />
          </div>

          <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
            <div>
              <div style={{ fontFamily: 'var(--font-serif)', fontSize: 24, fontWeight: 600 }}>
                {activePhoto.guestName}
              </div>
              <div
                style={{
                  fontFamily: 'var(--font-mono)',
                  fontSize: 11,
                  color: 'var(--gold)',
                  letterSpacing: '0.08em',
                }}
              >
                ROLL #{String(activePhoto.rollNumber).padStart(2, '0')} · FRAME{' '}
                {String(activePhoto.shotNumber).padStart(2, '0')} ·{' '}
                {activePhoto.filmStyle.toUpperCase()}
              </div>
            </div>

            {lightboxList.length > 1 && (
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="icon-chip"
                  onClick={() =>
                    setLightboxIndex((lightboxIndex - 1 + lightboxList.length) % lightboxList.length)
                  }
                  aria-label="Previous photo"
                >
                  <ChevronLeft size={18} />
                </button>
                <span
                  style={{
                    fontFamily: 'var(--font-mono)',
                    fontSize: 12,
                    alignSelf: 'center',
                    color: 'var(--cam-muted)',
                  }}
                >
                  {lightboxIndex + 1} / {lightboxList.length}
                </span>
                <button
                  type="button"
                  className="icon-chip"
                  onClick={() => setLightboxIndex((lightboxIndex + 1) % lightboxList.length)}
                  aria-label="Next photo"
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
