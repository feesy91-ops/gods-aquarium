/* Bitling desktop shell (Electron main process).
 * Owns the corner window, tray, settings, file saves/backups and the global key listener.
 * Key listener privacy rule: only a coarse category (letter/digit/space/symbol) ever leaves this file.
 * No key, character or text is stored, logged or sent anywhere. */
'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, screen, dialog, shell, nativeImage, powerMonitor, Notification } = require('electron');
const os = require('os');
const fs = require('fs');
const path = require('path');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const DATA = app.getPath('userData');
/* Diagnostic log: DATA/logs/bitling.log (rolls over at 1 MB, one old copy kept).
 * It records what the program itself did: starts and quits, crashed or hung processes, menus, CPU use of its own
 * processes, the cost of the climate sampler, slow frames. Never keys, text, mouse positions or window names. */
const LOG_DIR = path.join(DATA, 'logs'), LOG = path.join(LOG_DIR, 'bitling.log');
function log(...parts) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    try { if (fs.statSync(LOG).size > 1024 * 1024) fs.renameSync(LOG, LOG + '.1'); } catch {}
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    fs.appendFileSync(LOG, stamp + '  ' + parts.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(' ') + '\n');
  } catch {}
}
process.on('uncaughtException', err => log('main error', String(err && err.stack || err).slice(0, 800)));
process.on('unhandledRejection', err => log('main rejection', String(err && err.stack || err).slice(0, 800)));
const SETTINGS = path.join(DATA, 'settings.json');
/* Several tanks, each its own world with its own saves: DATA/tanks/<id>/{save.json, save.previous.json, backups/, damaged/}.
 * DATA/tanks.json lists them and remembers which one is open. */
const TANKS_INDEX = path.join(DATA, 'tanks.json');
const UNIVERSE_NAMES = { carbon: '碳基', octal: '八字母', digital: '数字原生' };
let tanks = { active: null, list: [] };
const tankDir = id => path.join(DATA, 'tanks', id);
const activeTank = () => tanks.list.find(t => t.id === tanks.active) || tanks.list[0];
const SAVE_PATH = () => path.join(tankDir(activeTank().id), 'save.json');
const SAVE_BAK_PATH = () => path.join(tankDir(activeTank().id), 'save.previous.json');
const BACKUPS_PATH = () => path.join(tankDir(activeTank().id), 'backups');
const DAMAGED_PATH = () => path.join(tankDir(activeTank().id), 'damaged');
function saveTanks() { try { writeAtomic(TANKS_INDEX, JSON.stringify(tanks, null, 2)); } catch {} }
function loadTanks() {
  const t = readJson(TANKS_INDEX);
  if (t && Array.isArray(t.list) && t.list.length && t.list.every(x => x && /^t\d+$/.test(x.id) && typeof x.name === 'string' && UNIVERSE_NAMES[x.universe])) {
    tanks = { active: t.list.some(x => x.id === t.active) ? t.active : t.list[0].id, list: t.list };
    return;
  }
  // First run of a multi-tank version: the existing world becomes 第一缸 (its old files stay where they were).
  tanks = { active: 't1', list: [{ id: 't1', name: '第一缸', universe: 'carbon', created: new Date().toISOString() }] };
  try {
    const old = path.join(DATA, 'bitling-save.json');
    fs.mkdirSync(tankDir('t1'), { recursive: true });
    if (fs.existsSync(old) && !fs.existsSync(path.join(tankDir('t1'), 'save.json'))) fs.copyFileSync(old, path.join(tankDir('t1'), 'save.json'));
    const oldBackups = path.join(DATA, 'backups');
    if (fs.existsSync(oldBackups)) {
      fs.mkdirSync(path.join(tankDir('t1'), 'backups'), { recursive: true });
      for (const f of fs.readdirSync(oldBackups).filter(f => /^bitling-\d+\.json$/.test(f))) fs.copyFileSync(path.join(oldBackups, f), path.join(tankDir('t1'), 'backups', f));
    }
  } catch {}
  saveTanks();
}
let switching = false; // while the window reloads into another tank, late saves from the old world are ignored
async function switchTank(id) {
  if (switching || !tanks.list.some(t => t.id === id) || id === tanks.active) return;
  switching = true; log('switch tank', tanks.active, '->', id);
  const text = await requestFlush();
  if (text) { try { writeAtomic(SAVE_PATH(), text); } catch {} }
  tanks.active = id; saveTanks();
  lastSaveText = null; lastSnapshot = null;
  pet.webContents.once('did-finish-load', () => { switching = false; });
  pet.webContents.reload();
  rebuildMenu();
}
async function createTank(universe) {
  if (!UNIVERSE_NAMES[universe]) return;
  const n = Math.max(0, ...tanks.list.map(t => +t.id.slice(1))) + 1;
  const names = ['第一缸', '第二缸', '第三缸', '第四缸', '第五缸', '第六缸', '第七缸', '第八缸', '第九缸', '第十缸'];
  tanks.list.push({ id: 't' + n, name: (names[tanks.list.length] || '第 ' + (tanks.list.length + 1) + ' 缸') + '（' + UNIVERSE_NAMES[universe] + '）', universe, created: new Date().toISOString() });
  saveTanks();
  await switchTank('t' + n);
}
const SIZES = { small: [260, 170], medium: [340, 220], large: [460, 300] };

let pet = null, journal = null, tray = null, quitting = false, lastSnapshot = null, petMode = 'porthole', portholeBounds = null;
let settings = {
  size: 'medium', opacity: 1, clickThrough: false, globalFeed: true, mouseFeed: true, climate: true, hardwareMap: true, speed: 1, baselines: {},
  autoLaunch: false, x: null, y: null, stasisNotify: true
};

/* ---------------- settings & files ---------------- */
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}
function loadSettings() {
  const s = readJson(SETTINGS);
  if (s && typeof s === 'object') {
    if (SIZES[s.size]) settings.size = s.size;
    if (typeof s.opacity === 'number' && s.opacity >= 0.3 && s.opacity <= 1) settings.opacity = s.opacity;
    for (const k of ['clickThrough', 'globalFeed', 'mouseFeed', 'climate', 'autoLaunch', 'stasisNotify']) if (typeof s[k] === 'boolean') settings[k] = s[k];
    if (typeof s.hardwareMap === 'boolean') settings.hardwareMap = s.hardwareMap;
    if (s.baselines && typeof s.baselines === 'object') for (const k of ['cpu', 'mem', 'gpu', 'disk', 'net']) if (Number.isFinite(s.baselines[k])) settings.baselines[k] = Math.max(0, Math.min(1, s.baselines[k]));
    if (s.speed === 1 || s.speed === 4) settings.speed = s.speed;
    if (Number.isInteger(s.x) && Number.isInteger(s.y)) { settings.x = s.x; settings.y = s.y; }
  }
}
function saveSettings() { try { writeAtomic(SETTINGS, JSON.stringify(settings, null, 2)); } catch {} }

