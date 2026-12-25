'use strict';

const { app, BrowserWindow, ipcMain, screen, clipboard, shell, dialog, nativeImage,
  Tray, Menu, globalShortcut, Notification } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');

// 便签体量很小，软件合成完全够用；关掉 GPU 既避开部分机器/RDP 下
// 的 GPU 进程崩溃，也明显缩短冷启动时间。
// 但纯软件合成下，切栏 / 滚动 / 动画都要 CPU 一帧帧画整窗：
// 本机（本地桌面，SESSIONNAME=Console）保留硬件加速，只在远程桌面
// 会话或显式设了 NN_NO_GPU=1 时才关 GPU。
const nnRdp = /^RDP/i.test(process.env.SESSIONNAME || '');
if (nnRdp || process.env.NN_NO_GPU === '1') app.disableHardwareAcceleration();

// 窗口被别的程序盖住时（典型场景：双击便签用默认程序打开文件），
// Chromium 默认会停掉被遮挡窗口的 BeginFrame —— rAF 不再回调，
// 滚轮切页那套「排一次刷新」的排队就会永远挂着。这三个开关把它关掉。
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

// 纯本地页面（无远程内容），且部分受限环境下 Chromium 沙箱无法初始化会直接崩溃，
// 这里显式关闭以换取稳定启动。
// P0 修复：整进程关沙箱后，渲染层被攻破就等于把系统交出去。这里不再关。
// 万一某些机器出现白屏/GPU 异常，再按需临时放开并记录原因。
// app.commandLine.appendSwitch('no-sandbox');

/* ------------------------------------------------------------------ *
 *  存储：默认放在可执行文件同级的 data/（便携）；可用 NN_DATA_DIR 覆盖
 * ------------------------------------------------------------------ */
/* 安装根目录：打包后是可执行文件所在目录；用 `electron resources/app` 跑源码时是仓库根 */
const APP_ROOT = app.isPackaged ? path.dirname(process.execPath) : path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.NN_DATA_DIR
  ? path.resolve(process.env.NN_DATA_DIR)
  : path.join(APP_ROOT, 'data');
const NOTES_FILE = path.join(DATA_DIR, 'notes.json');
const UI_FILE = path.join(DATA_DIR, 'ui.json');


let win = null;
let saveTimer = null;
let pending = null;
let tray = null;
let trayHinted = false;  // 第一次收进托盘时提示一次，之后不再打扰
let quitting = false;     // 只有走托盘「退出」才置真；否则关闭一律收进托盘
let trayHotkey = '';     // 全局唤醒键（Electron accelerator，如 Ctrl+Shift+N）

/* 拆出去的主进程模块（main/ 目录）：各自 init 注入共享工具与窗口 getter */
const APP_DIR = __dirname;
const icons = require('./main/icons');
const serial = require('./main/serial');
const toolsScan = require('./main/tools-scan');
const drag = require('./main/drag');
const toolIo = require('./main/tool-io');

function ensureDir() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); return true; }
  catch (e) { return false; }
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}

// 原子写：先写 .tmp 再 rename，避免掉电/强杀导致文件损坏
function writeJson(file, obj) {
  const tmp = file + '.tmp';
  const buf = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, file);
}

/* 模块初始化：注入公共路径 / 读写工具 / 取当前窗口 */
const MOD_DEPS = {
  APP_DIR, APP_ROOT, DATA_DIR, NOTES_FILE, UI_FILE,
  ensureDir, readJson, writeJson,
  getWin: () => win
};
icons.init(MOD_DEPS);
serial.init(MOD_DEPS);
toolsScan.init(MOD_DEPS);
drag.init(MOD_DEPS);
toolIo.init(MOD_DEPS);

function kickIconCheck() { return icons.kickIconCheck(); }

/* ------------------------------------------------------------------ *
 *  数据备份
 *   notes.prev.json —— 永远是「上一版」，内容一变就覆盖，不加时间条件。
 *                      误删/误清空之后立刻就能捞回来，这是最有用的一档。
 *   notes.bak.1..3  —— 滚动历史，每 BAK_GAP 推进一档，内容没变就不推。
 *  以前是纯 30 分钟节流（now - bakAt < 30min 直接 return），密集编辑时几乎不备，
 *  出事时 bak.1 可能是几十分钟前的版本，等于没有。
 * ------------------------------------------------------------------ */
const NOTES_BAK_MAX = 3;
const BAK_GAP = 5 * 60 * 1000;
let bakAt = 0;

