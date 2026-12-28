import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type {
  DriveSyncStatus,
  EventConfig,
  FilmStyle,
  GuestRoll,
  PhotoRecord,
} from "../shared/types.js";

export interface StoredSecrets {
  appsScriptSecret: string;
  googleRefreshToken: string;
}

export interface StoredPhoto extends PhotoRecord {
  clientShotId?: string;
}

export interface DatabaseState {
  config: EventConfig;
  secrets: StoredSecrets;
  nextRollNumber: number;
  guests: Record<string, GuestRoll>;
  photos: StoredPhoto[];
}

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve(process.cwd(), "data");
export const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
const DB_PATH = path.join(DATA_DIR, "wedding-db.json");

function defaultState(): DatabaseState {
  const now = new Date().toISOString();
  const today = new Date().toISOString().slice(0, 10);
  return {
    config: {
      coupleNames: "Andrei & Ysabel",
      eventDate: today,
      eventSubtitle: "Capture our wedding through your eyes",
      maxShotsPerGuest: 10,
      revealUnlocked: false,
      revealMessage:
        "Our disposable film rolls are developing in the darkroom. Check back tomorrow morning when we unlock the Wedding POV Gallery!",
      allowGuestPreviewBeforeReveal: false,
      defaultFilmStyle: "kodak",
      dateStampEnabled: true,
      publicBaseUrl: process.env.PUBLIC_BASE_URL?.trim() || "",
      driveFolderName: "Wedding POV Film Rolls",
      driveFolderId: process.env.GOOGLE_DRIVE_FOLDER_ID?.trim() || "",
      driveFolderUrl: process.env.GOOGLE_DRIVE_FOLDER_ID?.trim()
        ? `https://drive.google.com/drive/folders/${process.env.GOOGLE_DRIVE_FOLDER_ID.trim()}`
        : "",
      appsScriptUrl: process.env.GOOGLE_APPS_SCRIPT_URL?.trim() || "",
      appsScriptSecretConfigured: Boolean(
        process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim(),
      ),
      createdAt: now,
      updatedAt: now,
    },
    secrets: {
      appsScriptSecret: process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim() || "",
      googleRefreshToken: process.env.GOOGLE_REFRESH_TOKEN?.trim() || "",
    },
    nextRollNumber: 1,
    guests: {},
    photos: [],
  };
}

export function sanitizeSegment(value: string, fallback = "Guest"): string {
  const cleaned = value
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 48);
  return cleaned || fallback;
}

export function formatRollFolderName(
  rollNumber: number,
  guestName: string,
): string {
  const padded = String(rollNumber).padStart(2, "0");
  const safeName = sanitizeSegment(guestName, `Guest ${padded}`);
  return `Roll-${padded}_${safeName.replace(/\s+/g, "-")}`;
}

export function formatDriveSubfolderName(
  rollNumber: number,
  guestName: string,
): string {
  const padded = String(rollNumber).padStart(2, "0");
  const cleanName = guestName.trim() || `Guest #${padded}`;
  return `Roll ${padded} - ${sanitizeSegment(cleanName, `Guest ${padded}`)}`;
}

class WeddingStore {
  private state: DatabaseState | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  async init(): Promise<void> {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.mkdir(UPLOADS_DIR, { recursive: true });

    try {
      const raw = await fs.readFile(DB_PATH, "utf8");
      const parsed = JSON.parse(raw) as Partial<DatabaseState>;
      const base = defaultState();
      this.state = {
        ...base,
        ...parsed,
        config: {
          ...base.config,
          ...(parsed.config || {}),
        },
        secrets: {
          ...base.secrets,
          ...(parsed.secrets || {}),
        },
        guests: parsed.guests || {},
        photos: Array.isArray(parsed.photos) ? parsed.photos : [],
      };
      // Sync env overrides if not already set in DB
      if (
        !this.state.config.appsScriptUrl &&
        process.env.GOOGLE_APPS_SCRIPT_URL?.trim()
      ) {
        this.state.config.appsScriptUrl =
          process.env.GOOGLE_APPS_SCRIPT_URL.trim();
      }
      if (
        !this.state.secrets.appsScriptSecret &&
        process.env.GOOGLE_APPS_SCRIPT_SECRET?.trim()
      ) {
        this.state.secrets.appsScriptSecret =
          process.env.GOOGLE_APPS_SCRIPT_SECRET.trim();
      }
      if (
        !this.state.secrets.googleRefreshToken &&
        process.env.GOOGLE_REFRESH_TOKEN?.trim()
      ) {
        this.state.secrets.googleRefreshToken =
          process.env.GOOGLE_REFRESH_TOKEN.trim();
      }
      if (
        !this.state.config.driveFolderId &&
        process.env.GOOGLE_DRIVE_FOLDER_ID?.trim()
      ) {
        this.state.config.driveFolderId =
          process.env.GOOGLE_DRIVE_FOLDER_ID.trim();
        this.state.config.driveFolderUrl = `https://drive.google.com/drive/folders/${this.state.config.driveFolderId}`;
      }
      this.state.config.appsScriptSecretConfigured = Boolean(
        this.state.secrets.appsScriptSecret,
      );
    } catch {
      this.state = defaultState();
      await this.persist();
    }
  }