function backupIfDue(text) {
  try {
    const BACKUPS = BACKUPS_PATH();
    fs.mkdirSync(BACKUPS, { recursive: true });
    const stamp = new Date().toISOString().slice(0, 13).replace(/[-T:]/g, ''); // one per hour
    const file = path.join(BACKUPS, 'bitling-' + stamp + '.json');
    if (!fs.existsSync(file)) {
      fs.writeFileSync(file, text, 'utf8');
      const all = fs.readdirSync(BACKUPS).filter(f => /^bitling-\d+\.json$/.test(f)).sort();
      for (const old of all.slice(0, Math.max(0, all.length - 48))) fs.unlinkSync(path.join(BACKUPS, old));
    }
  } catch {}
}

/* ---------------- window ---------------- */
function petBounds() {
  const [w, h] = SIZES[settings.size];
  const area = screen.getPrimaryDisplay().workArea;
  let x = settings.x, y = settings.y;
  const visible = x !== null && screen.getAllDisplays().some(d =>
    x >= d.workArea.x - w / 2 && x <= d.workArea.x + d.workArea.width - w / 2 &&
    y >= d.workArea.y - 10 && y <= d.workArea.y + d.workArea.height - h / 2);
  if (!visible) { x = area.x + area.width - w - 18; y = area.y + area.height - h - 18; }
  return { x, y, width: w, height: h };
}
function createPet() {
  pet = new BrowserWindow({
    ...petBounds(), frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false,
    fullscreenable: false, alwaysOnTop: true, skipTaskbar: true, hasShadow: false, show: false,
    backgroundColor: '#00000000', title: 'Bitling',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, sandbox: true }
  });
  pet.setAlwaysOnTop(true, 'floating');
  pet.setOpacity(settings.opacity);
  pet.loadFile(path.join(__dirname, 'pet.html'));
  // Appear without stealing focus from whatever the user is typing in.
  pet.once('ready-to-show', () => { pet.showInactive(); applyClickThrough(); });
  pet.on('moved', () => { if (petMode !== 'porthole') return; const [x, y] = pet.getPosition(); settings.x = x; settings.y = y; saveSettings(); });
  pet.on('close', e => { if (!quitting) { e.preventDefault(); pet.hide(); rebuildMenu(); } });
  for (const ev of ['show', 'hide', 'minimize', 'restore', 'focus', 'blur']) pet.on(ev, sendView);
  pet.on('unresponsive', () => log('window unresponsive', { mode: petMode }));
  pet.on('responsive', () => log('window responsive again'));
  pet.webContents.on('render-process-gone', (_e, d) => { log('renderer gone', d); if (!quitting) setTimeout(() => { try { pet.webContents.reload(); } catch {} }, 1000); });
  pet.webContents.on('console-message', (_e, level, message) => { if (level >= 3) log('renderer error', String(message).slice(0, 500)); });
}
/* What the renderer needs to know to stop drawing when nobody can see it (it keeps living either way). */
let viewAway = false; // the picture pauses after 10 idle minutes; the first key or mouse move brings it back at once
function sendView() {
  if (!pet || pet.isDestroyed()) return;
  let idle = 0; try { idle = powerMonitor.getSystemIdleTime(); } catch {}
  viewAway = idle > 10 * 60;
  pet.webContents.send('view', { visible: pet.isVisible() && !pet.isMinimized(), focused: pet.isFocused(), locked, away: viewAway, journal: !!(journal && !journal.isDestroyed()) });
}
function applyClickThrough() {
  if (!pet) return;
  pet.setIgnoreMouseEvents(settings.clickThrough && petMode === 'porthole', { forward: true });
  pet.webContents.send('settings', publicSettings());
}
function publicSettings() { return { speed: settings.speed, clickThrough: settings.clickThrough, globalFeed: settings.globalFeed, mouseFeed: settings.mouseFeed, hookReady }; }

function openJournal() {
  if (journal && !journal.isDestroyed()) { journal.show(); journal.focus(); return; }
  journal = new BrowserWindow({
    width: 520, height: 720, minWidth: 420, minHeight: 480, title: 'Bitling · 饲养手记', backgroundColor: '#0d2228',
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  journal.setMenu(null);
  journal.loadFile(path.join(__dirname, 'journal.html'));
  journal.webContents.on('did-finish-load', () => { if (lastSnapshot) journal.webContents.send('snapshot', lastSnapshot); });
  journal.on('closed', () => { journal = null; sendView(); });
  sendView();
}

/* ---------------- tray & menu ---------------- */
function trayIcon() {
  const p = path.join(__dirname, 'assets', 'tray.png');
  const img = nativeImage.createFromPath(p);
  return img.isEmpty() ? nativeImage.createEmpty() : img;
}
function menuTemplate() {
  const setSize = s => () => { settings.size = s; saveSettings(); if (petMode === 'porthole') pet.setBounds(petBounds()); rebuildMenu(); };
  const setOpacity = o => () => { settings.opacity = o; pet.setOpacity(o); saveSettings(); rebuildMenu(); };
  return [
    { label: pet && pet.isVisible() ? '藏起鱼缸' : '显示鱼缸', click: () => { pet.isVisible() ? pet.hide() : pet.showInactive(); rebuildMenu(); } },
    { label: '投一点食物', click: () => pet.webContents.send('feed') },
    { label: petMode === 'observatory' ? '收回角落' : '打开观察台', click: () => { pet.showInactive(); pet.webContents.send('mode', petMode === 'observatory' ? 'porthole' : 'observatory'); } },
    { label: '饲养手记', click: openJournal },
    { label: '镜头交给自动导播', click: () => { pet.showInactive(); pet.webContents.send('camera', 'auto'); } },
    { label: '这是什么？', click: () => { pet.show(); pet.webContents.send('intro'); } },
    { type: 'separator' },
    { label: '鱼缸：' + activeTank().name, submenu: [
      ...tanks.list.map(t => ({ label: t.name + '　· ' + UNIVERSE_NAMES[t.universe], type: 'radio', checked: t.id === tanks.active, click: () => switchTank(t.id) })),
      { type: 'separator' },
      { label: '新建一缸', submenu: Object.entries(UNIVERSE_NAMES).map(([k, n]) => ({ label: n + '宇宙', click: () => createTank(k) })) }
    ] },
    { type: 'separator' },
    { label: '打字时掉落食物', type: 'checkbox', checked: settings.globalFeed, enabled: hookReady, click: m => { settings.globalFeed = m.checked; saveSettings(); applyClickThrough(); } },
    { label: '鼠标点击和滚轮也算', type: 'checkbox', checked: settings.mouseFeed, enabled: hookReady, click: m => { settings.mouseFeed = m.checked; saveSettings(); applyClickThrough(); } },
    { label: '电脑状态影响鱼缸气候', type: 'checkbox', checked: settings.climate, click: m => { settings.climate = m.checked; saveSettings(); } },
    { label: '鱼缸久久没有变化或开始失衡时通知我', type: 'checkbox', checked: settings.stasisNotify, click: m => { settings.stasisNotify = m.checked; saveSettings(); } },
    { label: '硬件地图', submenu: [
      { label: hw ? hardwareSummary() : '正在读取这台电脑的配置…', enabled: false },
      { label: '按这台电脑的样子生成地形', type: 'checkbox', checked: settings.hardwareMap, click: m => { settings.hardwareMap = m.checked; saveSettings(); sendHardware(); } },
      { type: 'separator' },
      { label: '读取硬盘坏道（需要管理员授权一次）', enabled: process.platform === 'win32' && !diskHealthRunning, click: readDiskHealthElevated },
      { label: '重新读取配置', enabled: !profileRunning, click: () => readHardware(true) }
    ] },
    { label: '鼠标穿透（不挡点击）', type: 'checkbox', checked: settings.clickThrough, click: m => { settings.clickThrough = m.checked; saveSettings(); applyClickThrough(); } },
    { label: '时间', submenu: [
      { label: '日常', type: 'radio', checked: settings.speed === 1, click: () => { settings.speed = 1; saveSettings(); applyClickThrough(); } },
      { label: '快看生长 4×', type: 'radio', checked: settings.speed === 4, click: () => { settings.speed = 4; saveSettings(); applyClickThrough(); } }
    ] },
    { label: '大小', submenu: [['small', '小'], ['medium', '中'], ['large', '大']].map(([k, l]) => ({ label: l, type: 'radio', checked: settings.size === k, click: setSize(k) })) },
    { label: '透明度', submenu: [[1, '不透明'], [0.85, '85%'], [0.7, '70%'], [0.55, '55%']].map(([o, l]) => ({ label: l, type: 'radio', checked: settings.opacity === o, click: setOpacity(o) })) },
    { label: '开机时醒来', type: 'checkbox', checked: settings.autoLaunch, click: m => { settings.autoLaunch = m.checked; app.setLoginItemSettings({ openAtLogin: m.checked }); saveSettings(); } },
    { type: 'separator' },
    { label: '带走存档…', click: exportSave },
    { label: '读入存档…', click: importSave },
    { label: '打开存档文件夹', click: () => shell.openPath(DATA) },
    { type: 'separator' },
    { label: '让它们休息（退出）', click: () => app.quit() }
  ];
}
function rebuildMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate(menuTemplate()));
}

