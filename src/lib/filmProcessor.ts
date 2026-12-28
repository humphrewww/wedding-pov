import type { FilmStyle } from '../../shared/types';

export interface ProcessedFrame {
  blob: Blob;
  width: number;
  height: number;
  previewUrl: string;
}

const MAX_EDGE = 2048;
const JPEG_QUALITY = 0.88;

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const AudioCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtor) return null;
  if (!audioCtx) {
    audioCtx = new AudioCtor();
  }
  if (audioCtx.state === 'suspended') {
    void audioCtx.resume().catch(() => undefined);
  }
  return audioCtx;
}

/**
 * Tactile disposable-camera shutter snap + subtle mechanical film advance click.
 */
export function playShutterSound(muted: boolean): void {
  if (muted) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;

    // 1. Crisp leaf-shutter noise burst
    const bufferSize = Math.floor(ctx.sampleRate * 0.055);
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      const env = Math.pow(1 - i / bufferSize, 2.4);
      output[i] = (Math.random() * 2 - 1) * env * 0.5;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1950, now);
    filter.Q.setValueAtTime(1.1, now);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.45, now);
    gain.gain.exponentialRampToValueAtTime(0.01, now + 0.055);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(now);

    // 2. Mechanical spring "clack"
    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(420, now);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.045);

    const oscGain = ctx.createGain();
    oscGain.gain.setValueAtTime(0.18, now);
    oscGain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);

    osc.connect(oscGain);
    oscGain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);

    // 3. Soft thumbwheel advance clicks (3 tiny ticks)
    for (let tick = 0; tick < 3; tick++) {
      const t = now + 0.14 + tick * 0.055;
      const tickOsc = ctx.createOscillator();
      tickOsc.type = 'square';
      tickOsc.frequency.setValueAtTime(1100 + tick * 80, t);
      const tickGain = ctx.createGain();
      tickGain.gain.setValueAtTime(0.045, t);
      tickGain.gain.exponentialRampToValueAtTime(0.001, t + 0.018);
      tickOsc.connect(tickGain);
      tickGain.connect(ctx.destination);
      tickOsc.start(t);
      tickOsc.stop(t + 0.02);
    }
  } catch {
    // Ignore audio errors on restricted devices
  }
}

export function triggerHaptic(): void {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate([18, 35, 10]);
    }
  } catch {
    // iOS Safari ignores vibrate gracefully
  }
}

function clampByte(n: number): number {
  return n < 0 ? 0 : n > 255 ? 255 : n;
}

function applyFilmStock(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  filmStyle: FilmStyle,
  dateStamp: boolean
): void {
  if (filmStyle !== 'natural') {
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;
    const len = data.length;

    if (filmStyle === 'kodak') {
      // Warm disposable film look: golden highlights, slightly lifted warm shadows, soft organic grain
      for (let i = 0; i < len; i += 4) {
        let r = data[i];
        let g = data[i + 1];
        let b = data[i + 2];

        // Gentle S-curve contrast + warm highlight bias
        r = (r - 128) * 1.07 + 131;
        g = (g - 128) * 1.04 + 129;
        b = (b - 128) * 1.01 + 122;

        // Lifted film blacks
        r = r * 0.94 + 13;
        g = g * 0.95 + 10;
        b = b * 0.93 + 9;

        // Subtle luminance grain
        const grain = (Math.random() - 0.5) * 15;
        data[i] = clampByte(r + grain);
        data[i + 1] = clampByte(g + grain * 0.95);
        data[i + 2] = clampByte(b + grain * 0.9);
      }
      ctx.putImageData(imgData, 0, 0);

      // Subtle warm edge vignette & soft lens halation
      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.5,
        Math.min(width, height) * 0.34,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.72
      );
      grad.addColorStop(0, 'rgba(255, 224, 178, 0.03)');
      grad.addColorStop(0.7, 'rgba(35, 22, 12, 0.05)');
      grad.addColorStop(1, 'rgba(18, 12, 8, 0.30)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    } else if (filmStyle === 'bw') {
      // Ilford HP5-inspired silver halide monochrome
      for (let i = 0; i < len; i += 4) {
        const lum = data[i] * 0.299 + data[i + 1] * 0.587 + data[i + 2] * 0.114;
        let v = (lum - 128) * 1.18 + 130;
        v = v * 0.94 + 9;
        const grain = (Math.random() - 0.5) * 19;
        const c = clampByte(v + grain);
        data[i] = c;
        data[i + 1] = c;
        data[i + 2] = clampByte(c - 2);
      }
      ctx.putImageData(imgData, 0, 0);

      const grad = ctx.createRadialGradient(
        width * 0.5,
        height * 0.5,
        Math.min(width, height) * 0.35,
        width * 0.5,
        height * 0.5,
        Math.max(width, height) * 0.72
      );
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.32)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  }

  // Classic retro glowing orange quartz date stamp ('26 12 28)
  if (dateStamp) {
    const now = new Date();
    const yy = String(now.getFullYear()).slice(-2);
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const dd = String(now.getDate()).padStart(2, '0');
    const stamp = `'${yy}  ${mm}  ${dd}`;

    const fontSize = Math.max(18, Math.round(Math.min(width, height) * 0.036));
    const marginX = Math.round(width * 0.055);
    const marginY = Math.round(height * 0.055);

    ctx.save();
    ctx.font = `700 ${fontSize}px "JetBrains Mono", "Courier New", monospace`;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'bottom';

    // Amber LED glow
    ctx.shadowColor = 'rgba(255, 110, 20, 0.9)';
    ctx.shadowBlur = Math.round(fontSize * 0.45);
    ctx.fillStyle = 'rgba(255, 146, 56, 0.94)';
    ctx.fillText(stamp, width - marginX, height - marginY);

    // Core hot amber filament
    ctx.shadowBlur = 2;
    ctx.fillStyle = 'rgba(255, 208, 128, 0.92)';
    ctx.fillText(stamp, width - marginX, height - marginY);
    ctx.restore();
  }
}

