'use strict';
/* 工具通用 IO + 系统壳：文件读写 / 打开路径 / HTTP / 保存框 / 子进程 / 选文件 / 环境信息
 * 工具页是 nodeIntegration:false 的 iframe，没有 Node 权限，这些都走宿主代劳。 */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const childProcess = require('child_process');
const { app, ipcMain, dialog, shell } = require('electron');

let dep = null;   // { getWin }

/* ------------------------------------------------------------------ *
 *  文件 IO
 * ------------------------------------------------------------------ */
const TOOL_IO_MAX = 8 * 1024 * 1024;     // 单次读写上限 8MB

function toolCleanPath(p) {
  return String(p || '').trim().replace(/^["']|["']$/g, '').trim();
}

/* 工具 IO 路径守卫（P0）：工具页是第三方代码，不能让 fs:write 直接落到系统目录。
 * 只拦系统关键位置，用户目录 / 项目盘 / 桌面照常可读写。 */
const TOOL_PATH_FORBIDDEN = [
  'C:\\Windows', 'C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\ProgramData'
];

function toolGuardPath(p) {
  let abs = '';
  try { abs = path.resolve(p); } catch (e) { return { ok: false, error: 'bad-path' }; }
  const low = abs.toLowerCase().replace(/\//g, '\\');
  const hit = TOOL_PATH_FORBIDDEN.find((f) => {
    const fl = f.toLowerCase();
    return low === fl || low.indexOf(fl + '\\') === 0;
  });
  if (hit) return { ok: false, error: 'path-forbidden', detail: abs, hint: '系统目录不允许工具读写' };
  return { ok: true, path: abs };
}

function toolFsRead(_e, req) {
  const rawPath = toolCleanPath(req && req.path);
  if (!rawPath) return { ok: false, error: 'empty-path' };
  const gatePath = toolGuardPath(rawPath);
  if (!gatePath.ok) return gatePath;
  const p = gatePath.path;
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return { ok: false, error: 'not-file' };
    if (st.size > TOOL_IO_MAX) return { ok: false, error: 'too-large', size: st.size };
    const buf = fs.readFileSync(p);
    return {
      ok: true, path: p, size: st.size, mtime: st.mtimeMs,
      text: buf.toString((req && req.encoding) === 'hex' ? 'hex' : 'utf8')
    };
  } catch (e) {
    return { ok: false, error: 'read-fail', message: String(e && e.message || e) };
  }
}

function toolFsWrite(_e, req) {
  const rawPath = toolCleanPath(req && req.path);
  if (!rawPath) return { ok: false, error: 'empty-path' };
  const gatePath = toolGuardPath(rawPath);
  if (!gatePath.ok) return gatePath;
  const p = gatePath.path;
  const text = String(req && req.text != null ? req.text : '');
  const buf = Buffer.from(text, req && req.encoding === 'hex' ? 'hex' : 'utf8');
  if (buf.length > TOOL_IO_MAX) return { ok: false, error: 'too-large' };
  try {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (req && req.append) fs.appendFileSync(p, buf);
    else fs.writeFileSync(p, buf);
    return { ok: true, path: p, size: fs.statSync(p).size };
  } catch (e) {
    return { ok: false, error: 'write-fail', message: String(e && e.message || e) };
  }
}

function toolFsList(_e, req) {
  const rawDir = toolCleanPath(req && req.dir);
  if (!rawDir) return { ok: false, error: 'empty-dir' };
  const gateDir = toolGuardPath(rawDir);
  if (!gateDir.ok) return gateDir;
  const dir = gateDir.path;
  try {
    const items = fs.readdirSync(dir, { withFileTypes: true }).map((d) => {
      const full = path.join(dir, d.name);
      let size = 0, mtime = 0;
      try { const st = fs.statSync(full); size = st.size; mtime = st.mtimeMs; } catch (e) {}
      return { name: d.name, path: full, dir: d.isDirectory(), size, mtime };
    });
    return { ok: true, dir, items };
  } catch (e) {
    return { ok: false, error: 'list-fail', message: String(e && e.message || e) };
  }
}

function toolFsStat(_e, req) {
  const rawPath = toolCleanPath(req && req.path);
  if (!rawPath) return { ok: false, error: 'empty-path' };
  const gatePath = toolGuardPath(rawPath);
  if (!gatePath.ok) return gatePath;
  const p = gatePath.path;
  try {
    const st = fs.statSync(p);
    return { ok: true, path: p, dir: st.isDirectory(), size: st.size, mtime: st.mtimeMs };
  } catch (e) {
    return { ok: false, error: 'not-found' };
  }
}

/* HTTP：只放行 http/https，最多跟 3 次跳转，响应截到 4MB */
function toolHttp(url, opts, depth, done) {
  let u;
  try { u = new URL(url); } catch (e) { done({ ok: false, error: 'bad-url' }); return; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') { done({ ok: false, error: 'bad-protocol' }); return; }
  const mod = u.protocol === 'https:' ? https : http;
  const req = mod.request(u, {
    method: (opts && opts.method) || 'GET',
    headers: (opts && opts.headers) || {}
  }, (res) => {
    const code = res.statusCode || 0;
    if (code >= 300 && code < 400 && res.headers.location && depth < 3) {
      res.resume();
      toolHttp(new URL(res.headers.location, u).toString(), opts, depth + 1, done);
      return;
    }
    const chunks = [];
    let size = 0;
    res.on('data', (c) => {
      size += c.length;
      if (size <= 4 * 1024 * 1024) chunks.push(c);
    });
    res.on('end', () => {
      const out = {
        ok: code >= 200 && code < 400, status: code,
        headers: res.headers, size,
        // 响应超过 4MB 时内容是被截断的：如实标出来，调用方别把半截 JSON 当成数据
        truncated: size > 4 * 1024 * 1024
      };
      if (opts && opts.encoding === 'base64') {
        // 二进制响应（封面图等）按 base64 回传，工具页可直接拼成 data: URL
        out.base64 = Buffer.concat(chunks).toString('base64');
      } else {
        out.text = Buffer.concat(chunks).toString('utf8');
      }
      done(out);
    });
  });
  req.setTimeout(Math.max(1000, Math.min(60000, Number(opts && opts.timeout) || 15000)), () => {
    req.destroy();
    done({ ok: false, error: 'timeout' });
  });
  req.on('error', (e) => done({ ok: false, error: 'net-fail', message: String(e && e.message || e) }));
  if (opts && opts.body != null) req.write(String(opts.body));
  req.end();
}

/* 保存为：弹系统保存框，写 UTF-8 文本 */
async function fileSaveAs(_e, payload) {
  const p = payload || {};
  const text = String(p.text == null ? '' : p.text);
  let ext = String(p.ext || '.txt').trim();
  if (ext[0] !== '.') ext = '.' + ext;
  if (!/^\.[A-Za-z0-9_+-]{1,12}$/.test(ext)) return { ok: false, reason: 'bad-ext' };

  const base = String(p.name || '').replace(/[\\/:*?"<>|]/g, '').trim() || '便签';
  const stamp = new Date();
  const pad = (x) => String(x).padStart(2, '0');
  const suffix = '' + stamp.getFullYear() + pad(stamp.getMonth() + 1) + pad(stamp.getDate()) +
                 '-' + pad(stamp.getHours()) + pad(stamp.getMinutes());

  let d;
  try {
    d = await dialog.showSaveDialog(dep.getWin(), {
      title: '保存为',
      defaultPath: base + '-' + suffix + ext,
      filters: [
        { name: ext.slice(1).toUpperCase() + ' 文件', extensions: [ext.slice(1)] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
  } catch (e) {
    return { ok: false, reason: 'dialog' };
  }
  if (!d || d.canceled || !d.filePath) return { ok: false, reason: 'cancel' };

  let target = d.filePath;
  if (path.extname(target) === '') target += ext;
  try {
    fs.writeFileSync(target, Buffer.from(text, 'utf8'));
    return { ok: true, path: target };
  } catch (e) {
    return { ok: false, reason: 'write' };
  }
}

/* ------------------------------------------------------------------ *
 *  子进程执行（给工具页用：跑 python / conda / 任何命令）
 * ------------------------------------------------------------------ */
const execProcs = new Map();   // reqId -> { child, startedAt, persist }

function execSend(reqId, payload) {
  try {
    const win = dep.getWin();
    if (!win || win.isDestroyed()) return;
    win.webContents.send('exec:event', Object.assign({ reqId }, payload));
  } catch (e) {}
}

function execKillTree(pid) {
  if (!pid) return;
  try {
    // /T 连子进程一起杀，/F 强制。Windows 上这是唯一可靠的做法。
    childProcess.spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  } catch (e) {}
}

/* 工具子进程守卫：个人版已取消可执行文件白名单（裸名走 PATH、绝对路径随便跑），
 * 只保留两件事：shell 模式的管道/重定向拦截，以及绝对路径的 existsSync 存在性检查。 */
function execGuard(cmd, wantShell) {
  const c = String(cmd || '').trim();
  if (!c) return { ok: false, error: 'missing-cmd' };
  if (wantShell && /[&|<>;^`$\r\n]/.test(c)) {
    return {
      ok: false, error: 'shell-not-allowed', detail: c,
      hint: 'shell 模式不允许管道/重定向/变量；改成 cmd + args（cmd 传解释器或可执行文件路径）'
    };
  }
  if (/[\\/]/.test(c) || /^[A-Za-z]:/.test(c)) {
    let exists = false;
    try { exists = fs.existsSync(c); } catch (e) {}
    if (!exists) return { ok: false, error: 'cmd-not-found', detail: c };
  }
  return { ok: true };
}

function execKillAll() {
  execProcs.forEach((r) => {
    // 工具声明了 persist 的进程（比如酷狗内核）不跟着应用退出
    if (r.persist) return;
    try { execKillTree(r.child.pid); } catch (e) {}
    try { r.child.kill(); } catch (e) {}
  });
  execProcs.clear();
}

function execStart(_e, req) {
  const reqId = String((req && req.reqId) || '');
  if (!reqId) return { ok: false, error: '缺少 reqId' };
  if (execProcs.has(reqId)) return { ok: false, error: 'reqId 已被占用' };
  const cmd = String((req && req.cmd) || '').trim();
  if (!cmd) return { ok: false, error: '缺少 cmd' };
  const gateCmd = execGuard(cmd, !!req.shell);
  if (!gateCmd.ok) return gateCmd;

  const args = Array.isArray(req.args) ? req.args.map((a) => String(a)) : [];
  // env 由调用方给，但不许改 PATH/PATHEXT/COMSPEC —— 否则同一个裸名会被换成另一套解释器
  const envOver = Object.assign({}, req.env || {});
  ['PATH', 'Path', 'path', 'PATHEXT', 'Pathext', 'COMSPEC', 'ComSpec'].forEach((k) => {
    delete envOver[k];
  });
  const opts = {
    windowsHide: true,
    shell: !!req.shell,
    env: Object.assign({}, process.env, envOver)
  };
  if (req.cwd) opts.cwd = String(req.cwd);
  /* persist：常驻进程要活过应用本身。detached 让它脱离当前进程组，
   * stdio 直接丢弃 —— 父进程退出后管道会断，继续写会 EPIPE 把内核弄崩。 */
  if (req.persist) {
    opts.detached = true;
    opts.stdio = 'ignore';
  }

  let child;
  try {
    child = childProcess.spawn(cmd, args, opts);
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }

  const rec = { child, startedAt: Date.now(), persist: !!req.persist };
  execProcs.set(reqId, rec);
  if (req.persist) { try { child.unref(); } catch (e) {} }

  // 中文 Windows 上 python 输出常是 GBK，默认按 utf8 解会全是乱码。
  let dec = null;
  try { dec = new TextDecoder(String(req.encoding || 'utf8')); } catch (e) { dec = new TextDecoder('utf8'); }

  const push = (kind, buf) => {
    let s = '';
    try { s = dec.decode(buf, { stream: true }); } catch (e) { s = ''; }
    if (s) execSend(reqId, { kind, chunk: s });
  };

  if (child.stdout) child.stdout.on('data', (b) => push('out', b));
  if (child.stderr) child.stderr.on('data', (b) => push('err', b));

  child.on('error', (e) => {
    execSend(reqId, { kind: 'error', message: String((e && e.message) || e) });
    execProcs.delete(reqId);
  });

  child.on('close', (code, signal) => {
    try { const tail = dec.decode(); if (tail) execSend(reqId, { kind: 'out', chunk: tail }); } catch (e) {}
    execSend(reqId, { kind: 'exit', code, signal, ms: Date.now() - rec.startedAt });
    execProcs.delete(reqId);
  });

  return { ok: true, reqId, pid: child.pid };
}

function register() {
  ipcMain.handle('tool:fsRead', toolFsRead);
  ipcMain.handle('tool:fsWrite', toolFsWrite);
  ipcMain.handle('tool:fsList', toolFsList);
  ipcMain.handle('tool:fsStat', toolFsStat);

  ipcMain.handle('tool:http', (_e, req) => new Promise((resolve) => {
    const url = String(req && req.url || '').trim();
    if (!url) { resolve({ ok: false, error: 'empty-url' }); return; }
    let done = false;
    toolHttp(url, req || {}, 0, (r) => { if (!done) { done = true; resolve(r); } });
  }));

  ipcMain.handle('file:saveAs', fileSaveAs);

  /* 只允许 http/https 走浏览器，避免 file:// 之类的意外调用 */
  ipcMain.handle('shell:external', (_e, url) => {
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) return false;
    shell.openExternal(u);
    return true;
  });

  /* 在资源管理器里打开：目录 -> 直接开文件夹；文件 -> 打开所在文件夹并选中它。
   * 注意不要用 openPath 打文件，那会用默认程序把文件跑起来。 */
  ipcMain.handle('shell:reveal', async (_e, p) => {
    let target = String(p || '').trim();
    if (!target) return false;
    target = target.replace(/^["']|["']$/g, '').trim();
    if (!target) return false;
    let st = null;
    try { st = fs.statSync(target); } catch (e) { return false; }
    try {
      if (st.isDirectory()) {
        const err = await shell.openPath(target);
        return !err;
      }
      shell.showItemInFolder(target);
      return true;
    } catch (e) {
      return false;
    }
  });

  ipcMain.handle('shell:openPath', async (_e, p) => {
    let target = String(p || '').trim();
    if (!target) return false;
    target = target.replace(/^["']|["']$/g, '').trim();
    if (!target) return false;
    // 关键：路径不存在时 shell.openPath 会弹 Windows 系统错误框，必须先拦截
    try {
      if (!fs.existsSync(target)) return false;
    } catch (e) {
      return false;
    }
    try {
      const err = await shell.openPath(target);
      return !err;
    } catch (e) {
      return false;
    }
  });

  ipcMain.handle('exec:start', execStart);

  ipcMain.handle('exec:stdin', (_e, req) => {
    const r = execProcs.get(String((req && req.reqId) || ''));
    if (!r || !r.child.stdin || r.child.stdin.destroyed) return { ok: false, error: '进程不在' };
    try {
      r.child.stdin.write(String((req && req.data) || ''));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  ipcMain.handle('exec:kill', (_e, reqId) => {
    const key = String(reqId || '');
    const r = execProcs.get(key);
    if (!r) return { ok: false, error: '进程不在' };
    execKillTree(r.child.pid);
    try { r.child.kill(); } catch (e) {}
    return { ok: true, pid: r.child.pid };
  });

  ipcMain.handle('exec:list', () => {
    const out = [];
    execProcs.forEach((r, reqId) => {
      out.push({ reqId, pid: r.child.pid, ms: Date.now() - r.startedAt });
    });
    return out;
  });

  /* 选文件 / 选目录。工具页没有 dialog 权限，选 .py 得靠这个。 */
  ipcMain.handle('dialog:open', async (_e, req) => {
    const wantDir = !!(req && req.mode === 'dir');
    const opt = {
      properties: [wantDir ? 'openDirectory' : 'openFile']
    };
    if (!wantDir) {
      opt.properties.push('multiSelections');
      if (Array.isArray(req && req.filters)) opt.filters = req.filters;
    }
    if (req && req.defaultPath) opt.defaultPath = String(req.defaultPath);
    try {
      const r = await dialog.showOpenDialog(dep.getWin(), opt);
      if (r.canceled || !r.filePaths.length) return { ok: false, canceled: true };
      return { ok: true, path: r.filePaths[0], paths: r.filePaths };
    } catch (e) {
      return { ok: false, error: String((e && e.message) || e) };
    }
  });

  /* 环境信息：工具页读不到 process.env，找 conda / python 全靠这些路径。 */
  ipcMain.handle('env:info', () => {
    let home = '';
    try { home = app.getPath('home'); } catch (e) {}
    return {
      ok: true,
      platform: process.platform,
      sep: path.sep,
      home,
      userProfile: process.env.USERPROFILE || home,
      appData: process.env.APPDATA || '',
      localAppData: process.env.LOCALAPPDATA || '',
      temp: process.env.TEMP || '',
      pathEnv: process.env.PATH || '',
      pid: process.pid
    };
  });
}

function init(deps) {
  dep = deps;
  register();
}

module.exports = { init, execKillAll, toolHttp, execProcs };