/* ---------------- saves ---------------- */
async function exportSave() {
  const res = await dialog.showSaveDialog({ title: '带走存档', defaultPath: 'Bitling-' + new Date().toISOString().slice(0, 10) + '.json', filters: [{ name: 'Bitling 存档', extensions: ['json'] }] });
  if (res.canceled || !res.filePath) return;
  const text = await requestFlush();
  if (text) fs.writeFileSync(res.filePath, text, 'utf8');
  else if (fs.existsSync(SAVE_PATH())) fs.copyFileSync(SAVE_PATH(), res.filePath);
}
async function importSave() {
  const res = await dialog.showOpenDialog({ title: '读入存档', properties: ['openFile'], filters: [{ name: 'Bitling 存档', extensions: ['json'] }] });
  if (res.canceled || !res.filePaths[0]) return;
  const stat = fs.statSync(res.filePaths[0]);
  if (stat.size > 4 * 1024 * 1024) { dialog.showErrorBox('Bitling', '这个文件太大，不像 Bitling 的存档。'); return; }
  const confirm = await dialog.showMessageBox({ type: 'question', buttons: ['确认读入', '先不换'], defaultId: 1, cancelId: 1,
    message: '读入会替换现在这一缸。', detail: '当前鱼缸会先自动备份到存档文件夹的 backups 里。' });
  if (confirm.response !== 0) return;
  const current = await requestFlush();
  if (current) { fs.mkdirSync(BACKUPS_PATH(), { recursive: true }); fs.writeFileSync(path.join(BACKUPS_PATH(), 'before-import-' + Date.now() + '.json'), current, 'utf8'); }
  pet.webContents.send('import', fs.readFileSync(res.filePaths[0], 'utf8'));
}
let flushWaiter = null;
function requestFlush() {
  return new Promise(resolve => {
    if (!pet || pet.isDestroyed()) return resolve(null);
    const timer = setTimeout(() => { flushWaiter = null; resolve(null); }, 1500);
    flushWaiter = text => { clearTimeout(timer); flushWaiter = null; resolve(text); };
    pet.webContents.send('flush');
  });
}

ipcMain.handle('load-candidates', () => {
  const out = [];
  for (const [name, file] of [['main', SAVE_PATH()], ['previous', SAVE_BAK_PATH()]]) {
    try { if (fs.existsSync(file)) out.push({ name, text: fs.readFileSync(file, 'utf8') }); } catch {}
  }
  try {
    const list = fs.readdirSync(BACKUPS_PATH()).filter(f => /^bitling-\d+\.json$/.test(f)).sort().reverse().slice(0, 6);
    for (const f of list) out.push({ name: 'backup:' + f, text: fs.readFileSync(path.join(BACKUPS_PATH(), f), 'utf8') });
  } catch {}
  return out;
});
ipcMain.handle('report-load', (_e, report) => {
  // Keep every save that failed to load. Nothing is silently thrown away.
  const failed = Array.isArray(report && report.failed) ? report.failed : [];
  if (failed.includes('main') && fs.existsSync(SAVE_PATH())) {
    fs.mkdirSync(DAMAGED_PATH(), { recursive: true });
    fs.copyFileSync(SAVE_PATH(), path.join(DAMAGED_PATH(), 'bitling-save.' + Date.now() + '.json'));
  }
  return { dataPath: DATA };
});
let lastSaveText = null;
ipcMain.on('save', (_e, text) => {
  if (switching || typeof text !== 'string' || text.length > 4 * 1024 * 1024) return;
  try {
    if (lastSaveText === null && fs.existsSync(SAVE_PATH())) fs.copyFileSync(SAVE_PATH(), SAVE_BAK_PATH());
    writeAtomic(SAVE_PATH(), text);
    lastSaveText = text;
    backupIfDue(text);
  } catch (err) { pet && pet.webContents.send('save-failed', String(err && err.message || err)); }
});
ipcMain.on('flushed', (_e, text) => { if (flushWaiter) flushWaiter(typeof text === 'string' ? text : null); });
ipcMain.on('snapshot', (_e, snap) => { lastSnapshot = snap; if (journal && !journal.isDestroyed()) journal.webContents.send('snapshot', snap); });
ipcMain.on('open-journal', openJournal);
// The tank has been quiet for a long time (the engine decides when, at most every hour and then ever more rarely):
// tell the keeper outside the corner window too. On Windows a tray balloon (a zip build has no Start-menu shortcut for toasts).
for (const [channel, title] of [['stasis', '鱼缸平静很久了'], ['runaway', '鱼缸开始失衡了']]) ipcMain.on(channel, (_e, text) => {
  if (typeof text !== 'string' || !settings.stasisNotify) return;
  const body = text.slice(0, 200);
  log(channel);
  try {
    if (process.platform === 'win32' && tray) tray.displayBalloon({ title, content: body, iconType: 'info', noSound: true, respectQuietTime: true });
    else if (Notification.isSupported()) { const n = new Notification({ title, body, silent: true }); n.on('click', openObservatory); n.show(); }
  } catch {}
});
function openObservatory() { if (!pet || pet.isDestroyed()) return; pet.show(); pet.webContents.send('mode', 'observatory'); }
/* The right-click menu. Two Windows details matter here:
 * - the Menu object must stay referenced until it closes, or it can be garbage-collected while open and
 *   then nothing in it responds (0.9.0: "the menu stays and nothing works");
 * - the owner window must be in the foreground, or clicking elsewhere does not close the menu. */