  private ensureState(): DatabaseState {
    if (!this.state) {
      throw new Error("WeddingStore not initialized");
    }
    return this.state;
  }

  private persist(): Promise<void> {
    const state = this.ensureState();
    const snapshot = JSON.stringify(state, null, 2);
    this.writeChain = this.writeChain
      .then(async () => {
        const tmpPath = `${DB_PATH}.${crypto.randomBytes(4).toString("hex")}.tmp`;
        await fs.writeFile(tmpPath, snapshot, "utf8");
        await fs.rename(tmpPath, DB_PATH);
      })
      .catch((err) => {
        console.error("[store] Failed to persist wedding-db.json:", err);
      });
    return this.writeChain;
  }

  getConfig(): EventConfig {
    return { ...this.ensureState().config };
  }

  getSecrets(): StoredSecrets {
    return { ...this.ensureState().secrets };
  }

  getStats(): {
    totalPhotos: number;
    totalGuests: number;
    completedRolls: number;
  } {
    const state = this.ensureState();
    const rolls = Object.values(state.guests);
    const activeGuests = rolls.filter((g) => g.shotCount > 0);
    const completedRolls = rolls.filter(
      (g) => g.completed || g.shotCount >= g.maxShots,
    );
    return {
      totalPhotos: state.photos.length,
      totalGuests: activeGuests.length,
      completedRolls: completedRolls.length,
    };
  }

  async updateConfig(
    patch: Partial<EventConfig> & {
      appsScriptSecret?: string;
      googleRefreshToken?: string;
    },
  ): Promise<EventConfig> {
    const state = this.ensureState();
    const { appsScriptSecret, googleRefreshToken, ...configPatch } = patch;

    if (typeof appsScriptSecret === "string") {
      state.secrets.appsScriptSecret = appsScriptSecret.trim();
      state.config.appsScriptSecretConfigured = Boolean(
        state.secrets.appsScriptSecret,
      );
    }
    if (typeof googleRefreshToken === "string") {
      state.secrets.googleRefreshToken = googleRefreshToken.trim();
    }

    // Strip keys whose value is undefined so partial PATCH updates never wipe existing fields
    const definedPatch: Partial<EventConfig> = {};
    for (const [key, value] of Object.entries(configPatch)) {
      if (value !== undefined) {
        (definedPatch as Record<string, unknown>)[key] = value;
      }
    }

    if (typeof definedPatch.maxShotsPerGuest === "number") {
      const clamped = Math.max(
        1,
        Math.min(50, Math.round(definedPatch.maxShotsPerGuest)),
      );
      definedPatch.maxShotsPerGuest = clamped;
      // Also update incomplete rolls that haven't exceeded the new cap
      for (const guest of Object.values(state.guests)) {
        if (!guest.completed) {
          guest.maxShots = Math.max(guest.shotCount, clamped);
        }
      }
    }

    state.config = {
      ...state.config,
      ...definedPatch,
      appsScriptSecretConfigured: Boolean(state.secrets.appsScriptSecret),
      updatedAt: new Date().toISOString(),
    };

    if (definedPatch.driveFolderId !== undefined) {
      state.config.driveFolderUrl = definedPatch.driveFolderId
        ? `https://drive.google.com/drive/folders/${definedPatch.driveFolderId}`
        : "";
    } else if (state.config.driveFolderId && !state.config.driveFolderUrl) {
      state.config.driveFolderUrl = `https://drive.google.com/drive/folders/${state.config.driveFolderId}`;
    }

    await this.persist();
    return { ...state.config };
  }

