var electronAPI = window.electronAPI;

const ACCENT_KEY = 'accent';
const UI_KEY = 'ui';
const USERNAME_KEY = 'username';
const RAM_KEY = 'ram';
const RES_KEY = 'res';
const VERSION_KEY = 'version';
const LOADER_KEY = 'loader';
const JAVA_KEY = 'javaPath';
const RAINBOW_KEY = 'rainbow';
const ANIM_KEY = 'anim';
const AUTO_CONSOLE_KEY = 'autoConsole';
const JVM_ARGS_KEY = 'jvmArgs';

const FALLBACK_VERSIONS = [
  { id: '1.21.1', type: 'release' },
  { id: '1.21', type: 'release' },
  { id: '1.20.6', type: 'release' },
  { id: '1.20.4', type: 'release' },
  { id: '1.19.4', type: 'release' },
  { id: '1.18.2', type: 'release' },
  { id: '1.17.1', type: 'release' },
  { id: '1.16.5', type: 'release' },
  { id: '1.12.2', type: 'release' },
  { id: '1.8.9', type: 'release' }
];

const TYPE_LABELS = { release: 'Стабильная', snapshot: 'Снимок', old_beta: 'Бета', old_alpha: 'Альфа' };

let allVersions = FALLBACK_VERSIONS;
let versions = allVersions;
let selectedVersion = null;
let supportedIds = null;

const $ = (sel) => document.querySelector(sel);

/* ---------- Navigation ---------- */
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.tab-page').forEach((p) => p.classList.remove('active'));
    $('#tab-' + btn.dataset.tab).classList.add('active');
    if (btn.dataset.tab === 'news') { loadNews(); loadTrendingMods(); }
  });
});

/* ---------- Window controls ---------- */
$('#btn-min').addEventListener('click', () => electronAPI.minimize());
$('#btn-max').addEventListener('click', () => electronAPI.maximize());
$('#btn-close').addEventListener('click', () => electronAPI.close());
$('#btn-console').addEventListener('click', () => electronAPI.consoleOpen());
$('#btn-show-console').addEventListener('click', () => electronAPI.consoleOpen());

/* ---------- Versions ---------- */
const list = $('#version-list');

function renderVersions(filter = '') {
  list.innerHTML = '';
  versions
    .filter((v) => v.id.toLowerCase().includes(filter.toLowerCase()))
    .forEach((v) => {
      const row = document.createElement('div');
      row.className = 'info-row' + (selectedVersion && v.id === selectedVersion.id ? ' selected' : '');
      row.innerHTML = `
        <span class="version-name">${v.id}</span>
        <span class="version-type">${TYPE_LABELS[v.type] || v.type}</span>`;
      row.addEventListener('click', () => {
        selectedVersion = v;
        localStorage.setItem(VERSION_KEY, v.id);
        renderVersions($('#version-search').value);
        updatePlayVersion();
        showToast('Выбрана версия ' + v.id);
      });
      list.appendChild(row);
    });
}

$('#version-search').addEventListener('input', (e) => renderVersions(e.target.value));

function updatePlayVersion() {
  if (!selectedVersion) return;
  $('#play-version').textContent = selectedVersion.id;
  $('#play-version-name').textContent = selectedVersion.id;
}

async function loadVersions() {
  try {
    const res = await electronAPI.getVersions();
    if (res && res.ok && Array.isArray(res.versions) && res.versions.length) {
      allVersions = res.versions;
    }
  } catch (e) { /* keep fallback */ }
  filterVersions();
  fillPackVersionSelect();
  fillModVersionSelect();
}

async function applyLoaderFilter() {
  const loader = $('#loader-select').value;
  localStorage.setItem(LOADER_KEY, loader);
  const loaderInfo = $('#loader-info');
  if (loader === 'vanilla') {
    supportedIds = null;
    loaderInfo.textContent = 'Fabric, Quilt, Forge и NeoForge ставятся автоматически при запуске';
  } else {
    loaderInfo.textContent = 'Проверка поддержки версий...';
    try {
      const res = await electronAPI.getLoaderVersions(loader);
      supportedIds = res && res.ok && Array.isArray(res.ids) && res.ids.length ? new Set(res.ids) : null;
    } catch (e) {
      supportedIds = null;
    }
    loaderInfo.textContent = supportedIds
      ? 'Показаны только версии с поддержкой ' + loader + ' (' + supportedIds.size + ')'
      : 'Не удалось получить список. Показаны все версии.';
  }
  filterVersions();
}

function filterVersions() {
  versions = supportedIds ? allVersions.filter((v) => supportedIds.has(v.id)) : allVersions;
  const savedVersion = localStorage.getItem(VERSION_KEY);
  if (savedVersion && versions.some((v) => v.id === savedVersion)) {
    selectedVersion = versions.find((v) => v.id === savedVersion);
  } else if (!versions.some((v) => v.id === (selectedVersion && selectedVersion.id))) {
    selectedVersion = versions[0] || null;
  }
  renderVersions($('#version-search').value);
  updatePlayVersion();
}

$('#loader-select').addEventListener('change', applyLoaderFilter);

const savedLoader = localStorage.getItem(LOADER_KEY);
if (savedLoader && [...$('#loader-select').options].some((o) => o.value === savedLoader)) {
  $('#loader-select').value = savedLoader;
}

loadVersions();

/* ---------- Accounts (offline + Ely.by) ---------- */
const ACTIVE_ACCOUNT_KEY = 'activeAccountId';