function fileHash(file) {
  try { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex'); }
  catch (e) { return ''; }
}

function backupNotes(force) {
  try {
    if (!fs.existsSync(NOTES_FILE)) return;
    const st = fs.statSync(NOTES_FILE);
    if (st.size < 4) return;
    const h = fileHash(NOTES_FILE);
    if (!h) return;

    // 1) 上一版：内容真的变了才覆盖
    const prev = path.join(DATA_DIR, 'notes.prev.json');
    if (h !== fileHash(prev)) {
      try { fs.copyFileSync(NOTES_FILE, prev); } catch (e) {}
    }

    // 2) 滚动历史：按节奏推进，且不和 bak.1 存同一版
    const now = Date.now();
    if (!force && now - bakAt < BAK_GAP) return;
    const bak1 = path.join(DATA_DIR, 'notes.bak.1.json');
    if (h === fileHash(bak1)) { bakAt = now; return; }
    bakAt = now;
    for (let i = NOTES_BAK_MAX; i > 1; i--) {
      const from = path.join(DATA_DIR, 'notes.bak.' + (i - 1) + '.json');
      if (!fs.existsSync(from)) continue;
      try { fs.renameSync(from, path.join(DATA_DIR, 'notes.bak.' + i + '.json')); } catch (e) {}
    }
    fs.copyFileSync(NOTES_FILE, bak1);
  } catch (e) {}
}

function flush() {
  if (!pending) return;
  const data = pending;
  pending = null;
  try { ensureDir(); backupNotes(); writeJson(NOTES_FILE, data); } catch (e) { console.error('save failed', e); }
  // 便签刚存盘 = 可能有新拖入的文件/快捷方式，立刻查一次图标。
  // 全量扫 notes.json 只有 0.6ms，比等 60 秒的定时器体验好得多；
  // tickIcons 内部有 prepRunning 互斥，不会并发起多个 python。
  try { if (typeof kickIconCheck === 'function') kickIconCheck(); } catch (e) {}
}

/* ------------------------------------------------------------------ *
 *  DPI / 4K 适配：按逻辑分辨率推算 UI 缩放
 * ------------------------------------------------------------------ */
function computeScale(disp) {
  // disp.size 已是 DIP（物理像素 / 缩放比）
  const w = disp.size.width;
  let s = w / 2560;
  s = Math.max(1, Math.min(1.5, s));
  return Math.round(s * 100) / 100;
}

function onScreen(b) {
  return screen.getAllDisplays().some((d) => {
    const a = d.workArea;
    return b.x < a.x + a.width - 60 && b.x + b.width > a.x + 60 &&
           b.y < a.y + a.height - 60 && b.y + b.height > a.y + 20;
  });
}

/* ------------------------------------------------------------------ *
 *  窗口
 * ------------------------------------------------------------------ */
function createWindow() {
  const ui = readJson(UI_FILE, {});
  const disp = screen.getPrimaryDisplay();
  const wa = disp.workArea;
  const scale = computeScale(disp);

  const defW = Math.round(430 * scale);
  const defH = Math.round(640 * scale);

  let bounds = ui.bounds && ui.bounds.width > 200 ? ui.bounds
    : { x: wa.x + wa.width - defW - Math.round(56 * scale), y: wa.y + Math.round(72 * scale), width: defW, height: defH };
  if (!onScreen(bounds)) {
    bounds = { x: wa.x + wa.width - defW - Math.round(56 * scale), y: wa.y + Math.round(72 * scale), width: defW, height: defH };
  }

  win = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    minWidth: Math.round(300 * scale), minHeight: Math.round(240 * scale),
    frame: false,
    show: false,
    backgroundColor: '#ffffff',
    resizable: true,
    maximizable: false,
    fullscreenable: false,
    autoHideMenuBar: true,
    title: 'NanoNote',
    hasShadow: true,
    icon: path.join(__dirname, 'app.ico'),
    alwaysOnTop: ui.pinned !== false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // P0 修复：开启渲染沙箱。preload 只用 electron 自带的 contextBridge / ipcRenderer /
      // webUtils，沙箱下都可用；真需要 node 能力的地方本来就走 IPC。
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
      enableBlinkFeatures: '',
      // P0 修复：关掉同源策略等于让页面能读任意跨源响应。这里恢复默认的 true。
      webSecurity: true
    }
  });

  win.setMenu(null);
  readLookCfg();     // 首次启动生成外观配置模板
  watchLookFile();   // 外部改文件即时生效
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => {
    // 开机自启时带 --hidden：直接收进托盘，不弹窗打断开机
    if (process.argv.indexOf('--hidden') >= 0) {
      // 自启进来的：能收进托盘就收；托盘没能建起来时放行显示窗口，
      // 不然应用在跑却既没窗口也没图标，等于消失了。
      try { if (!tray) createTray(); } catch (e) {}
      if (tray) { try { hideToTray(); } catch (e) { win.show(); } }
      else win.show();
    } else {
      win.show();
    }
    try {
      const cur = readJson(UI_FILE, {});
      cur.startupMs = Math.round(process.uptime() * 1000);
      writeJson(UI_FILE, cur);
    } catch (e) {}
  });

  const persistBounds = () => {
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds();
    // 拖拽期间锁尺寸：即使系统回写了一个被像素对齐改过的尺寸，也不落盘
    if (dragLock) { b.width = dragLock.w; b.height = dragLock.h; }
    const cur = readJson(UI_FILE, {});
    cur.bounds = b;
    try { ensureDir(); writeJson(UI_FILE, cur); } catch (e) {}
  };
  let bt = null;
  const debouncedBounds = () => { clearTimeout(bt); bt = setTimeout(persistBounds, 400); };
  win.on('resize', debouncedBounds);
  win.on('move', debouncedBounds);
  win.on('close', (e) => {
    clearTimeout(bt);
    persistBounds();
    flush();
    // 叉号 = 收进托盘，不是退出。真退出只有托盘菜单 / app:quit 两条路。
    // 托盘没建起来时必须放行，否则窗口关不掉又找不回来。
    if (!quitting && tray) {
      e.preventDefault();
      hideToTray();
    }
  });
  win.on('closed', () => { win = null; });
}

/* ------------------------------------------------------------------ *
 *  托盘：叉号收进来，唤醒键是全局快捷键（窗口显示时按下=收起）
 * ------------------------------------------------------------------ */
function hideToTray() {
  if (!win || win.isDestroyed()) return;
  // 和最小化一致：先掐掉拖窗轮询，它每 8ms setBounds 一次会把窗口顶回来
  clearInterval(dragTimer);
  dragTimer = null;
  dragFrom = null;
  dragLock = null;
  try { win.hide(); } catch (e) {}
  hintTrayOnce();
}

/* 第一次收进托盘提示一次，否则用户会以为软件被关掉了 */
function hintTrayOnce() {
  if (trayHinted || !tray) return;
  trayHinted = true;
  try {
    tray.displayBalloon({
      title: 'NanoNote 还在运行',
      content: trayHotkey ? ('按 ' + trayHotkey + ' 或双击托盘图标恢复') : '双击托盘图标恢复'
    });
  } catch (e) {}
  const ui = readJson(UI_FILE, {});
  ui.trayHinted = true;
  try { ensureDir(); writeJson(UI_FILE, ui); } catch (e) {}
}

function showFromTray() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

/* 呼出到最顶：后台、被别的窗口盖住、或收进托盘时，快捷键把它拎到最前面并抢焦点。
 * Windows 会限制后台程序抢前台，全局快捷键属于用户输入，show+focus 正常能生效；
 * 再短暂置顶 120ms 兜底（有些窗口管理器不认 focus），然后恢复用户自己的「固定窗口」设置。 */
let frontTimer = null;
function bringToFront() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  clearTimeout(frontTimer);
  try { win.setAlwaysOnTop(true); } catch (e) {}
  try { win.show(); } catch (e) {}
  try { win.moveTop(); } catch (e) {}
  try { win.focus(); } catch (e) {}
  frontTimer = setTimeout(() => {
    frontTimer = null;
    if (!win || win.isDestroyed()) return;
    let pinned = true;
    try { pinned = readJson(UI_FILE, {}).pinned !== false; } catch (e) {}
    try { win.setAlwaysOnTop(pinned); } catch (e) {}
    try { win.focus(); } catch (e) {}
  }, 120);
}

/* 全局唤醒键：不在最顶 → 呼出到最顶；已经在最顶（前台且有焦点）→ 收进托盘 */
function onHotkey() {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isVisible() && !win.isMinimized() && win.isFocused()) hideToTray();
  else bringToFront();
}

function toggleTray() {
  if (!win || win.isDestroyed()) return;
  // 最小化状态下 isVisible() 仍为 true，要一起判断，否则按一下只会 restore 不会收起
  if (win.isVisible() && !win.isMinimized()) hideToTray();
  else showFromTray();
}

function createTray() {
  if (tray) return;
  let img = nativeImage.createFromPath(path.join(__dirname, 'app.ico'));
  if (img.isEmpty()) return;   // 读不到图标就别建，留个空白托盘反而碍事
  try { img = img.resize({ width: 16, height: 16, quality: 'best' }); } catch (e) {}
  try { tray = new Tray(img); } catch (e) { tray = null; return; }
  tray.setToolTip('NanoNote');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示 / 隐藏', click: toggleTray },
    { type: 'separator' },
    { label: '退出 NanoNote', click: () => { quitting = true; flush(); app.quit(); } }
  ]));
  tray.on('click', toggleTray);
}

