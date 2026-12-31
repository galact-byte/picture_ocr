const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('assetOcr', bytes => ipcRenderer.invoke('assets:ocr', bytes));
contextBridge.exposeInMainWorld('evidenceUpdater', {
  getState: () => ipcRenderer.invoke('updates:get-state'),
  check: () => ipcRenderer.invoke('updates:check'),
  download: () => ipcRenderer.invoke('updates:download'),
  cancel: () => ipcRenderer.invoke('updates:cancel'),
  install: () => ipcRenderer.invoke('updates:install'),
  lastResult: () => ipcRenderer.invoke('updates:last-result'),
  onState: listener => {
    const wrapped = (_event, state) => listener(state);
    ipcRenderer.on('updates:state', wrapped);
    return () => ipcRenderer.removeListener('updates:state', wrapped);
  },
  onReadinessRequest: listener => {
    const wrapped = (_event, nonce) => ipcRenderer.send('updates:probe-result', nonce, listener() === true);
    ipcRenderer.on('updates:probe', wrapped);
    return () => ipcRenderer.removeListener('updates:probe', wrapped);
  },
});

contextBridge.exposeInMainWorld('evidenceLan', {
  startSession: (snapshot, selectedAddress) => ipcRenderer.invoke('lan:start-session', snapshot, selectedAddress),
  stopSession: () => ipcRenderer.invoke('lan:stop-session'),
  updateSession: (snapshot) => ipcRenderer.invoke('lan:update-session', snapshot),
  getStatus: () => ipcRenderer.invoke('lan:get-status'),
  onImage: (listener) => {
    const wrappedListener = (_event, payload) => listener(payload);
    ipcRenderer.on('lan:image', wrappedListener);
    return () => ipcRenderer.removeListener('lan:image', wrappedListener);
  },
  confirmImageSaved: (requestId, outcome) => ipcRenderer.send('lan:image-saved', requestId, outcome),
});

// 未完成写入计数同步给主进程：Electron 下浏览器级 beforeunload 不弹确认框，必须由主进程拦截 close。
contextBridge.exposeInMainWorld('evidenceWrites', {
  setPendingWrites: (pending) => ipcRenderer.send('writes:pending', pending),
});

contextBridge.exposeInMainWorld('evidenceData', {
  getBackupRecovery: () => ipcRenderer.invoke('data:get-backup-recovery'),
  completeBackupRecovery: () => ipcRenderer.invoke('data:complete-backup-recovery'),
  getLocation: () => ipcRenderer.invoke('data:get-location'),
  confirmMigrationRead: () => ipcRenderer.invoke('data:confirm-migration-read'),
  chooseLocation: () => ipcRenderer.invoke('data:choose-location'),
  resetLocation: () => ipcRenderer.invoke('data:reset-location'),
  deleteBackup: () => ipcRenderer.invoke('data:delete-backup'),
  relaunch: () => ipcRenderer.invoke('data:relaunch'),
});

contextBridge.exposeInMainWorld('evidenceBackup', {
  reportExitState: state => ipcRenderer.send('backup:exit-state', state),
  closeAfterReminder: () => ipcRenderer.invoke('backup:close-approved'),
  onCloseRequest: listener => { const handler = () => listener(); ipcRenderer.on('backup:confirm-close', handler); return () => ipcRenderer.removeListener('backup:confirm-close', handler); },
  onCloseCancelled: listener => { const handler = () => listener(); ipcRenderer.on('backup:close-cancelled', handler); return () => ipcRenderer.removeListener('backup:close-cancelled', handler); },
  getDirectory: libraryId => ipcRenderer.invoke('backup:get-dir', libraryId),
  readPreferences: libraryId => ipcRenderer.invoke('backup:read-preferences', libraryId),
  writePreferences: (libraryId, config, expectedRevision) => ipcRenderer.invoke('backup:write-preferences', libraryId, config, expectedRevision),
  chooseDirectory: libraryId => ipcRenderer.invoke('backup:choose-dir', libraryId),
  exists: (targetId, name) => ipcRenderer.invoke('backup:exists', targetId, name),
  writeFile: (targetId, name, bytes) => ipcRenderer.invoke('backup:write', targetId, name, bytes),
  readFile: (targetId, name) => ipcRenderer.invoke('backup:read', targetId, name),
  readCatalog: targetId => ipcRenderer.invoke('backup:read-index', targetId),
  writeCatalog: (targetId, catalog, expectedChecksum) => ipcRenderer.invoke('backup:write-index', targetId, catalog, expectedChecksum),
  removeFile: (targetId, name) => ipcRenderer.invoke('backup:remove', targetId, name),
});

contextBridge.exposeInMainWorld('evidenceArchive', {
  chooseDirectory: () => ipcRenderer.invoke('archive:choose-dir'),
  exists: (targetId, name) => ipcRenderer.invoke('archive:exists', targetId, name),
  writeFile: (targetId, name, bytes) => ipcRenderer.invoke('archive:write', targetId, name, bytes),
  readFile: (targetId, name) => ipcRenderer.invoke('archive:read', targetId, name),
  diskFree: () => ipcRenderer.invoke('archive:disk-free'),
});
