const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const AdmZip = require('adm-zip');

function sha1File(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha1');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function verifyFile(filePath, expectedSize, expectedSha1) {
  try {
    const stats = fs.statSync(filePath);
    if (expectedSize && stats.size !== expectedSize) return false;
    if (expectedSha1) {
      const actualSha1 = await sha1File(filePath);
      if (actualSha1.toLowerCase() !== expectedSha1.toLowerCase()) return false;
    }
    return true;
  } catch {
    return false;
  }
}

const VERSION_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json';
const RESOURCES_URL = 'https://resources.download.minecraft.net/';
const FABRIC_META = 'https://meta.fabricmc.net/v2/versions/loader';
const QUILT_META = 'https://meta.quiltmc.org/v3/versions/loader';
const FORGE_META = 'https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml';
const FORGE_MAVEN = 'https://maven.minecraftforge.net';
const NEOFORGE_META = 'https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml';
const NEOFORGE_MAVEN = 'https://maven.neoforged.net/releases';

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 20, timeout: 60000 });
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 20, timeout: 60000 });

function launcherRoot() {
  return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'RustPvPLauncher');
}

/* ---------- Loader registry ---------- */
const LOADERS = ['vanilla', 'fabric', 'quilt', 'forge', 'neoforge'];
const LOADER_MAVEN = {
  fabric: 'https://maven.fabricmc.net/',
  quilt: 'https://maven.quiltmc.net/repository/release/',
  forge: FORGE_MAVEN,
  neoforge: NEOFORGE_MAVEN
};

/* ---------- HTTP helpers ---------- */

function httpGet(url, timeout = 60000) {
  const isHttps = /^https:/.test(url);
  const mod = isHttps ? https : http;
  const agent = isHttps ? httpsAgent : httpAgent;
  return new Promise((resolve, reject) => {
    let request;
    request = mod.get(url, { agent }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        httpGet(new URL(res.headers.location, url).toString(), timeout).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error('HTTP ' + res.statusCode + ' — ' + url));
        return;
      }
      resolve(res);
    });
    request.setTimeout(timeout, () => request.destroy(new Error('Таймаут запроса: ' + url)));
    request.on('error', reject);
  });
}

async function fetchText(url) {
  const res = await httpGet(url);
  res.setEncoding('utf-8');
  let data = '';
  return new Promise((resolve, reject) => {
    res.on('data', (c) => { data += c; });
    res.on('end', () => resolve(data));
    res.on('error', reject);
  });
}

async function fetchJson(url) {
  return JSON.parse(await fetchText(url));
}

async function download(url, dest, onProgress, knownSize, expectedSha1) {
  if (!url || !/^https?:\/\//.test(url)) throw new Error('Нет URL для скачивания: ' + dest);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await httpGet(url);
  const total = knownSize || parseInt(res.headers['content-length'] || '0', 10);
  let received = 0;
  const tmp = dest + '.part';
  await new Promise((resolve, reject) => {
    const file = fs.createWriteStream(tmp);
    let lastActivity = Date.now();
    const stallTimer = setInterval(() => {
      if (Date.now() - lastActivity > 30000) {
        clearInterval(stallTimer);
        file.destroy();
        reject(new Error('Загрузка зависла: ' + url));
      }
    }, 5000);
    res.on('data', (c) => {
      lastActivity = Date.now();
      received += c.length;
      if (onProgress) onProgress(received, total);
    });
    res.on('error', (e) => { clearInterval(stallTimer); file.destroy(); reject(e); });
    res.pipe(file);
    file.on('finish', () => {
      clearInterval(stallTimer);
      try {
        fs.renameSync(tmp, dest);
        if (expectedSha1 || total) {
          verifyFile(dest, total, expectedSha1).then((ok) => {
            if (!ok) {
              fs.unlinkSync(dest);
              reject(new Error('Проверка целостности файла не прошла: ' + dest));
            } else {
              resolve();
            }
          }).catch(reject);
        } else {
          resolve();
        }
      } catch (e) { reject(e); }
    });
    file.on('error', (e) => { clearInterval(stallTimer); reject(e); });
  });
}

async function downloadWithRetry(url, dest, size, onProgress, expectedSha1, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      await download(url, dest, onProgress, size, expectedSha1);
      return;
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 500 * (i + 1)));
    }
  }
  throw lastErr;
}

function runProcess(cmd, args, onOutput) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: 'ignore' });
    if (onOutput) {
      if (child.stdout) child.stdout.on('data', (d) => onOutput(d.toString()));
      if (child.stderr) child.stderr.on('data', (d) => onOutput(d.toString()));
    }
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error('Процесс завершился с кодом ' + code))));
  });
}

/* ---------- Java ---------- */

function javaMajor(version) {
  if (!version) return null;
  const m = version.match(/^1\.(\d+)/);
  if (m) return parseInt(m[1], 10);
  const m2 = version.match(/^(\d+)/);
  return m2 ? parseInt(m2[1], 10) : null;
}

function findAllJava() {
  const results = [];
  const seen = new Set();
  const candidates = [];
  const env = process.env;
  if (env.JAVA_HOME) candidates.push(path.join(env.JAVA_HOME, 'bin', 'java.exe'));
  candidates.push('java');

  const roots = [
    env.ProgramFiles ? path.join(env.ProgramFiles, 'Java') : null,
    env['ProgramFiles(x86)'] ? path.join(env['ProgramFiles(x86)'], 'Java') : null,
    env.ProgramFiles ? path.join(env.ProgramFiles, 'Eclipse Adoptium') : null,
    env.ProgramFiles ? path.join(env.ProgramFiles, 'Microsoft') : null,
    env['ProgramFiles(x86)'] ? path.join(env['ProgramFiles(x86)'], 'Microsoft') : null,
    env.LocalAppData ? path.join(env.LocalAppData, 'Programs') : null
  ].filter(Boolean);

  roots.forEach((root) => {
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch (e) { return; }
    dirs.forEach((d) => candidates.push(path.join(root, d, 'bin', 'java.exe')));
  });

  for (const c of candidates) {
    if (c !== 'java' && !fs.existsSync(c)) continue;
    if (seen.has(c)) continue;
    seen.add(c);
    try {
      const r = spawnSync(c, ['-version'], { encoding: 'utf-8' });
      if (r.status === 0) {
        const text = (r.stdout || '') + (r.stderr || '');
        const line = text.split(/\r?\n/)[0] || '';
        const m = line.match(/version "([^"]+)"|version ([0-9._]+)/);
        const version = m ? (m[1] || m[2]) : '';
        results.push({ path: c, version: version, major: javaMajor(version) });
      }
    } catch (e) { /* try next */ }
  }
  results.sort((a, b) => (b.major || 0) - (a.major || 0));
  return results;
}

function findJava() {
  const all = findAllJava();
  return all.length ? all[0] : null;
}

function findJavaForMajor(major) {
  const all = findAllJava();
  if (!all.length) return null;
  if (!major) return all[0];
  return all.find((j) => j.major === major) || all[0];
}

function guessRequiredMajor(mcVersion) {
  const m = String(mcVersion).match(/^1\.(\d+)/);
  if (!m) return null;
  const minor = parseInt(m[1], 10);
  if (minor >= 22) return 21;
  if (minor >= 18) return 21;
  if (minor >= 17) return 17;
  if (minor >= 16) return 8;
  return 8;
}

function offlineUuid(name) {
  const md5 = crypto.createHash('md5').update('OfflinePlayer:' + name).digest();
  md5[6] = (md5[6] & 0x0f) | 0x30;
  md5[8] = (md5[8] & 0x3f) | 0x80;
  const hex = md5.toString('hex');
  return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
}

/* ---------- Progress reporter ---------- */

