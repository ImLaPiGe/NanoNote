'use strict';
/* 图片缩略图 + 文件图标缓存
 *
 *  - 图片便签：nativeImage 解码 → JPEG dataURL，落盘缓存 data/thumbs/<hash>.jpg。
 *  - 文件图标：只读 tools/icon-prep/prep.py 离线生成好的缓存（data/icons、data/wash），
 *    主进程只负责「查索引 → 读 PNG → 返回 dataURL」，不抽图标、不起 python。
 *  - 图标自动补算：每分钟预检一次，缺图标才跑 prep.py --missing，稳态零开销。 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nativeImage, ipcMain } = require('electron');

let dep = null;   // { DATA_DIR, NOTES_FILE, ensureDir, getWin }

let DATA_DIR = '';
let NOTES_FILE = '';

/* ------------------------------------------------------------------ *
 *  图片便签：缩略图 / 窗口背景
 * ------------------------------------------------------------------ */
const IMG_MAX_BYTES = 40 * 1024 * 1024;

const THUMB_DIR = { value: '' };
const thumbMem = new Map();

function thumbDir() {
  if (!THUMB_DIR.value) THUMB_DIR.value = path.join(dep.DATA_DIR, 'thumbs');
  return THUMB_DIR.value;
}

function thumbCachePath(p, st, max, quality, minWidth) {
  const key = crypto.createHash('sha1')
    .update([p, st.size, st.mtimeMs, 2, max, quality, minWidth || 0].join('|'))
    .digest('hex');
  return path.join(thumbDir(), key + '.jpg');
}

function imgDataUrl(p, max, quality, cache, minWidth) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > IMG_MAX_BYTES) return '';

    let cf = '';
    if (cache) {
      cf = thumbCachePath(p, st, max, quality, minWidth);
      const hit = thumbMem.get(cf);
      if (hit !== undefined) return hit;
      try {
        if (fs.existsSync(cf)) {
          const url = 'data:image/jpeg;base64,' + fs.readFileSync(cf).toString('base64');
          thumbMem.set(cf, url);
          return url;
        }
      } catch (e) {}
    }

    const img = nativeImage.createFromPath(p);
    if (img.isEmpty()) return '';
    const s = img.getSize();
    if (!s.width || !s.height) return '';
    // 常规按最长边缩；缩略图再额外保证宽度目标，竖图不会被压得太窄。
    const fit = Math.min(1, max / Math.max(s.width, s.height));
    const byW = minWidth ? Math.min(1, minWidth / s.width) : 0;
    const r = Math.max(fit, byW);
    const out = r < 1
      ? img.resize({
          width: Math.max(1, Math.round(s.width * r)),
          height: Math.max(1, Math.round(s.height * r)),
          quality: 'good'
        })
      : img;
    const buf = out.toJPEG(quality);
    if (!buf || !buf.length) return '';
    if (cf) {
      try { dep.ensureDir(); fs.mkdirSync(thumbDir(), { recursive: true }); fs.writeFileSync(cf, buf); } catch (e) {}
    }
    const url = 'data:image/jpeg;base64,' + buf.toString('base64');
    if (cf) thumbMem.set(cf, url);
    return url;
  } catch (e) {
    return '';
  }
}

/* ------------------------------------------------------------------ *
 *  文件图标：只读缓存
 * ------------------------------------------------------------------ */
const ICON_DIR = { value: '' };
const WASH_DIR = { value: '' };
const INDEX_FILE = { value: '' };

function iconDir() {
  if (!ICON_DIR.value) {
    ICON_DIR.value = path.join(dep.DATA_DIR, 'icons');
    WASH_DIR.value = path.join(dep.DATA_DIR, 'wash');
    INDEX_FILE.value = path.join(ICON_DIR.value, 'index.json');
  }
  return ICON_DIR.value;
}
function washDir() { iconDir(); return WASH_DIR.value; }
function indexFile() { iconDir(); return INDEX_FILE.value; }

/* 渲染高度上限：行高 44px，图标按 70px 画，上下各裁掉 13px 做特写。 */
const ICO_MAX_H = 70;