let popupMenu = null, popupAt = 0;
ipcMain.on('show-menu', () => {
  if (!pet || pet.isDestroyed()) return;
  if (popupMenu) { try { popupMenu.closePopup(pet); } catch {} }
  const menu = Menu.buildFromTemplate(menuTemplate());
  popupMenu = menu; popupAt = Date.now();
  try { pet.focus(); } catch {}
  menu.popup({ window: pet, callback: () => { if (popupMenu === menu) popupMenu = null; const open = Date.now() - popupAt; if (open > 60000) log('menu was open for', Math.round(open / 1000), 's'); } });
});
ipcMain.on('hover', (_e, inside) => {
  // With click-through on, hovering the small handle temporarily makes the window clickable.
  if (settings.clickThrough && pet && petMode === 'porthole') pet.setIgnoreMouseEvents(!inside, { forward: true });
});
ipcMain.on('diag', (_e, what, info) => { if (typeof what === 'string' && what.length < 40) log('renderer', what, info); });
ipcMain.handle('get-settings', () => publicSettings());
ipcMain.handle('get-tank', () => ({ ...activeTank(), count: tanks.list.length }));
// A save read in from a file can belong to another universe: the tank takes on the universe of what lives in it.
ipcMain.on('tank-universe', (_e, u) => { if (UNIVERSE_NAMES[u] && activeTank().universe !== u) { activeTank().universe = u; saveTanks(); rebuildMenu(); } });
ipcMain.on('rename-tank', (_e, name) => {
  if (typeof name !== 'string') return;
  const clean = name.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 24);
  if (!clean) return;
  activeTank().name = clean; saveTanks(); rebuildMenu();
});
/* Porthole <-> observatory: the same window grows into a large, normal window and shrinks back to its corner. */
ipcMain.on('set-mode', (_e, mode) => {
  if (!pet || (mode !== 'porthole' && mode !== 'observatory') || mode === petMode) return;
  petMode = mode; log('mode', mode);
  if (mode === 'observatory') {
    portholeBounds = pet.getBounds();
    const area = screen.getDisplayMatching(portholeBounds).workArea;
    const w = Math.min(1480, Math.round(area.width * 0.84)), h = Math.min(940, Math.round(area.height * 0.86));
    pet.setIgnoreMouseEvents(false);
    pet.setAlwaysOnTop(false);
    pet.setSkipTaskbar(false);
    pet.setResizable(true);
    pet.setMinimumSize(720, 460);
    pet.setBounds({ x: area.x + Math.round((area.width - w) / 2), y: area.y + Math.round((area.height - h) / 2), width: w, height: h }, true);
    pet.show(); pet.focus();
  } else {
    pet.setMinimumSize(1, 1);
    pet.setResizable(false);
    pet.setBounds(portholeBounds || petBounds(), true);
    pet.setAlwaysOnTop(true, 'floating');
    pet.setSkipTaskbar(true);
    applyClickThrough();
    pet.showInactive();
  }
  rebuildMenu();
});

/* ---------------- global key listener ---------------- */
let hookReady = false;
function startKeyHook() {
  let hook;
  try { hook = require('uiohook-napi'); } catch { return; }
  const K = hook.UiohookKey;
  const cat = new Map();
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') cat.set(K[ch], 'letter');
  for (const d of '0123456789') { cat.set(K[d], 'digit'); cat.set(K['Numpad' + d], 'digit'); }
  for (const k of ['Space', 'Enter', 'Tab', 'NumpadEnter']) cat.set(K[k], 'space');
  for (const k of ['Semicolon', 'Equal', 'Comma', 'Minus', 'Period', 'Slash', 'Backquote', 'BracketLeft', 'Backslash',
    'BracketRight', 'Quote', 'NumpadMultiply', 'NumpadAdd', 'NumpadSubtract', 'NumpadDecimal', 'NumpadDivide']) cat.set(K[k], 'symbol');
  hook.uIOhook.on('keydown', e => {
    if (viewAway) sendView();
    if (!settings.globalFeed || !pet || pet.isDestroyed()) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; // shortcuts are not food
    const kind = cat.get(e.keycode);
    if (kind) pet.webContents.send('key', kind);
  });
  // Mouse: clicks elsewhere may drop food, the wheel stirs a current, long mouse travel drops a crumb.
  // Only the fact that something happened is passed on: no positions, no window titles, nothing about what you clicked.
  const overPet = () => {
    if (!pet || pet.isDestroyed() || !pet.isVisible()) return false;
    const p = screen.getCursorScreenPoint(), b = pet.getBounds();
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height;
  };
  let lastWheel = 0, travel = 0, lastX = null, lastY = null;
  hook.uIOhook.on('mousedown', () => {
    if (viewAway) sendView();
    if (!settings.mouseFeed || !pet || pet.isDestroyed() || overPet()) return;
    pet.webContents.send('mouse', 'click');
  });
  hook.uIOhook.on('wheel', e => {
    if (!settings.mouseFeed || !pet || pet.isDestroyed()) return;
    const now = Date.now(); if (now - lastWheel < 120 || overPet()) return; lastWheel = now;
    pet.webContents.send('wheel', { dir: Math.sign(e.rotation) || 1, horizontal: e.direction === 4 });
  });
  hook.uIOhook.on('mousemove', e => {
    if (viewAway) sendView();
    if (lastX !== null) travel += Math.min(400, Math.hypot(e.x - lastX, e.y - lastY));
    lastX = e.x; lastY = e.y;
    if (travel > 6000) { travel = 0; if (settings.mouseFeed && pet && !pet.isDestroyed()) pet.webContents.send('mouse', 'travel'); }
  });
  try { hook.uIOhook.start(); hookReady = true; app.on('will-quit', () => { try { hook.uIOhook.stop(); } catch {} }); }
  catch { hookReady = false; }
}

/* ---------------- the computer as climate ---------------- */
/* ---------------- hardware map ----------------
 * (PowerShell writes in the console's code page — GBK on Chinese Windows — unless told otherwise; both scripts ask for UTF-8
 *  so adapter names like 以太网 arrive intact.)
 * Once at start (and on request) a hidden PowerShell reads what this computer is made of. Every part is read
 * separately, and a part that cannot be read is simply left out. Results stay on this computer (DATA\hardware.json);
 * the world only receives plain numbers (no model names, no serial numbers). */
