const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('flowchipDesktop', {
  isDesktop: true,
  local: process.argv.includes('--flowchip-ipc') ? (frame) => ipcRenderer.invoke('fc:local', frame) : undefined,
  platform: process.platform,
  windowMinimize: () => ipcRenderer.invoke('fc:window-minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('fc:window-toggle-maximize'),
  windowIsMaximized: () => ipcRenderer.invoke('fc:window-is-maximized'),
  windowClose: () => ipcRenderer.invoke('fc:window-close'),
  onWindowMaximizedChange: (cb) => {
    const listener = (_ev, maximized) => cb(Boolean(maximized));
    ipcRenderer.on('fc:window-maximized', listener);
    return () => ipcRenderer.removeListener('fc:window-maximized', listener);
  },
  notify: (title, body) => ipcRenderer.invoke('fc:notify', { title, body }),
  saveFile: (defaultName, bytes) => ipcRenderer.invoke('fc:save-file', { defaultName, bytes }),
  openExternal: (url) => ipcRenderer.invoke('fc:open-external', url),
  getBackendUrl: () => ipcRenderer.invoke('fc:get-backend-url'),
  getBackendStatus: () => ipcRenderer.invoke('fc:get-backend-status'),
  retryBackend: () => ipcRenderer.invoke('fc:retry-backend'),
  getDataDir: () => ipcRenderer.invoke('fc:get-data-dir'),
  openDataDir: () => ipcRenderer.invoke('fc:open-data-dir'),
  chooseDataDir: () => ipcRenderer.invoke('fc:choose-data-dir'),
  onBackendStatusChange: (cb) => {
    const listener = (_ev, status) => cb(status);
    ipcRenderer.on('fc:backend-status', listener);
    return () => ipcRenderer.removeListener('fc:backend-status', listener);
  },
});