let iconIndex = new Map();
let indexStamp = 0;

function loadIconIndex() {
  let st = null;
  try { st = fs.statSync(indexFile()); } catch (e) { return; }
  if (st.mtimeMs === indexStamp && iconIndex.size) return;   // 没变，不重读
  try {
    const raw = JSON.parse(fs.readFileSync(indexFile(), 'utf8'));
    const items = (raw && raw.items) || [];
    const m = new Map();
    for (const it of items) {
      if (!it || !it.path || !it.key) continue;
      m.set(it.path, { key: it.key, size: it.size, mtime: it.mtime });
    }
    iconIndex = m;
    indexStamp = st.mtimeMs;
  } catch (e) {
    // 索引坏了不影响主流程：下面会退回现算
  }
}

/* 给一个路径算缓存 key。
 * mtime 必须和 prep.py 用同一套算法，否则两边算出的 key 对不上。 */
function iconKeyFor(p) {
  let st = null;
  try {
    st = fs.statSync(p);
    if (!st.isFile()) return null;
  } catch (e) {
    return null;
  }
  const hit = iconIndex.get(p);
  if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) {
    return { key: hit.key };
  }
  const key = crypto.createHash('sha1')
    .update([p, st.size, st.mtimeMs].join('|')).digest('hex');
  return { key };
}

function readPngDataUrl(dir, key) {
  if (!key) return '';
  try {
    const buf = fs.readFileSync(path.join(dir, key + '.png'));
    if (!buf || buf.length < 64) return '';
    return 'data:image/png;base64,' + buf.toString('base64');
  } catch (e) {
    return '';
  }
}

function readWashCache(key) {
  return readPngDataUrl(washDir(), key);
}

function readIconAccent(key) {
  if (!key) return '';
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(iconDir(), key + '.json'), 'utf8'));
    return (meta && meta.accent) || '';
  } catch (e) {
    return '';
  }
}

function pngSizeOf(key) {
  if (!key) return 0;
  try {
    const p = path.join(iconDir(), key + '.png');
    const fd = fs.openSync(p, 'r');
    try {
      const b = Buffer.alloc(24);
      const n = fs.readSync(fd, b, 0, 24, 0);
      if (n < 24) return 0;
      if (b.readUInt32BE(0) !== 0x89504e47) return 0;
      const w = b.readUInt32BE(16);
      const h = b.readUInt32BE(20);
      return Math.max(w, h);
    } finally {
      fs.closeSync(fd);
    }
  } catch (e) {
    return 0;
  }
}

function pruneIconCache(maxAgeDays) {
  const maxAge = (maxAgeDays || 30) * 24 * 3600 * 1000;
  const now = Date.now();
  const ICON_DIR_ = iconDir();
  try {
    if (!fs.existsSync(ICON_DIR_)) return;
    for (const f of fs.readdirSync(ICON_DIR_)) {
      if (!/\.(png|json)$/.test(f)) continue;
      if (f === 'index.json') continue;
      const full = path.join(ICON_DIR_, f);
      try {
        const st = fs.statSync(full);
        if (now - st.mtimeMs > maxAge) fs.unlinkSync(full);
      } catch (e) {}
    }
  } catch (e) {}
}

function pruneWashCache() {
  const ICON_DIR_ = iconDir();
  const WASH_DIR_ = washDir();
  try {
    if (!fs.existsSync(WASH_DIR_) || !fs.existsSync(ICON_DIR_)) return;
    for (const f of fs.readdirSync(WASH_DIR_)) {
      const key = f.replace(/\.(png|json)$/, '');
      if (!fs.existsSync(path.join(ICON_DIR_, key + '.png'))) {
        try { fs.unlinkSync(path.join(WASH_DIR_, f)); } catch (e) {}
      }
    }
  } catch (e) {}
}

const ICON_CACHE = new Map();