const HW_PATH = path.join(DATA, 'hardware.json'), DISK_HEALTH_PATH = path.join(DATA, 'disk-health.json');
let hw = null, profileRunning = false, diskHealthRunning = false;
const PROFILE_SCRIPT = `
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$ErrorActionPreference = 'Stop'
$o = [ordered]@{ version = 1; sections = [ordered]@{} }
try {
  $procs = @(Get-CimInstance Win32_Processor)
  $o.cpu = [ordered]@{ name = ([string]$procs[0].Name).Trim(); physical = [int](($procs | Measure-Object -Property NumberOfCores -Sum).Sum); logical = [int](($procs | Measure-Object -Property NumberOfLogicalProcessors -Sum).Sum) }
  $o.sections.cpu = 'ok'
} catch { $o.sections.cpu = [string]$_.Exception.Message }
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class BitlingCpuSets {
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool GetSystemCpuSetInformation(IntPtr information, int bufferLength, out int returnedLength, IntPtr process, int flags);
  public static int[] Read() {
    int len;
    GetSystemCpuSetInformation(IntPtr.Zero, 0, out len, IntPtr.Zero, 0);
    if (len <= 0) return new int[0];
    IntPtr buf = Marshal.AllocHGlobal(len);
    try {
      if (!GetSystemCpuSetInformation(buf, len, out len, IntPtr.Zero, 0)) return new int[0];
      var list = new System.Collections.Generic.List<int>();
      int off = 0;
      while (off + 20 <= len) {
        int size = Marshal.ReadInt32(buf, off);
        if (size <= 0) break;
        list.Add(Marshal.ReadByte(buf, off + 14));
        list.Add(Marshal.ReadByte(buf, off + 18));
        off += size;
      }
      return list.ToArray();
    } finally { Marshal.FreeHGlobal(buf); }
  }
}
'@
  $o.cpusets = [BitlingCpuSets]::Read()
  $o.sections.cpusets = 'ok'
} catch { $o.sections.cpusets = [string]$_.Exception.Message }
try {
  $o.mem = [ordered]@{ dimms = @(Get-CimInstance Win32_PhysicalMemory | ForEach-Object { [math]::Round([double]$_.Capacity / 1GB, 1) }) }
  $o.sections.mem = 'ok'
} catch { $o.sections.mem = [string]$_.Exception.Message }
try {
  $vram = @{}
  foreach ($k in @(Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' -ErrorAction SilentlyContinue)) {
    try {
      $q = $k.'HardwareInformation.qwMemorySize'
      if ($q -is [byte[]]) { $q = [BitConverter]::ToUInt64($q, 0) }
      if ($q -and $k.DriverDesc) { $vram[[string]$k.DriverDesc] = [double]$q }
    } catch {}
  }
  $gpus = @()
  foreach ($v in @(Get-CimInstance Win32_VideoController)) {
    $name = ([string]$v.Name).Trim()
    if ($name -match 'Virtual|Basic Display|Basic Render|Remote|Parsec|IddCx|Mirage|Citrix|VMware|Hyper-V|Meta|Spacedesk') { continue }
    $bytes = $vram[$name]
    if (-not $bytes) { $bytes = [double]$v.AdapterRAM }
    $gpus += ,([ordered]@{ name = $name; vramGB = [math]::Round($bytes / 1GB, 1) })
  }
  $o.gpus = $gpus
  $o.sections.gpus = 'ok'
} catch { $o.sections.gpus = [string]$_.Exception.Message }
try {
  $disks = @()
  foreach ($d in @(Get-PhysicalDisk | Sort-Object { [int]$_.DeviceId })) {
    $disks += ,([ordered]@{ id = [int]$d.DeviceId; name = ([string]$d.FriendlyName).Trim(); media = [string]$d.MediaType; bus = [string]$d.BusType; sizeGB = [math]::Round([double]$d.Size / 1GB); health = [string]$d.HealthStatus })
  }
  $o.disks = $disks
  $o.sections.disks = 'ok'
} catch { $o.sections.disks = [string]$_.Exception.Message }
try {
  $nets = @()
  foreach ($a in @(Get-NetAdapter -Physical)) {
    $nets += ,([ordered]@{ name = [string]$a.Name; desc = [string]$a.InterfaceDescription; media = [string]$a.PhysicalMediaType; status = [string]$a.Status })
  }
  $o.nets = $nets
  $o.sections.nets = 'ok'
} catch { $o.sections.nets = [string]$_.Exception.Message }
[Console]::Out.WriteLine('P ' + ($o | ConvertTo-Json -Depth 6 -Compress))
`;
/* Bad sectors need administrator rights (SMART data). This runs only when you ask, through one UAC prompt,
 * and writes its findings next to the saves. */
const DISK_HEALTH_SCRIPT = `
param([string]$Out)
$ErrorActionPreference = 'Stop'
$res = [ordered]@{ version = 1; at = (Get-Date).ToString('o'); disks = @(); errors = @() }
$drives = @{}
try { foreach ($d in @(Get-CimInstance Win32_DiskDrive)) { $drives[([string]$d.PNPDeviceID).ToUpper()] = [int]$d.Index } } catch { $res.errors += ('diskdrive: ' + $_.Exception.Message) }
$smart = @{}
try {
  foreach ($s in @(Get-CimInstance -Namespace root\\wmi -ClassName MSStorageDriver_FailurePredictData)) {
    $inst = ([string]$s.InstanceName).ToUpper(); $bytes = [byte[]]$s.VendorSpecific; $id = $null
    foreach ($k in $drives.Keys) { if ($inst.StartsWith($k)) { $id = $drives[$k] } }
    if ($id -eq $null) { continue }
    $attr = @{}
    for ($i = 2; $i + 12 -le $bytes.Length; $i += 12) { $aid = [int]$bytes[$i]; if ($aid -ne 0) { $attr[$aid] = [BitConverter]::ToUInt32($bytes, $i + 5) } }
    $smart[$id] = @{ reallocated = $attr[5]; pending = $attr[197]; uncorrectable = $attr[198] }
  }
} catch { $res.errors += ('smart: ' + $_.Exception.Message) }
try {
  foreach ($p in @(Get-PhysicalDisk)) {
    $id = [int]$p.DeviceId; $e = [ordered]@{ id = $id }
    if ($smart.ContainsKey($id)) { $e.reallocated = $smart[$id].reallocated; $e.pending = $smart[$id].pending; $e.uncorrectable = $smart[$id].uncorrectable }
    try { $rc = $p | Get-StorageReliabilityCounter; if ($rc) { $e.readErrorsUncorrected = $rc.ReadErrorsUncorrected; $e.wear = $rc.Wear; $e.temperature = $rc.Temperature } } catch { $res.errors += ('reliability ' + $id + ': ' + $_.Exception.Message) }
    $res.disks += ,$e
  }
} catch { $res.errors += ('physicaldisk: ' + $_.Exception.Message) }
($res | ConvertTo-Json -Depth 5) | Set-Content -Path $Out -Encoding UTF8
`;
const GPU_INTEGRATED = /Intel\(R\) (UHD|Iris|HD) Graphics|Intel\(R\) Graphics|Intel\(R\) Arc\(TM\) Graphics$|Radeon\(TM\) (\d+M )?Graphics|Radeon Graphics|Vega \d+ Graphics|AMD Radeon\(TM\) Graphics/i;
const MEDIA_OF = (media, bus) => {
  const m = String(media || '').toLowerCase(), b = String(bus || '').toLowerCase();
  if (b === 'nvme' || b === '17') return 'nvme';
  if (b === 'usb' || b === '7') return 'usb';
  if (m === 'ssd' || m === '4' || m === 'scm' || m === '5') return 'ssd';
  if (m === 'hdd' || m === '3') return 'hdd';
  return 'unknown';
};
const HEALTH_OF = h => ({ healthy: 'healthy', '0': 'healthy', warning: 'warning', '1': 'warning', unhealthy: 'unhealthy', '2': 'unhealthy' })[String(h || '').toLowerCase()] || 'unknown';
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; } }