  async getOrCreateGuest(
    guestId?: string,
    guestName?: string,
  ): Promise<GuestRoll> {
    const state = this.ensureState();
    const cleanId =
      guestId && /^[a-zA-Z0-9_-]{8,64}$/.test(guestId)
        ? guestId
        : `gst_${crypto.randomBytes(9).toString("hex")}`;

    const existing = state.guests[cleanId];
    if (existing) {
      if (guestName && guestName.trim() && !existing.guestName) {
        existing.guestName = guestName.trim().slice(0, 60);
        existing.updatedAt = new Date().toISOString();
        await this.persist();
      }
      return { ...existing };
    }

    const now = new Date().toISOString();
    const rollNumber = state.nextRollNumber++;
    const roll: GuestRoll = {
      guestId: cleanId,
      rollNumber,
      guestName: guestName?.trim().slice(0, 60) || "",
      guestNote: "",
      shotCount: 0,
      maxShots: state.config.maxShotsPerGuest,
      completed: false,
      createdAt: now,
      updatedAt: now,
    };
    state.guests[cleanId] = roll;
    await this.persist();
    return { ...roll };
  }

  getGuest(guestId: string): GuestRoll | undefined {
    const g = this.ensureState().guests[guestId];
    return g ? { ...g } : undefined;
  }

  getAllGuests(): GuestRoll[] {
    return Object.values(this.ensureState().guests)
      .map((g) => ({ ...g }))
      .sort((a, b) => b.rollNumber - a.rollNumber);
  }

  async updateGuest(
    guestId: string,
    patch: Partial<
      Pick<
        GuestRoll,
        | "guestName"
        | "guestNote"
        | "completed"
        | "driveSubfolderId"
        | "maxShots"
      >
    >,
  ): Promise<GuestRoll | null> {
    const state = this.ensureState();
    const guest = state.guests[guestId];
    if (!guest) return null;

    if (typeof patch.guestName === "string") {
      guest.guestName = patch.guestName.trim().slice(0, 60);
      const displayName =
        guest.guestName ||
        `Guest #${String(guest.rollNumber).padStart(2, "0")}`;
      for (const photo of state.photos) {
        if (photo.guestId === guestId) {
          photo.guestName = displayName;
        }
      }
    }
    if (typeof patch.guestNote === "string") {
      guest.guestNote = patch.guestNote.trim().slice(0, 280);
    }
    if (typeof patch.completed === "boolean") {
      guest.completed = patch.completed;
    }
    if (typeof patch.driveSubfolderId === "string") {
      guest.driveSubfolderId = patch.driveSubfolderId;
    }
    if (typeof patch.maxShots === "number") {
      guest.maxShots = Math.max(
        guest.shotCount,
        Math.min(50, Math.round(patch.maxShots)),
      );
    }

    guest.updatedAt = new Date().toISOString();
    await this.persist();
    return { ...guest };
  }

  findPhotoByClientShotId(
    guestId: string,
    clientShotId: string,
  ): StoredPhoto | undefined {
    if (!clientShotId) return undefined;
    return this.ensureState().photos.find(
      (p) => p.guestId === guestId && p.clientShotId === clientShotId,
    );
  }

  getPhoto(photoId: string): StoredPhoto | undefined {
    const found = this.ensureState().photos.find((p) => p.id === photoId);
    return found ? { ...found } : undefined;
  }

  getPhotosByGuest(guestId: string): StoredPhoto[] {
    return this.ensureState()
      .photos.filter((p) => p.guestId === guestId)
      .sort((a, b) => a.shotNumber - b.shotNumber)
      .map((p) => ({ ...p }));
  }

  getAllPhotos(): StoredPhoto[] {
    return this.ensureState()
      .photos.slice()
      .sort(
        (a, b) =>
          new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime(),
      )
      .map((p) => ({ ...p }));
  }

