var electronAPI = window.electronAPI;

var body = document.getElementById('console-body');
var statusEl = document.getElementById('console-meta');
var progressEl = document.getElementById('console-progress');
var input = document.getElementById('console-input');
var sendBtn = document.getElementById('console-send');
var killBtn = document.getElementById('console-kill');
var copyBtn = document.getElementById('console-copy-log');
var saveBtn = document.getElementById('console-save-log');

var autoScroll = true;
var running = false;
var pending = '';
var logBuffer = [];

/* ---------- Тема консоли = теме лаунчера ---------- */
var UI_MODES = ['classic', 'dark', 'light', 'neon', 'midnight', 'ocean', 'forest', 'sunset', 'matrix', 'minimal', 'minimal-dark', 'retro', 'retro-dark', 'candy', 'sakura', 'lavender', 'warm', 'nord', 'slate', 'coffee', 'solarized', 'dracula', 'one-dark', 'amoled', 'charcoal', 'plasma', 'cyber', 'synthwave', 'glass', 'blood', 'emerald', 'gold', 'steam', 'ice', 'volcano', 'desert'];

function shade(hex, percent) {
  const n = parseInt(hex.slice(1), 16);
  const amt = Math.round(2.55 * percent);
  const r = Math.max(0, Math.min(255, (n >> 16) + amt));
  const g = Math.max(0, Math.min(255, ((n >> 8) & 0xff) + amt));
  const b = Math.max(0, Math.min(255, (n & 0xff) + amt));
  return '#' + ((r << 16) | (g << 8) | b).toString(16).padStart(6, '0');
}

function applyConsoleTheme() {
  try {
    var ui = localStorage.getItem('ui') || 'classic';
    ui = UI_MODES.indexOf(ui) >= 0 ? ui : 'classic';
    document.documentElement.setAttribute('data-ui', ui);

    var accent = localStorage.getItem('accent') || '#cc0000';
    if (localStorage.getItem('rainbow') === '1') {
      accent = 'hsl(' + (Date.now() / 24 % 360) + ', 80%, 50%)';
      document.documentElement.classList.add('rainbow-active');
    } else {
      document.documentElement.classList.remove('rainbow-active');
    }
    document.documentElement.style.setProperty('--accent', accent);
    document.documentElement.style.setProperty('--accent-dark',
      String(accent).indexOf('#') === 0 ? shade(accent, -35) : 'rgba(0,0,0,0.3)');
  } catch (e) {}
}

window.addEventListener('storage', (e) => {
  if (e.key === 'ui' || e.key === 'accent' || e.key === 'rainbow') applyConsoleTheme();
});

applyConsoleTheme();