function iconFile(p) {
  const path0 = String(p === undefined || p === null ? '' : p).trim();
  const EMPTY = { url: '', accent: '', wash: '', h: 0, src: 0 };
  if (!path0) return EMPTY;

  const hit = ICON_CACHE.get(path0);
  if (hit !== undefined) return hit;

  let out = EMPTY;
  try {
    loadIconIndex();
    let got = null;
    const idxHit = iconIndex.get(path0);
    if (idxHit) {
      let same = false;
      try {
        const st = fs.statSync(path0);
        same = st.isFile() && st.size === idxHit.size && st.mtime === idxHit.mtimeMs;
      } catch (e) { same = false; }
      if (same) got = { key: idxHit.key };
    }
    if (!got) got = iconKeyFor(path0);
    if (got && got.key) {
      const url = readPngDataUrl(iconDir(), got.key);
      if (url) {
        const src = pngSizeOf(got.key);
        out = {
          url,
          accent: readIconAccent(got.key),
          wash: readWashCache(got.key),
          h: Math.max(1, Math.round(Math.min(ICO_MAX_H, src || ICO_MAX_H))),
          src
        };
      }
    }
  } catch (e) {
    out = EMPTY;
  }
  ICON_CACHE.set(path0, out);
  return out;
}

/* ------------------------------------------------------------------ *
 *  图标自动补算
 * ------------------------------------------------------------------ */
function prepScript() {
  return path.join(dep.APP_ROOT, 'tools', 'icon-prep', 'prep.py');
}
let prepRunning = false;
let prepPending = false;
let prepTimer = null;
let kickTimer = null;

function prepLog(msg) {
  try {
    fs.appendFileSync(path.join(dep.DATA_DIR, 'icon-prep.log'),
      '[' + new Date().toISOString() + '] ' + msg + '\n');
  } catch (e) {}
}

const ICON_SKIP_EXT = new Set(('PNG JPG JPEG JPE JFIF GIF WEBP SVG BMP ICO ICNS ' +
  'HEIC HEIF AVIF TIFF TIF PSD PSB AI EPS').split(' '));

function iconExtOf(s) {
  const m = String(s || '').match(/\.([a-zA-Z0-9][a-zA-Z0-9_+-]{0,11})(?:[?#]\S*)?$/);
  if (!m) return '';
  return /[a-zA-Z]/.test(m[1]) ? m[1].toUpperCase() : '';
}

function needIconPaths() {
  let data = null;
  try {
    data = JSON.parse(fs.readFileSync(dep.NOTES_FILE, 'utf8'));
  } catch (e) {
    return [];
  }
  const found = [];
  const walk = (o) => {
    if (o === null || typeof o !== 'object') {
      if (typeof o === 'string') found.push(o);
      return;
    }
    if (Array.isArray(o)) { for (const v of o) walk(v); return; }
    for (const k in o) {
      if (k === 'text' && typeof o[k] === 'string') found.push(o[k]);
      else walk(o[k]);
    }
  };
  if (data && Array.isArray(data.boards)) walk(data.boards);
  else walk(data);

  const out = [];
  const seen = new Set();
  for (const raw of found) {
    const t = String(raw || '').trim();
    if (!t || t.indexOf('\n') >= 0) continue;
    if (/\s/.test(t) && !/^(?:[a-zA-Z]:[\\/]|\\\\|\/|\.{1,2}[\\/])/.test(t)) continue;
    const ext = iconExtOf(t);
    if (!ext || ICON_SKIP_EXT.has(ext)) continue;
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
}

function findMissingIcons() {
  loadIconIndex();
  const missing = [];
  const ICON_DIR_ = iconDir();
  for (const p of needIconPaths()) {
    let key = '';
    const hit = iconIndex.get(p);
    let st = null;
    try { st = fs.statSync(p); } catch (e) { continue; }
    if (!st.isFile()) continue;
    if (hit && hit.size === st.size && hit.mtime === st.mtimeMs) {
      key = hit.key;
    } else {
      key = crypto.createHash('sha1')
        .update([p, st.size, st.mtimeMs].join('|')).digest('hex');
    }
    let has = false;
    try { has = fs.existsSync(path.join(ICON_DIR_, key + '.png')); } catch (e) {}
    if (!has) missing.push(p);
  }
  return missing;
}

function runPrep() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok, why) => {
      if (done) return;
      done = true;
      resolve({ ok, why });
    };
    const PREP_SCRIPT = prepScript();
    if (!fs.existsSync(PREP_SCRIPT)) return finish(false, 'prep.py 不存在');

    let child = null;
    try {
      const { execFile } = require('child_process');
      child = execFile('python', [PREP_SCRIPT, '--missing', '--quiet'], {
        windowsHide: true,
        timeout: 60000,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024
      }, (err, stdout, stderr) => {
        if (err) return finish(false, (stderr || err.message || '').slice(0, 300));
        finish(true, '');
      });
      if (child && child.stdout) child.stdout.setEncoding('utf8');
      if (child && child.stderr) child.stderr.setEncoding('utf8');
    } catch (e) {
      finish(false, String(e && e.message || e));
    }
  });
}

