// 自动备份：把重要的文件夹自动备份到移动硬盘、U 盘或网盘的同步文件夹；改过、删掉的文件能找回旧版本。
// 界面在 ui/ 里，用 bk://ui/ 加载；备份逻辑在 lib/engine.js。关掉窗口后留在菜单栏 / 托盘里继续备份。
const { app, BrowserWindow, nativeTheme, protocol, ipcMain, dialog, shell, Menu, Tray, nativeImage } = require('electron');
const fs = require('fs');
const path = require('path');
const { Job, checkPair } = require('./lib/engine');

const isMac = process.platform === 'darwin';
const UI = path.join(__dirname, 'ui');
const TEST = !app.isPackaged && process.env.BACKUP_TEST === '1';

// 开发时用单独的数据目录跑测试实例：BACKUP_USER_DATA=/path
if (process.env.BACKUP_USER_DATA) app.setPath('userData', process.env.BACKUP_USER_DATA);

protocol.registerSchemesAsPrivileged([{ scheme: 'bk', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

// ---------------- 设置和任务 ----------------
const file = (n) => path.join(app.getPath('userData'), n);
const DEFAULTS = { keepDays: 30, atLogin: true, toldBg: false };
let settings = { ...DEFAULTS };
function writeJson(n, v) {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  const f = file(n);
  fs.writeFileSync(f + '.part', JSON.stringify(v, null, 1));
  fs.renameSync(f + '.part', f);
}
function loadSettings() {
  try { settings = { ...DEFAULTS, ...JSON.parse(fs.readFileSync(file('settings.json'), 'utf8')) }; } catch { settings = { ...DEFAULTS }; }
}
function saveSettings(p) { settings = { ...settings, ...p }; writeJson('settings.json', settings); }

const jobs = new Map(); // id → Job
let saveT = null;
function saveTasks() {
  clearTimeout(saveT);
  saveT = setTimeout(() => writeJson('tasks.json', [...jobs.values()].map((j) => j.t)), 500);
}
function addJob(t) {
  const j = new Job(t, { keepDays: () => settings.keepDays });
  j.on('change', (save) => { if (save) saveTasks(); push(); });
  jobs.set(t.id, j);
  j.start();
  return j;
}
function loadTasks() {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(file('tasks.json'), 'utf8')); } catch {}
  for (const t of list) if (t && t.id && t.src && t.dest) addJob(t);
}

// ---------------- 界面文件 ----------------
const MIME = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', png: 'image/png', woff2: 'font/woff2', svg: 'image/svg+xml' };
function handleBk(req) {
  const u = new URL(req.url);
  const p = path.normalize(path.join(UI, decodeURIComponent(u.pathname)));
  if (u.host !== 'ui' || !p.startsWith(UI + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return new Response('not found', { status: 404 });
  return new Response(fs.readFileSync(p), { headers: { 'content-type': MIME[path.extname(p).slice(1)] || 'application/octet-stream', 'cache-control': 'no-cache' } });
}

// ---------------- 窗口 ----------------
let win = null;
let pushT = null;
function send(ch, data) { if (win && !win.isDestroyed()) win.webContents.send(ch, data); }
function push() {
  refreshTray();
  if (pushT) return;
  pushT = setTimeout(() => { pushT = null; send('tasks', tasks()); }, 150);
}
const tasks = () => [...jobs.values()].map((j) => j.info());

// 和梭子一样不要系统标题栏：Mac 的红绿灯嵌在顶栏左边，Windows 的最小化 / 关闭按钮叠在顶栏右边（颜色跟着浅色 / 深色模式）
function frameOpts() {
  const dark = nativeTheme.shouldUseDarkColors;
  const bg = { backgroundColor: dark ? '#1a1a19' : '#f8f8f6' };
  if (process.platform === 'darwin') return { ...bg, titleBarStyle: 'hiddenInset' };
  return { ...bg, titleBarStyle: 'hidden', titleBarOverlay: overlay() };
}
const overlay = () => (nativeTheme.shouldUseDarkColors ? { color: '#242423', symbolColor: '#d4d3ce', height: 48 } : { color: '#ffffff', symbolColor: '#3b3f45', height: 48 });

function createWindow() {
  if (win) return showWin();
  win = new BrowserWindow({
    width: 900, height: 660, minWidth: 720, minHeight: 500,
    title: '自动备份', ...frameOpts(), show: false, autoHideMenuBar: true,
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  if (isMac) app.dock?.show();
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => { win = null; if (isMac) app.dock?.hide(); });
  const wc = win.webContents;
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e) => { if (!e.url.startsWith('bk://ui/')) e.preventDefault(); });
  win.loadURL('bk://ui/index.html');
}
function showWin() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------------- 菜单栏 / 托盘 ----------------
let tray = null;
let trayKey = '';
function trayMenu() {
  const all = [...jobs.values()];
  const anyOn = all.some((j) => !j.t.paused);
  return Menu.buildFromTemplate([
    { label: '打开自动备份', click: showWin },
    { type: 'separator' },
    ...(all.length ? [anyOn ? { label: '全部暂停', click: () => pauseAll(true) } : { label: '全部继续', click: () => pauseAll(false) }, { type: 'separator' }] : []),
    { label: '退出', click: () => app.quit() },
  ]);
}
function trayTip() {
  const all = [...jobs.values()].map((j) => j.info());
  if (!all.length) return '自动备份：还没有备份任务';
  if (all.every((t) => t.paused)) return '自动备份：已暂停';
  const n = all.filter((t) => t.state === 'syncing').length;
  if (n) return '自动备份：正在备份…';
  if (all.some((t) => !t.paused && (t.state === 'waiting' || t.state === 'nosrc'))) return '自动备份：有任务在等备份位置';
  return '自动备份：都已备份好';
}
function refreshTray() {
  if (!tray) return;
  const all = [...jobs.values()];
  const k = all.length + ':' + all.some((j) => !j.t.paused) + ':' + trayTip();
  if (k === trayKey) return;
  trayKey = k;
  tray.setContextMenu(trayMenu());
  tray.setToolTip(trayTip());
}
function setupTray() {
  const icon = nativeImage.createFromPath(path.join(__dirname, 'build', isMac ? 'trayTemplate.png' : 'tray.png'));
  if (isMac) icon.setTemplateImage(true);
  tray = new Tray(icon);
  if (!isMac) tray.on('click', showWin);
  refreshTray();
}
function pauseAll(on) {
  for (const j of jobs.values()) if (j.t.paused !== on) j.setPaused(on);
  push();
}

// 开机自动启动（开发版不改系统设置，免得把 Electron 本身加进登录项）
function applyLogin() {
  if (!app.isPackaged) return;
  app.setLoginItemSettings({ openAtLogin: !!settings.atLogin, args: ['--hidden'] });
}

// ---------------- 给界面用的本机功能 ----------------
function handle(ch, fn) {
  ipcMain.handle(ch, (e, ...a) => {
    if (!e.senderFrame || !e.senderFrame.url.startsWith('bk://ui/')) throw new Error('forbidden');
    return fn(e, ...a);
  });
}
const pub = () => ({ ...settings, platform: process.platform, version: app.getVersion() });
const others = (exceptId) => [...jobs.values()].filter((j) => j.t.id !== exceptId).map((j) => ({ src: j.t.src, dest: j.t.dest }));
function getJob(id) {
  const j = jobs.get(id);
  if (!j) throw new Error('这个备份任务已经不在了');
  return j;
}
function addTask(src, base) {
  const c = checkPair(String(src || ''), String(base || ''), others());
  if (c.error) return { error: c.error };
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  addJob({ id, src: c.src, base: c.base, dest: c.dest, created: Date.now() });
  saveTasks();
  push();
  const first = !settings.toldBg;
  if (first) { saveSettings({ toldBg: true }); applyLogin(); }
  return { id, first, tasks: tasks() };
}
function setupIpc() {
  handle('settings', () => pub());
  handle('settings:set', (_e, p = {}) => {
    const ok = {};
    if ('keepDays' in p && [0, 7, 30, 90].includes(Number(p.keepDays))) ok.keepDays = Number(p.keepDays);
    if ('atLogin' in p) ok.atLogin = !!p.atLogin;
    saveSettings(ok);
    if ('atLogin' in ok) applyLogin();
    if ('keepDays' in ok) for (const j of jobs.values()) j.prune().catch(() => {});
    return pub();
  });
  handle('tasks', () => tasks());
  handle('pickDir', async (_e, kind) => {
    const r = await dialog.showOpenDialog(win, {
      title: kind === 'dest' ? '选择备份到哪里' : '选择要备份的文件夹',
      buttonLabel: '选择',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    });
    return r.canceled ? null : r.filePaths[0];
  });
  handle('check', (_e, src, base) => checkPair(String(src || ''), String(base || ''), others()));
  handle('add', (_e, src, base) => addTask(src, base));
  handle('remove', (_e, id) => {
    const j = getJob(id);
    j.stop();
    jobs.delete(id);
    saveTasks();
    push();
    return tasks();
  });
  handle('pause', (_e, id, on) => { getJob(id).setPaused(!!on); return tasks(); });
  handle('pauseAll', (_e, on) => { pauseAll(!!on); return tasks(); });
  handle('syncNow', (_e, id) => { const j = getJob(id); if (j.t.paused) j.setPaused(false); else j.syncNow(); return tasks(); });
  handle('versions', (_e, id) => getJob(id).versions());
  handle('restore', async (_e, id, p) => {
    const to = await getJob(id).restore(String(p));
    return to;
  });
  handle('show', (_e, p) => { if (fs.existsSync(p)) shell.showItemInFolder(p); else shell.openPath(path.dirname(p)); });
  handle('open', (_e, p) => (fs.existsSync(p) ? shell.openPath(p) : '找不到这个文件夹'));
  if (TEST) handle('test:add', (_e, src, base) => addTask(src, base)); // 自动测试用：不弹选文件夹的窗口
}

// ---------------- 启动 ----------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWin());
  app.whenReady().then(() => {
    nativeTheme.on('updated', () => { if (!isMac && win && !win.isDestroyed()) win.setTitleBarOverlay(overlay()); });
    loadSettings();
    protocol.handle('bk', (req) => handleBk(req));
    setupIpc();
    if (!isMac) Menu.setApplicationMenu(null);
    loadTasks();
    if (settings.toldBg) applyLogin();
    setupTray();
    const hidden = process.argv.includes('--hidden') || app.getLoginItemSettings().wasOpenedAsHidden;
    if (!hidden || !jobs.size) createWindow();
    else if (isMac) app.dock?.hide();
    app.on('activate', () => showWin());
  });
  // 关掉窗口后留在菜单栏 / 托盘里继续备份；从托盘菜单「退出」才真正退出
  app.on('window-all-closed', () => {});
  app.on('before-quit', () => {
    clearTimeout(saveT);
    try { writeJson('tasks.json', [...jobs.values()].map((j) => j.t)); } catch {}
    for (const j of jobs.values()) j.stop();
  });
}