let accounts = [];
let activeAccount = null;

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function updateUser(name) {
  $('#user-name').textContent = name;
  $('#avatar').textContent = name.charAt(0).toUpperCase();
  $('#play-user-info').textContent = name;
}

/* ---------- Skin preview (canvas) ---------- */
function drawRegion(ctx, img, sx, sy, sw, sh, dx, dy, dw, dh) {
  ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh);
}

function drawSkinFront(canvas, img) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  const w = canvas.width;
  const S = Math.max(1, Math.floor(w / 16));
  const legacy = (img.naturalHeight || img.height || 64) < 64;

  drawRegion(ctx, img, 8, 8, 8, 8, 4 * S, 0, 8 * S, 8 * S);        // голова
  drawRegion(ctx, img, 20, 20, 8, 12, 4 * S, 8 * S, 8 * S, 12 * S); // тело
  drawRegion(ctx, img, 44, 20, 4, 12, 0, 8 * S, 4 * S, 12 * S);     // правая рука
  drawRegion(ctx, img, 4, 20, 4, 12, 4 * S, 20 * S, 4 * S, 12 * S); // правая нога

  // Левая рука/нога — зеркалим правые (легаси-скины)
  ctx.save();
  ctx.translate(w, 0);
  ctx.scale(-1, 1);
  drawRegion(ctx, img, 44, 20, 4, 12, w - 16 * S, 8 * S, 4 * S, 12 * S);
  drawRegion(ctx, img, 4, 20, 4, 12, w - 12 * S, 20 * S, 4 * S, 12 * S);
  ctx.restore();

  if (!legacy) {
    // Современные скины имеют отдельные текстуры левой руки и ноги
    drawRegion(ctx, img, 36, 52, 4, 12, 12 * S, 8 * S, 4 * S, 12 * S);
    drawRegion(ctx, img, 20, 52, 4, 12, 8 * S, 20 * S, 4 * S, 12 * S);
  }
}

function drawSkinHead(canvas, img) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  if (img.naturalWidth > 0) {
    ctx.drawImage(img, 8, 8, 8, 8, 0, 0, canvas.width, canvas.height);
  }
}

function themeVar(name, fallback) {
  try {
    const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return v || fallback;
  } catch (e) {
    return fallback;
  }
}

function canvasInitials(canvas, name) {
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = themeVar('--panel', '#000000');
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const initials = (name || 'S').charAt(0).toUpperCase();
  ctx.fillStyle = themeVar('--text', '#ffffff');
  const px = Math.max(14, Math.round(canvas.width * 0.5));
  ctx.font = '700 ' + px + 'px "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(initials, canvas.width / 2, canvas.height / 2 + 2);
}

function loadSkinImage(url, onload, onerror) {
  const img = new Image();
  img.onload = () => onload(img);
  img.onerror = () => onerror && onerror();
  img.src = url;
  return img;
}

function renderSkinPreview(canvas, name, isElyby) {
  if (!canvas) return;
  canvasInitials(canvas, name);
  const skinUrl = isElyby
    ? 'http://skinsystem.ely.by/skins/' + encodeURIComponent(name) + '.png'
    : 'https://minotar.net/skin/Steve.png';
  loadSkinImage(skinUrl, (img) => {
    try { drawSkinFront(canvas, img); } catch (e) { canvasInitials(canvas, name); }
  }, () => canvasInitials(canvas, name));
}

function refreshAccountDisplay() {
  const name = activeAccount ? (activeAccount.selectedName || activeAccount.name) : 'Steve';
  updateUser(name);
  $('#account-active-name').textContent = name;
  $('#account-active-type').textContent = activeAccount
    ? (activeAccount.type === 'elyby' ? 'Ely.by аккаунт' : 'Офлайн аккаунт')
    : 'Не выбран';
  renderSkinPreview($('#account-skin-canvas'), name, !!(activeAccount && activeAccount.type === 'elyby'));
}

function gotoNavTab(tab) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  const btn = [...document.querySelectorAll('.nav-btn')].find((b) => b.dataset.tab === tab);
  if (btn) btn.classList.add('active');
  document.querySelectorAll('.tab-page').forEach((p) => p.classList.remove('active'));
  const page = $('#tab-' + tab);
  if (page) page.classList.add('active');
}

function renderAccounts() {
  const listEl = $('#account-list');
  listEl.innerHTML = '';
  if (!accounts.length) {
    listEl.innerHTML = '<div class="empty-row">Аккаунтов пока нет. Добавьте офлайн-ник или войдите через Ely.by.</div>';
    return;
  }
  accounts.forEach((a) => {
    const sel = activeAccount && a.id === activeAccount.id;
    const row = document.createElement('div');
    row.className = 'info-row account-list-row' + (sel ? ' selected' : '');
    row.innerHTML = `
      <div class="avatar-sm">${a.name.charAt(0).toUpperCase()}</div>
      <div style="flex:1;min-width:0;">
        <div class="user-name">${esc(a.name)}</div>
        <div class="account-meta">${a.type === 'elyby' ? 'Ely.by' : 'Офлайн'}${a.type === 'elyby' ? ' &middot; ' + esc(a.uuid || '') : ''}</div>
      </div>
      <span class="account-badge">${a.type === 'elyby' ? 'Ely' : 'Офф'}</span>
      <span class="account-actions">
        <button class="btn-forum small act-select" data-id="${a.id}">Выбрать</button>
        <button class="btn-forum small danger act-del" data-id="${a.id}">Удалить</button>
      </span>`;
    listEl.appendChild(row);
  });
  listEl.querySelectorAll('.act-select').forEach((b) => b.addEventListener('click', () => {
    const acc = accounts.find((x) => x.id === b.dataset.id);
    if (acc) { setActiveAccount(acc); showToast('Активный аккаунт: ' + acc.name); }
  }));
  listEl.querySelectorAll('.act-del').forEach((b) => b.addEventListener('click', async () => {
    if (activeAccount && activeAccount.id === b.dataset.id) {
      activeAccount = null;
      localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
      electronAPI.accountsSelect(null);
    }
    await electronAPI.accountsDelete(b.dataset.id);
    await loadAccounts();
    showToast('Аккаунт удалён');
  }));
}

