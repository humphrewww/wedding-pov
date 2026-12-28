import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  Check,
  CheckCircle2,
  Cloud,
  CloudOff,
  Film,
  Images,
  Lock,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  Upload,
  User,
  Volume2,
  VolumeX,
  X,
  Zap,
  ZapOff,
} from 'lucide-react';
import type {
  DriveMode,
  FilmStyle,
  GuestRoll,
  PhotoRecord,
  PublicEventState,
} from '../../shared/types';
import {
  getPublicEvent,
  initGuestRoll,
  updateGuestRoll,
  uploadPhotoFrame,
} from '../lib/api';
import {
  getAllQueuedShots,
  getStoredGuestId,
  removeQueuedShot,
  saveQueuedShot,
  saveStoredGuestId,
  type QueuedShot,
} from '../lib/offlineQueue';
import {
  captureVideoFrame,
  playShutterSound,
  processCapturedFile,
  triggerHaptic,
} from '../lib/filmProcessor';
import { PhotoImg } from '../components/PhotoImg';

interface CameraViewProps {
  onNavigate: (path: string) => void;
}

type FlashMode = 'off' | 'screen' | 'torch';

interface CameraState {
  status: 'starting' | 'live' | 'fallback';
  reason?: string;
}

export const CameraView: React.FC<CameraViewProps> = ({ onNavigate }) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const nativeInputRef = useRef<HTMLInputElement | null>(null);
  const uploadingIdsRef = useRef<Set<string>>(new Set());

  const [eventState, setEventState] = useState<PublicEventState | null>(null);
  const [guest, setGuest] = useState<GuestRoll | null>(null);
  const [photos, setPhotos] = useState<PhotoRecord[]>([]);
  const [queuedShots, setQueuedShots] = useState<QueuedShot[]>([]);
  const [canPreview, setCanPreview] = useState(false);
  const [driveMode, setDriveMode] = useState<DriveMode>('local-only');
  const [loadingInit, setLoadingInit] = useState(true);

  // Camera hardware state
  const [camState, setCamState] = useState<CameraState>({ status: 'starting' });
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [filmStyle, setFilmStyle] = useState<FilmStyle>('kodak');
  const [dateStamp, setDateStamp] = useState(true);
  const [zoom, setZoom] = useState<number>(1);
  const [flashMode, setFlashMode] = useState<FlashMode>('off');
  const [torchSupported, setTorchSupported] = useState(false);
  const [muted, setMuted] = useState(false);

  // Tactile feedback states
  const [flashBurst, setFlashBurst] = useState(false);
  const [screenFlashOn, setScreenFlashOn] = useState(false);
  const [winding, setWinding] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  // Bottom sheets & Guest signing
  const [showSignSheet, setShowSignSheet] = useState(false);
  const [showRollSheet, setShowRollSheet] = useState(false);
  const [nameInput, setNameInput] = useState('');
  const [noteInput, setNoteInput] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSavedFlash, setProfileSavedFlash] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((curr) => (curr === msg ? null : curr));
    }, 2600);
  }, []);

  const maxShots = guest?.maxShots ?? eventState?.config.maxShotsPerGuest ?? 10;
  const uploadedCount = guest?.shotCount ?? photos.length;
  const pendingCount = queuedShots.length;
  const totalExposed = Math.min(maxShots, uploadedCount + pendingCount);
  const remainingShots = Math.max(0, maxShots - totalExposed);
  const rollExhausted = Boolean(guest && (guest.completed || remainingShots === 0));
  const needsName = Boolean(!loadingInit && guest && guest.guestName.trim().length < 2);

  const todayStampPreview = useMemo(() => {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    return `'${yy} ${mm} ${dd}`;
  }, []);

  // Upload a single queued frame idempotently
  const processSingleUpload = useCallback(
    async (shot: QueuedShot) => {
      if (uploadingIdsRef.current.has(shot.clientShotId)) return;
      uploadingIdsRef.current.add(shot.clientShotId);

      setQueuedShots((prev) =>
        prev.map((q) =>
          q.clientShotId === shot.clientShotId
            ? { ...q, status: 'uploading', errorMessage: undefined }
            : q
        )
      );

      try {
        const res = await uploadPhotoFrame({
          guestId: shot.guestId,
          blob: shot.blob,
          filmStyle: shot.filmStyle,
          width: shot.width,
          height: shot.height,
          capturedAt: shot.capturedAt,
          clientShotId: shot.clientShotId,
        });

        await removeQueuedShot(shot.clientShotId);
        setQueuedShots((prev) => prev.filter((q) => q.clientShotId !== shot.clientShotId));
        setGuest(res.guest);
        setDriveMode(res.driveMode);
        setPhotos((prev) => {
          const exists = prev.some((p) => p.id === res.photo.id);
          if (exists) return prev.map((p) => (p.id === res.photo.id ? res.photo : p));
          return [...prev, res.photo].sort((a, b) => a.shotNumber - b.shotNumber);
        });

        if (res.photo.driveStatus === 'synced') {
          showToast(`Frame ${res.photo.shotNumber}/${res.guest.maxShots} synced to Google Drive`);
        } else {
          showToast(`Frame ${res.photo.shotNumber}/${res.guest.maxShots} saved to Wedding Drive`);
        }
      } catch (err) {
        const status = (err as Error & { status?: number }).status;
        if (status === 409) {
          // Server confirms roll is already full
          await removeQueuedShot(shot.clientShotId);
          setQueuedShots((prev) => prev.filter((q) => q.clientShotId !== shot.clientShotId));
        } else {
          const message = err instanceof Error ? err.message : 'Network error';
          const failedShot: QueuedShot = {
            ...shot,
            status: 'failed',
            errorMessage: message,
          };
          await saveQueuedShot(failedShot);
          setQueuedShots((prev) =>
            prev.map((q) => (q.clientShotId === shot.clientShotId ? failedShot : q))
          );
          showToast('Saved offline — will retry upload automatically');
        }
      } finally {
        uploadingIdsRef.current.delete(shot.clientShotId);
      }
    },
    [showToast]
  );

  const flushUploadQueue = useCallback(async () => {
    const targetGuestId = guest?.guestId || getStoredGuestId();
    const pending = await getAllQueuedShots(targetGuestId);
    setQueuedShots(pending);
    for (const item of pending) {
      await processSingleUpload(item);
    }
  }, [guest?.guestId, processSingleUpload]);

  // Boot event config + guest roll + any pending offline shots
  useEffect(() => {
    let active = true;
    async function boot() {
      try {
        const storedId = getStoredGuestId();
        const [ev, init] = await Promise.all([getPublicEvent(), initGuestRoll(storedId)]);
        if (!active) return;

        setEventState(ev);
        setFilmStyle(ev.config.defaultFilmStyle);
        setDateStamp(ev.config.dateStampEnabled);

        setGuest(init.guest);
        saveStoredGuestId(init.guest.guestId);
        setNameInput(init.guest.guestName);
        setNoteInput(init.guest.guestNote);
        setPhotos(init.photos);
        setCanPreview(init.canPreview);
        setDriveMode(init.driveMode);

        const pending = await getAllQueuedShots(init.guest.guestId);
        if (!active) return;
        setQueuedShots(pending);
        for (const shot of pending) {
          void processSingleUpload(shot);
        }
      } catch (err) {
        console.error('[camera] Boot failed:', err);
        showToast('Unable to reach wedding server — check connection');
      } finally {
        if (active) setLoadingInit(false);
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, [processSingleUpload, showToast]);

  // Automatically retry offline shots when smartphone reconnects
  useEffect(() => {
    const onOnline = () => {
      void flushUploadQueue();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [flushUploadQueue]);

  // Manage live getUserMedia stream (auto-starts on QR scan!)
  const stopCameraStream = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const startLiveCamera = useCallback(
    async (requestedFacing: 'environment' | 'user') => {
      stopCameraStream();
      setTorchSupported(false);

      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices ||
        typeof navigator.mediaDevices.getUserMedia !== 'function'
      ) {
        const isInsecure =
          typeof window !== 'undefined' &&
          !window.isSecureContext &&
          window.location.hostname !== 'localhost';
        setCamState({
          status: 'fallback',
          reason: isInsecure
            ? 'Live browser viewfinder requires HTTPS on smartphones. Tap below to open your phone camera directly — your 10-shot film roll works right away!'
            : 'Tap below to launch your smartphone camera and start your 10-shot wedding roll.',
        });
        return;
      }

      setCamState({ status: 'starting' });
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: requestedFacing },
            width: { ideal: 1920 },
            height: { ideal: 1440 },
          },
          audio: false,
        });

        streamRef.current = stream;

        // Check hardware torch capability on rear lens
        const track = stream.getVideoTracks()[0];
        if (track && typeof track.getCapabilities === 'function') {
          const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
          setTorchSupported(Boolean(caps.torch));
        }

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
        setCamState({ status: 'live' });
      } catch (err) {
        const name = err instanceof Error ? err.name : '';
        const reason =
          name === 'NotAllowedError' || name === 'PermissionDeniedError'
            ? 'Camera permission was blocked. Allow camera access or tap below to shoot using your native smartphone camera.'
            : 'No live browser camera detected. Tap below to capture with your phone camera directly.';
        setCamState({ status: 'fallback', reason });
      }
    },
    [stopCameraStream]
  );

  useEffect(() => {
    if (loadingInit || rollExhausted || needsName) {
      stopCameraStream();
      return;
    }
    void startLiveCamera(facingMode);
    return () => {
      stopCameraStream();
    };
  }, [facingMode, loadingInit, rollExhausted, needsName, startLiveCamera, stopCameraStream]);

  // Apply hardware torch when toggled on rear lens
  useEffect(() => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const apply = async () => {
      try {
        await track.applyConstraints({
          advanced: [{ torch: flashMode === 'torch' } as MediaTrackConstraintSet],
        });
      } catch {
        // Ignore unsupported torch constraint
      }
    };
    void apply();
  }, [flashMode, torchSupported]);

  // Enqueue a captured frame into IndexedDB and upload immediately
  const commitCapturedBlob = useCallback(
    async (blob: Blob, width: number, height: number) => {
      if (!guest) return;
      if (remainingShots <= 0) {
        showToast('All 10 frames used!');
        return;
      }

      const clientShotId = `shot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const localShotNumber = uploadedCount + pendingCount + 1;
      const queued: QueuedShot = {
        clientShotId,
        guestId: guest.guestId,
        blob,
        filmStyle,
        width,
        height,
        capturedAt: new Date().toISOString(),
        localShotNumber,
        status: 'queued',
      };

      await saveQueuedShot(queued);
      setQueuedShots((prev) => [...prev, queued]);
      void processSingleUpload(queued);
    },
    [filmStyle, guest, pendingCount, processSingleUpload, remainingShots, showToast, uploadedCount]
  );

  // Live viewfinder shutter click
  const handleShutterPress = async () => {
    if (winding || remainingShots <= 0 || !guest) return;

    if (camState.status !== 'live' || !videoRef.current) {
      nativeInputRef.current?.click();
      return;
    }

    setWinding(true);
    playShutterSound(muted);
    triggerHaptic();

    const useScreenFlash = flashMode === 'screen' || (flashMode === 'torch' && facingMode === 'user');
    if (useScreenFlash) {
      setScreenFlashOn(true);
      await new Promise((r) => window.setTimeout(r, 140));
    }

    setFlashBurst(true);
    window.setTimeout(() => setFlashBurst(false), 380);

    try {
      const frame = await captureVideoFrame(videoRef.current, {
        mirror: facingMode === 'user',
        filmStyle,
        dateStamp,
        zoom,
      });
      URL.revokeObjectURL(frame.previewUrl);
      await commitCapturedBlob(frame.blob, frame.width, frame.height);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Capture failed — try again');
    } finally {
      if (useScreenFlash) {
        setScreenFlashOn(false);
      }
      // Mechanical film advance delay prevents accidental double-taps wasting frames
      window.setTimeout(() => setWinding(false), 540);
    }
  };

  // Native smartphone camera capture (<input type="file" accept="image/*" capture="environment">)
  const handleNativeCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || remainingShots <= 0 || !guest) return;

    setWinding(true);
    playShutterSound(muted);
    triggerHaptic();
    setFlashBurst(true);
    window.setTimeout(() => setFlashBurst(false), 360);

    try {
      const processed = await processCapturedFile(file, {
        filmStyle,
        dateStamp,
      });
      URL.revokeObjectURL(processed.previewUrl);
      await commitCapturedBlob(processed.blob, processed.width, processed.height);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not process photo');
    } finally {
      window.setTimeout(() => setWinding(false), 450);
    }
  };

  const handleSaveGuestProfile = async (e: React.FormEvent, finishEarly = false) => {
    e.preventDefault();
    if (!guest) return;
    const trimmedName = nameInput.trim();
    if (trimmedName.length < 2) {
      setNameError('Please enter your name (at least 2 characters) to continue.');
      return;
    }
    setNameError(null);
    setSavingProfile(true);
    try {
      const res = await updateGuestRoll(guest.guestId, {
        guestName: trimmedName,
        guestNote: noteInput,
        completed: finishEarly ? true : undefined,
      });
      if (res.guest) {
        setGuest(res.guest);
      }
      setProfileSavedFlash(true);
      setShowSignSheet(false);
      showToast(
        finishEarly
          ? 'Roll sealed & saved to Wedding Drive!'
          : needsName
            ? `Welcome, ${trimmedName}! Your ${maxShots}-shot roll is ready.`
            : 'Film roll updated — thank you!'
      );
      window.setTimeout(() => setProfileSavedFlash(false), 2600);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save details';
      setNameError(msg);
      showToast(msg);
    } finally {
      setSavingProfile(false);
    }
  };

  const cycleFlash = () => {
    if (flashMode === 'off') {
      setFlashMode(torchSupported && facingMode === 'environment' ? 'torch' : 'screen');
    } else if (flashMode === 'torch') {
      setFlashMode('screen');
    } else {
      setFlashMode('off');
    }
  };

  const cycleZoom = () => {
    setZoom((z) => (z === 1 ? 1.5 : z === 1.5 ? 2 : 1));
  };

  const failedUploads = queuedShots.filter((q) => q.status === 'failed');
  const coupleNames = eventState?.config.coupleNames || 'Wedding POV';
  const guestDisplay =
    guest?.guestName ||
    (guest ? `Roll #${String(guest.rollNumber).padStart(2, '0')} · Tap to sign` : 'Loading roll…');

  return (
    <div className="camera-shell">
      {screenFlashOn && <div className="screen-flash-overlay" />}

      {/* Hidden native smartphone camera input (Android & iOS compatible) */}
      <input
        ref={nativeInputRef}
        type="file"
        accept="image/*"
        capture={facingMode === 'user' ? 'user' : 'environment'}
        onChange={handleNativeCapture}
        style={{ display: 'none' }}
      />

      <div className="camera-device">
        {/* Top Bezel Bar */}
        <header className="camera-topbar">
          <button
            type="button"
            className="guest-pill"
            onClick={() => {
              if (!needsName) setShowSignSheet(true);
            }}
            title={needsName ? 'Enter your name below to start' : 'Edit your name & wedding note'}
          >
            <span className="guest-pill-dot" />
            <span>{guestDisplay}</span>
          </button>

          <div className="topbar-actions">
            <button
              type="button"
              className="icon-chip"
              onClick={() => setMuted((m) => !m)}
              aria-label={muted ? 'Unmute shutter sound' : 'Mute shutter sound'}
              title={muted ? 'Sound off' : 'Shutter sound on'}
            >
              {muted ? <VolumeX size={15} /> : <Volume2 size={15} />}
            </button>

            <button
              type="button"
              className={`icon-chip ${eventState?.config.revealUnlocked ? 'active' : ''}`}
              onClick={() => onNavigate('/gallery')}
              title="Wedding POV Gallery"
            >
              <Images size={15} />
              <span>POV</span>
            </button>

            <button
              type="button"
              className="icon-chip"
              onClick={() => onNavigate('/admin')}
              aria-label="Couple Admin & QR Studio"
              title="Couple Admin & QR Code"
            >
              <Shield size={14} />
            </button>
          </div>
        </header>

        {toast && (
          <div className="cam-toast" role="status">
            <Sparkles size={13} color="#eccb8a" />
            <span>{toast}</span>
          </div>
        )}

        {/* Main Content: Loading -> Required Guest Name Gate -> Roll Complete -> Disposable Camera */}
        {loadingInit ? (
          <div className="viewfinder-stage">
            <div className="viewfinder-fallback">
              <div className="fallback-lens-icon">
                <Film size={30} />
              </div>
              <h2 className="fallback-title">Loading 10-Shot Film Roll…</h2>
              <p className="fallback-copy">Preparing your disposable camera for {coupleNames}</p>
            </div>
          </div>
        ) : needsName ? (
          <div className="checkin-stage">
            <form
              className="checkin-card"
              onSubmit={(e) => void handleSaveGuestProfile(e, false)}
            >
              <div className="checkin-icon">
                <Camera size={28} />
              </div>
              <div className="checkin-kicker">
                Disposable Wedding Camera · Roll #{String(guest?.rollNumber ?? 1).padStart(2, '0')}
              </div>
              <h1>{coupleNames}</h1>
              <p className="checkin-copy">
                {eventState?.config.eventSubtitle || 'Capture our wedding through your eyes'}. Enter
                your name first so we know whose POV these {maxShots} film shots belong to!
              </p>

              <label htmlFor="guest-checkin-name" className="checkin-label">
                Your Name <span style={{ color: 'var(--amber)' }}>*</span>
              </label>
              <input
                id="guest-checkin-name"
                type="text"
                className="dark-input"
                style={{ fontSize: 16, padding: '13px 14px', marginBottom: 8 }}
                placeholder="e.g., Maria Santos, Uncle Marco"
                autoComplete="name"
                value={nameInput}
                onChange={(e) => {
                  setNameInput(e.target.value);
                  if (nameError) setNameError(null);
                }}
                maxLength={60}
                minLength={2}
                required
                autoFocus
              />

              {nameError && (
                <div className="checkin-error" role="alert">
                  {nameError}
                </div>
              )}

              <button
                type="submit"
                className="gold-btn"
                style={{ width: '100%', marginTop: 8 }}
                disabled={savingProfile || nameInput.trim().length < 2}
              >
                <Camera size={17} />
                {savingProfile
                  ? 'Preparing Your Film Roll…'
                  : `Open Camera (${maxShots} Shots)`}
              </button>

              <div className="checkin-pills">
                <span>{maxShots} Film Frames</span>
                <span>•</span>
                <span>Auto-Uploads to Drive</span>
                <span>•</span>
                <span>No App Needed</span>
              </div>
            </form>
          </div>
        ) : rollExhausted ? (
          <div className="complete-stage">
            <div className="complete-hero">
              <div className="complete-badge">
                <CheckCircle2 size={13} />
                <span>
                  Roll #{String(guest?.rollNumber ?? 1).padStart(2, '0')} Complete · {uploadedCount}/
                  {maxShots} Exposed
                </span>
              </div>
              <h1>Thank You for Your POV!</h1>
              <p>
                {pendingCount > 0
                  ? `Uploading your remaining ${pendingCount} frame${pendingCount > 1 ? 's' : ''} to the wedding drive…`
                  : driveMode !== 'local-only'
                    ? `All ${uploadedCount} shots are safely uploaded to ${coupleNames}'s Google Drive.`
                    : `All ${uploadedCount} shots are safely stored in ${coupleNames}'s Wedding Drive.`}
              </p>

              {failedUploads.length > 0 && (
                <div style={{ marginTop: 14 }}>
                  <button
                    type="button"
                    className="gold-btn"
                    onClick={() => void flushUploadQueue()}
                  >
                    <Upload size={15} />
                    Retry {failedUploads.length} Pending Upload{failedUploads.length > 1 ? 's' : ''}
                  </button>
                </div>
              )}
            </div>

            {/* Sign Guest Roll & Leave Note */}
            <form className="dark-card" onSubmit={(e) => void handleSaveGuestProfile(e, false)}>
              <h3>
                <User size={15} color="#eccb8a" />
                Sign Your Film Roll for {coupleNames}
              </h3>
              <input
                type="text"
                className="dark-input"
                placeholder="Your name (required)"
                value={nameInput}
                onChange={(e) => {
                  setNameInput(e.target.value);
                  if (nameError) setNameError(null);
                }}
                maxLength={60}
                minLength={2}
                required
              />
              <textarea
                rows={2}
                className="dark-textarea"
                placeholder="Leave a short wedding wish for the couple (optional)"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                maxLength={280}
              />
              <button
                type="submit"
                className="gold-btn"
                style={{ width: '100%' }}
                disabled={savingProfile}
              >
                {profileSavedFlash ? (
                  <>
                    <Check size={16} /> Saved to Wedding Drive
                  </>
                ) : savingProfile ? (
                  'Saving…'
                ) : (
                  'Save Name & Wish'
                )}
              </button>
            </form>

            {/* Film Strip Contact Summary */}
            <div className="dark-card">
              <h3>
                <Film size={15} color="#eccb8a" />
                Your Exposed Film Strip ({uploadedCount}/{maxShots})
              </h3>
              <div className="filmstrip-grid">
                {Array.from({ length: maxShots }).map((_, idx) => {
                  const frameNum = idx + 1;
                  const photo = photos.find((p) => p.shotNumber === frameNum);
                  const pending = !photo
                    ? queuedShots.find((q) => q.localShotNumber === frameNum)
                    : undefined;

                  return (
                    <div
                      key={frameNum}
                      className={`filmstrip-cell ${photo && !canPreview ? 'darkroom-locked' : ''}`}
                    >
                      {photo && canPreview && (photo.url || photo.driveFileId) ? (
                        <PhotoImg photo={photo} alt={`Shot ${frameNum}`} guestId={guest?.guestId} />
                      ) : photo ? (
                        <>
                          <Lock size={14} color="#f29f58" />
                          <span className="filmstrip-num">
                            #{String(frameNum).padStart(2, '0')}
                          </span>
                        </>
                      ) : pending ? (
                        <>
                          <Upload size={14} color="#f29f58" />
                          <span className="filmstrip-num">SYNC</span>
                        </>
                      ) : (
                        <span className="filmstrip-num" style={{ opacity: 0.3 }}>
                          {String(frameNum).padStart(2, '0')}
                        </span>
                      )}

                      {photo && (
                        <span
                          className={`filmstrip-status-dot ${
                            photo.driveStatus === 'synced'
                              ? ''
                              : photo.driveStatus === 'error'
                                ? 'error'
                                : 'local'
                          }`}
                          title={`Drive status: ${photo.driveStatus}`}
                        />
                      )}
                      {pending && (
                        <span
                          className={`filmstrip-status-dot ${
                            pending.status === 'failed' ? 'error' : 'pending'
                          }`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
              <p
                style={{
                  fontSize: 12,
                  color: 'var(--cam-muted)',
                  marginTop: 10,
                  marginBottom: 0,
                  lineHeight: 1.5,
                }}
              >
                {eventState?.config.revealUnlocked
                  ? 'The Film Reveal is unlocked! Tap below to browse everyone’s wedding POVs.'
                  : eventState?.config.revealMessage ||
                    'Your film roll is developing in the darkroom until the couple unlocks the gallery.'}
              </p>
            </div>

            <button
              type="button"
              className="gold-btn"
              style={{ width: '100%' }}
              onClick={() => onNavigate('/gallery')}
            >
              <Images size={16} />
              {eventState?.config.revealUnlocked
                ? 'Explore Wedding POV Gallery'
                : 'Check Film Reveal Status'}
            </button>
          </div>
        ) : (
          <>
            {/* Live Camera Viewfinder */}
            <div className="viewfinder-stage">
              <video
                ref={videoRef}
                playsInline
                autoPlay
                muted
                className={`viewfinder-video filter-${filmStyle}`}
                style={{
                  opacity: camState.status === 'live' ? 1 : 0,
                  transform: `${facingMode === 'user' ? 'scaleX(-1)' : ''} scale(${zoom})`,
                }}
              />

              {/* Shutter Flash Burst & Winding Indicator */}
              <div className={`shutter-flash ${flashBurst ? 'active' : ''}`} />
              {winding && <div className="winding-badge">Winding Film…</div>}

              {/* Fallback when getUserMedia isn't live */}
              {camState.status !== 'live' && (
                <div className="viewfinder-fallback">
                  <div className="fallback-lens-icon">
                    <Camera size={32} />
                  </div>
                  <h2 className="fallback-title">
                    {camState.status === 'starting'
                      ? 'Opening Camera…'
                      : `${remainingShots} Film Shots Ready`}
                  </h2>
                  <p className="fallback-copy">
                    {camState.status === 'starting'
                      ? 'Allow camera access when prompted to start your disposable wedding roll.'
                      : camState.reason}
                  </p>
                  {camState.status === 'fallback' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 6 }}>
                      <button
                        type="button"
                        className="gold-btn"
                        onClick={() => nativeInputRef.current?.click()}
                      >
                        <Camera size={17} />
                        Open Phone Camera ({remainingShots} Left)
                      </button>
                      <button
                        type="button"
                        className="ghost-dark-btn"
                        onClick={() => void startLiveCamera(facingMode)}
                      >
                        <RefreshCw size={14} />
                        Retry Live Viewfinder
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Viewfinder Optical Frame & HUD */}
              <div className="viewfinder-hud">
                <div className="hud-top-row">
                  <div className="hud-couple-tag">
                    <div className="hud-couple-names">{coupleNames}</div>
                    <div className="hud-film-label">
                      {filmStyle === 'kodak'
                        ? 'GOLD 400 · 35MM'
                        : filmStyle === 'bw'
                          ? 'ILFORD HP5 · B&W'
                          : 'PURE DIGITAL POV'}
                    </div>
                  </div>

                  <div className="exposure-counter" aria-label={`${remainingShots} shots remaining`}>
                    <div className={`exposure-digits ${remainingShots <= 2 ? 'low' : ''}`}>
                      {String(remainingShots).padStart(2, '0')}
                    </div>
                    <div className="exposure-caption">LEFT / {maxShots}</div>
                  </div>
                </div>

                {camState.status === 'live' && (
                  <>
                    <div className="viewfinder-corners tl" />
                    <div className="viewfinder-corners br" />
                    <div className="viewfinder-crosshair" />
                  </>
                )}

                <div className="hud-bottom-row">
                  {dateStamp && camState.status === 'live' && (
                    <div className="hud-datestamp-preview">{todayStampPreview}</div>
                  )}

                  {/* 10-shot exposure pips */}
                  <div
                    className="film-pips"
                    style={{ gridTemplateColumns: `repeat(${maxShots}, 1fr)` }}
                  >
                    {Array.from({ length: maxShots }).map((_, i) => {
                      const idx = i + 1;
                      const isUploaded = idx <= uploadedCount;
                      const qItem = !isUploaded
                        ? queuedShots[idx - uploadedCount - 1]
                        : undefined;
                      const cls = isUploaded
                        ? 'used'
                        : qItem?.status === 'failed'
                          ? 'failed'
                          : qItem
                            ? 'uploading'
                            : '';
                      return <div key={idx} className={`film-pip ${cls}`} />;
                    })}
                  </div>
                </div>
              </div>
            </div>

            {failedUploads.length > 0 && (
              <div className="offline-retry-bar">
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <CloudOff size={14} />
                  {failedUploads.length} shot{failedUploads.length > 1 ? 's' : ''} saved offline
                </span>
                <button
                  type="button"
                  className="mini-toggle active"
                  onClick={() => void flushUploadQueue()}
                >
                  Retry Sync
                </button>
              </div>
            )}

            {/* Film Stock, Date Stamp, Zoom & Flash Controls */}
            <div className="controls-strip">
              <div className="stock-group" role="group" aria-label="Film stock style">
                <button
                  type="button"
                  className={`stock-pill ${filmStyle === 'kodak' ? 'active' : ''}`}
                  onClick={() => setFilmStyle('kodak')}
                >
                  Kodak 400
                </button>
                <button
                  type="button"
                  className={`stock-pill ${filmStyle === 'bw' ? 'active' : ''}`}
                  onClick={() => setFilmStyle('bw')}
                >
                  B&amp;W
                </button>
                <button
                  type="button"
                  className={`stock-pill ${filmStyle === 'natural' ? 'active' : ''}`}
                  onClick={() => setFilmStyle('natural')}
                >
                  Natural
                </button>
              </div>

              <div className="quick-toggles">
                <button
                  type="button"
                  className={`mini-toggle ${dateStamp ? 'active' : ''}`}
                  onClick={() => setDateStamp((d) => !d)}
                  title="Toggle classic amber date stamp"
                >
                  &apos;{String(new Date().getFullYear()).slice(-2)}
                </button>

                {camState.status === 'live' && (
                  <button
                    type="button"
                    className={`mini-toggle ${zoom > 1 ? 'active' : ''}`}
                    onClick={cycleZoom}
                    title="Optical crop zoom"
                  >
                    {zoom}×
                  </button>
                )}

                <button
                  type="button"
                  className={`mini-toggle ${flashMode !== 'off' ? 'active' : ''}`}
                  onClick={cycleFlash}
                  title="Flash mode"
                >
                  {flashMode === 'off' ? <ZapOff size={12} /> : <Zap size={12} />}
                  <span>{flashMode === 'off' ? 'Off' : flashMode === 'torch' ? 'LED' : 'Flash'}</span>
                </button>
              </div>
            </div>

            {/* Tactile Shutter Deck */}
            <div className="shutter-deck">
              <div className="deck-side-left">
                <button
                  type="button"
                  className="roll-tray-btn"
                  onClick={() => setShowRollSheet(true)}
                  title="View your exposed film roll status"
                >
                  <span className="roll-tray-count">
                    {totalExposed}/{maxShots}
                  </span>
                  <span style={{ color: 'var(--cam-muted)' }}>ROLL</span>
                </button>

                <button
                  type="button"
                  className="deck-round-btn"
                  onClick={() => nativeInputRef.current?.click()}
                  title="Use phone's native HDR camera"
                  aria-label="Open native phone camera"
                >
                  <Camera size={19} />
                </button>
              </div>

              <button
                type="button"
                className="shutter-btn"
                onClick={() => void handleShutterPress()}
                disabled={winding || remainingShots <= 0}
                aria-label={`Take photo (${remainingShots} shots left)`}
              >
                <span className="shutter-inner">
                  {winding && <Film size={22} />}
                </span>
              </button>

              <div className="deck-side-right">
                <button
                  type="button"
                  className="deck-round-btn"
                  onClick={() => {
                    setZoom(1);
                    setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'));
                  }}
                  title="Flip front / rear camera"
                  aria-label="Flip camera"
                >
                  <RotateCcw size={19} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Bottom Sheet: Sign Your Film Roll */}
      {showSignSheet && (
        <div className="sheet-backdrop" onClick={() => setShowSignSheet(false)}>
          <div className="bottom-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 12,
              }}
            >
              <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 26 }}>
                Sign Your Film Roll
              </h3>
              <button
                type="button"
                className="icon-chip"
                onClick={() => setShowSignSheet(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>
            <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--cam-muted)' }}>
              Your photos are automatically grouped into your personal POV folder in{' '}
              {coupleNames}&apos;s Drive.
            </p>
            <form onSubmit={(e) => void handleSaveGuestProfile(e, false)}>
              <input
                type="text"
                className="dark-input"
                placeholder="Your name (required)"
                value={nameInput}
                onChange={(e) => {
                  setNameInput(e.target.value);
                  if (nameError) setNameError(null);
                }}
                maxLength={60}
                minLength={2}
                required
                autoFocus
              />
              {nameError && (
                <div className="checkin-error" role="alert">
                  {nameError}
                </div>
              )}
              <textarea
                rows={3}
                className="dark-textarea"
                placeholder="Optional note or wish for the couple…"
                value={noteInput}
                onChange={(e) => setNoteInput(e.target.value)}
                maxLength={280}
              />
              <div style={{ display: 'flex', gap: 10 }}>
                <button
                  type="submit"
                  className="gold-btn"
                  style={{ flex: 1 }}
                  disabled={savingProfile}
                >
                  {savingProfile ? 'Saving…' : 'Save Name'}
                </button>
                {uploadedCount > 0 && !rollExhausted && (
                  <button
                    type="button"
                    className="ghost-dark-btn"
                    onClick={(e) => void handleSaveGuestProfile(e, true)}
                    disabled={savingProfile}
                  >
                    Finish Early
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Bottom Sheet: Current Film Roll & Drive Upload Status */}
      {showRollSheet && (
        <div className="sheet-backdrop" onClick={() => setShowRollSheet(false)}>
          <div className="bottom-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 12,
              }}
            >
              <div>
                <h3 style={{ margin: 0, fontFamily: 'var(--font-serif)', fontSize: 25 }}>
                  Roll #{String(guest?.rollNumber ?? 1).padStart(2, '0')} · {totalExposed}/{maxShots}{' '}
                  Exposed
                </h3>
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--cam-muted)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    marginTop: 2,
                  }}
                >
                  <Cloud size={13} color="#eccb8a" />
                  <span>
                    {driveMode !== 'local-only'
                      ? 'Auto-uploading straight to Google Drive'
                      : 'Auto-uploading to Wedding Drive'}
                  </span>
                </div>
              </div>
              <button
                type="button"
                className="icon-chip"
                onClick={() => setShowRollSheet(false)}
                aria-label="Close"
              >
                <X size={16} />
              </button>
            </div>

            <div className="filmstrip-grid" style={{ marginBottom: 14 }}>
              {Array.from({ length: maxShots }).map((_, i) => {
                const frameNum = i + 1;
                const photo = photos.find((p) => p.shotNumber === frameNum);
                const pending = !photo
                  ? queuedShots.find((q) => q.localShotNumber === frameNum)
                  : undefined;

                return (
                  <div
                    key={frameNum}
                    className={`filmstrip-cell ${photo && !canPreview ? 'darkroom-locked' : ''}`}
                  >
                    {photo && canPreview && (photo.url || photo.driveFileId) ? (
                      <PhotoImg photo={photo} alt={`Frame ${frameNum}`} guestId={guest?.guestId} />
                    ) : photo ? (
                      <>
                        <Lock size={13} color="#f29f58" />
                        <span className="filmstrip-num">#{String(frameNum).padStart(2, '0')}</span>
                      </>
                    ) : pending ? (
                      <>
                        <Upload size={13} color="#f29f58" />
                        <span className="filmstrip-num">SYNC</span>
                      </>
                    ) : (
                      <span className="filmstrip-num" style={{ opacity: 0.35 }}>
                        {String(frameNum).padStart(2, '0')}
                      </span>
                    )}
                    {photo && (
                      <span
                        className={`filmstrip-status-dot ${
                          photo.driveStatus === 'synced'
                            ? ''
                            : photo.driveStatus === 'error'
                              ? 'error'
                              : 'local'
                        }`}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <p style={{ fontSize: 12.5, color: 'var(--cam-muted)', lineHeight: 1.5, marginTop: 0 }}>
              {canPreview
                ? 'Your exposed shots appear above as they develop.'
                : 'Just like real disposable film, photos stay safely developing in the darkroom until the couple unlocks the Wedding POV Reveal.'}
            </p>

            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="gold-btn"
                style={{ flex: 1 }}
                onClick={() => {
                  setShowRollSheet(false);
                  setShowSignSheet(true);
                }}
              >
                <User size={15} />
                {guest?.guestName ? 'Edit Name / Note' : 'Sign Your Roll'}
              </button>
              <button
                type="button"
                className="ghost-dark-btn"
                onClick={() => {
                  setShowRollSheet(false);
                  onNavigate('/gallery');
                }}
              >
                <Images size={15} />
                POV Gallery
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