/* 注册 / 更换唤醒键。返回 { ok, accel?, error? }。
 * 传空字符串 = 取消注册。 */
function applyTrayHotkey(accel) {
  const want = String(accel == null ? '' : accel).trim();
  try { globalShortcut.unregisterAll(); } catch (e) {}
  trayHotkey = '';
  if (!want) return { ok: true, accel: '' };
  let ok = false;
  try { ok = globalShortcut.register(want, onHotkey); } catch (e) { ok = false; }
  if (!ok) return { ok: false, error: '这个组合被系统或别的程序占用了' };
  trayHotkey = want;
  return { ok: true, accel: want };
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
  });

  app.whenReady().then(() => {
    app.setAppUserModelId('local.nanonote');
    ensureDir();
    backupNotes(true);
    // 图标缓存（E:\...\data\icons）由 tools/icon-prep/prep.py 生成。
    // 启动时把 path→key 索引读进内存（一次 statSync + 一次读 JSON，1ms 内），
    // 之后每次取图标都不用再碰磁盘索引。
    try { icons.loadIconIndex(); } catch (e) {}
    try { icons.pruneIconCache(30); } catch (e) {}
    // 色晕条（data/wash）跟着图标走，图标没了就一起清
    try { icons.pruneWashCache(); } catch (e) {}
    // 自动补算：每分钟查一次有没有新便签缺图标，缺了就跑 prep.py。
    // 新拖入的快捷方式靠它才能有 ico（App 自己不再抽取）。
    try { icons.startIconWatcher(); } catch (e) {}
    createWindow();
    createTray();
    healAutostart();
    // 唤醒键存在 ui.json 里；注册失败就当没设，别让界面显示一个按了没反应的键
    try {
      const ui = readJson(UI_FILE, {});
      trayHinted = !!ui.trayHinted;
      if (ui.trayHotkey) applyTrayHotkey(ui.trayHotkey);
    } catch (e) {}
    startApi();
    // 渲染层改了自动热载（主进程文件除外，那类改动仍需重启）
    watchAppFiles();

    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });

  app.on('window-all-closed', () => { flush(); app.quit(); });
  app.on('before-quit', () => {
    quitting = true;
    flush();
    serial.serialStop();
    toolIo.execKillAll();
    try { globalShortcut.unregisterAll(); } catch (e) {}
    if (tray) { try { tray.destroy(); } catch (e) {} tray = null; }
    if (apiServer) { try { apiServer.close(); } catch (e) {} }
  });
}

/* ------------------------------------------------------------------ *
 *  IPC
 * ------------------------------------------------------------------ */
ipcMain.handle('data:load', () => {
  const d = readJson(NOTES_FILE, null);
  if (!d || typeof d !== 'object') return { boards: [], archive: [], trash: [] };
  return d;   // 原样返回，版本兼容交给渲染层
});

ipcMain.on('data:save', (_e, data) => {
  pending = (data && typeof data === 'object') ? data : { boards: [], archive: [], trash: [] };
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 120);
});

ipcMain.handle('clip:write', (_e, text) => { clipboard.writeText(String(text == null ? '' : text)); return true; });
ipcMain.handle('clip:read', () => clipboard.readText());

ipcMain.handle('win:pin', (_e, v) => {
  if (!win) return false;
  win.setAlwaysOnTop(!!v);
  const cur = readJson(UI_FILE, {});
  cur.pinned = !!v;
  try { ensureDir(); writeJson(UI_FILE, cur); } catch (e) {}
  return !!v;
});

ipcMain.on('win:close', () => { flush(); if (win) win.close(); });

/* 托盘 / 唤醒键 */
ipcMain.on('tray:hide', () => hideToTray());
ipcMain.on('tray:show', () => showFromTray());
ipcMain.handle('tray:hotkey', () => trayHotkey);
ipcMain.handle('tray:setHotkey', (_e, accel) => {
  const r = applyTrayHotkey(accel);
  if (r.ok) {
    const ui = readJson(UI_FILE, {});
    ui.trayHotkey = r.accel;
    try { ensureDir(); writeJson(UI_FILE, ui); } catch (e) {}
  }
  return r;
});
ipcMain.on('app:quit', () => { quitting = true; flush(); app.quit(); });

ipcMain.on('win:minimize', () => {
  if (!win) return;
  // 先掐掉拖窗轮询：它每 8ms setBounds 一次，会把刚最小化的窗口立刻顶回来
  clearInterval(dragTimer);
  dragTimer = null;
  dragFrom = null;
  dragLock = null;
  if (!win.isMinimized()) win.minimize();
});

/* 手动拖拽窗口：不用 -webkit-app-region: drag。
 * 那个方案在 175% 缩放下会把拖拽命中区算错，导致顶栏下方的按钮
 * 中间/上半部分点不动（只有露在命中区外面的底部能点）。 */
let dragTimer = null, dragFrom = null, dragLock = null;

/* 非整数 DPI 下 setBounds 的尺寸会有 1~2px 的固定偏差（不累积，但每次都差）。
 * 按偏差反向补偿，两三轮内收敛到目标尺寸。 */
function forceSize(w, h) {
  if (!win) return;
  for (let i = 0; i < 3; i++) {
    const b = win.getBounds();
    if (b.width === w && b.height === h) return;
    try {
      win.setBounds({ x: b.x, y: b.y, width: w - (b.width - w), height: h - (b.height - h) });
    } catch (e) { return; }
  }
}

ipcMain.on('win:dragStart', () => {
  // 最小化状态下别再拖：setBounds 会把窗口从任务栏里拽回来
  if (!win || win.isMinimized()) return;
  const b = win.getBounds();
  const p = screen.getCursorScreenPoint();
  dragFrom = { x: b.x, y: b.y, px: p.x, py: p.y };
  dragLock = { w: b.width, h: b.height };
  clearInterval(dragTimer);
  dragTimer = setInterval(() => {
    if (!win || !dragFrom) return;
    const q = screen.getCursorScreenPoint();
    const dx = q.x - dragFrom.px, dy = q.y - dragFrom.py;
    if (!dx && !dy) return;
    /* 必须用 setBounds 显式带上原始宽高：只用 setPosition 的话，
     * 非整数 DPI 下每次调用都会把尺寸撑大一点点（实测每秒近百像素）。 */
    try {
      win.setBounds({
        x: dragFrom.x + dx,
        y: dragFrom.y + dy,
        width: dragLock.w,
        height: dragLock.h
      });
    } catch (e) {}
  }, 8);
});