function createReporter(onProgress) {
  let lastEmit = 0;
  const emit = (data) => {
    const now = Date.now();
    if (now - lastEmit < 25) return;
    lastEmit = now;
    onProgress(data);
  };
  return {
    set(pct, text) {
      emit({ type: 'progress', percentage: pct, text: text });
    },
    track(start, end, text) {
      return (received, total) => {
        const pct = total > 0 ? start + (end - start) * (received / total) : start;
        emit({ type: 'progress', percentage: Math.round(pct), text: text });
      };
    }
  };
}

/* ---------- Install helpers ---------- */

function parseMavenMeta(xml) {
  const versions = [];
  const re = /<version>([^<]+)<\/version>/g;
  let m;
  while ((m = re.exec(xml)) !== null) versions.push(m[1]);
  return versions;
}

function compareNumeric(a, b) {
  const ap = a.split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const bp = b.split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i++) {
    const x = ap[i] || 0, y = bp[i] || 0;
    if (x !== y) return y - x;
  }
  return 0;
}

function toMavenPath(name) {
  const parts = name.split(':');
  const [group, artifact, version] = parts;
  const classifier = parts[3];
  return group.replace(/\./g, '/') + '/' + artifact + '/' + version + '/' + artifact + '-' + version + (classifier ? '-' + classifier : '') + '.jar';
}

const normArch = (a) => ({ x86: 'x86', ia32: 'x86', x64: 'x64', x86_64: 'x64', arm64: 'arm64' }[a] || a);
const normOsName = (n) => (n === 'win32' ? 'windows' : n);

function libRuleAllowed(rules) {
  if (!rules) return true;
  const list = Array.isArray(rules) ? rules : [rules];
  let allows = false;
  for (const r of list) {
    let applies = true;
    if (r.os) {
      if (r.os.name && normOsName(r.os.name) !== normOsName(process.platform)) applies = false;
      if (applies && r.os.arch && normArch(r.os.arch) !== normArch(process.arch)) applies = false;
      if (applies && r.os.version && !new RegExp('^' + r.os.version + '$').test(os.release())) applies = false;
    }
    if (applies && r.features) {
      for (const [k, v] of Object.entries(r.features)) {
        if (({}[k]) !== undefined && (({}[k]) || false) !== v) applies = false;
      }
    }
    if (!applies) continue;
    if (r.action === 'disallow') return false;
    allows = true;
  }
  return allows;
}

async function installLibraries(versionJson, root, mavenDefault, reporter, alwaysDownload, noVerifyMissingSha) {
  const libsDir = path.join(root, 'libraries');
  const classpath = [];
  const missing = [];
  for (const lib of versionJson.libraries || []) {
    if (lib.clientreq === false) continue;
    if (!libRuleAllowed(lib.rules)) continue;
    let a = lib.downloads && lib.downloads.artifact;
    let dest;
    if (a && a.path) {
      dest = path.join(libsDir, a.path);
    } else if (lib.downloads && !lib.downloads.artifact) {
      const cl = lib.downloads.classifiers && lib.downloads.classifiers['natives-' + normOsName(process.platform)];
      continue; // natives handled separately
    } else if (lib.name) {
      const mavenPath = toMavenPath(lib.name);
      const baseUrl = (lib.url && String(lib.url).trim())
        ? String(lib.url).replace(/\/+$/, '')
        : (mavenDefault || 'https://libraries.minecraft.net').replace(/\/+$/, '');
      a = { url: baseUrl + '/' + mavenPath, path: mavenPath, size: lib.size, sha1: lib.sha1 };
      dest = path.join(libsDir, mavenPath);
    } else {
      continue;
    }
    classpath.push(dest);
    if (!fs.existsSync(dest)) {
      missing.push({ a, dest });
    } else if (a.sha1 && !(await verifyFile(dest, a.size, a.sha1))) {
      fs.unlinkSync(dest);
      missing.push({ a, dest });
    }
  }
  const total = missing.reduce((s, m) => s + (m.a.size || 0), 0);
  let done = 0;
  for (const m of missing) {
    if (!m.a || !m.a.url) continue;
    await download(m.a.url, m.dest, null, m.a.size, m.a.sha1);
    done += m.a.size || 0;
    if (reporter && total) reporter(done, total);
  }
  // verify all classpath files exist; drop any that failed to resolve
  return classpath.filter((p) => fs.existsSync(p));
}

async function installNatives(client, root, versionId) {
  const libsDir = path.join(root, 'libraries');
  const nativesDir = path.join(root, 'natives', versionId);
  fs.mkdirSync(nativesDir, { recursive: true });
  const seen = new Set();
  const curOs = normOsName(process.platform);
  const candidates = [];
  for (const lib of client.libraries || []) {
    if (lib.clientreq === false) continue;
    if (!libRuleAllowed(lib.rules)) continue;
    const cl = lib.downloads && lib.downloads.classifiers && lib.downloads.classifiers['natives-' + curOs];
    if (cl && cl.path) {
      candidates.push({ dest: path.join(libsDir, cl.path), cl });
      continue;
    }
    const isNativesName = /:natives-/.test(lib.name || '');
    const allowed = !lib.rules || lib.rules.some((r) => r.action === 'allow' && (!r.os || !r.os.name || normOsName(r.os.name) === curOs));
    if (isNativesName && allowed) {
      const a = lib.downloads && lib.downloads.artifact;
      if (a && a.path) candidates.push({ dest: path.join(libsDir, a.path), cl: a });
    }
  }
  for (const { dest, cl } of candidates) {
    if (!fs.existsSync(dest) || (cl.sha1 && !(await verifyFile(dest, cl.size, cl.sha1)))) {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
      if (cl.url) await download(cl.url, dest, null, cl.size, cl.sha1);
    }
    if (seen.has(dest)) continue;
    seen.add(dest);
    if (!fs.existsSync(dest)) continue;
    try {
      const zip = new AdmZip(dest);
      zip.getEntries().forEach((entry) => {
        const base = path.basename(entry.entryName);
        if (/\.(dll|so|dylib)$/i.test(base)) {
          const out = path.join(nativesDir, base);
          if (!fs.existsSync(out)) fs.writeFileSync(out, entry.getData());
        }
      });
    } catch (e) { /* skip broken native jar */ }
  }
  return nativesDir;
}

async function assetIsValid(p, o) {
  if (!fs.existsSync(p)) return false;
  if (fs.statSync(p).size !== o.size) return false;
  try {
    return (await sha1File(p)) === o.hash;
  } catch {
    return false;
  }
}

async function downloadAssets(index, root, reporter) {
  const objectsDir = path.join(root, 'assets', 'objects');
  const entries = Object.entries(index.objects || {}).map(([p, o]) => ({ p, ...o }));
  const total = entries.reduce((s, o) => s + (o.size || 0), 0);

  const CHECK_CONCURRENCY = 24;
  const todo = [];
  let checkIndex = 0;
  const checker = async () => {
    while (checkIndex < entries.length) {
      const o = entries[checkIndex++];
      const p = path.join(objectsDir, o.hash.slice(0, 2), o.hash);
      if (!(await assetIsValid(p, o))) todo.push(o);
    }
  };
  const checkers = Array.from({ length: Math.min(CHECK_CONCURRENCY, entries.length) }, () => checker());
  await Promise.all(checkers);

  let done = total - todo.reduce((s, o) => s + (o.size || 0), 0);

  const CONCURRENCY = 12;
  let dlIndex = 0;
  const worker = async () => {
    while (dlIndex < todo.length) {
      const o = todo[dlIndex++];
      const p = path.join(objectsDir, o.hash.slice(0, 2), o.hash);
      try {
        await downloadWithRetry(RESOURCES_URL + o.hash.slice(0, 2) + '/' + o.hash, p, o.size, null, o.hash);
        done += o.size || 0;
        reporter.set(total ? Math.round(30 + 58 * (done / total)) : 88, 'Скачивание ассетов');
      } catch (e) {
        done += o.size || 0;
      }
    }
  };
  const workers = Array.from({ length: Math.min(CONCURRENCY, todo.length) }, () => worker());
  await Promise.all(workers);

  return { entries, virtual: !!index.virtual || !!index.map_to_resources };
}