function setActiveAccount(acc) {
  activeAccount = acc || null;
  if (acc) localStorage.setItem(ACTIVE_ACCOUNT_KEY, acc.id);
  else localStorage.removeItem(ACTIVE_ACCOUNT_KEY);
  electronAPI.accountsSelect(acc);
  renderAccounts();
  refreshAccountDisplay();
}

async function loadAccounts() {
  try {
    const res = await electronAPI.accountsList();
    accounts = (res && res.ok) ? res.accounts : [];
  } catch (e) {
    accounts = [];
  }
  const saved = localStorage.getItem(ACTIVE_ACCOUNT_KEY);
  activeAccount = accounts.find((a) => a.id === saved) || accounts[0] || null;
  if (activeAccount) localStorage.setItem(ACTIVE_ACCOUNT_KEY, activeAccount.id);
  renderAccounts();
  refreshAccountDisplay();
}

async function saveUsername() {
  const name = $('#set-username').value.trim() || 'Steve';
  let acc = accounts.find((a) => a.type === 'offline' && a.name.toLowerCase() === name.toLowerCase());
  if (!acc) {
    const res = await electronAPI.accountsCreateOffline(name);
    if (res && res.ok) acc = res.account;
  }
  if (acc) setActiveAccount(acc);
  $('#set-username').value = name;
  return name;
}

$('#btn-save-user').addEventListener('click', async () => {
  const name = await saveUsername();
  showToast('Офлайн аккаунт: ' + name);
});
$('#btn-goto-account').addEventListener('click', () => gotoNavTab('account'));

$('#account-offline-add').addEventListener('click', async () => {
  const name = $('#account-offline-name').value.trim() || 'Steve';
  let acc = accounts.find((a) => a.type === 'offline' && a.name.toLowerCase() === name.toLowerCase());
  if (!acc) {
    const res = await electronAPI.accountsCreateOffline(name);
    if (!res.ok) { showToast('Ошибка: ' + res.error); return; }
    acc = res.account;
  }
  setActiveAccount(acc);
  await loadAccounts();
  showToast('Офлайн аккаунт добавлен: ' + name);
});

$('#account-ely-login-btn').addEventListener('click', async () => {
  const u = $('#account-ely-login').value.trim();
  const p = $('#account-ely-pass').value;
  if (!u || !p) { showToast('Введите логин и пароль Ely.by'); return; }
  $('#account-ely-login-btn').disabled = true;
  $('#account-ely-login-btn').textContent = 'Вход...';
  const res = await electronAPI.accountsElybyLogin(u, p);
  $('#account-ely-login-btn').disabled = false;
  $('#account-ely-login-btn').textContent = 'Войти через Ely.by';
  if (res.ok) {
    await loadAccounts();
    setActiveAccount(res.account);
    showToast('Вход в Ely.by: ' + res.account.name);
  } else {
    showToast('Ошибка Ely.by: ' + (res.error || 'не удалось войти'));
  }
});

$('#account-site-btn').addEventListener('click', async () => {
  const res = await electronAPI.accountsReadSiteSession();
  if (!res.ok || !res.session) {
    showToast('launcher_account.json не найден рядом с лаунчером');
    return;
  }
  const imp = await electronAPI.accountsImportSite(res.session);
  if (imp.ok) {
    await loadAccounts();
    setActiveAccount(imp.account);
    showToast('Импортирован аккаунт с сайта: ' + imp.account.name);
  } else {
    showToast('Ошибка импорта: ' + (imp.error || 'не удалось'));
  }
});

/* ---------- Settings: RAM ---------- */
function saveRam(value) {
  $('#ram-value').textContent = value + ' GB';
  $('#play-ram-info').textContent = value + ' GB';
  localStorage.setItem(RAM_KEY, value);
}

$('#set-ram').addEventListener('input', (e) => saveRam(e.target.value));

/* ---------- Settings: resolution ---------- */
function saveResolution(value) {
  $('#play-res-info').textContent = value;
  localStorage.setItem(RES_KEY, value);
}

$('#set-res').addEventListener('change', (e) => saveResolution(e.target.value));

/* ---------- Settings: theme ---------- */
function shade(hex, percent) {
  const n = parseInt(hex.slice(1), 16);
  const amt = Math.round(2.55 * percent);
  const r = Math.max(0, Math.min(255, (n >> 16) + amt));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 0xff) + amt));
  const b = Math.max(0, Math.min(255, (n & 0xff) + amt));
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

let rainbowTimer = null;

function applyAccent(color) {
  document.documentElement.style.setProperty('--accent', color);
  document.documentElement.style.setProperty('--accent-dark', shade(color, -35));
  if (!$('#rainbow-toggle').checked) localStorage.setItem(ACCENT_KEY, color);
}

function stopRainbow() {
  if (rainbowTimer) {
    clearInterval(rainbowTimer);
    rainbowTimer = null;
  }
  document.documentElement.classList.remove('rainbow-active');
}

