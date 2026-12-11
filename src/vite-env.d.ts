/// <reference types="vite/client" />

// 构建期注入的应用版本号（见 vite.config.ts 的 define）。
declare const __APP_VERSION__: string;
declare const __APP_BUILD_ID__: string;

interface LanCollectorItemSnapshot {
  id: string;
  label: string;
  required: boolean;
  imageCount: number;
}

interface LanCollectorAssetSnapshot {
  id: string;
  name: string;
  categoryId: string;
  items: LanCollectorItemSnapshot[];
}

interface LanCollectorSystem {
  projectId: string;
  title: string;
  categories: Array<{ id: string; name: string }>;
  assets: LanCollectorAssetSnapshot[];
}

interface LanCollectorSnapshot {
  uploadRecovery?: number;
  groupId: string | null;
  groupTitle: string;
  systems: LanCollectorSystem[];
}

interface LanImageUpload {
  sessionId?: string;
  attempt?: number;
  requestId: string;
  projectId: string;
  assetId: string;
  itemId: string;
  image: { fileName: string; data: string; mimeType: string };
}

interface LanAddress {
  name: string;
  address: string;
}

interface LanSessionStatus {
  running: boolean;
  url: string | null;
  addresses: LanAddress[];
}

interface DataLocationInfo {
  current: string;
  isDefault: boolean;
  defaultDir: string;
  startupWarning?: string;
  backup?: { dir: string; createdAt: number; preserve?: boolean; cleanupError?: string };
}

interface DataLocationChangeResult {
  changed: boolean;
  mode?: 'connect' | 'migrate';
  dataDir?: string;
  needRestart?: boolean;
  reason?: string;
  error?: string;
}

interface ArchiveDirectoryChoice {
  targetId: string;
  /** 所选目录完整路径。 */
  label: string;
  drive: string;
  dataDrive: string;
  sameDriveAsData: boolean;
}

interface BackupDirectoryChoice {
  targetId: string;
  label: string;
  libraryId: string;
  drive: string;
  sameDriveAsData: boolean;
}

interface DiskFreeInfo {
  drive: string;
  freeBytes: number;
  totalBytes: number;
}

interface DesktopUpdateState {
  host?: 'local-web' | 'hosted-web';
  status: 'idle' | 'unsupported' | 'checking' | 'current' | 'available' | 'downloading' | 'ready' | 'installing' | 'error';
  currentVersion: string;
  version?: string;
  message: string;
  size?: number;
  transferred?: number;
}

interface DesktopUpdaterBridge {
  getState: () => Promise<DesktopUpdateState>;
  check: () => Promise<DesktopUpdateState>;
  download: () => Promise<DesktopUpdateState>;
  cancel: () => Promise<void>;
  install: () => Promise<void>;
  lastResult: () => Promise<{ message: string; time: string; logPath: string } | null>;
  onState: (listener: (state: DesktopUpdateState) => void) => () => void;
  onReadinessRequest: (listener: () => boolean) => () => void;
}

interface Window {
  evidenceUpdater?: DesktopUpdaterBridge;
  evidenceBackup?: {
    reportExitState: (state: { busy: boolean; dirty: boolean }) => void;
    closeAfterReminder: () => Promise<void>;
    onCloseRequest: (listener: () => void) => () => void;
    onCloseCancelled: (listener: () => void) => () => void;
    readPreferences: (libraryId: string) => Promise<unknown>;
    writePreferences: (libraryId: string, config: unknown, expectedRevision: number) => Promise<unknown>;
    getDirectory: (libraryId: string) => Promise<BackupDirectoryChoice | null>;
    chooseDirectory: (libraryId: string) => Promise<BackupDirectoryChoice | null>;
    exists: (targetId: string, name: string) => Promise<boolean>;
    writeFile: (targetId: string, name: string, bytes: Uint8Array) => Promise<void>;
    readFile: (targetId: string, name: string) => Promise<Uint8Array>;
    readCatalog: (targetId: string) => Promise<unknown>;
    writeCatalog: (targetId: string, catalog: unknown, expectedChecksum: string) => Promise<unknown>;
    removeFile: (targetId: string, name: string) => Promise<void>;
  };
  evidenceArchive?: {
    chooseDirectory: () => Promise<ArchiveDirectoryChoice | null>;
    exists: (targetId: string, name: string) => Promise<boolean>;
    writeFile: (targetId: string, name: string, bytes: Uint8Array) => Promise<void>;
    readFile: (targetId: string, name: string) => Promise<Uint8Array>;
    diskFree: () => Promise<DiskFreeInfo>;
  };
  evidenceLan?: {
    startSession: (snapshot: LanCollectorSnapshot, selectedAddress?: string) => Promise<LanSessionStatus>;
    stopSession: () => Promise<LanSessionStatus>;
    updateSession: (snapshot: LanCollectorSnapshot) => Promise<LanSessionStatus>;
    getStatus: () => Promise<LanSessionStatus>;
    onImage: (listener: (upload: LanImageUpload) => void) => () => void;
    confirmImageSaved: (requestId: string, outcome: { success: boolean; message?: string; sessionId?: string; attempt?: number }) => void;
  };
  evidenceWrites?: {
    setPendingWrites: (pending: number) => void;
  };
  evidenceData?: {
    getBackupRecovery: () => Promise<{ from: string; to: string } | null>;
    completeBackupRecovery: () => Promise<void>;
    getLocation: () => Promise<DataLocationInfo>;
    confirmMigrationRead: () => Promise<{ cleaned: boolean; error?: string }>;
    chooseLocation: () => Promise<DataLocationChangeResult>;
    resetLocation: () => Promise<DataLocationChangeResult>;
    deleteBackup: () => Promise<{ deleted: boolean; error?: string }>;
    relaunch: () => Promise<void>;
  };
}