async function deployVirtualAssets(index, root, reporter, gameVersion) {
  const objectsDir = path.join(root, 'assets', 'objects');
  const virtualRoot = path.join(root, 'assets', 'virtual', 'legacy');
  const gameResources = path.join(root, 'versions', gameVersion || 'default', 'game', 'resources');
  let deployed = 0;
  let failed = 0;
  for (const [virtualPath, o] of Object.entries(index.objects || {})) {
    const src = path.join(objectsDir, o.hash.slice(0, 2), o.hash);
    if (!fs.existsSync(src)) continue;
    for (const dest of [path.join(virtualRoot, virtualPath), path.join(gameResources, virtualPath)]) {
      if (fs.existsSync(dest) && fs.statSync(dest).size === o.size) continue;
      try {
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(src, dest);
        deployed++;
      } catch (e) {
        failed++;
      }
    }
  }
  return { deployed, failed };
}

function ensureLauncherProfile(root) {
  const profilePath = path.join(root, 'launcher_profiles.json');
  if (!fs.existsSync(profilePath)) {
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(profilePath, JSON.stringify({ profiles: {}, selectedProfileName: '', clientToken: crypto.randomUUID() }));
  }
}

async function installBase(gameVersion, reporter, mavenDefault) {
  const root = launcherRoot();
  const versionDir = path.join(root, 'versions', gameVersion);
  const versionJsonPath = path.join(versionDir, gameVersion + '.json');
  const jarPath = path.join(versionDir, gameVersion + '.jar');

  reporter.set(1, 'Получение списка версий...');
  const manifest = await fetchJson(VERSION_MANIFEST);
  const entry = manifest.versions.find((v) => v.id === gameVersion);
  if (!entry) throw new Error('Версия ' + gameVersion + ' не найдена');

  let versionJson;
  if (fs.existsSync(versionJsonPath) && entry.sha1) {
    try {
      const ok = await verifyFile(versionJsonPath, entry.size, entry.sha1);
      if (!ok) fs.unlinkSync(versionJsonPath);
    } catch (e) { fs.unlinkSync(versionJsonPath); }
  }
  if (!fs.existsSync(versionJsonPath)) {
    reporter.set(2, 'Скачивание описания версии...');
    versionJson = await fetchJson(entry.url);
    fs.mkdirSync(versionDir, { recursive: true });
    fs.writeFileSync(versionJsonPath, JSON.stringify(versionJson));
  } else {
    try {
      versionJson = JSON.parse(fs.readFileSync(versionJsonPath, 'utf-8'));
    } catch (e) {
      fs.unlinkSync(versionJsonPath);
      versionJson = await fetchJson(entry.url);
      fs.writeFileSync(versionJsonPath, JSON.stringify(versionJson));
    }
  }

  const client = versionJson.downloads && versionJson.downloads.client;
  if (client && !(fs.existsSync(jarPath) && client.sha1 && await verifyFile(jarPath, client.size, client.sha1))) {
    if (!client.url) throw new Error('Версия ' + gameVersion + ' не содержит URL клиента');
    await downloadWithRetry(client.url, jarPath, client.size, reporter.track(3, 26, 'Скачивание клиента'), client.sha1);
  }

  const assetIndex = versionJson.assetIndex;
  let virtualAssets = false;
  if (assetIndex && assetIndex.id && assetIndex.url) {
    const indexFile = path.join(root, 'assets', 'indexes', assetIndex.id + '.json');
    if (!(fs.existsSync(indexFile) && assetIndex.sha1 && await verifyFile(indexFile, assetIndex.size, assetIndex.sha1))) {
      reporter.set(27, 'Скачивание индекса ассетов...');
      await downloadWithRetry(assetIndex.url, indexFile, assetIndex.size, null, assetIndex.sha1);
    }
    const index = JSON.parse(fs.readFileSync(indexFile, 'utf-8'));
    const res = await downloadAssets(index, root, reporter);
    virtualAssets = res.virtual;
    if (virtualAssets) await deployVirtualAssets(index, root, reporter, gameVersion);
  }

  const classpath = await installLibraries(versionJson, root, mavenDefault, reporter.track(88, 95, 'Скачивание библиотек'), true);
  const nativesDir = await installNatives(versionJson, root, gameVersion);

  return { client: versionJson, classpath, nativesDir, jarPath, assetId: (assetIndex && assetIndex.id) || null, virtualAssets };
}

/* ---------- Fabric / Quilt ---------- */

async function resolveFabric(gameVersion) {
  const list = await fetchJson(FABRIC_META + '/' + gameVersion);
  if (!list || !list.length) throw new Error('Fabric не поддерживает версию ' + gameVersion);
  const loaderVersion = list[0].loader.version;
  const profile = await fetchJson(FABRIC_META + '/' + gameVersion + '/' + loaderVersion + '/profile/json');
  return { id: gameVersion + '-fabric-loader-' + loaderVersion, profile, baseVersion: gameVersion };
}

async function resolveQuilt(gameVersion) {
  const list = await fetchJson(QUILT_META + '/' + gameVersion);
  if (!list || !list.length) throw new Error('Quilt не поддерживает версию ' + gameVersion);
  const loaderVersion = list[0].loader.version;
  const profile = await fetchJson(QUILT_META + '/' + gameVersion + '/' + loaderVersion + '/profile/json');
  return { id: gameVersion + '-quilt-loader-' + loaderVersion, profile, baseVersion: gameVersion };
}

/* ---------- Forge / NeoForge installers ---------- */

async function resolveForge(gameVersion, reporter) {
  const xml = await fetchText(FORGE_META);
  const all = parseMavenMeta(xml);
  const matches = all.filter((v) => v.startsWith(gameVersion + '-'));
  if (!matches.length) throw new Error('Forge не поддерживает версию ' + gameVersion);
  const chosen = matches.sort(compareNumeric)[0];
  return { maven: FORGE_MAVEN, forgeVersion: chosen, loader: 'forge' };
}

async function resolveNeoForge(gameVersion, reporter) {
  const xml = await fetchText(NEOFORGE_META);
  const all = parseMavenMeta(xml);
  const prefix = gameVersion.replace(/^1\./, '') + '.';
  let matches = all.filter((v) => v.startsWith(prefix) && !/\b(beta|rc)\d*$/i.test(v));
  if (!matches.length) matches = all.filter((v) => v.startsWith(prefix));
  if (!matches.length) throw new Error('NeoForge не поддерживает версию ' + gameVersion);
  const chosen = matches.sort(compareNumeric)[0];
  return { maven: NEOFORGE_MAVEN, forgeVersion: chosen, loader: 'neoforge' };
}

async function downloadForgeInstaller(maven, forgeVersion, loader, reporter) {
  const name = loader === 'neoforge' ? 'neoforge' : 'forge';
  const groupPath = loader === 'neoforge' ? 'net/neoforged/neoforge' : 'net/minecraftforge/forge';
  const installerUrl = maven + '/' + groupPath + '/' + forgeVersion + '/' + name + '-' + forgeVersion + '-installer.jar';
  reporter.set(33, 'Скачивание установщика ' + loader + ' ' + forgeVersion + '...');
  const root = launcherRoot();
  const installerPath = path.join(root, 'libraries', name + '-installer-' + forgeVersion + '.jar');
  await download(installerUrl, installerPath, null, 0, null);
  return installerPath;
}