function startRainbow(speed) {
  stopRainbow();
  document.documentElement.classList.add('rainbow-active');
  let hue = 0;
  const step = () => {
    hue = (hue + (speed || 4)) % 360;
    const color = 'hsl(' + hue + ', 80%, 50%)';
    document.documentElement.style.setProperty('--accent', color);
    document.documentElement.style.setProperty('--accent-dark', 'hsl(' + hue + ', 80%, 32%)');
  };
  rainbowTimer = setInterval(step, 60);
}

const UI_MODES = ['classic', 'dark', 'light', 'neon', 'midnight', 'ocean', 'forest', 'sunset', 'matrix', 'minimal', 'minimal-dark', 'retro', 'retro-dark', 'candy', 'sakura', 'lavender', 'warm', 'nord', 'slate', 'coffee', 'solarized', 'dracula', 'one-dark', 'amoled', 'charcoal', 'plasma', 'cyber', 'synthwave', 'glass', 'blood', 'emerald', 'gold', 'steam', 'ice', 'volcano', 'desert'];

const UI_ACCENTS = {
  classic: '#cc0000',
  dark: '#cc0000',
  light: '#2563eb',
  neon: '#00e5ff',
  midnight: '#8b5cf6',
  ocean: '#2fd8e8',
  forest: '#62e283',
  sunset: '#ff9a6a',
  matrix: '#2dff2d',
  minimal: '#1e293b',
  'minimal-dark': '#38bdf8',
  retro: '#2a4a7f',
  'retro-dark': '#5a8acf',
  candy: '#ff5c8a',
  sakura: '#f472b6',
  lavender: '#a78bfa',
  warm: '#b45309',
  nord: '#5e81ac',
  slate: '#64748b',
  coffee: '#92400e',
  solarized: '#b58900',
  dracula: '#bd93f9',
  'one-dark': '#61afef',
  amoled: '#7c3aed',
  charcoal: '#94a3b8',
  plasma: '#a855f7',
  cyber: '#22d3ee',
  synthwave: '#ff71ce',
  glass: '#38bdf8',
  blood: '#b91c1c',
  emerald: '#10b981',
  gold: '#f59e0b',
  steam: '#6ee7a0',
  ice: '#67e8f9',
  volcano: '#f97316',
  desert: '#d97706'
};

function applyUiMode(mode, withAccent) {
  const m = UI_MODES.includes(mode) ? mode : 'classic';
  document.documentElement.setAttribute('data-ui', m);
  localStorage.setItem(UI_KEY, m);
  const sel = $('#set-ui');
  if (sel && sel.value !== m) sel.value = m;
  if (withAccent && UI_ACCENTS[m]) {
    if ($('#rainbow-toggle').checked) return;
    stopRainbow();
    $('#rainbow-toggle').checked = false;
    localStorage.removeItem(RAINBOW_KEY);
    const c = UI_ACCENTS[m];
    applyAccent(c);
    if ($('#custom-color')) $('#custom-color').value = c;
    document.querySelectorAll('.theme-btn').forEach((b) =>
      b.classList.toggle('selected', b.dataset.theme === c)
    );
  }
}

$('#set-ui').addEventListener('change', (e) => {
  applyUiMode(e.target.value, true);
  showToast('Режим интерфейса: ' + e.target.options[e.target.selectedIndex].text);
});

/* ---------- Settings: open game folder ---------- */
$('#btn-open-game').addEventListener('click', async () => {
  const versionId = selectedVersion ? selectedVersion.id : null;
  const loader = $('#loader-select').value;
  const res = await electronAPI.openFolder(versionId, loader);
  showToast(res.ok ? (res.folder === 'mods' ? 'Папка модов открыта' : 'Папка игры открыта') : 'Ошибка: ' + (res.error || 'не удалось открыть'));
});

document.querySelectorAll('.theme-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.theme-btn').forEach((b) => b.classList.remove('selected'));
    btn.classList.add('selected');
    const color = btn.dataset.theme;
    $('#custom-color').value = color;
    $('#rainbow-toggle').checked = false;
    stopRainbow();
    applyAccent(color);
    showToast('Тема обновлена');
  });
});

$('#custom-color').addEventListener('input', (e) => {
  applyAccent(e.target.value);
  document.querySelectorAll('.theme-btn').forEach((b) =>
    b.classList.toggle('selected', b.dataset.theme === e.target.value)
  );
});

/* ---------- Play ---------- */
const playBtn = $('#btn-play');
const playStatus = $('#play-status');
const progressWrap = $('#progress-wrap');
const progressLabel = $('#progress-label');
const progressFill = $('#progress-fill');

const progressState = { pct: 0, label: 'Загрузка...' };
let progressTimer = null;

function scheduleProgressApply() {
  if (!progressTimer) {
    progressTimer = setInterval(() => {
      progressFill.style.width = progressState.pct + '%';
      progressLabel.textContent = progressState.label;
    }, 10);
  }
}

function stopProgressApply() {
  if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
}

function setProgress(percent, label, show) {
  if (show) {
    progressWrap.classList.add('show');
    scheduleProgressApply();
  } else {
    progressWrap.classList.remove('show');
    stopProgressApply();
  }
  progressState.pct = Math.max(0, Math.min(100, percent));
  if (label !== undefined) progressState.label = label;
}

function parseResolution(str) {
  const m = String(str).match(/(\d+)\s*x\s*(\d+)/);
  if (!m) return { fullscreen: true };
  return { width: +m[1], height: +m[2] };
}