const ICON_MISS = new Map();

function refreshIconsAfterPrep() {
  ICON_CACHE.clear();
  ICON_MISS.clear();
  loadIconIndex();
  try {
    const win = dep.getWin();
    if (win && !win.isDestroyed()) win.webContents.send('icons:updated', {});
  } catch (e) {}
}

function tickIcons() {
  if (prepRunning) { prepPending = true; return; }

  const missing = findMissingIcons();
  if (!missing.length) return;

  const todo = [];
  for (const p of missing) {
    let stamp = '';
    try {
      const st = fs.statSync(p);
      stamp = st.size + '|' + st.mtimeMs;
    } catch (e) { continue; }
    if (ICON_MISS.get(p) === stamp) continue;
    todo.push(p);
  }
  if (!todo.length) return;

  const stamps = new Map();
  for (const p of todo) {
    try {
      const st = fs.statSync(p);
      stamps.set(p, st.size + '|' + st.mtimeMs);
    } catch (e) {}
  }

  prepRunning = true;
  runPrep().then((r) => {
    prepRunning = false;
    if (r.ok) {
      refreshIconsAfterPrep();
      for (const p of todo) {
        let has = false;
        try {
          const k = crypto.createHash('sha1')
            .update([p, fs.statSync(p).size, fs.statSync(p).mtimeMs].join('|')).digest('hex');
          has = fs.existsSync(path.join(iconDir(), k + '.png'));
        } catch (e) {}
        if (!has && stamps.has(p)) ICON_MISS.set(p, stamps.get(p));
      }
    } else {
      prepLog('失败：' + r.why);
      for (const p of todo) if (stamps.has(p)) ICON_MISS.set(p, stamps.get(p));
    }
    if (prepPending) { prepPending = false; setTimeout(tickIcons, 3000); }
  });
}

function kickIconCheck() {
  if (kickTimer) clearTimeout(kickTimer);
  kickTimer = setTimeout(() => {
    kickTimer = null;
    try { tickIcons(); } catch (e) {}
  }, 3000);
  if (kickTimer.unref) kickTimer.unref();
}

function startIconWatcher() {
  if (prepTimer) return;
  const START_DELAY = 8000;
  const PERIOD = 60 * 1000;
  const first = setTimeout(() => {
    try { tickIcons(); } catch (e) {}
    prepTimer = setInterval(() => {
      try { tickIcons(); } catch (e) {}
    }, PERIOD);
    if (prepTimer.unref) prepTimer.unref();
  }, START_DELAY);
  if (first.unref) first.unref();
}

function register() {
  ipcMain.handle('img:thumb', (_e, p) => imgDataUrl(String(p || ''), 1200, 85, true, 1200));
  ipcMain.handle('img:bg', (_e, p) => imgDataUrl(String(p || ''), 1400, 82, false));
  ipcMain.handle('icon:file', (_e, p) => iconFile(p));
}

function init(deps) {
  dep = deps;
  register();
}

module.exports = {
  init,
  loadIconIndex,
  pruneIconCache,
  pruneWashCache,
  startIconWatcher,
  kickIconCheck,
  imgDataUrl,
  iconFile
};