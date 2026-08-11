const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const mc = require('./mc.js');

let mainWindow;
let consoleWindow = null;
let minecraftProcess = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 700,
    minWidth: 900,
    minHeight: 600,
    frame: false,
    backgroundColor: '#f9f9f9',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile('index.html');
}

function createConsoleWindow() {
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    consoleWindow.focus();
    return consoleWindow;
  }
  consoleWindow = new BrowserWindow({
    width: 860,
    height: 540,
    minWidth: 600,
    minHeight: 300,
    frame: false,
    backgroundColor: '#10141c',
    icon: path.join(__dirname, 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  consoleWindow.loadFile('console.html');
  consoleWindow.on('closed', () => { consoleWindow = null; });
  return consoleWindow;
}

const send = (channel, data) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, data);
  }
  if (consoleWindow && !consoleWindow.isDestroyed()) {
    consoleWindow.webContents.send(channel, data);
  }
};

const launchConsoleEvents = (data) => {
  send('launch-console-event', data);
};

ipcMain.on('window:minimize', () => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  if (win) win.minimize();
});
ipcMain.on('window:maximize', () => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  if (!win) return;
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
});
ipcMain.on('window:close', () => {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  if (win) win.close();
});

ipcMain.handle('java:status', () => {
  const java = mc.findJava();
  return java ? { found: true, path: java.path, version: java.version } : { found: false };
});

ipcMain.handle('java:list', () => {
  const list = mc.findAllJava();
  return { ok: true, java: list.map((j) => ({ path: j.path, version: j.version, major: j.major })) };
});