function stripAnsi(text) {
  return String(text)
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, '')
    .replace(/\x1b\][^\x07]*(\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-9;]*[<>]/g, '')
    .replace(/\x1b\[>?[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b[()][A-Z0-9]/g, '')
    .replace(/\x1b[=>]/g, '')
    .replace(/\x1b7|\x1b8|\x1bD|\x1bM/g, '');
}

function pushLog(text) {
  if (text == null) return;
  logBuffer.push(String(text).replace(/\r\n/g, '\n').replace(/\r/g, ''));
  if (logBuffer.length > 8000) logBuffer.splice(0, logBuffer.length - 8000);
}

function getLogText() {
  return logBuffer.join('\n');
}

function appendLine(text) {
  if (text == null) return;
  text = stripAnsi(text).replace(/\r\n/g, '\n').replace(/\r/g, '');
  pushLog(text);
  var frag = document.createElement('div');
  frag.className = 'console-line ' + classify(text);
  frag.textContent = text;
  body.appendChild(frag);
  while (body.children.length > 4000) body.removeChild(body.firstChild);
  if (autoScroll) body.scrollTop = body.scrollHeight;
}

function appendStream(chunk) {
  if (chunk == null) return;
  var t = chunk.toString();
  pending += t;
  var lines = pending.split('\n');
  pending = lines.pop();
  for (var i = 0; i < lines.length; i++) {
    if (lines[i].trim()) appendLine(lines[i]);
  }
  if (pending.trim()) {
    appendLine(pending);
    pending = '';
  }
}

function classify(line) {
  var l = line.toLowerCase();
  if (l.includes('[error]') || l.includes('exception') || l.includes('fatal') || l.includes('stacktrace') || l.includes('crash') || l.includes('failed') || l.includes('ошибка')) return 'err';
  if (l.includes('[warn]') || l.includes('warning') || l.includes('предупрежд')) return 'warn';
  if (l.includes('[info]') || l.includes('почти готово') || l.includes('запущен')) return 'ok';
  return '';
}

function setRunning(r) {
  running = r;
  input.disabled = !r;
  sendBtn.disabled = !r;
  statusEl.textContent = r ? 'Minecraft запущен. Введите команду ниже.' : 'Minecraft не запущен (или завершился).';
  if (!r) progressEl.style.width = '0%';
}

function showConsoleNotice(msg) {
  statusEl.textContent = msg;
}

document.getElementById('console-clear').addEventListener('click', () => {
  body.innerHTML = '';
  logBuffer = [];
});

document.getElementById('console-copy').addEventListener('click', () => {
  const text = getLogText();
  if (!text) { showConsoleNotice('Лог пуст — нечего копировать.'); return; }
  electronAPI.copyText(text);
  showConsoleNotice('Лог скопирован в буфер обмена.');
});

document.getElementById('console-save').addEventListener('click', async () => {
  const text = getLogText();
  if (!text) { showConsoleNotice('Лог пуст — нечего сохранять.'); return; }
  const res = await electronAPI.saveLog(text);
  if (res && res.ok) showConsoleNotice('Лог сохранён: ' + res.path);
  else if (res && res.canceled) showConsoleNotice('Сохранение отменено.');
  else showConsoleNotice('Ошибка сохранения: ' + ((res && res.error) || ''));
});

copyBtn.addEventListener('click', () => {
  const text = getLogText();
  if (!text) { showConsoleNotice('Лог пуст — нечего копировать.'); return; }
  electronAPI.copyText(text);
  showConsoleNotice('Лог скопирован в буфер обмена.');
});

saveBtn.addEventListener('click', async () => {
  const text = getLogText();
  if (!text) { showConsoleNotice('Лог пуст — нечего сохранять.'); return; }
  const res = await electronAPI.saveLog(text);
  if (res && res.ok) showConsoleNotice('Лог сохранён: ' + res.path);
  else if (res && res.canceled) showConsoleNotice('Сохранение отменено.');
  else showConsoleNotice('Ошибка сохранения: ' + ((res && res.error) || ''));
});

document.getElementById('btn-min').addEventListener('click', () => electronAPI.minimize());
document.getElementById('btn-max').addEventListener('click', () => electronAPI.maximize());
document.getElementById('btn-close').addEventListener('click', () => electronAPI.close());

function sendCommand() {
  var line = input.value.trim();
  if (!line || !running) return;
  appendLine('> ' + line);
  electronAPI.consoleCommand(line);
  input.value = '';
}

sendBtn.addEventListener('click', sendCommand);
input.addEventListener('keydown', (e) => { if (e.key === 'Enter') sendCommand(); });
killBtn.addEventListener('click', () => { electronAPI.gameKill(); });

body.addEventListener('scroll', () => {
  autoScroll = body.scrollTop + body.clientHeight >= body.scrollHeight - 10;
});

electronAPI.onLaunchEvent((data) => {
  if (!data) return;
  if (data.type === 'progress') {
    progressEl.style.width = (data.percentage || 0) + '%';
    statusEl.textContent = data.text || ('Загрузка ' + (data.percentage || 0) + '%');
  } else if (data.type === 'info') {
    statusEl.textContent = data.text;
    appendLine(data.text);
  }
});

electronAPI.onConsoleLine((line) => {
  if (line == null) { setRunning(false); appendLine('\n[Игра закрыта]'); return; }
  appendStream(line);
});

electronAPI.onLaunchProgress((data) => {
  if (data && data.type === 'exited') setRunning(false);
});

setRunning(false);