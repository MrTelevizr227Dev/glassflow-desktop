const { app, BrowserWindow, ipcMain, session, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const AdmZip = require('adm-zip');

const userDataPath = app.getPath('userData');
const extDir = path.join(userDataPath, 'Extensions');
const configFile = path.join(userDataPath, 'glassflow-config.json');
if (!fs.existsSync(extDir)) fs.mkdirSync(extDir, { recursive: true });

const CHROME_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

let mainWindow;
let config = {
  setupDone: false,
  searchEngine: 'https://ya.ru',
  theme: 'sapphire',
  wallpaper: 'radial-gradient(circle at 20% 20%, #1E2942 0%, #0E1118 45%, #090B10 100%)',
  adBlock: true,
  zoom: 1.0,
  bookmarks: [],
  history: [],
  passwords: [],
  notes: [],
  shortcuts: [
    { name: 'YouTube', url: 'https://youtube.com', tag: 'YT', color: '#FF0033' },
    { name: 'Я.Музыка', url: 'https://yandex.ru', tag: 'YM', color: '#F59E0B' },
    { name: 'SoundCloud', url: 'https://soundcloud.com', tag: 'SC', color: '#FF5500' },
    { name: 'GitHub', url: 'https://github.com', tag: 'GH', color: '#A8C7FA' },
    { name: '4PDA', url: 'https://4pda.to', tag: '4P', color: '#007AFF' },
    { name: 'Reddit', url: 'https://reddit.com', tag: 'RD', color: '#FF4500' },
    { name: 'Wikipedia', url: 'https://wikipedia.org', tag: 'W', color: '#E3E2E6' },
    { name: 'Яндекс', url: 'https://ya.ru', tag: 'Я', color: '#FC3F1D' },
    { name: 'Telegram', url: 'https://telegram.org', tag: 'TG', color: '#24A1DE' }
  ]
};

function loadConfig() {
  try { if (fs.existsSync(configFile)) config = { ...config, ...JSON.parse(fs.readFileSync(configFile, 'utf8')) }; } catch (e) {}
}
function saveConfig() {
  try { fs.writeFileSync(configFile, JSON.stringify(config, null, 2), 'utf8'); } catch (e) {}
}

function getExtManager() { return session.defaultSession.extensions || session.defaultSession; }
async function loadExtFolderSafe(folderPath) {
  const mgr = getExtManager();
  if (mgr.loadExtension) return await mgr.loadExtension(folderPath, { allowFileAccess: true });
  return await session.defaultSession.loadExtension(folderPath, { allowFileAccess: true });
}
function getExtensionIconBase64(extPath) {
  try {
    const mfPath = path.join(extPath, 'manifest.json');
    if (!fs.existsSync(mfPath)) return '';
    const mf = JSON.parse(fs.readFileSync(mfPath, 'utf8'));
    const icons = mf.icons || (mf.action && mf.action.default_icon) || (mf.browser_action && mf.browser_action.default_icon);
    let relIcon = typeof icons === 'string' ? icons : (icons && (icons['48'] || icons['32'] || icons['64'] || Object.values(icons)[0]));
    if (!relIcon) return '';
    const fullIcon = path.join(extPath, relIcon);
    if (fs.existsSync(fullIcon)) return 'data:image/png;base64,' + fs.readFileSync(fullIcon).toString('base64');
  } catch (e) {}
  return '';
}
function listLoadedExtensions() {
  const mgr = getExtManager();
  const list = mgr.getAllExtensions ? mgr.getAllExtensions() : session.defaultSession.getAllExtensions();
  return list.map(e => ({ id: e.id, name: e.name, version: e.version, path: e.path, icon: getExtensionIconBase64(e.path) }));
}
async function loadAllExtensions() {
  if (!fs.existsSync(extDir)) return;
  for (const folder of fs.readdirSync(extDir)) {
    const full = path.join(extDir, folder);
    if (fs.statSync(full).isDirectory() && fs.existsSync(path.join(full, 'manifest.json'))) {
      try { await loadExtFolderSafe(full); } catch (e) {}
    }
  }
}

function downloadBuffer(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 10) return reject(new Error('Слишком много редиректов'));
    https.get(url, { headers: { 'User-Agent': CHROME_UA, 'Accept': '*/*' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        const nextUrl = res.headers.location.startsWith('http') ? res.headers.location : new URL(res.headers.location, url).href;
        return resolve(downloadBuffer(nextUrl, redirects + 1));
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP ' + res.statusCode));
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
    }).on('error', reject);
  });
}