  async addPhoto(input: {
    guestId: string;
    filmStyle: FilmStyle;
    caption?: string;
    buffer: Buffer;
    mimeType: string;
    width?: number;
    height?: number;
    capturedAt?: string;
    clientShotId?: string;
  }): Promise<{ photo: StoredPhoto; guest: GuestRoll; duplicate: boolean }> {
    const state = this.ensureState();
    let guest = state.guests[input.guestId];
    if (!guest) {
      await this.getOrCreateGuest(input.guestId);
      guest = state.guests[input.guestId];
    }

    if (input.clientShotId) {
      const existing = this.findPhotoByClientShotId(
        input.guestId,
        input.clientShotId,
      );
      if (existing) {
        return { photo: { ...existing }, guest: { ...guest }, duplicate: true };
      }
    }

    if (!guest.guestName || guest.guestName.trim().length < 2) {
      const err = new Error(
        "Please enter your name before capturing photos.",
      );
      (err as Error & { statusCode?: number }).statusCode = 400;
      throw err;
    }

    if (guest.shotCount >= guest.maxShots) {
      const err = new Error(
        `Film roll full (${guest.maxShots}/${guest.maxShots} shots used).`,
      );
      (err as Error & { statusCode?: number }).statusCode = 409;
      throw err;
    }

    const shotNumber = guest.shotCount + 1;
    const ext =
      input.mimeType === "image/png"
        ? "png"
        : input.mimeType === "image/webp"
          ? "webp"
          : "jpg";
    const photoId = `pov_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const folderName = formatRollFolderName(guest.rollNumber, guest.guestName);
    const filename = `POV_${String(shotNumber).padStart(2, "0")}_${photoId}.${ext}`;
    const folderPath = path.join(UPLOADS_DIR, folderName);
    await fs.mkdir(folderPath, { recursive: true });

    const fullPath = path.join(folderPath, filename);
    await fs.writeFile(fullPath, input.buffer);

    const relativePath = path.posix.join(folderName, filename);
    const now = new Date().toISOString();
    const displayName =
      guest.guestName || `Guest #${String(guest.rollNumber).padStart(2, "0")}`;

    const photo: StoredPhoto = {
      id: photoId,
      guestId: guest.guestId,
      rollNumber: guest.rollNumber,
      guestName: displayName,
      shotNumber,
      filmStyle: input.filmStyle,
      caption: (input.caption || "").trim().slice(0, 180),
      filename,
      relativePath,
      url: `/api/photos/${photoId}/image`,
      mimeType: input.mimeType || "image/jpeg",
      sizeBytes: input.buffer.byteLength,
      width: input.width,
      height: input.height,
      capturedAt: input.capturedAt || now,
      uploadedAt: now,
      driveStatus: "pending",
      clientShotId: input.clientShotId,
    };

    state.photos.push(photo);
    guest.shotCount = shotNumber;
    if (guest.shotCount >= guest.maxShots) {
      guest.completed = true;
    }
    guest.updatedAt = now;

    await this.persist();
    return { photo: { ...photo }, guest: { ...guest }, duplicate: false };
  }

  async updatePhotoDriveStatus(
    photoId: string,
    update: {
      driveStatus: DriveSyncStatus;
      driveFileId?: string;
      driveWebViewLink?: string;
      driveError?: string;
    },
  ): Promise<StoredPhoto | null> {
    const state = this.ensureState();
    const photo = state.photos.find((p) => p.id === photoId);
    if (!photo) return null;

    photo.driveStatus = update.driveStatus;
    if (update.driveFileId !== undefined)
      photo.driveFileId = update.driveFileId;
    if (update.driveWebViewLink !== undefined)
      photo.driveWebViewLink = update.driveWebViewLink;
    photo.driveError = update.driveError;

    await this.persist();
    return { ...photo };
  }

  async deletePhoto(photoId: string, refundShot = false): Promise<boolean> {
    const state = this.ensureState();
    const idx = state.photos.findIndex((p) => p.id === photoId);
    if (idx === -1) return false;

    const [removed] = state.photos.splice(idx, 1);
    const diskPath = path.join(UPLOADS_DIR, removed.relativePath);
    await fs.unlink(diskPath).catch(() => undefined);

    if (refundShot) {
      const guest = state.guests[removed.guestId];
      if (guest && guest.shotCount > 0) {
        guest.shotCount = Math.max(0, guest.shotCount - 1);
        guest.completed = guest.shotCount >= guest.maxShots;
        guest.updatedAt = new Date().toISOString();
      }
    }

    await this.persist();
    return true;
  }

  async resetGuestRoll(guestId: string): Promise<GuestRoll | null> {
    const state = this.ensureState();
    const guest = state.guests[guestId];
    if (!guest) return null;

    const toDelete = state.photos.filter((p) => p.guestId === guestId);
    for (const p of toDelete) {
      await fs
        .unlink(path.join(UPLOADS_DIR, p.relativePath))
        .catch(() => undefined);
    }
    state.photos = state.photos.filter((p) => p.guestId !== guestId);
    guest.shotCount = 0;
    guest.completed = false;
    guest.maxShots = state.config.maxShotsPerGuest;
    guest.updatedAt = new Date().toISOString();

    await this.persist();
    return { ...guest };
  }
}

export const store = new WeddingStore();