ipcMain.on('win:dragEnd', () => {
  clearInterval(dragTimer);
  dragTimer = null;
  if (win && !win.isMinimized() && dragLock) forceSize(dragLock.w, dragLock.h);
  dragLock = null;
  dragFrom = null;
});

ipcMain.handle('app:meta', () => {
  const disp = screen.getPrimaryDisplay();
  const ui = readJson(UI_FILE, {});
  return { scale: computeScale(disp), dataDir: DATA_DIR, dpr: disp.scaleFactor, pinned: ui.pinned !== false };
});

/* 开机自启：自己读写 HKCU 的 Run 项，不用 app.setLoginItemSettings。
 * 那个接口两个坑：①写进去的值不带引号，exe 在带空格的目录里就起不来；
 * ②get 必须带上和 set 完全一样的 path/args 才准，否则「注册表里有、
 * 设置面板显示没勾」，用户勾了也看不出生效。直接读写注册表所见即所得。 */
const RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const RUN_NAME = 'local.nanonote';
const RUN_ARGS = '--hidden';

function runReg(args) {
  const cp = require('child_process');
  return cp.execFileSync('reg', args, { encoding: 'utf8', windowsHide: true });
}

/* 注册表里现在的自启命令；没有就返回空串 */
function autostartValue() {
  try {
    const out = runReg(['query', RUN_KEY, '/v', RUN_NAME]);
    const m = out.match(/REG_SZ\s+([^\r\n]+)/i);
    return m ? m[1].trim() : '';
  } catch (e) {
    return '';   // reg query 找不到值会返回 1，正常情况
  }
}

/* 真开着 = 值存在，且指向当前这个 exe（搬过目录就当作没开，启动时会重写） */
function autostartOn() {
  const v = autostartValue();
  if (!v) return false;
  const exe = process.execPath.toLowerCase();
  return v.toLowerCase().indexOf(exe) >= 0;
}

function setAutostart(on) {
  if (!on) {
    try { runReg(['delete', RUN_KEY, '/v', RUN_NAME, '/f']); } catch (e) {}
    return;
  }
  const cmd = '"' + process.execPath + '" ' + RUN_ARGS;
  runReg(['add', RUN_KEY, '/v', RUN_NAME, '/t', 'REG_SZ', '/d', cmd, '/f']);
}

/* 设过自启就自检一次：目录搬了、被清理软件删了，开机时补回来 */
function healAutostart() {
  try {
    const ui = readJson(UI_FILE, {});
    if (ui.autostart && !autostartOn()) setAutostart(true);
  } catch (e) {}
}

ipcMain.handle('app:autostart', (_e, on) => {
  try {
    if (on === undefined || on === null) {
      return { ok: true, on: autostartOn(), value: autostartValue(), exe: process.execPath };
    }
    setAutostart(!!on);
    const ui = readJson(UI_FILE, {});
    ui.autostart = !!on;
    try { writeJson(UI_FILE, ui); } catch (e) {}
    return { ok: true, on: autostartOn(), value: autostartValue() };
  } catch (e) {
    return { ok: false, on: autostartOn(), error: String((e && e.message) || e) };
  }
});


/* ------------------------------------------------------------------ *
 *  通知：外部推送 → 本机列表（data\notify.json）
 *  接口只认三个字段：ico（某个 -ico.png 的路径）、tag、message。
 *  tag 里带 important（不分大小写）时，额外转发成一条系统通知。
 * ------------------------------------------------------------------ */
const NOTIFY_FILE = path.join(DATA_DIR, 'notify.json');
const NOTIFY_MAX = 300;

/* 内存缓存：通知页每次 notify:list 都要读一遍，4 秒轮询时代等于每秒同步读盘 + JSON.parse。
 * 用文件 mtime 校验，外部直接改 notify.json 也不会读到旧内容。 */
let notifyCache = null;
let notifyCacheMtime = -1;

function notifyLoad() {
  try {
    if (notifyCache && fs.statSync(NOTIFY_FILE).mtimeMs === notifyCacheMtime) return notifyCache;
  } catch (e) {}
  const d = readJson(NOTIFY_FILE, null);
  const items = d && Array.isArray(d.items) ? d.items : [];
  notifyCache = { v: 1, items: items.filter((x) => x && typeof x.message === 'string' && x.message) };
  try { notifyCacheMtime = fs.statSync(NOTIFY_FILE).mtimeMs; } catch (e) { notifyCacheMtime = -1; }
  return notifyCache;
}

function notifySave(d) {
  try {
    ensureDir();
    writeJson(NOTIFY_FILE, d);
    notifyCache = d;
    try { notifyCacheMtime = fs.statSync(NOTIFY_FILE).mtimeMs; } catch (e) { notifyCacheMtime = -1; }
  } catch (e) {}
}

function notifyUnread(d) {
  const list = (d ? d.items : notifyLoad().items);
  return list.filter((x) => !x.read).length;
}

/* 图标只收 png；相对路径按 data\ 目录解析（图标默认都落在 data\icons） */
function notifyIco(p) {
  const s = String(p == null ? '' : p).trim();
  if (!s || !/\.png$/i.test(s)) return '';
  const abs = path.isAbsolute(s) ? s : path.join(DATA_DIR, s);
  try { if (!fs.statSync(abs).isFile()) return ''; } catch (e) { return ''; }
  return abs;
}

function notifySystem(it) {
  // 只认独立的 important 词（notimportant / un-important 之类不算）
  if (!/(^|[^a-z])important([^a-z]|$)/i.test(it.tag)) return;
  try {
    if (!Notification.isSupported()) return;
    const n = new Notification({
      title: it.tag === 'important' ? 'NanoNote 重要通知' : ('NanoNote · ' + it.tag),
      body: it.message.slice(0, 300),
      icon: it.ico ? nativeImage.createFromPath(it.ico) : undefined,
      silent: false
    });
    n.on('click', () => {
      if (!win || win.isDestroyed()) return;
      try { win.show(); win.focus(); } catch (e) {}
    });
    n.show();
  } catch (e) {}
}

function notifyPush(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const message = String(o.message == null ? '' : o.message).trim();
  if (!message) {
    return { ok: false, error: 'need-message', hint: 'POST /api/notify {ico, tag, message}' };
  }
  const tag = (String(o.tag == null ? '' : o.tag).trim() || 'note').slice(0, 24);
  const it = {
    id: 'n' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
    ico: notifyIco(o.ico),
    tag,
    message: message.slice(0, 2000),
    at: Date.now(),
    read: false
  };
  const d = notifyLoad();
  d.items.unshift(it);
  if (d.items.length > NOTIFY_MAX) d.items.length = NOTIFY_MAX;
  notifySave(d);
  notifySystem(it);
  // 通知页开着就立刻刷新，没开也不影响（落盘为准）
  if (win && !win.isDestroyed()) {
    try { win.webContents.send('notify:push', it); } catch (e) {}
  }
  return { ok: true, item: it, unread: notifyUnread(d) };
}