function extractForgeFromInstaller(installerPath, root, forgeVersion, loader) {
  try {
    const zip = new AdmZip(installerPath);
    const profileEntry = zip.getEntry('install_profile.json');
    if (!profileEntry) return null;
    const data = JSON.parse(profileEntry.getData().toString('utf-8'));
    const versionInfo = data.versionInfo;
    if (!versionInfo) return null;

    const filePath = data.install && data.install.filePath;
    const mavenPath = (data.install && data.install.path) || data.path;
    if (filePath && mavenPath) {
      const universal = zip.getEntry(filePath);
      if (universal) {
        const rel = toMavenPath(mavenPath);
        const dest = path.join(root, 'libraries', rel);
        if (!fs.existsSync(dest)) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, universal.getData());
        }
      }
    }
    const id = versionInfo.id || (forgeVersion + (loader === 'forge' ? '-forge' : '-neoforge'));
    const baseVersion = versionInfo.inheritsFrom || (data.install && data.install.minecraft) || forgeVersion.split('-')[0];
    return { id: id, profile: versionInfo, baseVersion: baseVersion };
  } catch (e) {
    return null;
  }
}

async function installForge(loaderObj, baseVersion, reporter) {
  const { maven, forgeVersion, loader } = loaderObj;
  const root = launcherRoot();
  const installerPath = await downloadForgeInstaller(maven, forgeVersion, loader, reporter);

  const extracted = extractForgeFromInstaller(installerPath, root, forgeVersion, loader);
  if (extracted && extracted.profile) {
    reporter.set(36, 'Установка ' + loader + '...');
    return extracted;
  }

  reporter.set(36, 'Установка ' + loader + ' ' + forgeVersion + '...');
  ensureLauncherProfile(root);
  const java = findJavaForMajor(guessRequiredMajor(baseVersion));
  if (!java) throw new Error('Java не найдена для установки ' + loader);
  await runProcess(java.path, ['-jar', installerPath, '--installClient', root]);

  const id = baseVersion + '-' + loader + '-' + forgeVersion.replace(baseVersion + '-', '');
  const dir = path.join(root, 'versions');
  let profilePath = null;
  if (fs.existsSync(path.join(dir, id))) profilePath = path.join(dir, id, id + '.json');
  if (!profilePath && fs.existsSync(dir)) {
    const folders = fs.readdirSync(dir);
    const match = folders.find((f) => f.startsWith(baseVersion + '-') && f.includes(loader));
    if (match) profilePath = path.join(dir, match, match + '.json');
  }
  if (!profilePath || !fs.existsSync(profilePath)) throw new Error('Не удалось найти профиль ' + loader + ' после установки');
  const profile = JSON.parse(fs.readFileSync(profilePath, 'utf-8'));
  return { id: path.basename(profilePath, '.json'), profile, baseVersion };
}

async function installLoaderProfile(profile, base, mavenDefault, reporter) {
  const root = launcherRoot();
  const profileLibs = await installLibraries(profile, root, mavenDefault, reporter.track(94, 99, 'Скачивание библиотек загрузчика'), true);
  const seen = new Set();
  const merged = [];
  for (const p of [...base.classpath, ...profileLibs]) {
    const key = path.resolve(p);
    if (!seen.has(key)) { seen.add(key); merged.push(p); }
  }
  return {
    client: unionClient(base.client, profile),
    baseClient: base.client,
    classpath: merged,
    nativesDir: base.nativesDir,
    jarPath: base.jarPath,
    assetId: base.assetId,
    virtualAssets: base.virtualAssets
  };
}

function unionClient(baseClient, profile) {
  const out = { ...baseClient };
  const merge = (src) => {
    if (!src) return;
    if (src.mainClass) out.mainClass = src.mainClass;
    if (src.jar) out.jar = src.jar;
    if (src.minecraftArguments !== undefined) out.minecraftArguments = src.minecraftArguments;
    if (src.arguments) out.arguments = src.arguments;
    if (src.javaVersion) out.javaVersion = src.javaVersion;
    if (src.type) out.type = src.type;
  };
  merge(profile);
  return out;
}

/* ---------- Launch command ---------- */

function currentOs() {
  return { osName: normOsName(process.platform), arch: normArch(process.arch) };
}