async function runLaunch(opts) {
  if ($('#auto-console').checked) electronAPI.consoleOpen();
  const result = await electronAPI.launchGame(opts);
  if (result.ok) {
    setProgress(100, 'Minecraft запущен', true);
    playStatus.textContent = 'Minecraft запущен. Окно закроется после выхода из игры.';
    showToast('Minecraft запущен!');
  } else {
    playBtn.disabled = false;
    playBtn.textContent = 'Играть в Minecraft';
    playStatus.textContent = 'Ошибка запуска';
    setProgress(0, 'Ошибка запуска', false);
    showToast('Ошибка: ' + result.error);
  }
}

playBtn.addEventListener('click', async () => {
  if (playBtn.disabled) return;
  if (!selectedVersion) {
    showToast('Выберите версию игры');
    return;
  }
  playBtn.disabled = true;
  playBtn.textContent = 'Подготовка...';
  playStatus.textContent = 'Запуск Minecraft ' + selectedVersion.id + '...';
  setProgress(0, 'Загрузка Minecraft ' + selectedVersion.id + '...', true);

  await runLaunch({
    username: $('#user-name').textContent,
    account: activeAccount,
    version: selectedVersion.id,
    loader: $('#loader-select').value,
    ram: $('#set-ram').value,
    resolution: parseResolution($('#set-res').value),
    javaPath: $('#set-java').value || null,
    jvmArgs: $('#jvm-args').value || null
  });
});

electronAPI.onLaunchProgress((data) => {
  if (data.type === 'progress') {
    const pct = Math.round(data.percentage);
    setProgress(pct, data.text || ('Загрузка ' + pct + '%'), true);
    playStatus.textContent = data.text || ('Загрузка ' + pct + '%');
    playBtn.textContent = 'Загрузка ' + pct + '%';
  } else if (data.type === 'info') {
    playStatus.textContent = data.text;
    playBtn.textContent = data.text;
    progressLabel.textContent = data.text;
  } else if (data.type === 'exited') {
    playBtn.disabled = false;
    playBtn.textContent = 'Играть в Minecraft';
    playStatus.textContent = 'Игра закрыта. Готов к запуску.';
    setProgress(0, '', false);
    showToast('Игра закрыта');
  }
});

/* ---------- Java ---------- */
const javaSelect = $('#set-java');
const javaStatusEl = $('#java-status');

function loadJavaList() {
  electronAPI.javaList().then((res) => {
    javaSelect.innerHTML = '<option value="">Автоматически (по версии игры)</option>';
    const saved = localStorage.getItem(JAVA_KEY) || '';
    if (res && res.ok && Array.isArray(res.java) && res.java.length) {
      const seen = new Set();
      res.java.forEach((j) => {
        if (seen.has(j.path)) return;
        seen.add(j.path);
        const label = (j.version || '?') + ' — ' + j.path;
        const opt = document.createElement('option');
        opt.value = j.path;
        opt.textContent = label;
        javaSelect.appendChild(opt);
        if (j.path === saved) opt.selected = true;
      });
      const count = seen.size;
      javaStatusEl.textContent = count > 1 ? 'Найдено Java: ' + count : 'Найдена Java: 1';
    } else {
      javaStatusEl.textContent = 'Java не найдена. Установите Java перед запуском.';
    }
    if (saved && ![...javaSelect.options].some((o) => o.value === saved)) {
      javaSelect.value = '';
      localStorage.removeItem(JAVA_KEY);
    }
  }).catch(() => {
    javaStatusEl.textContent = 'Не удалось проверить Java.';
  });
}

javaSelect.addEventListener('change', () => {
  const val = javaSelect.value;
  if (val) localStorage.setItem(JAVA_KEY, val);
  else localStorage.removeItem(JAVA_KEY);
  showToast(val ? 'Java сохранена: ' + val : 'Java: автоматический выбор');
});

loadJavaList();

electronAPI.javaStatus().then((status) => {
  if (!status.found) {
    javaStatusEl.textContent = 'Java не найдена. Установите Java перед запуском.';
  }
});

/* ---------- Rainbow toggle ---------- */
$('#rainbow-toggle').addEventListener('change', (e) => {
  if (e.target.checked) {
    localStorage.setItem(RAINBOW_KEY, '1');
    startRainbow(4);
    showToast('Радужный акцент включён');
  } else {
    localStorage.removeItem(RAINBOW_KEY);
    stopRainbow();
    const saved = localStorage.getItem(ACCENT_KEY) || '#cc0000';
    applyAccent(saved);
    showToast('Радужный акцент выключен');
  }
});

/* ---------- Animations toggle ---------- */
$('#anim-toggle').addEventListener('change', (e) => {
  const on = e.target.checked;
  localStorage.setItem(ANIM_KEY, on ? '1' : '0');
  document.documentElement.classList.toggle('no-anim', !on);
  showToast(on ? 'Анимации включены' : 'Анимации выключены');
});

/* ---------- Auto console toggle ---------- */
$('#auto-console').addEventListener('change', (e) => {
  localStorage.setItem(AUTO_CONSOLE_KEY, e.target.checked ? '1' : '0');
});

/* ---------- JVM args ---------- */
$('#jvm-args').addEventListener('change', (e) => {
  localStorage.setItem(JVM_ARGS_KEY, e.target.value);
});

/* ---------- Modpacks (сборки) ---------- */
const packList = $('#pack-list');