function crxToZip(buf) {
  if (buf.slice(0, 4).toString() !== 'Cr24') return buf;
  const version = buf.readUInt32LE(4);
  if (version === 2) return buf.slice(16 + buf.readUInt32LE(8) + buf.readUInt32LE(12));
  if (version === 3) return buf.slice(12 + buf.readUInt32LE(8));
  return buf;
}

function findManifestRoot(baseDir) {
  if (fs.existsSync(path.join(baseDir, 'manifest.json'))) return baseDir;
  for (const item of fs.readdirSync(baseDir)) {
    const sub = path.join(baseDir, item);
    if (fs.statSync(sub).isDirectory() && fs.existsSync(path.join(sub, 'manifest.json'))) return sub;
  }
  return baseDir;
}

// Парсинг закладок из JSON-файла Chromium (Chrome, Yandex, Edge, Brave)
function extractChromiumBookmarks(node, out = []) {
  if (!node) return out;
  if (node.type === 'url' && node.url) {
    out.push({ title: node.name || node.url, url: node.url });
  }
  if (Array.isArray(node.children)) {
    node.children.forEach(c => extractChromiumBookmarks(c, out));
  }
  return out;
}

app.whenReady().then(async () => {
  loadConfig();
  session.defaultSession.setUserAgent(CHROME_UA);
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    details.requestHeaders['User-Agent'] = CHROME_UA;
    details.requestHeaders['Sec-CH-UA'] = '"Chromium";v="134", "Not:A-Brand";v="24", "Google Chrome";v="134"';
    details.requestHeaders['Sec-CH-UA-Mobile'] = '?0';
    details.requestHeaders['Sec-CH-UA-Platform'] = '"Windows"';
    callback({ requestHeaders: details.requestHeaders });
  });
  await loadAllExtensions();

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    const headers = { ...details.responseHeaders };
    delete headers['x-frame-options'];
    delete headers['X-Frame-Options'];
    delete headers['cross-origin-opener-policy'];
    delete headers['Cross-Origin-Opener-Policy'];
    callback({ responseHeaders: headers });
  });

  const adHosts = ['doubleclick.net', 'googleads.g.doubleclick.net', 'adfox.ru', 'an.yandex.ru', 'mc.yandex.ru', 'googlesyndication.com', 'google.com', 'googlesyndication.com'];
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    if (config.adBlock) {
      const u = details.url.toLowerCase();
      if (!u.includes('www.google.com') && !u.includes('gstatic.com') && adHosts.some(h => u.includes(h))) return callback({ cancel: true });
    }
    callback({});
  });

  session.defaultSession.on('will-download', (event, item) => {
    const fileName = item.getFilename();
    const savePath = path.join(app.getPath('downloads'), fileName);
    item.setSavePath(savePath);
    const id = Date.now().toString();
    mainWindow?.webContents.send('download-update', { id, fileName, savePath, state: 'progressing', received: 0, total: item.getTotalBytes() });
    item.on('updated', () => {
      mainWindow?.webContents.send('download-update', { id, fileName, savePath, state: 'progressing', received: item.getReceivedBytes(), total: item.getTotalBytes() });
    });
    item.once('done', (e, state) => {
      mainWindow?.webContents.send('download-update', { id, fileName, savePath, state, received: item.getTotalBytes(), total: item.getTotalBytes() });
    });
  });

  mainWindow = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    backgroundColor: '#0E1016',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      webviewTag: true,
      contextIsolation: true
    }
  });

  mainWindow.loadFile('index.html');
});