ipcMain.handle('notify:list', (_e, q) => {
  const d = notifyLoad();
  const since = Number(q && q.since) || 0;
  const limit = Math.max(1, Math.min(NOTIFY_MAX, Number(q && q.limit) || 100));
  const items = (since ? d.items.filter((x) => x.at > since) : d.items).slice(0, limit);
  return { ok: true, unread: notifyUnread(d), total: d.items.length, items };
});

ipcMain.handle('notify:read', (_e, q) => {
  const d = notifyLoad();
  const ids = new Set((q && Array.isArray(q.ids) ? q.ids : []).map(String));
  const all = !!(q && q.all);
  let n = 0;
  d.items.forEach((x) => { if (!x.read && (all || ids.has(x.id))) { x.read = true; n++; } });
  if (n) notifySave(d);
  return { ok: true, changed: n, unread: notifyUnread(d) };
});

ipcMain.handle('notify:clear', () => {
  notifySave({ v: 1, items: [] });
  return { ok: true, unread: 0, total: 0 };
});

/* ------------------------------------------------------------------ *
 *  本地 HTTP 接口
 *  绑 127.0.0.1，无鉴权、无锁；请求转交渲染层处理（数据唯一来源在渲染层）
 * ------------------------------------------------------------------ */
const API_DEFAULT_PORT = 7719;
/* P0 修复：不再回通配 CORS 头。本机端口只服务本机进程，浏览器发起的跨站请求一律
 * 被 apiGuard 挡掉，所以也不需要 Access-Control-Allow-* 了。 */
const API_CORS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store'
};

/* 本机接口鉴权（P0）：绑 127.0.0.1 挡不住网页——任何站点都能朝这个端口发请求。
 * 规则：
 *   1) 带 Origin 的请求（浏览器 fetch / 表单一定有）一律 403；CLI（el.py、curl、python
 *      requests）不带 Origin，照旧可用。
 *   2) Referer 是 http(s) 的也拒绝，堵 <form> 这类老式提交。
 *   3) data\api_token.txt 存在时，所有请求还必须带 X-NN-Token 头或 ?token= 参数
 *      （给浏览器里调试用；删掉该文件即恢复“只看 Origin”）。
 */
const API_TOKEN_FILE = path.join(DATA_DIR, 'api_token.txt');

function apiToken() {
  try {
    if (!fs.existsSync(API_TOKEN_FILE)) return '';
    return String(fs.readFileSync(API_TOKEN_FILE, 'utf8') || '').trim();
  } catch (e) { return ''; }
}