/** PowerShell's findings (may be partial or missing) + Node's own view → the machine description the world receives. */
function composeProfile(ps, health) {
  const cpus = os.cpus(), names = { cpu: cpus[0] ? cpus[0].model.trim() : '', gpus: [], disks: [], nets: [] }, match = { gpus: [], nets: [] };
  const sets = new Map();
  if (ps && Array.isArray(ps.cpusets)) for (let i = 0; i + 1 < ps.cpusets.length; i += 2) sets.set(ps.cpusets[i], ps.cpusets[i + 1]);
  const cores = cpus.slice(0, 64).map((_, i) => ({ eff: Math.min(3, sets.get(i) || 0) }));
  const dimms = ps && ps.mem && Array.isArray(ps.mem.dimms) ? ps.mem.dimms.filter(n => typeof n === 'number' && n > 0) : [];
  const gpus = [];
  for (const g of (ps && Array.isArray(ps.gpus) ? ps.gpus : []).slice(0, 4)) {
    const name = String(g.name || ''); const integrated = GPU_INTEGRATED.test(name) || (g.vramGB > 0 && g.vramGB < 1);
    gpus.push({ vramGB: Number(g.vramGB) || 0, integrated }); names.gpus.push(name); match.gpus.push(Number(g.vramGB) || 0);
  }
  const bad = new Map();
  if (health && Array.isArray(health.disks)) for (const d of health.disks) {
    const n = k => Number.isFinite(Number(d[k])) ? Number(d[k]) : null;
    if (n('reallocated') !== null || n('pending') !== null || n('uncorrectable') !== null || n('readErrorsUncorrected') !== null)
      bad.set(Number(d.id), { reallocated: n('reallocated') || 0, pending: n('pending') || 0, uncorrectable: Math.max(n('uncorrectable') || 0, n('readErrorsUncorrected') || 0) });
  }
  const disks = (ps && Array.isArray(ps.disks) ? ps.disks : []).slice(0, 4).map(d => {
    names.disks.push(String(d.name || ''));
    return { id: Number(d.id) || 0, media: MEDIA_OF(d.media, d.bus), sizeGB: Number(d.sizeGB) || 0, health: HEALTH_OF(d.health), bad: bad.get(Number(d.id)) || null };
  });
  const nets = [];
  for (const a of (ps && Array.isArray(ps.nets) ? ps.nets : [])) {
    const desc = String(a.desc || ''), media = String(a.media || '');
    if (/bluetooth/i.test(desc) || nets.length >= 4) continue;
    nets.push({ wifi: /802\.11|wireless/i.test(media) || /wi-?fi|wireless|802\.11|wlan/i.test(desc), up: String(a.status || '').toLowerCase() === 'up' });
    names.nets.push(String(a.name || desc)); match.nets.push(desc);
  }
  return { profile: { cpu: { cores }, mem: { totalGB: os.totalmem() / 2 ** 30, dimms }, gpus, disks, nets }, names, match, sections: ps ? ps.sections : null, health: health ? { at: health.at, errors: health.errors } : null, at: new Date().toISOString() };
}
function hardwareSummary() {
  if (!hw) return '';
  const P = hw.profile, parts = [P.cpu.cores.length + ' 线程'];
  parts.push(P.mem.dimms.length ? P.mem.dimms.length + ' 条内存' : Math.round(P.mem.totalGB) + ' GB 内存');
  if (P.gpus.length) parts.push(P.gpus.length + ' 块 GPU');
  if (P.disks.length) parts.push(P.disks.length + ' 块硬盘');
  if (P.nets.length) parts.push(P.nets.length + ' 块网卡');
  return '这台电脑：' + parts.join(' · ');
}
function sendHardware() {
  if (pet && !pet.isDestroyed() && hw) pet.webContents.send('hardware', settings.hardwareMap ? { profile: hw.profile, names: hw.names } : null);
  rebuildMenu();
}
function readHardware(manual = false) {
  if (profileRunning) return;
  const health = readJson(DISK_HEALTH_PATH);
  if (process.platform !== 'win32') { hw = composeProfile(null, null); sendHardware(); return; }
  profileRunning = true; rebuildMenu();
  let out = '';
  try {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(PROFILE_SCRIPT, 'utf16le').toString('base64')], { windowsHide: true });
    const timer = setTimeout(() => { try { p.kill(); } catch {} }, 60000);
    p.stdout.on('data', d => { out += d.toString(); });
    p.on('exit', code => {
      clearTimeout(timer); profileRunning = false;
      const line = out.split(/\r?\n/).find(l => l.startsWith('P '));
      let ps = null; try { ps = line ? JSON.parse(line.slice(2)) : null; } catch {}
      const fresh = composeProfile(ps, health);
      log('hardware read', { code, manual, sections: fresh.sections, cores: fresh.profile.cpu.cores.length, hybrid: fresh.profile.cpu.cores.some(c => c.eff > 0), dimms: fresh.profile.mem.dimms.length,
        gpus: fresh.profile.gpus.map(g => (g.integrated ? 'igpu ' : 'gpu ') + g.vramGB + 'GB'), disks: fresh.profile.disks.map(d => d.media + ' ' + d.health + (d.bad ? ' bad' : '')), nets: fresh.profile.nets.map(n => (n.wifi ? 'wifi' : 'wired') + (n.up ? '' : ' down')) });
      // If PowerShell failed outright, keep the last good reading rather than shrinking the world to CPU + memory.
      if (!ps && hw && hw.sections) { sendHardware(); return; }
      hw = fresh; try { writeAtomic(HW_PATH, JSON.stringify(hw, null, 2)); } catch {}
      sendHardware();
    });
  } catch (err) { profileRunning = false; log('hardware read failed', String(err)); hw = composeProfile(null, health); sendHardware(); }
}
function readDiskHealthElevated() {
  if (process.platform !== 'win32' || diskHealthRunning) return;
  diskHealthRunning = true; rebuildMenu();
  const script = path.join(DATA, 'disk-health.ps1'), q = s => "'" + s.replace(/'/g, "''") + "'";
  try { fs.writeFileSync(script, DISK_HEALTH_SCRIPT, 'utf8'); } catch (err) { diskHealthRunning = false; log('disk health script', String(err)); return; }
  const before = (() => { try { return fs.statSync(DISK_HEALTH_PATH).mtimeMs; } catch { return 0; } })();
  const cmd = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile','-ExecutionPolicy','Bypass','-File',${q('"' + script + '"')},'-Out',${q('"' + DISK_HEALTH_PATH + '"')})`;
  const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true });
  p.on('exit', code => {
    diskHealthRunning = false;
    const after = (() => { try { return fs.statSync(DISK_HEALTH_PATH).mtimeMs; } catch { return 0; } })();
    if (after > before) {
      const h = readJson(DISK_HEALTH_PATH);
      log('disk health read', { disks: h && h.disks ? h.disks.map(d => ({ id: d.id, reallocated: d.reallocated, pending: d.pending, uncorrectable: d.uncorrectable, readErrorsUncorrected: d.readErrorsUncorrected })) : null, errors: h && h.errors });
      readHardware(true);
    } else { log('disk health not read (declined or failed)', code); rebuildMenu(); }
  });
}
ipcMain.handle('get-hardware', () => (hw && settings.hardwareMap ? { profile: hw.profile, names: hw.names } : null));