function splitMinecraftArguments(str, tokens) {
  const cleaned = str.replace(/["']?(\$\{[^}]+\})["']?/g, (m, key) => tokens[key] !== undefined ? tokens[key] : m);
  return cleaned.split(/\s+/).filter(Boolean);
}

function buildLaunchCommand(opts, installed) {
  const { username, version, ram, resolution, javaPath, gameInstanceDir } = opts;
  const account = opts.account || null;
  const root = launcherRoot();
  const gameDir = gameInstanceDir ? path.resolve(launcherRoot(), gameInstanceDir) : path.join(root, 'versions', version, 'game');
  const assetsRoot = path.join(root, 'assets');
  const assetsDir = installed.virtualAssets ? path.join(assetsRoot, 'virtual', 'legacy') : assetsRoot;

  // Build classpath: native jar + libs
  const cpParts = [];
  for (const p of installed.classpath || []) cpParts.push(p);
  if (installed.jarPath && fs.existsSync(installed.jarPath) && !cpParts.some((p) => path.resolve(p) === path.resolve(installed.jarPath))) {
    cpParts.push(installed.jarPath);
  }
  const classpath = cpParts.join(';');

  const isElyby = !!(account && account.type === 'elyby');
  const playerName = (isElyby && account.selectedName) ? account.selectedName
    : (username || (account && (account.name || account.username)) || 'Steve');
  const uuid = (isElyby && account.uuid) ? account.uuid : offlineUuid(playerName);
  const accessToken = (isElyby && account.accessToken) ? account.accessToken : '0';
  const app = installed.client || installed.baseClient || {};
  const mainClass = app.mainClass || 'net.minecraft.client.main.Main';
  const fallbackArgs = app.minecraftArguments;

  const tokens = {
    '${auth_player_name}': playerName,
    '${auth_session}': 'token:' + accessToken + ':' + uuid,
    '${auth_uuid}': uuid,
    '${auth_access_token}': accessToken,
    '${user_type}': isElyby ? 'mojang' : 'legacy',
    '${user_properties}': '{}',
    '${clientid}': '0',
    '${auth_xuid}': '0',
    '${game_directory}': gameDir,
    '${game_assets}': assetsDir,
    '${assets_root}': assetsRoot,
    '${assets_index_name}': installed.assetId || 'legacy',
    '${version_name}': version,
    '${version_type}': 'release',
    '${launcher_name}': 'RustPvP',
    '${launcher_version}': '3.2.0',
    '${classpath}': classpath,
    '${natives_directory}': installed.nativesDir || '',
    '${resolution_width}': resolution ? String(resolution.width) : '854',
    '${resolution_height}': resolution ? String(resolution.height) : '480'
  };
  const subst = (s) => String(s).replace(/\$\{[^}]+\}/g, (m) => (tokens[m] !== undefined ? tokens[m] : ''));

  const { osName, arch } = currentOs();
  const ruleOk = (rules) => {
    if (!rules || !rules.length) return true;
    return rules.every((r) => {
      if (r.os) {
        const osRule = r.os;
        if (osRule.name && normOsName(osRule.name) !== osName) return false;
        if (osRule.arch && normArch(osRule.arch) !== arch) return false;
        if (osRule.version && !new RegExp('^' + osRule.version + '$').test(os.release())) return false;
      }
      if (r.action === 'disallow') return true;
      if (r.features) {
        return Object.entries(r.features).every(([k, v]) => {
          const f = k === 'has_custom_resolution' ? !!resolution : (({}[k]) || false);
          return (f || false) === v;
        });
      }
      return true;
    });
  };

  const args = [];
  const mem = Math.max(1, parseInt(ram || '2', 10) || 2);
  args.push('-Xmx' + mem + 'G', '-Xms512M');
  if (isElyby && account.authInjectJar) {
    args.push('-javaagent:' + account.authInjectJar + '=ely.by');
  }
  if (installed.nativesDir) args.push('-Djava.library.path=' + installed.nativesDir);
  args.push('-Dminecraft.launcher.brand=RustPvP');
  args.push('-Dminecraft.launcher.version=3.2.0');

  const jvmSource = (app.arguments && app.arguments.jvm);
  if (jvmSource && jvmSource.length) {
    const extra = [];
    for (const e of jvmSource) {
      if (typeof e === 'string') extra.push(e);
      else if (e && e.rules) {
        if (ruleOk(e.rules)) {
          const v = e.value;
          if (Array.isArray(v)) for (const x of v) extra.push(x);
          else extra.push(v);
        }
      } else if (e) {
        const v = e.value;
        if (Array.isArray(v)) for (const x of v) extra.push(x);
        else extra.push(v);
      }
    }
    for (const raw of extra) {
      const e = subst(raw);
      if (!e || e === '${classpath}' || e === '-cp' || e === '-Xmx' || e.startsWith('-Xmx') || e.startsWith('-Xms') || e.startsWith('-Djava.library.path=')) continue;
      args.splice(args.length - 2, 0, e);
    }
  }

  args.splice(args.length - 2, 0, '-cp', classpath);
  args.push(mainClass);

  // handle legacy minecraftArguments (1.16 and older, plus forge legacy)
  if (fallbackArgs) {
    for (const piece of splitMinecraftArguments(fallbackArgs, tokens)) args.push(piece);
  }

  // game arguments (modern)
  const gameArgs = app.arguments && app.arguments.game;
  if (gameArgs && gameArgs.length) {
    for (const e of gameArgs) {
      if (typeof e === 'string') {
        if (e === '${resolution_width}' || e === '${resolution_height}') continue;
        args.push(subst(e));
      } else if (e && ruleOk(e.rules)) {
        const v = e.value;
        if (Array.isArray(v)) for (const x of v) args.push(subst(x));
        else args.push(subst(v));
      }
    }
  } else if (!fallbackArgs) {
    args.push('--username', playerName);
    args.push('--version', version);
    args.push('--gameDir', gameDir);
    args.push('--assetsDir', assetsDir);
    args.push('--assetIndex', installed.assetId || 'legacy');
    args.push('--uuid', uuid);
    args.push('--accessToken', accessToken);
    args.push('--userType', isElyby ? 'mojang' : 'legacy');
    args.push('--versionType', 'release');
  }

  if (resolution) {
    if (resolution.fullscreen) args.push('--fullscreen');
    else args.push('--width', String(resolution.width), '--height', String(resolution.height));
  }

  return { javaPath: opts.javaPath, args, gameDir, mainClass };
}

/* ---------- Version list ---------- */

async function getVersionList() {
  const manifest = await fetchJson(VERSION_MANIFEST);
  return { list: manifest.versions.map((v) => ({ id: v.id, type: v.type })), latest: manifest.latest || {} };
}

async function getSupportedVersions(loader) {
  const list = await getVersionList();
  if (loader === 'vanilla') return { ok: true, ids: null, all: list.list };
  if (loader === 'fabric' || loader === 'quilt') {
    const meta = loader === 'fabric' ? 'https://meta.fabricmc.net/v2/versions/game' : 'https://meta.quiltmc.org/v3/versions/game';
    const g = await fetchJson(meta);
    return { ok: true, ids: g.map((x) => x.version), all: list.list };
  }
  if (loader === 'forge' || loader === 'neoforge') {
    const xml = await fetchText(loader === 'forge' ? FORGE_META : NEOFORGE_META);
    const raw = parseMavenMeta(xml);
    const set = new Set();
    for (const v of raw) {
      if (loader === 'forge') {
        set.add(v.split('-')[0]);
      } else {
        const m = v.match(/^(\d+)\.(\d+)/);
        if (m && m[1] === '20' || (m && m[1].length === 2)) set.add('1.' + m[1] + '.' + m[2]);
      }
    }
    return { ok: true, ids: [...set], all: list.list };
  }
  return { ok: true, ids: null, all: list.list };
}

/* ---------- Launch ---------- */

async function launchMinecraft(opts, onProgress) {
  const reporter = createReporter(onProgress);
  const root = launcherRoot();
  const loader = opts.loader || 'vanilla';
  const gameId = opts.version;
  const activeAccount = await prepareAccount(opts.account || null, reporter);

  let launchVersion = gameId;
  let profile = null;
  let mavenDefault = LOADER_MAVEN[loader] || 'https://libraries.minecraft.net';

  if (loader === 'fabric') {
    reporter.set(28, 'Поиск Fabric для ' + gameId + '...');
    const f = await resolveFabric(gameId);
    launchVersion = f.id;
    profile = f.profile;
  } else if (loader === 'quilt') {
    reporter.set(28, 'Поиск Quilt для ' + gameId + '...');
    const f = await resolveQuilt(gameId);
    launchVersion = f.id;
    profile = f.profile;
  } else if (loader === 'forge') {
    const f = await installForge(await resolveForge(gameId, reporter), gameId, reporter);
    launchVersion = f.id;
    profile = f.profile;
  } else if (loader === 'neoforge') {
    const f = await installForge(await resolveNeoForge(gameId, reporter), gameId, reporter);
    launchVersion = f.id;
    profile = f.profile;
  }

  const base = await installBase(gameId, reporter, mavenDefault);

  let installed;
  if (profile) {
    installed = await installLoaderProfile(profile, base, mavenDefault, reporter);
  } else {
    installed = { client: base.client, baseClient: base.client, classpath: base.classpath, nativesDir: base.nativesDir, jarPath: base.jarPath, assetId: base.assetId, virtualAssets: base.virtualAssets };
  }

  const profileJava = (profile && profile.javaVersion) || (installed.client && installed.client.javaVersion);
  const requiredMajor = (profileJava && profileJava.majorVersion) || guessRequiredMajor(gameId);

  let java = null;
  if (opts.javaPath) {
    const explicit = findAllJava().find((j) => j.path === opts.javaPath);
    if (explicit) java = explicit;
  }
  if (!java) java = findJavaForMajor(requiredMajor) || findJava();
  if (!java) throw new Error('Java не найдена. Установите Java и попробуйте снова.');

  const configureDir = opts.instanceDir;
  const cmd = buildLaunchCommand({ ...opts, account: activeAccount, version: launchVersion, javaPath: java.path, gameInstanceDir: configureDir }, installed);
  fs.mkdirSync(cmd.gameDir, { recursive: true });
  const gameSubdirs = ['mods', 'resourcepacks', 'shaderpacks', 'saves', 'config', 'logs', 'screenshots', 'datapacks', 'crash-reports', 'server-resource-packs'];
  for (const sub of gameSubdirs) fs.mkdirSync(path.join(cmd.gameDir, sub), { recursive: true });
  reporter.set(100, 'Запуск Java ' + (java.version || '') + '...');

  const logPath = path.join(launcherRoot(), 'logs', 'latest.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const logFd = fs.openSync(logPath, 'a');
  let logClosed = false;
  fs.writeSync(logFd, '\n==== ' + new Date().toISOString() + ' ====\n');
  const closeLog = () => {
    if (!logClosed) {
      logClosed = true;
      try { fs.closeSync(logFd); } catch (e) {}
    }
  };

  return new Promise((resolve, reject) => {
    const child = spawn(cmd.javaPath, cmd.args, { cwd: cmd.gameDir });
    child.stdout && child.stdout.on('data', (d) => { if (!logClosed) fs.writeSync(logFd, d); });
    child.stderr && child.stderr.on('data', (d) => { if (!logClosed) fs.writeSync(logFd, d); });
    child.on('close', () => { closeLog(); });
    child.on('error', (e) => { closeLog(); reject(e); });
    child.on('spawn', () => {
      setTimeout(() => {
        if (child.exitCode !== null && child.exitCode !== 0) {
          closeLog();
          reject(new Error('Minecraft завершился сразу (код ' + child.exitCode + '). Подробности в ' + logPath));
        }
      }, 1500);
      resolve(child);
    });
  });
}

/* ---------- Modpacks (сборки) ---------- */

function packsRoot() {
  return path.join(launcherRoot(), 'modpacks');
}

function listModpacks() {
  const dir = packsRoot();
  const packs = [];
  try {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name, 'modpack.json');
      if (fs.existsSync(p)) {
        try { packs.push(JSON.parse(fs.readFileSync(p, 'utf-8'))); } catch (e) {}
      }
    }
  } catch (e) {}
  return packs;
}