function apiGuard(req, reqUrl) {
  const origin = String(req.headers.origin || '').trim();
  if (origin) return { ok: false, error: 'origin-forbidden', detail: origin };
  const ref = String(req.headers.referer || '').trim();
  if (ref && /^https?:\/\//i.test(ref)) return { ok: false, error: 'origin-forbidden', detail: ref };
  const need = apiToken();
  if (need) {
    const hdr = String(req.headers['x-nn-token'] || '');
    let qs = '';
    try { qs = new URL(reqUrl || '/', 'http://127.0.0.1').searchParams.get('token') || ''; } catch (e) {}
    if (hdr !== need && qs !== need) return { ok: false, error: 'token-required' };
  }
  return { ok: true };
}

let apiServer = null;
let apiPort = 0;
let apiSeq = 0;
const apiPending = new Map();
const sseClients = new Set();

// 渲染层每次变更都会广播到这里，再推给所有 SSE 订阅者
ipcMain.on('api:event', (_e, payload) => {
  if (!sseClients.size) return;
  const line = 'data: ' + JSON.stringify(payload == null ? null : payload) + '\n\n';
  for (const c of Array.from(sseClients)) {
    try { c.write(line); } catch (e) { sseClients.delete(c); }
  }
});

/* 插件入口：外部程序注册一个 { name, url }，界面上就会出现一个按钮 */
function readPlugins() {
  const ui = readJson(UI_FILE, {});
  return Array.isArray(ui.plugins) ? ui.plugins : [];
}

function writePlugins(list) {
  const ui = readJson(UI_FILE, {});
  ui.plugins = list;
  try { ensureDir(); writeJson(UI_FILE, ui); } catch (e) {}
}

ipcMain.handle('plugins:get', () => readPlugins());

ipcMain.handle('plugins:set', (_e, list) => {
  const clean = (Array.isArray(list) ? list : [])
    .filter((x) => x && /^https?:\/\//i.test(String(x.url || '')))
    .slice(0, 12)
    .map((x) => ({
      // P1：同一毫秒注册两个插件会撞 id（Date.now 精度不够），加随机后缀
      id: String(x.id || ('p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7))),
      name: String(x.name || '插件').slice(0, 20),
      url: String(x.url)
    }));
  writePlugins(clean);
  return clean;
});

function apiJson(res, code, obj) {
  try {
    res.writeHead(code, API_CORS);
    res.end(Buffer.from(JSON.stringify(obj == null ? null : obj), 'utf8'));
  } catch (e) {}
}

/* 统一错误码 → HTTP 状态码。渲染层只管返回 {ok:false,error}，状态码在这里落。 */
function apiErrorStatus(code) {
  switch (String(code || '')) {
    case 'not-found':
    case 'note-not-found':
    case 'board-not-found':
    case 'fn-missing':
      return 404;
    case 'origin-forbidden':
    case 'token-required':
    case 'path-forbidden':
    case 'fn-not-allowed':
    case 'not-visible':
      return 403;
    case 'last-board':
    case 'not-in-bucket':
    case 'needs-force':
      return 409;
    case 'body-too-large':
      return 413;
    case 'timeout':
      return 504;
    case 'window-not-ready':
    case 'send-failed':
    case 'el-failed':
    case 'api-error':
      return 500;
    default:
      return 400;
  }
}

function callRenderer(method, url, body, timeoutMs) {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) { resolve({ ok: false, error: 'window-not-ready' }); return; }
    const id = ++apiSeq;
    // P2 修复：代理超时必须是可调的，否则 wait?timeout=30000 永远先被这里 6 秒掐断，
    // 渲染层还在等、调用方已经拿到 timeout，动作结果就丢在半路。
    const budget = Math.max(3000, Math.min(45000, Number(timeoutMs) || 6000));
    const timer = setTimeout(() => {
      if (apiPending.has(id)) { apiPending.delete(id); resolve({ ok: false, error: 'timeout' }); }
    }, budget);
    apiPending.set(id, { resolve, timer });
    try {
      win.webContents.send('api:req', { id, method, path: url, body });
    } catch (e) {
      clearTimeout(timer);
      apiPending.delete(id);
      resolve({ ok: false, error: 'send-failed' });
    }
  });
}

ipcMain.on('api:res', (_e, msg) => {
  const p = msg && apiPending.get(msg.id);
  if (!p) return;
  apiPending.delete(msg.id);
  clearTimeout(p.timer);
  p.resolve(msg.payload);
});

function apiHandler(req, res) {
  let gateUrl = req.url || '/';
  try { gateUrl = Buffer.from(gateUrl, 'latin1').toString('utf8'); } catch (e) {}
  const gate = apiGuard(req, gateUrl);
  if (!gate.ok) {
    try {
      res.writeHead(403, Object.assign({}, API_CORS, { Connection: 'close' }));
      const eo = { ok: false, error: gate.error || 'origin-forbidden' };
      if (gate.detail) eo.detail = gate.detail;
      res.end(Buffer.from(JSON.stringify(eo), 'utf8'));
    } catch (e) {}
    return;
  }
  if (req.method === 'OPTIONS') {
    try { res.writeHead(204, API_CORS); res.end(); } catch (e) {}
    return;
  }

  // 实时推送：SSE 长连接
  if (req.method === 'GET' && /^\/api\/watch(\?|$)/.test(req.url || '')) {
    try {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive'
      });
      res.write('retry: 3000\n\n');
      res.write('data: ' + JSON.stringify({ type: 'hello', at: Date.now() }) + '\n\n');
      sseClients.add(res);
      const hb = setInterval(() => { try { res.write(': ping\n\n'); } catch (e) {} }, 20000);
      req.on('close', () => { clearInterval(hb); sseClients.delete(res); });
    } catch (e) {}
    return;
  }

  let body = '';
  let tooBig = false;
  req.on('data', (c) => {
    body += c;
    if (body.length > 8e6) { tooBig = true; req.destroy(); }
  });
  req.on('end', async () => {
    if (tooBig) { apiJson(res, 413, { ok: false, error: 'body-too-large' }); return; }
    let parsed = null;
    if (body.trim()) {
      try { parsed = JSON.parse(body); } catch (e) { apiJson(res, 400, { ok: false, error: 'bad-json' }); return; }
    }
    // Node 按 latin1 解析请求行，中文 query 会变乱码，这里还原成 UTF-8
    let rawUrl = req.url || '/';
    try { rawUrl = Buffer.from(rawUrl, 'latin1').toString('utf8'); } catch (e) {}
    // 优雅退出：走 before-quit，托盘图标会被 Tray.destroy() 摘掉。
    // 强杀进程（Stop-Process / 任务管理器）时没人拆图标，Windows 会把那个
    // 图标当成「还挂着」的僵尸留在右下角，直到鼠标悬停过去才回收 —— 一顿重启
    // 下来就是「好几个 NanoNote 托盘图标」。所以外部要重启它时请走这个接口。
    if (/^\/api\/quit(\?|$)/.test(rawUrl) && (req.method === 'POST' || req.method === 'GET')) {
      apiJson(res, 200, { ok: true, data: { bye: true } });
      setTimeout(() => {
        quitting = true;
        try { flush(); } catch (e) {}
        try { if (tray) { tray.destroy(); tray = null; } } catch (e) {}
        try { app.quit(); } catch (e) {}
      }, 150);
      return;
    }
    // 通知：外部程序直接推 / 取，不经过渲染层（窗口没开也能收）
    if (/^\/api\/notify(\?|$)/.test(rawUrl)) {
      const nu = new URL(rawUrl, 'http://127.0.0.1');
      if (req.method === 'POST') {
        const nr = notifyPush(parsed);
        if (!nr.ok) {
          const eo = { ok: false, error: nr.error || 'notify-failed' };
          if (nr.hint) eo.hint = nr.hint;
          apiJson(res, apiErrorStatus(eo.error), eo);
        } else {
          apiJson(res, 200, { ok: true, data: { item: nr.item, unread: nr.unread } });
        }
        return;
      }
      if (req.method === 'GET') {
        const d = notifyLoad();
        const since = Number(nu.searchParams.get('since')) || 0;
        const limit = Math.max(1, Math.min(NOTIFY_MAX, Number(nu.searchParams.get('limit')) || 50));
        const base = since ? d.items.filter((x) => x.at > since) : d.items;
        const items = base.slice(0, limit);
        apiJson(res, 200, {
          ok: true,
          data: {
            unread: notifyUnread(d),
            total: d.items.length,
            items,
            limit,
            truncated: base.length > items.length
          }
        });
        return;
      }
    }
    if (req.method === 'POST' && /^\/api\/notify\/(read|clear)(\?|$)/.test(rawUrl)) {
      if (/\/read/.test(rawUrl)) {
        const d = notifyLoad();
        const ids = new Set((parsed && Array.isArray(parsed.ids) ? parsed.ids : []).map(String));
        const all = !!(parsed && parsed.all);
        let n = 0;
        d.items.forEach((x) => { if (!x.read && (all || ids.has(x.id))) { x.read = true; n++; } });
        if (n) notifySave(d);
        apiJson(res, 200, { ok: true, data: { changed: n, unread: notifyUnread(d) } });
      } else {
        notifySave({ v: 1, items: [] });
        apiJson(res, 200, { ok: true, data: { unread: 0, total: 0 } });
      }
      return;
    }
    let needMs = 6000;
    if (/^\/api\/el\/wait(\?|$)/.test(rawUrl)) {
      let t = 0;
      try { t = Number(new URL(rawUrl, 'http://127.0.0.1').searchParams.get('timeout')) || 0; } catch (e) {}
      // 渲染层 wait 上限 30000：代理多给 2.5 秒余量，让渲染层先把真实结论返回
      needMs = Math.max(6000, Math.min(30000, t || 5000) + 2500);
    }
    const out = await callRenderer(req.method, rawUrl, parsed, needMs);
    if (out && typeof out === 'object' && out.ok === false) {
      apiJson(res, apiErrorStatus(out.error), out);
    } else if (out && typeof out === 'object' && out.ok === true) {
      apiJson(res, 200, out);
    } else {
      apiJson(res, 500, { ok: false, error: 'bad-response', detail: out });
    }
  });
}

function startApi() {
  if (apiServer) return;
  let attempt = 0;
  const tryListen = (port) => {
    const srv = http.createServer(apiHandler);
    srv.once('error', (e) => {
      try { srv.close(); } catch (err) {}
      if (e && e.code === 'EADDRINUSE' && attempt < 12) { attempt++; tryListen(API_DEFAULT_PORT + attempt); }
    });
    srv.listen(port, '127.0.0.1', () => {
      apiServer = srv;
      apiPort = srv.address().port;
    });
  };
  tryListen(API_DEFAULT_PORT);
}

function apiBase() {
  return 'http://127.0.0.1:' + (apiPort || API_DEFAULT_PORT);
}

ipcMain.handle('api:info', () => ({
  port: apiPort,
  url: apiBase(),
  running: !!apiServer
}));

/* ------------------------------------------------------------------ *
 *  设置（存 ui.json，和窗口状态放一起）
 * ------------------------------------------------------------------ */