// Raw readings (0..1, network in bytes/s) are smoothed over ~1.5 minutes, then compared with this machine's own
// slowly-learned normal ("baseline"), so an always-busy laptop is not permanently a hostile sea.
const { spawn } = require('child_process');
let locked = false, lastCpu = null, lastCores = null;
const rawParts = { gpus: null, disks: null, nets: null }, partSmooth = {};
/** Each core's busy share since the last sample (os.cpus works everywhere, no PowerShell needed). */
function coreSample() {
  const now = os.cpus().map(c => { let t = 0; for (const k in c.times) t += c.times[k]; return { idle: c.times.idle, total: t }; });
  const out = lastCores && lastCores.length === now.length ? now.map((c, i) => Math.max(0, Math.min(1, 1 - (c.idle - lastCores[i].idle) / Math.max(1, c.total - lastCores[i].total)))) : null;
  lastCores = now; return out;
}
/** A part's reading, smoothed (~30 s) and put on the same scale as the overall climate: 0.35 = this machine's normal. */
function partPressure(key, metric, value) {
  const prev = partSmooth[key], sm = prev === undefined ? value : prev + (value - prev) * 0.15;
  partSmooth[key] = sm;
  const b = Math.max(0.02, settings.baselines[metric] === undefined ? sm : settings.baselines[metric]);
  const p = sm >= b ? 0.35 + 0.65 * (sm - b) / Math.max(0.25, 1 - b) : 0.35 * sm / b;
  return Math.max(0, Math.min(1, sm > 0.9 ? Math.max(p, 0.8) : p));
}
const perfName = s => String(s).replace(/\(/g, '[').replace(/\)/g, ']').replace(/[#\\/]/g, '_').toLowerCase();
/** Readings for each part, in the same order as the profile the map was built from. Unreadable parts are left out (the world uses the overall value). */
function zoneReadings(cores) {
  if (!hw || !settings.hardwareMap) return null;
  const P = hw.profile, z = { cores: [], gpus: [], disks: [], nets: [] };
  if (cores) z.cores = cores.slice(0, P.cpu.cores.length).map((v, i) => partPressure('core' + i, 'cpu', v));
  if (rawParts.gpus && P.gpus.length) {
    // Adapters are known by an id, not a name: pair the busiest-memory adapter with the GPU with the most memory, and so on.
    const byMem = rawParts.gpus.slice().sort((a, b) => b[1] - a[1]), order = P.gpus.map((g, i) => i).sort((a, b) => hw.match.gpus[b] - hw.match.gpus[a]);
    if (P.gpus.length === 1) z.gpus[0] = partPressure('gpu0', 'gpu', Math.min(1, Math.max(0, ...rawParts.gpus.map(r => r[0])) / 100));
    else order.forEach((gi, k) => { if (byMem[k]) z.gpus[gi] = partPressure('gpu' + gi, 'gpu', Math.min(1, byMem[k][0] / 100)); });
  }
  if (rawParts.disks) P.disks.forEach((d, i) => { const r = rawParts.disks.find(x => x[0] === d.id); if (r) z.disks[i] = partPressure('disk' + i, 'disk', Math.min(1, Math.max(0, r[1] / 100))); });
  if (rawParts.nets) hw.match.nets.forEach((desc, i) => { const r = rawParts.nets.find(x => perfName(x[0]) === perfName(desc)); if (r) z.nets[i] = partPressure('net' + i, 'net', netLevel(r[1])); });
  if (!settings.climate) for (const k in z) z[k] = z[k].map(() => 0.35);
  return z;
}
const raw = { cpu: null, mem: null, gpu: null, disk: null, net: null };
const smooth = {}, METRICS = ['cpu', 'mem', 'gpu', 'disk', 'net'];
function cpuSample() {
  const cpus = os.cpus(); let idle = 0, total = 0;
  for (const c of cpus) { for (const k in c.times) total += c.times[k]; idle += c.times.idle; }
  const out = lastCpu ? 1 - (idle - lastCpu.idle) / Math.max(1, total - lastCpu.total) : null;
  lastCpu = { idle, total };
  return out === null ? null : Math.max(0, Math.min(1, out));
}
/* GPU, disk and network on Windows come from WMI performance classes, whose names do not change with the
 * system language (counter paths like "\GPU Engine(*)" do). One hidden PowerShell process reports every 10 s (the climate is smoothed over minutes anyway). */
const PS_SCRIPT = `
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}
$ErrorActionPreference = 'SilentlyContinue'
$me = Get-Process -Id $PID
while ($true) {
  $sw = [Diagnostics.Stopwatch]::StartNew(); $cpu0 = $me.TotalProcessorTime.TotalMilliseconds
  $rows = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE '%engtype_3D'")
  if ($rows.Count -eq 0) { $rows = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine | Where-Object { $_.Name -like '*engtype_3D' }) }
  $g = -1; $gl = @{}
  foreach ($r in $rows) { if ($g -lt 0) { $g = 0 }; $g += [double]$r.UtilizationPercentage; $p = ([string]$r.Name) -split '_'; if ($p.Length -gt 4) { $k = $p[3] + '_' + $p[4]; $gl[$k] = [double]$gl[$k] + [double]$r.UtilizationPercentage } }
  $gm = @{}
  foreach ($r in @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory)) { $p = ([string]$r.Name) -split '_'; if ($p.Length -gt 2) { $gm[$p[1] + '_' + $p[2]] = [double]$r.DedicatedUsage } }
  $glist = @(); foreach ($k in $gl.Keys) { $glist += ,@([double]$gl[$k], [double]$gm[$k]) }
  $d = -1; $dlist = @()
  foreach ($r in @(Get-CimInstance Win32_PerfFormattedData_PerfDisk_PhysicalDisk)) { $nm = [string]$r.Name; $busy = 100 - [double]$r.PercentIdleTime; if ($nm -eq '_Total') { $d = $busy } else { $dlist += ,@([int](($nm -split ' ')[0]), $busy) } }
  $n = -1; $nlist = @()
  foreach ($r in @(Get-CimInstance Win32_PerfFormattedData_Tcpip_NetworkInterface)) { if ($n -lt 0) { $n = 0 }; $n += [double]$r.BytesTotalPersec; $nlist += ,@([string]$r.Name, [double]$r.BytesTotalPersec) }
  $me.Refresh()
  $out = [ordered]@{ g = $g; d = $d; n = $n; gl = $glist; dl = $dlist; nl = $nlist; ms = $sw.ElapsedMilliseconds; cpu = [int]($me.TotalProcessorTime.TotalMilliseconds - $cpu0) }
  [Console]::Out.WriteLine('J ' + ($out | ConvertTo-Json -Depth 4 -Compress))
  [Console]::Out.Flush()
  Start-Sleep -Seconds 10
}`;
let psProc = null, psRestarts = 0, psCost = { n: 0, wall: 0, cpu: 0 };
function startWindowsCounters() {
  if (process.platform !== 'win32' || psRestarts > 3) return;
  try {
    const encoded = Buffer.from(PS_SCRIPT, 'utf16le').toString('base64');
    psProc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
    let buf = '';
    psProc.stdout.on('data', d => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('J ')) continue;
        let j; try { j = JSON.parse(line.slice(2)); } catch { continue; }
        if (Number.isFinite(j.ms)) { psCost.n++; psCost.wall += j.ms; psCost.cpu += j.cpu || 0; }
        raw.gpu = j.g >= 0 ? Math.min(1, j.g / 100) : null;
        raw.disk = j.d >= 0 ? Math.min(1, Math.max(0, j.d / 100)) : null;
        raw.net = j.n >= 0 ? j.n : null;
        rawParts.gpus = Array.isArray(j.gl) ? j.gl.filter(Array.isArray) : null;
        rawParts.disks = Array.isArray(j.dl) ? j.dl.filter(Array.isArray) : null;
        rawParts.nets = Array.isArray(j.nl) ? j.nl.filter(Array.isArray) : null;
      }
    });
    log('climate sampler started');
    psProc.on('exit', code => { psProc = null; if (!quitting) { log('climate sampler exited', code, 'restart', psRestarts + 1); psRestarts++; setTimeout(startWindowsCounters, 15000); } });
  } catch (err) { psProc = null; log('climate sampler failed', String(err)); }
}
const netLevel = bytes => Math.max(0, Math.min(1, Math.log10(1 + bytes) / 8)); // 100 MB/s ≈ 1
function pressure(metric, value) {
  // Smooth (time constant ~90 s with 5 s samples) and learn the baseline (~6 h).
  const prev = smooth[metric];
  const sm = prev === undefined ? value : prev + (value - prev) * 0.054;
  smooth[metric] = sm;
  const bl = settings.baselines[metric];
  settings.baselines[metric] = bl === undefined ? sm : bl + (sm - bl) * 0.00023;
  const b = Math.max(0.02, settings.baselines[metric]);
  let p = sm >= b ? 0.35 + 1.3 * (sm - b) / Math.max(0.25, 1 - b) * 0.5 : 0.35 * sm / b;
  if (sm > 0.9) p = Math.max(p, 0.8); // truly maxed out is harsh whatever the normal is
  return Math.max(0, Math.min(1, p));
}
function startClimate() {
  powerMonitor.on('lock-screen', () => { locked = true; sendView(); });
  powerMonitor.on('unlock-screen', () => { locked = false; sendView(); });
  setInterval(sendView, 30000); // notices when you have been away (screen probably off) and when you are back
  cpuSample(); coreSample();
  startWindowsCounters();
  setInterval(saveSettings, 10 * 60 * 1000); // keep the learned baselines
  setInterval(() => {
    if (!pet || pet.isDestroyed()) return;
    let idle = 0; try { idle = powerMonitor.getSystemIdleTime(); } catch {}
    raw.cpu = cpuSample(); raw.mem = 1 - os.freemem() / os.totalmem();
    const cores = coreSample();
    const stress = {}, available = {};
    for (const k of METRICS) {
      const v = k === 'net' ? (raw.net === null ? null : netLevel(raw.net)) : raw[k];
      available[k] = v !== null && v !== undefined;
      stress[k] = available[k] ? pressure(k, v) : (k === 'disk' ? 0 : 0.35);
      // Disk turbulence only comes from activity above this machine's normal; an idle disk leaves the water still.
      if (k === 'disk' && available[k]) stress[k] = Math.max(0, (stress[k] - 0.35) / 0.65);
    }
    if (!settings.climate) for (const k of METRICS) stress[k] = k === 'disk' ? 0 : 0.35;
    pet.webContents.send('env', { raw: { ...raw }, stress, available, enabled: settings.climate, present: !locked && idle < 3 * 3600, idle, zones: zoneReadings(cores) });
  }, 5000);
}
app.on('will-quit', () => { try { psProc && psProc.kill(); } catch {} });

