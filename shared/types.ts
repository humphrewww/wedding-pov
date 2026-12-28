export type FilmStyle = 'kodak' | 'bw' | 'natural';

export type DriveMode =
  | 'google-oauth'
  | 'google-service-account'
  | 'apps-script'
  | 'local-only';

export type DriveSyncStatus = 'synced' | 'local_only' | 'pending' | 'error';

export interface EventConfig {
  coupleNames: string;
  eventDate: string;
  eventSubtitle: string;
  maxShotsPerGuest: number;
  revealUnlocked: boolean;
  revealMessage: string;
  allowGuestPreviewBeforeReveal: boolean;
  defaultFilmStyle: FilmStyle;
  dateStampEnabled: boolean;
  publicBaseUrl: string;
  driveFolderName: string;
  driveFolderId: string;
  driveFolderUrl: string;
  appsScriptUrl: string;
  appsScriptSecretConfigured: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GuestRoll {
  guestId: string;
  rollNumber: number;
  guestName: string;
  guestNote: string;
  shotCount: number;
  maxShots: number;
  completed: boolean;
  driveSubfolderId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PhotoRecord {
  id: string;
  guestId: string;
  rollNumber: number;
  guestName: string;
  shotNumber: number;
  filmStyle: FilmStyle;
  caption: string;
  filename: string;
  relativePath: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  capturedAt: string;
  uploadedAt: string;
  driveStatus: DriveSyncStatus;
  driveFileId?: string;
  driveWebViewLink?: string;
  driveError?: string;
}

export interface DriveStatusSummary {
  mode: DriveMode;
  configured: boolean;
  label: string;
  folderId?: string;
  folderUrl?: string;
  oauthAvailable: boolean;
  oauthConnected: boolean;
  appsScriptConfigured: boolean;
  serviceAccountConfigured: boolean;
  syncedCount: number;
  pendingCount: number;
  errorCount: number;
  totalPhotos: number;
}

export interface PublicEventState {
  config: Pick<
    EventConfig,
    | 'coupleNames'
    | 'eventDate'
    | 'eventSubtitle'
    | 'maxShotsPerGuest'
    | 'revealUnlocked'
    | 'revealMessage'
    | 'allowGuestPreviewBeforeReveal'
    | 'defaultFilmStyle'
    | 'dateStampEnabled'
  >;
  stats: {
    totalPhotos: number;
    totalGuests: number;
    completedRolls: number;
  };
  driveMode: DriveMode;
  driveConfigured: boolean;
}

export interface GalleryResponse {
  revealUnlocked: boolean;
  revealMessage: string;
  coupleNames: string;
  eventDate: string;
  stats: {
    totalPhotos: number;
    totalGuests: number;
    completedRolls: number;
  };
  rolls: Array<
    GuestRoll & {
      photos: PhotoRecord[];
    }
  >;
  photos: PhotoRecord[];
}