function createModpack(entry) {
  const dir = packsRoot();
  fs.mkdirSync(dir, { recursive: true });
  const id = entry.id || String(Date.now());
  const packDir = path.join(dir, id);
  fs.mkdirSync(packDir, { recursive: true });
  const def = {
    id,
    name: String(entry.name || 'Сборка ' + id).trim().slice(0, 60),
    version: entry.version || '1.20.1',
    loader: LOADERS.includes(entry.loader) ? entry.loader : 'vanilla',
    ram: entry.ram || '2',
    resolution: entry.resolution || '1280 x 720',
    createdAt: new Date().toISOString()
  };
  fs.writeFileSync(path.join(packDir, 'modpack.json'), JSON.stringify(def, null, 2));
  for (const sub of ['mods', 'config', 'resourcepacks', 'saves', 'logs']) fs.mkdirSync(path.join(packDir, sub), { recursive: true });
  return def;
}

function deleteModpack(id) {
  const dir = path.join(packsRoot(), id);
  try {
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch (e) {
    return false;
  }
}

function findModpack(id) {
  const p = path.join(packsRoot(), id, 'modpack.json');
  if (fs.existsSync(p)) {
    try { return JSON.parse(fs.readFileSync(p, 'utf-8')); } catch (e) {}
  }
  return null;
}

/* ---------- Config / settings ---------- */

function configFile() {
  return path.join(launcherRoot(), 'config.json');
}

function getConfig() {
  try {
    if (fs.existsSync(configFile())) return JSON.parse(fs.readFileSync(configFile(), 'utf-8') || '{}');
  } catch (e) {}
  return {};
}

function setConfig(patch) {
  fs.mkdirSync(launcherRoot(), { recursive: true });
  const cfg = { ...getConfig(), ...patch };
  fs.writeFileSync(configFile(), JSON.stringify(cfg, null, 2));
  return cfg;
}

/* ---------- Modrinth / CurseForge (каталог модов) ---------- */

const MODRINTH_API = 'https://api.modrinth.com/v2';
const CURSEFORGE_API = 'https://api.curseforge.com/v1';

const MODRINTH_LOADERS = {
  fabric: ['fabric'],
  quilt: ['quilt'],
  forge: ['forge'],
  neoforge: ['neoforge'],
  vanilla: []
};
const CURSEFORGE_LOADERS = {
  forge: 1,
  fabric: 4,
  quilt: 5,
  neoforge: 6,
  vanilla: 0
};

function httpRequest(url, reqOpts = {}) {
  const isHttps = /^https:/.test(url);
  const mod = isHttps ? https : http;
  const agent = isHttps ? httpsAgent : httpAgent;
  const method = (reqOpts.method || 'GET').toUpperCase();
  const body = reqOpts.body;
  return new Promise((resolve, reject) => {
    const request = mod.request(url, {
      method,
      agent,
      headers: {
        'User-Agent': 'RustPvP-Launcher/3.2.0',
        'Accept': 'application/json',
        ...(reqOpts.headers || {})
      }
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        httpRequest(new URL(res.headers.location, url).toString(), reqOpts).then(resolve, reject);
        return;
      }
      res.setEncoding('utf-8');
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, body: data, headers: res.headers }));
      res.on('error', reject);
    });
    request.setTimeout(reqOpts.timeout || 60000, () => request.destroy(new Error('Таймаут запроса: ' + url)));
    request.on('error', reject);
    if (body) request.write(typeof body === 'string' ? body : JSON.stringify(body));
    request.end();
  });
}

async function fetchJsonOpts(url, reqOpts = {}) {
  const res = await httpRequest(url, reqOpts);
  let parsed = null;
  try { parsed = res.body ? JSON.parse(res.body) : null; } catch (e) { parsed = null; }
  if (res.status >= 200 && res.status < 300) return parsed;
  const msg = (parsed && (parsed.errorMessage || parsed.error || parsed.message || parsed.detail))
    || ('HTTP ' + res.status + ' — ' + url);
  throw new Error(String(msg));
}

function curseForgeHeaders() {
  const key = (getConfig().curseforgeKey || '').trim();
  if (!key) throw new Error('Укажите CurseForge API-ключ в настройках (требуется для каталога CurseForge)');
  return { 'x-api-key': key };
}

function mapModrinthHit(h) {
  return {
    provider: 'modrinth',
    id: h.slug,
    title: h.title,
    description: h.description || '',
    downloads: h.downloads || 0,
    iconUrl: h.icon_url || '',
    author: h.author || '',
    categories: h.categories || []
  };
}

/* ---------- Новости из разных источников (лента) ---------- */

const NEWS_BASE = 'https://launchercontent.mojang.com';
const NEWS_V2_URL = NEWS_BASE + '/v2/news.json';
const PATCH_NOTES_URL = NEWS_BASE + '/v2/javaPatchNotes.json';
const FORUM_RSS_URL = 'https://www.minecraftforum.net/news.rss';

function pickImage(img) {
  let imageUrl = '';
  if (img && typeof img === 'object') {
    imageUrl = img.url || '';
  } else if (typeof img === 'string') {
    imageUrl = img;
  }
  if (/^\/\//.test(imageUrl)) {
    imageUrl = 'https:' + imageUrl;
  } else if (/^\//.test(imageUrl)) {
    imageUrl = NEWS_BASE + imageUrl;
  }
  return imageUrl;
}

function stripHtml(s) {
  return String(s || '')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

function formatDate(d) {
  if (!d) return '';
  const s = String(d);
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const p = new Date(s);
  return isNaN(p.getTime()) ? '' : p.toISOString().slice(0, 10);
}

function parseRss(xml) {
  const list = (xml.match(/<item[\s\S]*?<\/item>/gi) || []).map((block) => {
    const grab = (tag) => {
      const m = block.match(new RegExp('<' + tag + '[^>]*>([\\s\\S]*?)<\\/' + tag + '>', 'i'));
      return m ? m[1].trim() : '';
    };
    const title = stripHtml(grab('title'));
    if (!title) return null;
    const enc = block.match(/<enclosure[^>]*url="([^"]+)"/i);
    return {
      title,
      link: grab('link'),
      date: formatDate(grab('pubDate')),
      text: stripHtml(grab('description')).slice(0, 220),
      imageUrl: enc ? enc[1] : ''
    };
  });
  return list.filter((i) => i);
}

async function fetchMojangV2News() {
  const data = await fetchJsonOpts(NEWS_V2_URL);
  const entries = (data && Array.isArray(data.entries)) ? data.entries : [];
  return entries.map((e) => ({
    id: e.id || e.title,
    title: String(e.title || ''),
    text: stripHtml(e.text),
    date: formatDate(e.date),
    category: e.category || '',
    type: e.type || e.tag || '',
    newsType: String(Array.isArray(e.newsType) ? e.newsType.join(', ') : (e.newsType || '')),
    imageUrl: pickImage(e.playPageImage || e.newsPageImage || e.image),
    link: e.readMoreLink || '',
    source: 'Minecraft.net'
  })).filter((e) => e.title);
}

