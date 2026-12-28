import React, { useEffect, useState } from 'react';
import type { PhotoRecord } from '../../shared/types';
import { fetchPhotoDataUrl, isServerlessMode } from '../lib/api';

interface PhotoImgProps {
  photo: PhotoRecord;
  alt: string;
  adminToken?: string;
  guestId?: string;
  preferPrivateFetch?: boolean;
  loading?: 'lazy' | 'eager';
}

/**
 * Renders a wedding photo seamlessly across both Local Express mode and
 * Firebase + Google Drive Serverless mode (automatically loading private Drive
 * photos via authenticated base64 when Darkroom Reveal is locked, or falling
 * back if a Google Drive thumbnail fails to load).
 */
export const PhotoImg: React.FC<PhotoImgProps> = ({
  photo,
  alt,
  adminToken,
  guestId,
  preferPrivateFetch = false,
  loading = 'lazy',
}) => {
  const serverless = isServerlessMode();
  const shouldFetchImmediately = serverless && (preferPrivateFetch || !photo.url);

  const [src, setSrc] = useState<string>(shouldFetchImmediately ? '' : photo.url);
  const [triedFallback, setTriedFallback] = useState<boolean>(shouldFetchImmediately);

  useEffect(() => {
    let active = true;

    if (!serverless) {
      setSrc(photo.url);
      setTriedFallback(false);
      return;
    }

    if (preferPrivateFetch || !photo.url) {
      setTriedFallback(true);
      void fetchPhotoDataUrl(photo.id, { token: adminToken, guestId })
        .then((dataUrl) => {
          if (active) setSrc(dataUrl);
        })
        .catch(() => {
          if (active && photo.url) setSrc(photo.url);
        });
    } else {
      setSrc(photo.url);
      setTriedFallback(false);
    }

    return () => {
      active = false;
    };
  }, [photo.id, photo.url, serverless, preferPrivateFetch, adminToken, guestId]);

  const handleError = () => {
    if (!serverless || triedFallback) return;
    setTriedFallback(true);
    void fetchPhotoDataUrl(photo.id, { token: adminToken, guestId })
      .then((dataUrl) => setSrc(dataUrl))
      .catch(() => undefined);
  };

  if (!src) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: 'linear-gradient(145deg, #25201b 0%, #171411 100%)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'var(--font-mono)',
          fontSize: 10,
          color: '#a69c8e',
          letterSpacing: '0.08em',
        }}
      >
        LOADING…
      </div>
    );
  }

  return <img src={src} alt={alt} loading={loading} onError={handleError} />;
};