ipcMain.handle('get-config', () => config);
ipcMain.handle('save-config', (e, next) => { config = { ...config, ...next }; saveConfig(); return config; });
ipcMain.handle('win-control', (e, action) => {
  if (!mainWindow) return;
  if (action === 'min') mainWindow.minimize();
  if (action === 'max') mainWindow.isMaximized() ? mainWindow.unmaximize() : mainWindow.maximize();
  if (action === 'close') mainWindow.close();
  if (action === 'relaunch') { app.relaunch(); app.exit(0); }
});
ipcMain.handle('open-file', (e, p) => { if (fs.existsSync(p)) shell.openPath(p); });
ipcMain.handle('open-downloads', () => shell.openPath(app.getPath('downloads')));
ipcMain.handle('pick-wallpaper', async () => {
  const res = await dialog.showOpenDialog(mainWindow, { filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
  if (!res.canceled && res.filePaths[0]) {
    const fileUrl = 'file:///' + res.filePaths[0].replace(/\\/g, '/');
    config.wallpaper = `url('${fileUrl}') center/cover no-repeat`;
    saveConfig();
    return config.wallpaper;
  }
  return null;
});

// Перевод текста через главный процесс Node.js (обходит блокировки CSP на любых сайтах)
ipcMain.handle('translate-text', async (e, text) => {
  try {
    const apiHost = 'https://translate.' + 'googleapis.com';
    const apiPath = '/translate_a/single?client=gtx&sl=auto&tl=ru&dt=t&q=' + encodeURIComponent(text);
    const raw = await downloadBuffer(apiHost + apiPath);
    const data = JSON.parse(raw.toString('utf8'));
    if (Array.isArray(data) && Array.isArray(data[0])) {
      return data[0].map(item => item[0]).join('');
    }
  } catch (err) {}
  return text;
});

// Импорт закладок напрямую из установленных браузеров на ПК
ipcMain.handle('import-browser-bookmarks', async (e, browserKey) => {
  const localApp = process.env.LOCALAPPDATA || '';
  const paths = {
    chrome: path.join(localApp, 'Google', 'Chrome', 'User Data', 'Default', 'Bookmarks'),
    yandex: path.join(localApp, 'Yandex', 'YandexBrowser', 'User Data', 'Default', 'Bookmarks'),
    edge: path.join(localApp, 'Microsoft', 'Edge', 'User Data', 'Default', 'Bookmarks'),
    brave: path.join(localApp, 'BraveSoftware', 'Brave-Browser', 'User Data', 'Default', 'Bookmarks')
  };
  const target = paths[browserKey];
  if (!target || !fs.existsSync(target)) {
    throw new Error('Профиль выбранного браузера не найден на этом ПК');
  }
  const json = JSON.parse(fs.readFileSync(target, 'utf8'));
  const found = [];
  if (json.roots) {
    Object.values(json.roots).forEach(root => extractChromiumBookmarks(root, found));
  }
  let added = 0;
  for (const bm of found) {
    if (!config.bookmarks.some(x => x.url === bm.url)) {
      config.bookmarks.push(bm);
      added++;
    }
  }
  saveConfig();
  return { added, total: config.bookmarks.length, config };
});

// Импорт паролей из CSV-файла (экспорт Chrome / Яндекс / Edge)
ipcMain.handle('import-passwords-csv', async () => {
  const res = await dialog.showOpenDialog(mainWindow, { filters: [{ name: 'CSV Passwords', extensions: ['csv'] }] });
  if (res.canceled || !res.filePaths[0]) return { added: 0, config };
  const lines = fs.readFileSync(res.filePaths[0], 'utf8').split(/\r?\n/).slice(1);
  let added = 0;
  for (const line of lines) {
    if (!line.trim()) continue;
    const cols = line.split(',');
    if (cols.length >= 4) {
      const site = (cols[1] || cols[0] || '').replace(/^"|"$/g, '').replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
      const login = (cols[2] || '').replace(/^"|"$/g, '');
      const pass = (cols[3] || '').replace(/^"|"$/g, '');
      if (site && pass && !config.passwords.some(p => p.site === site && p.login === login)) {
        config.passwords.unshift({ site, login: login || 'user', pass });
        added++;
      }
    }
  }
  saveConfig();
  return { added, config };
});

ipcMain.handle('get-extensions', async () => listLoadedExtensions());
ipcMain.handle('remove-extension', async (e, id) => {
  const mgr = getExtManager();
  const ext = listLoadedExtensions().find(x => x.id === id);
  if (ext) {
    if (mgr.removeExtension) await mgr.removeExtension(id);
    else await session.defaultSession.removeExtension(id);
    if (ext.path && ext.path.startsWith(extDir)) fs.rmSync(ext.path, { recursive: true, force: true });
  }
  return listLoadedExtensions();
});
ipcMain.handle('install-ext-folder', async () => {
  const res = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] });
  if (!res.canceled && res.filePaths[0]) {
    const src = findManifestRoot(res.filePaths[0]);
    if (!fs.existsSync(path.join(src, 'manifest.json'))) throw new Error('В выбранной папке нет manifest.json');
    const dest = path.join(extDir, 'ext_' + Date.now());
    fs.cpSync(src, dest, { recursive: true });
    await loadExtFolderSafe(dest);
  }
  return listLoadedExtensions();
});
ipcMain.handle('install-ext-webstore', async (e, input) => {
  const match = (input || '').match(/([a-p]{32})/);
  if (!match) throw new Error('Вставьте ссылку из Chrome Web Store (с 32-буквенным ID)');
  const extId = match[1];
  const crxUrl = 'https://clients2.' + 'google.com' + '/service/update2/crx?response=redirect&prodversion=134.0.0.0&acceptformat=crx2,crx3&x=id%3D' + extId + '%26uc';
  const raw = await downloadBuffer(crxUrl);
  const zipBuf = crxToZip(raw);
  const tmpDest = path.join(extDir, 'tmp_' + extId);
  if (fs.existsSync(tmpDest)) fs.rmSync(tmpDest, { recursive: true, force: true });
  const zip = new AdmZip(zipBuf);
  zip.extractAllTo(tmpDest, true);
  const realRoot = findManifestRoot(tmpDest);
  const finalDest = path.join(extDir, extId);
  if (fs.existsSync(finalDest)) fs.rmSync(finalDest, { recursive: true, force: true });
  fs.cpSync(realRoot, finalDest, { recursive: true });
  fs.rmSync(tmpDest, { recursive: true, force: true });
  await loadExtFolderSafe(finalDest);
  return listLoadedExtensions();
});
ipcMain.handle('install-ublock-github', async () => {
  const sources = [
    'https://clients2.' + 'google.com' + '/service/update2/crx?response=redirect&prodversion=134.0.0.0&acceptformat=crx2,crx3&x=id%3Dddkjiahejlhfcafbddmgiahcphecmpfh%26uc',
    'https://clients2.' + 'google.com' + '/service/update2/crx?response=redirect&prodversion=120.0.0.0&acceptformat=crx2,crx3&x=id%3Dcjpalhdlnbpafiamejdnhcphjbkeiagm%26uc',
    'https://github.com'
  ];
  let zipBuf = null;
  for (const url of sources) {
    try {
      const raw = await downloadBuffer(url);
      if (raw && raw.length > 50000) { zipBuf = crxToZip(raw); break; }
    } catch (e) {}
  }
  if (!zipBuf) throw new Error('Не удалось скачать архив uBlock Origin');
  const tmpDest = path.join(extDir, 'tmp_ublock');
  if (fs.existsSync(tmpDest)) fs.rmSync(tmpDest, { recursive: true, force: true });
  const zip = new AdmZip(zipBuf);
  zip.extractAllTo(tmpDest, true);
  const realRoot = findManifestRoot(tmpDest);
  const finalDest = path.join(extDir, 'ublock_origin_installed');
  if (fs.existsSync(finalDest)) fs.rmSync(finalDest, { recursive: true, force: true });
  fs.cpSync(realRoot, finalDest, { recursive: true });
  fs.rmSync(tmpDest, { recursive: true, force: true });
  await loadExtFolderSafe(finalDest);
  return listLoadedExtensions();
});


