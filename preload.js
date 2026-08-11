const { contextBridge, ipcRenderer, clipboard } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  minimize: () => ipcRenderer.send('window:minimize'),
  maximize: () => ipcRenderer.send('window:maximize'),
  close: () => ipcRenderer.send('window:close'),
  copyText: (text) => clipboard.writeText(String(text == null ? '' : text)),
  javaStatus: () => ipcRenderer.invoke('java:status'),
  javaList: () => ipcRenderer.invoke('java:list'),
  getVersions: () => ipcRenderer.invoke('versions:list'),
  getLoaderVersions: (loader) => ipcRenderer.invoke('loader:versions', loader),
  openFolder: (versionId, loader) => ipcRenderer.invoke('folder:open', versionId, loader),
  launchGame: (options) => ipcRenderer.invoke('launch-game', options),
  onLaunchProgress: (callback) => {
    ipcRenderer.on('launch-progress', (_event, data) => callback(data));
  },
  consoleOpen: () => ipcRenderer.invoke('console:open'),
  consoleClose: () => ipcRenderer.invoke('console:close'),
  consoleLine: () => ipcRenderer.invoke('console:line'),
  consoleCommand: (line) => ipcRenderer.invoke('console:command', line),
  gameKill: () => ipcRenderer.invoke('game:kill'),
  onConsoleLine: (callback) => {
    ipcRenderer.on('mc-console', (_event, data) => callback(data));
  },
  onLaunchEvent: (callback) => {
    ipcRenderer.on('launch-console-event', (_event, data) => callback(data));
  },
  packsList: () => ipcRenderer.invoke('packs:list'),
  packsCreate: (entry) => ipcRenderer.invoke('packs:create', entry),
  packsDelete: (id) => ipcRenderer.invoke('packs:delete', id),
  packsOpenFolder: (id, which) => ipcRenderer.invoke('packs:openFolder', id, which),
  packsLaunch: (id) => ipcRenderer.invoke('packs:launch', id),

  configGet: () => ipcRenderer.invoke('config:get'),
  configSet: (patch) => ipcRenderer.invoke('config:set', patch),

  modsSearch: (opts) => ipcRenderer.invoke('mods:search', opts),
  modsVersions: (provider, modId, opts) => ipcRenderer.invoke('mods:versions', provider, modId, opts),
  modsInstall: (packId, file) => ipcRenderer.invoke('mods:install', packId, file),
  modsInstalled: (packId) => ipcRenderer.invoke('mods:installed', packId),
  modsDelete: (packId, name) => ipcRenderer.invoke('mods:delete', packId, name),
  newsGet: () => ipcRenderer.invoke('news:get'),
  modsTrending: (opts) => ipcRenderer.invoke('mods:trending', opts),
  openExternal: (url) => ipcRenderer.invoke('open:external', url),
  saveLog: (text) => ipcRenderer.invoke('console:saveLog', text),

  accountsList: () => ipcRenderer.invoke('accounts:list'),
  accountsCreateOffline: (username) => ipcRenderer.invoke('accounts:createOffline', username),
  accountsElybyLogin: (username, password) => ipcRenderer.invoke('accounts:elybyLogin', username, password),
  accountsDelete: (id) => ipcRenderer.invoke('accounts:delete', id),
  accountsSelect: (account) => ipcRenderer.invoke('accounts:select', account),
  accountsReadSiteSession: () => ipcRenderer.invoke('accounts:readSiteSession'),
  accountsImportSite: (session) => ipcRenderer.invoke('accounts:importSite', session)
});