/* ---------------- self-monitoring ---------------- */
// Every 5 minutes: CPU of each of our own processes (as % of the whole machine, like Task Manager) and the sampler's cost.
function startMetrics() {
  app.on('child-process-gone', (_e, d) => log('child process gone', d));
  const cores = os.cpus().length;
  app.getAppMetrics(); // starts the CPU counters
  setInterval(() => {
    const by = {}; let total = 0;
    // Electron already reports each process as a share of the whole machine (0.9.1 wrongly divided by the core count again).
    for (const m of app.getAppMetrics()) { const v = m.cpu.percentCPUUsage; by[m.type] = Math.round(((by[m.type] || 0) + v) * 10) / 10; total += v; }
    const ps = psCost.n ? { avgMs: Math.round(psCost.wall / psCost.n), cpuMsPerSample: Math.round(psCost.cpu / psCost.n), pctOfMachine: Math.round(psCost.cpu / psCost.n / 10000 / cores * 1000) / 10 } : null;
    psCost = { n: 0, wall: 0, cpu: 0 };
    log('cpu % of machine', { total: Math.round(total * 10) / 10, ...by }, 'sampler', ps, 'mode', petMode, 'visible', !!(pet && pet.isVisible()));
  }, 5 * 60 * 1000);
}

/* ---------------- lifecycle ---------------- */
if (process.env.BITLING_E2E) global.__bitling = { createTank, switchTank, tanks: () => tanks, snapshot: () => lastSnapshot, hardware: () => hw, menu: () => menuTemplate(), settings: () => settings };
app.on('second-instance', () => { if (pet) { pet.showInactive(); rebuildMenu(); } });
app.whenReady().then(() => {
  if (process.platform === 'win32') app.setAppUserModelId('Bitling');
  loadSettings();
  loadTanks();
  log('start', 'v' + app.getVersion(), process.platform, os.release(), { cpus: os.cpus().length, memGB: Math.round(os.totalmem() / 2 ** 30), tank: activeTank().id, universe: activeTank().universe });
  startMetrics();
  startKeyHook();
  hw = readJson(HW_PATH); if (hw && (!hw.profile || !hw.match)) hw = null;
  startClimate();
  setTimeout(() => readHardware(false), 3000); // after the window is up; PowerShell takes a few seconds
  createPet();
  tray = new Tray(trayIcon());
  tray.setToolTip('上帝的鱼缸 · Bitling');
  tray.on('click', () => { pet.isVisible() ? pet.hide() : pet.showInactive(); rebuildMenu(); });
  tray.on('balloon-click', openObservatory);
  rebuildMenu();
  if (settings.autoLaunch) app.setLoginItemSettings({ openAtLogin: true });
});
app.on('before-quit', async e => {
  if (quitting) return;
  e.preventDefault();
  log('quit');
  const text = await requestFlush();
  if (text) { try { writeAtomic(SAVE_PATH(), text); } catch {} }
  quitting = true;
  app.quit();
});
app.on('window-all-closed', () => {});