const DEFAULT_SAVE_EXTS = ['.txt', '.md', '.py', '.js', '.json', '.html', '.css', '.sh', '.bat', '.log'];

/* AI：给便签栏自动取名的接口配置（OpenAI 兼容）。
 * 只存地址 / 密钥 / 模型三项，请求由渲染层发起，主进程不碰密钥内容。 */
function normAi(v) {
  const o = (v && typeof v === 'object') ? v : {};
  const str = (x, n) => String(x == null ? '' : x).trim().slice(0, n);
  return {
    base: str(o.base, 300).replace(/\/+$/, ''),
    key: str(o.key, 400),
    model: str(o.model, 80)
  };
}

function normExtList(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const raw of v) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) continue;
    if (s[0] !== '.') s = '.' + s;
    if (!/^\.[A-Za-z0-9_+-]{1,12}$/.test(s)) continue;
    const low = s.toLowerCase();
    if (out.indexOf(low) < 0) out.push(low);
  }
  return out.length ? out : null;
}

const DEFAULT_LOOK = { thumbFit: 'cover', thumbMask: 70, bgMask: 85, bgBlur: 0, tailBdg: 52, tailText: 52, icoStyle: 'badge', icoMask: 55 };

/* 外观配置文件：外部直接编辑，保存后主进程推送给渲染层 */
const LOOK_FILE = path.join(DATA_DIR, 'look.txt');
const LOOK_TPL = [
  '# NanoNote 外观配置',
  '# 颜色格式 #RRGGBB；改完保存即刻生效',
  '',
  '# 选框颜色与粗细（px，0.5 - 6）',
  'selColor = #2BDE72',
  'selWidth = 1.5',
  '',
  '# 后缀名颜色：.后缀 = #RRGGBB',
  '# 没有列出的后缀沿用默认分类色',
  '.txt = #495057',
  '.md  = #12579C',
  '.py  = #A35200',
  '.js  = #A35200',
  '.json = #A35200',
  '.html = #12579C',
  '.css = #12579C',
  '.sh = #076B4A',
  '.bat = #076B4A',
  '.log = #495057',
  '.png = #B81E52',
  '.jpg = #B81E52',
  '.jpeg = #B81E52',
  '.gif = #B81E52',
  '.webp = #B81E52',
  '.mp3 = #5B34C9',
  '.mp4 = #5B34C9',
  '.zip = #8A5D00',
  '.pdf = #BE1F1F',
  '.exe = #BE1F1F',
  '.ttf = #0A6B7D'
].join('\r\n') + '\r\n';

function parseLookCfg(text) {
  const out = { selColor: '#2BDE72', selWidth: 1.5, extColors: {} };
  String(text || '').split(/\r?\n/).forEach((raw) => {
    const line = raw.trim();
    if (!line || line[0] === '#' || line[0] === ';') return;
    const i = line.indexOf('=');
    if (i < 0) return;
    const k = line.slice(0, i).trim().toLowerCase();
    const v = line.slice(i + 1).trim();
    if (k === 'selcolor' && /^#[0-9a-f]{6}$/i.test(v)) out.selColor = v.toUpperCase();
    else if (k === 'selwidth') {
      const n = Number(v);
      if (Number.isFinite(n)) out.selWidth = Math.max(0.5, Math.min(6, n));
    } else if (/^\.[a-z0-9_+-]{1,12}$/.test(k) && /^#[0-9a-f]{6}$/i.test(v)) {
      out.extColors[k] = v.toUpperCase();
    }
  });
  return out;
}

function readLookCfg() {
  try {
    if (!fs.existsSync(LOOK_FILE)) {
      ensureDir();
      fs.writeFileSync(LOOK_FILE, LOOK_TPL, 'utf8');
    }
    return parseLookCfg(fs.readFileSync(LOOK_FILE, 'utf8'));
  } catch (e) {
    return parseLookCfg('');
  }
}

function watchLookFile() {
  let t = null;
  try {
    fs.watch(LOOK_FILE, () => {
      clearTimeout(t);
      t = setTimeout(() => {
        try {
          if (win && !win.isDestroyed()) win.webContents.send('look:changed', readLookCfg());
        } catch (e) {}
      }, 180);
    });
  } catch (e) {}
}

/* ------------------------------------------------------------------ *
 *  热载：渲染层文件改了自动重载页面，不用退出再开
 *  只认 .js/.css/.html；跳过依赖、数据目录与临时/备份文件；
 *  主进程文件（main.js / preload.js）改的是自己的进程，重载页面带不上，
 *  遇到就只发提示让用户重启，别做无用的误刷。
 * ------------------------------------------------------------------ */
const HOT_MAIN = new Set(['main.js', 'preload.js']);
/* main/ 下的主进程子模块同理：改了要重启，不能只刷页面 */
function isMainFile(rel) {
  const s = String(rel).replace(/\\/g, '/');
  if (HOT_MAIN.has(s.split('/').pop())) return true;
  return /^main\//.test(s) && /\.js$/i.test(s);
}

/* 重载前先跟渲染层要一次状态：活动栏、未落盘的便签都在渲染层内存里，
 * 不先交上来，热载一次就会跳回第一栏（run 完再落盘也来不及，页面已经没了）。 */
function scheduleReload() {
  if (!win || win.isDestroyed()) return false;
  try { win.webContents.send('hot:flush-state'); } catch (e) {}
  setTimeout(() => {
    try {
      if (!win || win.isDestroyed()) return;
      flush();                                  // 渲染层刚交上来的 data 已到，写完再刷
      win.webContents.reloadIgnoringCache();
    } catch (e) {}
  }, 200);
  return true;
}
function watchAppFiles() {
  const IGNORE = /(^|[\\/])(node_modules|data|\.git|vendor)([\\/]|$)/i;
  const KEEP = /\.(js|css|html)$/i;
  let t = null;
  let pending = new Set();
  try {
    fs.watch(__dirname, { recursive: true }, (ev, name) => {
      if (!name) return;
      const rel = String(name);
      if (IGNORE.test(rel) || !KEEP.test(rel)) return;
      if (/(~|\.tmp|\.bak|\.swp)$/i.test(rel)) return;
      pending.add(rel);
      clearTimeout(t);
      t = setTimeout(() => {
        const hits = Array.from(pending);
        pending = new Set();
        if (!hits.length) return;
        const mainHit = hits.some((n) => isMainFile(n));
        try {
          if (win && !win.isDestroyed()) {
            if (mainHit) win.webContents.send('hot:main-changed', hits);
            else scheduleReload();           // 先让渲染层交状态，再重载
          }
        } catch (e) {}
      }, 400);
    });
  } catch (e) {}
}

/* 全局刷新：手动兜底。热载失灵或一次改了很多文件时点它 */
ipcMain.handle('app:reload', () => {
  try { return scheduleReload(); } catch (e) { return false; }
});

ipcMain.handle('look:get', () => readLookCfg());
ipcMain.handle('look:open', () => {
  try { shell.showItemInFolder(LOOK_FILE); return true; } catch (e) { return false; }
});

function normLook(v) {
  const x = (v && typeof v === 'object') ? v : {};
  const clamp = (n, lo, hi, fb) => {
    const k = Number(n);
    return Number.isFinite(k) ? Math.max(lo, Math.min(hi, Math.round(k))) : fb;
  };
  return {
    thumbFit: x.thumbFit === 'contain' ? 'contain' : 'cover',
    thumbMask: clamp(x.thumbMask, 0, 100, DEFAULT_LOOK.thumbMask),
    bgMask: clamp(x.bgMask, 0, 100, DEFAULT_LOOK.bgMask),
    bgBlur: clamp(x.bgBlur, 0, 24, DEFAULT_LOOK.bgBlur),
    // 行尾框选热区：带后缀 / 纯文本 两种便签各自独立
    tailBdg: clamp(x.tailBdg, 16, 160, DEFAULT_LOOK.tailBdg),
    tailText: clamp(x.tailText, 16, 160, DEFAULT_LOOK.tailText),
    // 文件图标样式：'badge' = 图标贴左、右侧渐隐（默认）；'glow' = 整块柔光铺底
    icoStyle: (x.icoStyle === 'glow') ? 'glow' : 'badge',
    // 图标/色晕的遮罩强度：0 全通透，100 几乎白底
    icoMask: clamp(x.icoMask, 0, 100, DEFAULT_LOOK.icoMask)
  };
}

/* 可自定义按键：只存单个按键名，空值回落默认 */
function normKeys(x) {
  const d = { prevBoard: 'a', nextBoard: 'f', gridUp: 'w', gridDown: 's' };
  const o = (x && typeof x === 'object') ? x : {};
  const ok = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 12;
  for (const k of ['prevBoard', 'nextBoard', 'gridUp', 'gridDown']) {
    if (ok(o[k])) d[k] = o[k].toLowerCase();
  }
  return d;
}

/* 顶栏标签网格最多显示几行：1~6，默认 1（单行横向滚动，保持老观感） */
function normTabRows(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 1;
  return Math.max(1, Math.min(6, n));
}

/* 滚轮切页速度：1 最慢，10 最快，默认 6 */
function normTabWheelSpeed(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return 6;
  return Math.max(1, Math.min(10, n));
}

/* 拖出纯文本的阈值（字符数）：不超过它就把文字写进剪贴板，不生成文件。
 * 0 = 全部按文件拖出，老行为。 */
function normDragTextMax(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n < 0) return 200;
  return Math.max(0, Math.min(200000, n));
}