ipcMain.handle('versions:list', async () => {
  try {
    const { list, latest } = await mc.getVersionList();
    return { ok: true, versions: list, latest };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('loader:versions', async (event, loader) => {
  try {
    return await mc.getSupportedVersions(loader || 'vanilla');
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('console:open', () => {
  createConsoleWindow();
  return { ok: true };
});

ipcMain.handle('console:close', () => {
  if (consoleWindow && !consoleWindow.isDestroyed()) consoleWindow.close();
  return { ok: true };
});

ipcMain.handle('console:line', () => {
  createConsoleWindow();
  return { ok: true };
});

ipcMain.handle('folder:open', async (event, versionId, loader) => {
  try {
    const root = mc.launcherRoot();
    const base = versionId ? path.join(root, 'versions', versionId, 'game') : root;
    const isModded = loader && loader !== 'vanilla';
    const dir = isModded ? path.join(base, 'mods') : base;
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true, folder: isModded ? 'mods' : 'game' };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('launch-game', async (event, opts) => {
  if (minecraftProcess) {
    return { ok: false, error: 'Игра уже запущена' };
  }
  if (opts && opts.account) {
    currentAccount = (opts.account.id ? mc.getAccount(opts.account.id) : null) || opts.account;
  }
  console.log('launch request:', opts);

  const onProgress = (data) => {
    launchConsoleEvents(data);
    send('launch-progress', data);
  };

  try {
    const child = await mc.launchMinecraft(opts, onProgress);
    minecraftProcess = child;
    attachConsole(child);
    return { ok: true };
  } catch (err) {
    minecraftProcess = null;
    return { ok: false, error: String(err.message || err) };
  }
});

function attachConsole(child) {
  if (child.stdout) {
    child.stdout.on('data', (d) => send('mc-console', d.toString()));
  }
  if (child.stderr) {
    child.stderr.on('data', (d) => send('mc-console', d.toString()));
  }
  if (child.stdin) {
    // keep open
  }
  child.on('close', () => {
    minecraftProcess = null;
    send('launch-progress', { type: 'exited' });
    send('mc-console', null);
  });
}

ipcMain.handle('console:command', (event, line) => {
  if (minecraftProcess && minecraftProcess.stdin && minecraftProcess.stdin.writable) {
    minecraftProcess.stdin.write(String(line) + '\n');
    return { ok: true };
  }
  return { ok: false, error: 'Игра не запущена' };
});

ipcMain.handle('console:saveLog', async (event, text) => {
  const parent = BrowserWindow.getFocusedWindow() || mainWindow;
  const winArg = (parent && !parent.isDestroyed()) ? parent : undefined;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const { canceled, filePath } = await dialog.showSaveDialog(winArg, {
    title: 'Сохранить лог',
    defaultPath: path.join(app.getPath('documents'), 'mc-log-' + stamp + '.log'),
    filters: [
      { name: 'Лог-файл', extensions: ['log', 'txt'] },
      { name: 'Все файлы', extensions: ['*'] }
    ]
  });
  if (canceled || !filePath) return { ok: false, canceled: true };
  try {
    fs.writeFileSync(filePath, String(text == null ? '' : text), 'utf-8');
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('news:get', async () => {
  try { return { ok: true, news: await mc.getNews() }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('open:external', (event, url) => {
  const target = String(url || '').trim();
  if (/^https?:\/\//i.test(target)) { shell.openExternal(target); return { ok: true }; }
  return { ok: false, error: 'Недопустимый адрес' };
});

ipcMain.handle('mods:trending', async (event, opts) => {
  try { return { ok: true, mods: await mc.getTrendingMods(opts || {}) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('game:kill', () => {
  if (minecraftProcess) {
    try {
      minecraftProcess.kill('SIGKILL');
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }
  return { ok: false, error: 'Игра не запущена' };
});

/* ---------- Modpacks (сборки) ---------- */

ipcMain.handle('packs:list', () => {
  return { ok: true, packs: mc.listModpacks() };
});

ipcMain.handle('packs:create', (event, entry) => {
  try {
    const pack = mc.createModpack(entry || {});
    return { ok: true, pack };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('packs:delete', (event, id) => {
  const ok = mc.deleteModpack(id);
  return { ok, error: ok ? null : 'Не удалось удалить' };
});

ipcMain.handle('packs:openFolder', async (event, id, which) => {
  try {
    const root = mc.launcherRoot();
    const dir = path.join(root, 'modpacks', id, which === 'mods' ? 'mods' : '');
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    return err ? { ok: false, error: err } : { ok: true };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('packs:launch', async (event, id) => {
  const pack = mc.findModpack(id);
  if (!pack) return { ok: false, error: 'Сборка не найдена' };
  if (minecraftProcess) return { ok: false, error: 'Игра уже запущена' };

  const onProgress = (data) => {
    launchConsoleEvents(data);
    send('launch-progress', data);
  };

  try {
    const child = await mc.launchMinecraft({
      username: pack.username || 'Steve',
      account: currentAccount || null,
      version: pack.version,
      loader: pack.loader,
      ram: pack.ram,
      resolution: parseResolution(pack.resolution),
      javaPath: pack.javaPath || null,
      instanceDir: path.join('modpacks', pack.id)
    }, onProgress);
    minecraftProcess = child;
    attachConsole(child);
    return { ok: true, pack };
  } catch (err) {
    minecraftProcess = null;
    return { ok: false, error: String(err.message || err) };
  }
});

/* ---------- Config ---------- */

let currentAccount = null;
function getAccount() {
  return currentAccount || null;
}

ipcMain.handle('config:get', () => ({ ok: true, config: mc.getConfig() }));

ipcMain.handle('config:set', (event, patch) => {
  try { return { ok: true, config: mc.setConfig(patch || {}) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

/* ---------- Mod catalog (Modrinth / CurseForge) ---------- */

ipcMain.handle('mods:search', async (event, opts) => {
  try { return { ok: true, mods: await mc.searchMods(opts || {}) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('mods:versions', async (event, provider, modId, opts) => {
  try { return { ok: true, versions: await mc.modVersions(provider, modId, opts || {}) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('mods:install', async (event, packId, file) => {
  try {
    const name = (file && file.filename) || '';
    const onProgress = (received, total) => {
      const pct = total > 0 ? Math.min(99, Math.round(100 * received / total)) : 0;
      launchConsoleEvents({ type: 'progress', percentage: pct, text: 'Установка мода ' + name + ' (' + pct + '%)' });
    };
    return await mc.installModToPack(packId, file || {}, onProgress);
  } catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('mods:installed', (event, packId) => {
  return { ok: true, mods: mc.listInstalledMods(packId) };
});

ipcMain.handle('mods:delete', (event, packId, name) => {
  return { ok: mc.deleteInstalledMod(packId, name) };
});

/* ---------- Accounts (offline + Ely.by) ---------- */

ipcMain.handle('accounts:list', () => {
  return { ok: true, accounts: mc.listAccounts() };
});

ipcMain.handle('accounts:createOffline', (event, username) => {
  try { return { ok: true, account: mc.createOfflineAccount(username) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('accounts:elybyLogin', async (event, username, password) => {
  try {
    const account = await mc.elybyAuthenticate(username, password);
    currentAccount = account;
    return { ok: true, account };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('accounts:delete', (event, id) => {
  try { return { ok: mc.removeAccount(id) }; }
  catch (err) { return { ok: false, error: String(err.message || err) }; }
});

ipcMain.handle('accounts:select', (event, account) => {
  if (account && account.id) {
    currentAccount = mc.getAccount(account.id) || account;
  } else {
    currentAccount = account || null;
  }
  return { ok: true };
});

ipcMain.handle('accounts:readSiteSession', () => {
  try {
    const candidates = [
      path.join(path.dirname(process.execPath), 'launcher_account.json'),
      path.join(path.dirname(app.getPath('exe')), 'launcher_account.json'),
      path.join(process.cwd(), 'launcher_account.json')
    ];
    for (const p of candidates) {
      if (fs.existsSync(p)) {
        return { ok: true, session: JSON.parse(fs.readFileSync(p, 'utf-8')), path: p };
      }
    }
    return { ok: false };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

ipcMain.handle('accounts:importSite', (event, session) => {
  try {
    const account = mc.importSiteAccount(session || null);
    if (!account) return { ok: false, error: 'Не удалось импортировать аккаунт' };
    currentAccount = account;
    return { ok: true, account };
  } catch (err) {
    return { ok: false, error: String(err.message || err) };
  }
});

function parseResolution(str) {
  const m = String(str).match(/(\d+)\s*x\s*(\d+)/);
  if (!m) return { fullscreen: true };
  return { width: +m[1], height: +m[2] };
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});