async function fetchJavaPatchNotes() {
  const data = await fetchJsonOpts(PATCH_NOTES_URL);
  const entries = (data && Array.isArray(data.entries)) ? data.entries : [];
  return entries.slice(0, 24).map((e) => ({
    id: e.id || e.title,
    title: String(e.title || ''),
    text: stripHtml(e.shortText),
    date: formatDate(e.date),
    category: 'Java Edition',
    type: String(e.type || ''),
    newsType: 'Патчноут',
    imageUrl: pickImage(e.image),
    link: 'https://www.minecraft.net/en-us/version/' + encodeURIComponent(String(e.version || '')),
    source: 'Minecraft.net'
  })).filter((e) => e.title);
}

async function fetchForumRss() {
  const xml = await fetchText(FORUM_RSS_URL);
  return parseRss(xml).map((i) => ({
    id: i.link || i.title,
    title: i.title,
    text: i.text,
    date: i.date,
    category: 'Сообщество',
    type: '',
    newsType: 'Форум',
    imageUrl: i.imageUrl,
    link: i.link,
    source: 'Minecraft Forum'
  }));
}

let newsCache = null;
let newsCacheTime = 0;
const NEWS_CACHE_MS = 5 * 60 * 1000;

async function getNews() {
  const now = Date.now();
  if (newsCache && now - newsCacheTime < NEWS_CACHE_MS) return newsCache;
  const settled = await Promise.allSettled([
    fetchMojangV2News(),
    fetchJavaPatchNotes(),
    fetchForumRss()
  ]);
  const all = [];
  settled.forEach((r) => { if (r.status === 'fulfilled' && Array.isArray(r.value)) all.push(...r.value); });
  if (!all.length) {
    const data = await fetchJsonOpts('https://launchercontent.mojang.com/news.json');
    const entries = (data && Array.isArray(data.entries)) ? data.entries : [];
    all.push(...entries.map((e) => ({
      id: e.title,
      title: String(e.title || ''),
      text: stripHtml(e.text),
      date: formatDate(e.date),
      category: e.category || '',
      type: e.type || e.tag || '',
      newsType: String(Array.isArray(e.newsType) ? e.newsType.join(', ') : (e.newsType || '')),
      imageUrl: pickImage(e.playPageImage || e.newsPageImage || e.image),
      link: e.readMoreLink || '',
      source: 'Minecraft.net'
    })));
  }
  const seen = new Set();
  const merged = [];
  all.forEach((n) => {
    const key = (n.title || '').toLowerCase().trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    merged.push(n);
  });
  merged.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  newsCache = merged.slice(0, 40);
  newsCacheTime = now;
  return newsCache;
}

async function getTrendingMods(opts) {
  const params = new URLSearchParams();
  params.set('limit', String((opts && opts.limit) || 8));
  params.set('index', 'downloads');
  const data = await fetchJsonOpts(MODRINTH_API + '/search?' + params.toString());
  return (data.hits || []).map(mapModrinthHit);
}

async function searchMods(opts) {
  const provider = opts.provider || 'modrinth';
  const loader = opts.loader || 'vanilla';
  const gameVersion = opts.gameVersion || null;
  const query = (opts.query || '').trim();

  if (provider === 'modrinth') {
    const facets = [];
    const loaders = MODRINTH_LOADERS[loader] || [];
    if (loaders.length) facets.push(loaders.map((l) => 'categories:' + l));
    if (gameVersion) facets.push(['versions:' + gameVersion, 'versions:' + (gameVersion + '.1')]);
    const params = new URLSearchParams();
    if (query) params.set('query', query);
    params.set('limit', '40');
    params.set('index', 'relevance');
    if (facets.length) params.set('facets', JSON.stringify(facets));
    const data = await fetchJsonOpts(MODRINTH_API + '/search?' + params.toString());
    return (data.hits || []).map(mapModrinthHit);
  }

  if (provider === 'curseforge') {
    const params = new URLSearchParams();
    params.set('gameId', '432');
    params.set('classId', '6');
    if (query) params.set('searchFilter', query);
    const cl = CURSEFORGE_LOADERS[loader];
    if (cl) params.set('modLoaderType', String(cl));
    if (gameVersion) params.set('gameVersion', gameVersion);
    params.set('pageSize', '20');
    params.set('sortField', '6');
    params.set('sortOrder', 'desc');
    const data = await fetchJsonOpts(CURSEFORGE_API + '/mods/search?' + params.toString(), { headers: curseForgeHeaders() });
    return (data.data || []).map((m) => ({
      provider: 'curseforge',
      id: String(m.id),
      title: m.name || 'Без названия',
      description: m.summary || '',
      downloads: m.downloadCount || 0,
      iconUrl: (m.logo && (m.logo.thumbnailUrl || m.logo.url)) || '',
      author: 'curseforge',
      categories: (m.categories || []).map((c) => c.name)
    }));
  }

  return [];
}

async function modVersions(provider, modId, opts) {
  const loader = opts.loader || 'vanilla';
  const gameVersion = opts.gameVersion || null;

  if (provider === 'modrinth') {
    const loaders = MODRINTH_LOADERS[loader] || [];
    const list = await fetchJsonOpts(MODRINTH_API + '/project/' + encodeURIComponent(modId) + '/version');
    const compatible = list.filter((v) => {
      if (gameVersion && !(v.game_versions || []).includes(gameVersion)) return false;
      if (loaders.length && !(v.loaders || []).some((l) => loaders.includes(l))) return false;
      return true;
    });
    compatible.sort((a, b) => (b.date_published || '').localeCompare(a.date_published || ''));
    return compatible.map((v) => ({
      id: v.id,
      name: v.name,
      versionNumber: v.version_number,
      date: v.date_published,
      gameVersions: v.game_versions || [],
      loaders: v.loaders || [],
      file: (v.files && v.files[0]) ? {
        filename: v.files[0].filename,
        url: v.files[0].url,
        size: v.files[0].size || 0,
        sha1: (v.files[0].hashes && v.files[0].hashes.sha1) || null
      } : null
    }));
  }

  if (provider === 'curseforge') {
    const params = new URLSearchParams();
    params.set('pageSize', '40');
    if (gameVersion) params.set('gameVersion', gameVersion);
    const cl = CURSEFORGE_LOADERS[loader];
    if (cl) params.set('modLoaderType', String(cl));
    const data = await fetchJsonOpts(CURSEFORGE_API + '/mods/' + encodeURIComponent(modId) + '/files?' + params.toString(), { headers: curseForgeHeaders() });
    return (data.data || []).map((f) => ({
      id: f.id,
      name: f.displayName || f.fileName || '',
      versionNumber: (f.gameVersions && f.gameVersions[0]) || '',
      date: f.fileDate,
      game_versions: f.gameVersions || [],
      loaders: [],
      file: f.isAvailable && f.downloadUrl ? {
        filename: f.fileName || 'mod.jar',
        url: f.downloadUrl,
        size: f.fileLength || 0,
        sha1: null
      } : null
    }));
  }

  return [];
}

function modsDirOf(packId) {
  return path.join(packsRoot(), packId, 'mods');
}

async function installModToPack(packId, file, onProgress) {
  if (!file || !file.url) throw new Error('Нет ссылки для скачивания мода');
  const dir = modsDirOf(packId);
  fs.mkdirSync(dir, { recursive: true });
  let name = String(file.filename || 'mod.jar').trim();
  if (!/\.jar$/i.test(name)) name = (name.replace(/[^\w.-]+/g, '_') || 'mod') + '.jar';
  if (name.toLowerCase() === 'mod.jar' && String(file.filename || '').toLowerCase().endsWith('.jar')) name = String(file.filename);
  const dest = path.join(dir, name);
  await download(file.url, dest, onProgress, file.size || 0, file.sha1 || null);
  return { ok: true, name, packId };
}

