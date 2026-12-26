const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('gf', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (c) => ipcRenderer.invoke('save-config', c),
  winControl: (a) => ipcRenderer.invoke('win-control', a),
  openFile: (p) => ipcRenderer.invoke('open-file', p),
  openDownloads: () => ipcRenderer.invoke('open-downloads'),
  pickWallpaper: () => ipcRenderer.invoke('pick-wallpaper'),
  translateText: (t) => ipcRenderer.invoke('translate-text', t),
  importBrowserBookmarks: (b) => ipcRenderer.invoke('import-browser-bookmarks', b),
  importPasswordsCsv: () => ipcRenderer.invoke('import-passwords-csv'),
  getExtensions: () => ipcRenderer.invoke('get-extensions'),
  removeExtension: (id) => ipcRenderer.invoke('remove-extension', id),
  installExtFolder: () => ipcRenderer.invoke('install-ext-folder'),
  installExtWebstore: (u) => ipcRenderer.invoke('install-ext-webstore', u),
  installUblockGithub: () => ipcRenderer.invoke('install-ublock-github'),
  onDownload: (cb) => ipcRenderer.on('download-update', (e, data) => cb(data))
});