function fitDimensions(srcW: number, srcH: number): { width: number; height: number } {
  if (srcW <= MAX_EDGE && srcH <= MAX_EDGE) {
    return { width: srcW, height: srcH };
  }
  const scale = MAX_EDGE / Math.max(srcW, srcH);
  return {
    width: Math.max(1, Math.round(srcW * scale)),
    height: Math.max(1, Math.round(srcH * scale)),
  };
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Failed to encode captured frame'));
      },
      'image/jpeg',
      JPEG_QUALITY
    );
  });
}

/**
 * Captures a frame directly from the live getUserMedia <video> element.
 */
export async function captureVideoFrame(
  video: HTMLVideoElement,
  options: {
    mirror: boolean;
    filmStyle: FilmStyle;
    dateStamp: boolean;
    zoom?: number;
  }
): Promise<ProcessedFrame> {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) {
    throw new Error('Camera feed not ready yet');
  }

  const zoom = Math.max(1, Math.min(3, options.zoom || 1));
  const cropW = vw / zoom;
  const cropH = vh / zoom;
  const sx = (vw - cropW) / 2;
  const sy = (vh - cropH) / 2;

  const { width, height } = fitDimensions(Math.round(cropW), Math.round(cropH));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  ctx.save();
  if (options.mirror) {
    // Un-mirror front selfie so text looks natural in the saved photo
    ctx.translate(width, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, width, height);
  ctx.restore();

  applyFilmStock(ctx, width, height, options.filmStyle, options.dateStamp);

  const blob = await canvasToBlob(canvas);
  const previewUrl = URL.createObjectURL(blob);
  return { blob, width, height, previewUrl };
}

/**
 * Processes an image File captured via the native Android/iOS camera (<input capture>).
 * Automatically respects EXIF orientation via createImageBitmap.
 */
export async function processCapturedFile(
  file: File,
  options: {
    filmStyle: FilmStyle;
    dateStamp: boolean;
  }
): Promise<ProcessedFrame> {
  let bitmap: ImageBitmap | null = null;
  let fallbackImg: HTMLImageElement | null = null;
  let srcW = 0;
  let srcH = 0;

  if (typeof createImageBitmap === 'function') {
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      srcW = bitmap.width;
      srcH = bitmap.height;
    } catch {
      bitmap = null;
    }
  }

  if (!bitmap) {
    const objectUrl = URL.createObjectURL(file);
    try {
      fallbackImg = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not decode captured photo'));
        img.src = objectUrl;
      });
      srcW = fallbackImg.naturalWidth;
      srcH = fallbackImg.naturalHeight;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  const { width, height } = fitDimensions(srcW, srcH);
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  if (bitmap) {
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
  } else if (fallbackImg) {
    ctx.drawImage(fallbackImg, 0, 0, width, height);
  }

  applyFilmStock(ctx, width, height, options.filmStyle, options.dateStamp);

  const blob = await canvasToBlob(canvas);
  const previewUrl = URL.createObjectURL(blob);
  return { blob, width, height, previewUrl };
}