function listInstalledMods(packId) {
  const dir = modsDirOf(packId);
  const files = [];
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (/\.jar$/i.test(f)) {
        const p = path.join(dir, f);
        files.push({ name: f, size: fs.statSync(p).size });
      }
    }
  }
  return files;
}

function deleteInstalledMod(packId, name) {
  const p = path.join(modsDirOf(packId), name);
  try {
    if (fs.existsSync(p)) { fs.unlinkSync(p); return true; }
  } catch (e) {}
  return false;
}

/* ---------- Аккаунты (offline + Ely.by) ---------- */

function accountsFile() {
  return path.join(launcherRoot(), 'accounts.json');
}

function readAccounts() {
  try {
    if (fs.existsSync(accountsFile())) {
      const list = JSON.parse(fs.readFileSync(accountsFile(), 'utf-8') || '[]');
      return Array.isArray(list) ? list : [];
    }
  } catch (e) {}
  return [];
}

function writeAccounts(list) {
  fs.mkdirSync(launcherRoot(), { recursive: true });
  fs.writeFileSync(accountsFile(), JSON.stringify(list, null, 2));
  return list;
}

function sanitizeAccount(acc) {
  return {
    id: acc.id || null,
    type: acc.type || 'offline',
    name: String(acc.name || acc.username || 'Steve').slice(0, 40),
    username: acc.username || String(acc.name || 'Steve').slice(0, 40),
    uuid: acc.uuid || null,
    accessToken: acc.accessToken || null,
    clientToken: acc.clientToken || null,
    email: acc.email || null,
    selectedName: acc.selectedName || null
  };
}

function listAccounts() {
  return readAccounts().map((a) => ({
    id: a.id, type: a.type, name: a.name, username: a.username,
    uuid: a.uuid, email: a.email, hasToken: !!(a.accessToken), selectedName: a.selectedName || a.name
  }));
}

function createOfflineAccount(username) {
  const name = String(username || 'Steve').trim().slice(0, 40) || 'Steve';
  const list = readAccounts();
  const acc = {
    id: crypto.randomUUID(),
    type: 'offline',
    name,
    username: name,
    uuid: offlineUuid(name),
    createdAt: new Date().toISOString()
  };
  list.push(acc);
  writeAccounts(list);
  return sanitizeAccount(acc);
}

function removeAccount(id) {
  const before = readAccounts().length;
  writeAccounts(readAccounts().filter((a) => a.id !== id));
  return readAccounts().length !== before;
}

function getAccount(id) {
  return readAccounts().find((a) => a.id === id) || null;
}

const ELYBY_AUTH = 'https://authserver.ely.by/auth';
const AUTHLIB_INJECTOR_URL = 'https://github.com/yushijinhun/authlib-injector/releases/download/v1.2.8/authlib-injector-1.2.8.jar';

function elybyClientToken() {
  const cfg = getConfig();
  if (cfg.elyClientToken) return cfg.elyClientToken;
  const token = crypto.randomUUID();
  setConfig({ elyClientToken: token });
  return token;
}

async function elybyAuthenticate(username, password) {
  const clientToken = elybyClientToken();
  const data = await fetchJsonOpts(ELYBY_AUTH + '/authenticate', {
    method: 'POST',
    body: {
      username,
      password,
      clientToken,
      requestUser: true
    }
  });
  const profile = data.selectedProfile || (data.availableProfiles && data.availableProfiles[0]) || null;
  if (!profile) throw new Error('В ответе Ely.by нет профиля игрока');
  const acc = {
    id: crypto.randomUUID(),
    type: 'elyby',
    name: profile.name,
    username: profile.name,
    selectedName: profile.name,
    uuid: profile.id,
    accessToken: data.accessToken,
    clientToken: data.clientToken || clientToken,
    email: username,
    createdAt: new Date().toISOString()
  };
  const list = readAccounts();
  for (const a of list) {
    if (a.type === 'elyby' && a.uuid === acc.uuid) {
      Object.assign(a, acc);
      a.id = a.id || crypto.randomUUID();
      writeAccounts(list);
      return sanitizeAccount(a);
    }
  }
  list.push(acc);
  writeAccounts(list);
  return sanitizeAccount(acc);
}

async function elybyRefresh(acc) {
  const data = await fetchJsonOpts(ELYBY_AUTH + '/refresh', {
    method: 'POST',
    body: { accessToken: acc.accessToken, clientToken: acc.clientToken, requestUser: true }
  });
  acc.accessToken = data.accessToken;
  acc.clientToken = data.clientToken || acc.clientToken;
  if (data.selectedProfile) {
    acc.uuid = data.selectedProfile.id;
    acc.name = data.selectedProfile.name;
    acc.username = data.selectedProfile.name;
    acc.selectedName = data.selectedProfile.name;
  }
  return acc;
}

async function ensureAuthlibInjector() {
  const dest = path.join(launcherRoot(), 'authlib-injector.jar');
  if (!fs.existsSync(dest) || fs.statSync(dest).size < 20000) {
    await downloadWithRetry(AUTHLIB_INJECTOR_URL, dest, 0, null, null, 2);
  }
  return dest;
}

async function prepareAccount(account, reporter) {
  if (!account || !account.type) return null;
  if (account.type !== 'elyby') {
    return { type: account.type || 'offline', username: account.username, name: account.username, uuid: account.uuid, accessToken: null };
  }
  if (!account.accessToken) {
    throw new Error('Аккаунт Ely.by не авторизован. Войдите в Ely.by ещё раз.');
  }
  if (reporter) reporter.set(2, 'Проверка сессии Ely.by...');
  let acc = { ...account };
  try {
    acc = await elybyRefresh(acc);
  } catch (e) {
    throw new Error('Сессия Ely.by истекла. Войдите в аккаунт заново.');
  }
  if (reporter) reporter.set(3, 'Загрузка authlib-injector...');
  const jar = await ensureAuthlibInjector();
  return {
    type: 'elyby',
    username: acc.username,
    selectedName: acc.selectedName || acc.username,
    uuid: acc.uuid,
    accessToken: acc.accessToken,
    authInjectJar: jar
  };
}

function importSiteAccount(json) {
  if (!json || typeof json !== 'object') return null;
  if (json.type === 'elyby' && json.accessToken && json.uuid) {
    const list = readAccounts();
    const acc = {
      id: crypto.randomUUID(),
      type: 'elyby',
      name: json.username || json.name || 'Steve',
      username: json.username || json.name || 'Steve',
      selectedName: json.selectedName || json.username || json.name || 'Steve',
      uuid: json.uuid,
      accessToken: json.accessToken,
      clientToken: json.clientToken || elybyClientToken(),
      email: json.email || null,
      createdAt: new Date().toISOString()
    };
    list.push(acc);
    writeAccounts(list);
    return sanitizeAccount(acc);
  }
  return createOfflineAccount(json.username || json.name || 'Steve');
}

module.exports = {
  findJava,
  findJavaForMajor,
  findAllJava,
  getVersionList,
  getSupportedVersions,
  launchMinecraft,
  launcherRoot,
  verifyFile,
  listModpacks,
  createModpack,
  deleteModpack,
  findModpack,
  LOADERS,
  getConfig,
  setConfig,
  searchMods,
  modVersions,
  getNews,
  getTrendingMods,
  installModToPack,
  listInstalledMods,
  deleteInstalledMod,
  listAccounts,
  createOfflineAccount,
  removeAccount,
  getAccount,
  elybyAuthenticate,
  importSiteAccount,
  offlineUuid,
  _debug: {
    installBase,
    installProfile: installLoaderProfile,
    installForge,
    resolveForge,
    resolveNeoForge,
    resolveFabric,
    resolveQuilt,
    buildLaunchCommand,
    deployVirtualAssets,
    offlineUuid,
    download,
    downloadWithRetry,
    downloadAssets,
    assetIsValid,
    sha1File,
    httpGet,
    httpRequest,
    elybyRefresh,
    prepareAccount
  }
};