function renderPacks(packs) {
  packList.innerHTML = '';
  if (!packs.length) {
    packList.innerHTML = '<div class="empty-row">Сборок пока нет. Создай первую выше!</div>';
    return;
  }
  packs.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'info-row pack-row';
    row.innerHTML = `
      <span class="pack-name">${p.name}</span>
      <span class="pack-meta">${p.version} &middot; ${loaderLabel(p.loader)} &middot; ${p.ram} GB</span>
      <span class="pack-actions">
        <button class="btn-forum small pack-play" data-id="${p.id}">Играть</button>
        <button class="btn-forum small pack-mods" data-id="${p.id}">Моды</button>
        <button class="btn-forum small danger pack-del" data-id="${p.id}">Удалить</button>
      </span>`;
    packList.appendChild(row);
  });
  packList.querySelectorAll('.pack-play').forEach((b) => b.addEventListener('click', () => launchPack(b.dataset.id)));
  packList.querySelectorAll('.pack-mods').forEach((b) => b.addEventListener('click', async () => {
    await electronAPI.packsOpenFolder(b.dataset.id, 'mods');
  }));
  packList.querySelectorAll('.pack-del').forEach((b) => b.addEventListener('click', async () => {
    await electronAPI.packsDelete(b.dataset.id);
    loadPacks();
    showToast('Сборка удалена');
  }));
}

function loaderLabel(l) {
  return { vanilla: 'Ванила', fabric: 'Fabric', quilt: 'Quilt', forge: 'Forge', neoforge: 'NeoForge' }[l] || l;
}

function fillPackVersionSelect() {
  const sel = $('#pack-version');
  const prev = sel.value;
  sel.innerHTML = '';
  (allVersions || []).filter((v) => v.type === 'release' || v.type === 'snapshot').forEach((v) => {
    const o = document.createElement('option');
    o.value = v.id;
    o.textContent = v.id;
    sel.appendChild(o);
  });
  if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
  else if (selectedVersion) sel.value = selectedVersion.id;
}

async function loadPacks() {
  try {
    const res = await electronAPI.packsList();
    if (res && res.ok) renderPacks(res.packs || []);
  } catch (e) {
    renderPacks([]);
  }
}

$('#btn-pack-create').addEventListener('click', async () => {
  const name = $('#pack-name').value.trim() || 'Моя сборка';
  const res = await electronAPI.packsCreate({
    name: name,
    version: $('#pack-version').value,
    loader: $('#pack-loader').value,
    ram: $('#pack-ram').value
  });
  if (res && res.ok) {
    $('#pack-name').value = '';
    loadPacks();
    showToast('Сборка «' + res.pack.name + '» создана!');
  } else {
    showToast('Ошибка: ' + ((res && res.error) || 'не удалось создать'));
  }
});

async function launchPack(id) {
  playBtn.disabled = true;
  playBtn.textContent = 'Запуск сборки...';
  setProgress(0, 'Запуск сборки...', true);
  const result = await electronAPI.packsLaunch(id);
  if (result.ok) {
    setProgress(100, 'Сборка запущена', true);
    playStatus.textContent = 'Сборка запущена.';
    showToast('Сборка запущена!');
    playBtn.disabled = false;
    playBtn.textContent = 'Играть в Minecraft';
  } else {
    playBtn.disabled = false;
    playBtn.textContent = 'Играть в Minecraft';
    setProgress(0, 'Ошибка', false);
    showToast('Ошибка: ' + result.error);
  }
}

loadPacks();

/* ---------- Mod catalog (Modrinth / CurseForge) ---------- */
let packs = [];
let modResults = [];
const modStatus = document.getElementById('mod-status');
const modList = document.getElementById('mod-list');

function fillModVersionSelect() {
  const sel = $('#mod-version');
  const prev = sel.value;
  sel.innerHTML = '';
  (allVersions || []).forEach((v) => {
    const o = document.createElement('option');
    o.value = v.id;
    o.textContent = v.id;
    sel.appendChild(o);
  });
  if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
  else if (selectedVersion) sel.value = selectedVersion.id;
}

function fillModPackSelect() {
  const sel = $('#mod-pack');
  const prev = sel.value;
  sel.innerHTML = '';
  if (!packs.length) {
    const o = document.createElement('option');
    o.value = '';
    o.textContent = 'Сначала создайте сборку';
    sel.appendChild(o);
  }
  packs.forEach((p) => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.appendChild(o);
  });
  if (prev && [...sel.options].some((o) => o.value === prev)) sel.value = prev;
}

function fmtDownloads(n) {
  if (n == null) return '0';
  if (n >= 1e6) return (n / 1e6).toFixed(1).replace('.', ',') + 'M';
  if (n >= 1e3) return Math.floor(n / 1e3) + 'K';
  return String(n);
}

function fmtSize(n) {
  if (n == null) return '';
  if (n >= 1048576) return (n / 1048576).toFixed(1) + ' MB';
  return Math.round(n / 1024) + ' KB';
}