/* 底栏全库搜索的设置项（ui.json 的 searchCfg 字段）。
 * 搜索面板和设置页共用这一份，缺字段一律回落默认值。 */
const DEFAULT_SEARCH_CFG = {
  includeArchive: true,
  includeBoardName: true,
  includeMeta: true,
  max: 200,
  debounce: 60
};

function normSearchCfg(v) {
  const o = (v && typeof v === 'object') ? v : {};
  const d = Object.assign({}, DEFAULT_SEARCH_CFG);
  const asBool = (x) => (typeof x === 'boolean' ? x
    : (x === 1 || x === '1' || x === 'true') ? true
    : (x === 0 || x === '0' || x === 'false') ? false : null);
  for (const k of ['includeArchive', 'includeBoardName', 'includeMeta']) {
    const b = asBool(o[k]);
    if (b !== null) d[k] = b;
  }
  const m = Math.round(Number(o.max));
  if (Number.isFinite(m)) d.max = Math.max(20, Math.min(1000, m));
  const db = Math.round(Number(o.debounce));
  if (Number.isFinite(db)) d.debounce = Math.max(0, Math.min(500, db));
  return d;
}

ipcMain.handle('cfg:get', () => {
  const ui = readJson(UI_FILE, {});
  const exts = normExtList(ui.saveExts);
  return {
    saveExts: exts || DEFAULT_SAVE_EXTS.slice(),
    look: normLook(ui.look),
    keys: normKeys(ui.keys),
    // 工具贡献的设置项：{ inst: { key: value } }，由宿主统一渲染、工具只读
    toolCfg: (ui.toolCfg && typeof ui.toolCfg === 'object') ? ui.toolCfg : {},
    // 底栏全库搜索的设置
    searchCfg: normSearchCfg(ui.searchCfg),
    // 顶栏标签最多显示几行
    tabRows: normTabRows(ui.tabRows),
    // 滚轮切页速度 1~10
    tabWheelSpeed: normTabWheelSpeed(ui.tabWheelSpeed),
    // 滚轮切页全局锁：true = 滚轮不再切页
    tabWheelLock: !!ui.tabWheelLock,
    // 拖出纯文本的阈值（字符）：不超过就复制文字，不生成文件
    dragTextMax: normDragTextMax(ui.dragTextMax),
    // AI 取名：{ base, key, model }
    ai: normAi(ui.ai)
  };
});

ipcMain.handle('cfg:set', (_e, patch) => {
  const ui = readJson(UI_FILE, {});
  if (patch && 'saveExts' in patch) {
    const exts = normExtList(patch.saveExts);
    if (exts) ui.saveExts = exts;
  }
  if (patch && 'look' in patch) ui.look = normLook(patch.look);
  if (patch && 'keys' in patch) ui.keys = normKeys(patch.keys);
  if (patch && 'searchCfg' in patch) ui.searchCfg = normSearchCfg(patch.searchCfg);
  if (patch && 'tabRows' in patch) ui.tabRows = normTabRows(patch.tabRows);
  if (patch && 'tabWheelLock' in patch) ui.tabWheelLock = !!patch.tabWheelLock;
  if (patch && 'dragTextMax' in patch) ui.dragTextMax = normDragTextMax(patch.dragTextMax);
  if (patch && patch.ai && typeof patch.ai === 'object') {
    ui.ai = normAi(Object.assign({}, ui.ai || {}, patch.ai));
  }
  if (patch && 'tabWheelSpeed' in patch) ui.tabWheelSpeed = normTabWheelSpeed(patch.tabWheelSpeed);
  if (patch && patch.toolCfg && typeof patch.toolCfg === 'object') {
    // 按 inst 深合并：设置页一次只改一个键，不能把同工具的其他键冲掉
    const cur = (ui.toolCfg && typeof ui.toolCfg === 'object') ? ui.toolCfg : {};
    for (const inst of Object.keys(patch.toolCfg)) {
      const v = patch.toolCfg[inst];
      if (!v || typeof v !== 'object') continue;
      cur[inst] = Object.assign({}, cur[inst] || {}, v);
    }
    ui.toolCfg = cur;
  }
  try { ensureDir(); writeJson(UI_FILE, ui); } catch (e) {}
  return true;
});