function renderMods() {
  modList.innerHTML = '';
  if (!modResults.length) {
    modList.innerHTML = '<div class="empty-row">Ничего не найдено. Попробуйте другой запрос или источник.</div>';
    return;
  }
  modResults.forEach((m) => {
    const row = document.createElement('div');
    row.className = 'mod-catalog-row';
    const icon = m.iconUrl
      ? '<img class="mod-icon-img" src="' + esc(m.iconUrl) + '" alt="" />'
      : '<div class="mod-icon-img">' + esc((m.title || '?').charAt(0).toUpperCase()) + '</div>';
    const cats = (m.categories || []).slice(0, 4).join(', ');
    row.innerHTML = icon +
      '<div class="mod-catalog-info">' +
        '<div class="mod-catalog-name">' + esc(m.title) + '</div>' +
        '<div class="mod-catalog-author">' + esc(m.author || '') + '</div>' +
        '<div class="mod-catalog-desc">' + esc((m.description || '').slice(0, 200)) + '</div>' +
        '<div class="mod-catalog-meta">' + fmtDownloads(m.downloads) + ' загрузок' + (cats ? ' · ' + esc(cats) : '') + '</div>' +
      '</div>' +
      '<div class="mod-catalog-action">' +
        '<button class="btn-forum mod-install" data-id="' + esc(m.id) + '" data-title="' + esc(m.title) + '">Установить</button>' +
      '</div>';
    modList.appendChild(row);
  });
  modList.querySelectorAll('.mod-install').forEach((b) => b.addEventListener('click', () => installMod(b.dataset.id, b.dataset.title)));
  modList.querySelectorAll('img.mod-icon-img').forEach((i) => i.addEventListener('error', () => { i.style.display = 'none'; }));
}

async function installMod(modId, title) {
  const packId = $('#mod-pack').value;
  if (!packId) { showToast('Сначала создайте сборку (вкладка Сборки)'); return; }
  modStatus.textContent = 'Поиск совместимой версии «' + title + '»...';
  const res = await electronAPI.modsVersions($('#mod-provider').value, modId, {
    gameVersion: $('#mod-version').value,
    loader: $('#mod-loader').value
  });
  if (!res.ok || !res.versions || !res.versions.length) {
    modStatus.textContent = 'Нет версии «' + title + '» для ' + $('#mod-version').value + ' / ' + $('#mod-loader').value;
    showToast('Нет подходящей версии мода');
    return;
  }
  const file = res.versions[0].file;
  if (!file) {
    modStatus.textContent = 'У мода нет файла для скачивания';
    return;
  }
  modStatus.textContent = 'Скачивание ' + file.filename + '...';
  const ir = await electronAPI.modsInstall(packId, { filename: file.filename, url: file.url, size: file.size, sha1: file.sha1 });
  if (ir.ok) {
    modStatus.textContent = 'Установлено: ' + file.filename;
    showToast('Мод установлен в сборку');
  } else {
    modStatus.textContent = 'Ошибка: ' + (ir.error || 'не удалось установить');
    showToast('Ошибка установки: ' + (ir.error || ''));
  }
  loadInstalledMods();
}

async function loadInstalledMods() {
  const packId = $('#mod-pack').value;
  const listEl = $('#mod-installed-list');
  if (!packId) { listEl.innerHTML = '<div class="empty-row">Выберите сборку выше.</div>'; return; }
  const res = await electronAPI.modsInstalled(packId);
  const mods = (res && res.ok) ? res.mods : [];
  listEl.innerHTML = '';
  if (!mods.length) { listEl.innerHTML = '<div class="empty-row">В этой сборке модов пока нет.</div>'; return; }
  mods.forEach((m) => {
    const row = document.createElement('div');
    row.className = 'info-row';
row.innerHTML =
      '<span class="version-name">' + esc(m.name) + '</span>' +
      '<span class="pack-actions">' +
        '<span class="mod-catalog-meta">' + fmtSize(m.size) + '</span>' +
        '<button class="btn-forum small danger" data-name="' + esc(m.name) + '">Удалить</button>' +
      '</span>';
    listEl.appendChild(row);
  });
  listEl.querySelectorAll('button').forEach((b) => b.addEventListener('click', async () => {
    await electronAPI.modsDelete(packId, b.dataset.name);
    loadInstalledMods();
  }));
}

function loadPackListIntoModPack() {
  try {
    electronAPI.packsList().then((res) => {
      packs = (res && res.ok) ? (res.packs || []) : [];
      fillModPackSelect();
      loadInstalledMods();
    });
  } catch (e) { /* ignore */ }
}

$('#mod-search-btn').addEventListener('click', runModSearch);
$('#mod-query').addEventListener('keydown', (e) => { if (e.key === 'Enter') runModSearch(); });
$('#mod-pack').addEventListener('change', loadInstalledMods);
$('#mod-open-folder').addEventListener('click', async () => {
  const packId = $('#mod-pack').value;
  if (!packId) { showToast('Выберите сборку'); return; }
  await electronAPI.packsOpenFolder(packId, 'mods');
});

async function runModSearch() {
  modList.innerHTML = '<div class="empty-row">Поиск...</div>';
  const res = await electronAPI.modsSearch({
    provider: $('#mod-provider').value,
    query: $('#mod-query').value,
    loader: $('#mod-loader').value,
    gameVersion: $('#mod-version').value
  });
  if (res.ok) {
    modResults = res.mods || [];
    modStatus.textContent = modResults.length ? 'Найдено: ' + modResults.length : 'Ничего не найдено';
    renderMods();
  } else {
    modResults = [];
    renderMods();
    modStatus.textContent = 'Ошибка поиска: ' + (res.error || '');
    showToast('Ошибка поиска: ' + (res.error || ''));
  }
}

/* ---------- Config toolbar (CurseForge key) ---------- */
async function loadConfigUI() {
  try {
    const cfg = await electronAPI.configGet();
    if (cfg && cfg.ok && cfg.config.curseforgeKey) $('#cf-key').value = cfg.config.curseforgeKey;
  } catch (e) {}
}
if ($('#cf-save')) {
  $('#cf-save').addEventListener('click', async () => {
    await electronAPI.configSet({ curseforgeKey: $('#cf-key').value.trim() });
    showToast('Ключ CurseForge сохранён');
  });
}

fillModVersionSelect();
loadPackListIntoModPack();
loadConfigUI();

/* ---------- Лента новостей и популярные моды ---------- */
async function loadNews() {
  const el = $('#news-list');
  if (!el) return;
  try {
    const res = await electronAPI.newsGet();
    const news = (res && res.ok) ? (res.news || []) : [];
    if (!news.length) { el.innerHTML = '<div class="empty-row">Новостей пока нет.</div>'; return; }
    setUpdated($('#news-updated'));
    el.innerHTML = '';
    news.forEach((n) => {
      const d = document.createElement('div');
      d.className = 'news-item' + (n.link ? ' clickable' : '');
      const thumb = n.imageUrl
        ? '<img class="news-thumb" src="' + esc(n.imageUrl) + '" alt="" />'
        : '';
      const cat = esc(n.category || n.type || n.newsType || '');
      const src = n.source ? '<span class="news-item-src">' + esc(n.source) + '</span>' : '';
      const text = n.text ? esc((n.text || '').slice(0, 200)) + (n.text.length > 200 ? '…' : '') : '';
      d.innerHTML = thumb +
        '<div class="news-item-body">' +
          (cat ? '<div class="news-item-cat">' + cat + '</div>' : '') +
          '<div class="news-item-title">' + esc(n.title) + '</div>' +
          (text ? '<div class="news-item-text">' + text + '</div>' : '') +
          (n.date ? '<div class="news-item-date">' + esc(n.date) + (src ? ' · ' + src : '') + '</div>' : '') +
        '</div>';
      if (n.link) d.addEventListener('click', () => electronAPI.openExternal(n.link));
      el.appendChild(d);
    });
    el.querySelectorAll('img').forEach((i) => i.addEventListener('error', () => { i.style.display = 'none'; }));
  } catch (e) {
    el.innerHTML = '<div class="empty-row">Не удалось загрузить новости.</div>';
  }
}

function setUpdated(el) {
  if (el) el.textContent = 'Обновлено: ' + new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

async function loadTrendingMods() {
  const el = $('#news-mods-list');
  if (!el) return;
  try {
    const res = await electronAPI.modsTrending({ limit: 8 });
    const mods = (res && res.ok) ? (res.mods || []) : [];
    if (!mods.length) { el.innerHTML = '<div class="empty-row">Не удалось загрузить моды.</div>'; return; }
    setUpdated($('#news-mods-updated'));
    el.innerHTML = '';
    mods.forEach((m) => {
      const d = document.createElement('div');
      d.className = 'news-mod';
      const icon = m.iconUrl
        ? '<img class="mod-icon-img" src="' + esc(m.iconUrl) + '" alt="" />'
        : '<div class="mod-icon-img">' + esc((m.title || '?').charAt(0).toUpperCase()) + '</div>';
      d.innerHTML = icon +
        '<div class="news-mod-info">' +
          '<div class="news-mod-name">' + esc(m.title) + '</div>' +
          '<div class="news-mod-author">' + esc(m.author || '') + '</div>' +
          '<div class="news-mod-meta">' + fmtDownloads(m.downloads) + ' загрузок</div>' +
        '</div>' +
        '<button class="btn-forum small mod-install" data-id="' + esc(m.id) + '" data-title="' + esc(m.title) + '">Установить</button>';
      el.appendChild(d);
    });
    el.querySelectorAll('.mod-install').forEach((b) => b.addEventListener('click', () => installMod(b.dataset.id, b.dataset.title)));
    el.querySelectorAll('img').forEach((i) => i.addEventListener('error', () => { i.style.display = 'none'; }));
  } catch (e) {
    el.innerHTML = '<div class="empty-row">Не удалось загрузить моды.</div>';
  }
}

loadNews();
loadTrendingMods();

$('#news-refresh').addEventListener('click', () => loadNews());
$('#news-mods-refresh').addEventListener('click', () => loadTrendingMods());
setInterval(() => { loadNews(); loadTrendingMods(); }, 10 * 60 * 1000);

let toastTimer;
function showToast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

/* ---------- Load saved settings ---------- */
(function init() {
  const savedAccent = localStorage.getItem(ACCENT_KEY);
  if (savedAccent) {
    applyAccent(savedAccent);
    $('#custom-color').value = savedAccent;
    document.querySelectorAll('.theme-btn').forEach((b) =>
      b.classList.toggle('selected', b.dataset.theme === savedAccent)
    );
  }
  applyUiMode(localStorage.getItem(UI_KEY) || 'classic');

  if (localStorage.getItem(RAINBOW_KEY)) {
    $('#rainbow-toggle').checked = true;
    startRainbow(4);
  }
  if (localStorage.getItem(ANIM_KEY) === '0') {
    $('#anim-toggle').checked = false;
    document.documentElement.classList.add('no-anim');
  }
  if (localStorage.getItem(AUTO_CONSOLE_KEY) === '0') {
    $('#auto-console').checked = false;
  }
  $('#jvm-args').value = localStorage.getItem(JVM_ARGS_KEY) || '';

  const savedName = localStorage.getItem(USERNAME_KEY);
  if (savedName) {
    $('#set-username').value = savedName;
    $('#account-offline-name').value = savedName;
  }
  loadAccounts();

  const savedRam = localStorage.getItem(RAM_KEY);
  if (savedRam) {
    $('#set-ram').value = savedRam;
    saveRam(savedRam);
  }

  const savedRes = localStorage.getItem(RES_KEY);
  if (savedRes && [...$('#set-res').options].some((o) => o.value === savedRes)) {
    $('#set-res').value = savedRes;
    saveResolution(savedRes);
  }
})();