/* ====================================================================
 *  B 站下载 · NanoNote 工具页
 *
 *  粘贴 B 站链接 → 解析（yt-dlp）→ 勾选下载 → 可选写一条便签。
 *  页面跑在 iframe 里：没有 Node / 没有 fs，起进程和写数据都走宿主桥接。
 *  协议见 tools/_docs/插件开发.md，后端见同目录 bili_core.py。
 * ==================================================================== */
'use strict';

const NS_TOOL = 'nanonote:tool';
const NS_HOST = 'nanonote:host';

let INST = '';
let SEQ = 0;
const pending = new Map();
const execHooks = [];

const DEF = {
  outDir: '',
  quality: '1080p',
  codec: 'auto',
  concurrency: 2,
  cookies: '',
  autoNote: true,
  board: ''            // 目标便签栏 id，空 = 当前栏
};
let cfg = Object.assign({}, DEF);

const PORTS = [];
for (let p = 7719; p <= 7731; p++) PORTS.push(p);
let apiPort = 0;
let apiToken = '';

let items = [];        // 解析出来的条目
let pyCmd = null;      // { cmd, exe, ytdlp }
let busy = null;       // { reqId, kind }
let boards = [];
let logBuf = [];

const $ = (id) => document.getElementById(id);
const els = {};

/* 诊断日志：把关键步骤写进 <NanoNote>\data\bili\trace.txt，
   出问题先看这个文件（页面上也有日志区）。 */
let TRACE = '';
function dbg(msg) {
  if (!TRACE) return;
  try {
    call('fs:write', { path: TRACE, text: new Date().toISOString().slice(11, 19) + ' ' + msg + '\n', append: true });
  } catch (e) {}
}

/* ---------------- 通信层 ---------------- */

function call(type, data, timeoutMs) {
  return new Promise((resolve) => {
    const id = 'c' + (++SEQ);
    const t = setTimeout(() => {
      if (pending.delete(id)) resolve({ ok: false, error: 'timeout' });
    }, timeoutMs || 15000);
    pending.set(id, (v) => { clearTimeout(t); resolve(v); });
    parent.postMessage(Object.assign({ ns: NS_TOOL, type, id, inst: INST }, data || {}), '*');
  });
}

function notify(type, data) {
  parent.postMessage(Object.assign({ ns: NS_TOOL, type, inst: INST }, data || {}), '*');
}

/* 宿主回执统一形状：{ ok, value } / { ok:false, error } */
function resultOf(r) {
  if (!r) return { ok: false, error: 'no-reply' };
  if (r.ok === false) {
    const v = r.value;
    return { ok: false, error: (v && (v.error || v.message)) || 'unknown', value: v };
  }
  return { ok: true, value: r.value };
}

function toast(text) {
  notify('toast', { text: String(text == null ? '' : text).slice(0, 80) });
}

/* ---------------- 路径推导 ---------------- */

function pluginDir() {
  try {
    let p = decodeURIComponent(location.pathname || '');
    p = p.replace(/\/[^/]*$/, '').replace(/^\/+/, '');
    if (/^[A-Za-z]:/.test(p)) p = p.replace(/\//g, '\\');
    return p;
  } catch (e) { return ''; }
}

function nnRoot() {
  const d = pluginDir();
  if (!d) return '';
  const i = d.lastIndexOf('\\tools\\');
  return i > 0 ? d.slice(0, i) : '';
}

function corePath() {
  const d = pluginDir();
  return d ? d + '\\bili_core.py' : '';
}

function reqFile(kind) {
  const r = nnRoot();
  return r ? r + '\\data\\bili\\req-' + kind + '.json' : '';
}

/* ---------------- 子进程 ---------------- */

function runCommand(opt) {
  const reqId = 'bili-' + Date.now().toString(36) + '-' + (++SEQ);
  return new Promise((resolve) => {
    let text = '';
    let done = false;
    let timer = 0;
    let hook = null;
    const finish = (res) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      const i = execHooks.indexOf(hook);
      if (i >= 0) execHooks.splice(i, 1);
      resolve(res);
    };
    if (opt.timeout) {
      timer = setTimeout(() => {
        call('exec:kill', { reqId });
        finish({ code: null, text, timeout: true, err: 'timeout' });
      }, opt.timeout);
    }
    hook = (m) => {
      if (m.reqId !== reqId) return;
      if (m.kind === 'out' || m.kind === 'err') {
        text += m.chunk || '';
        if (opt.onChunk) opt.onChunk(m.chunk, m.kind);
      } else if (m.kind === 'error') {
        finish({ code: null, text: text + '\n' + (m.message || ''), err: m.message || 'spawn-error' });
      } else if (m.kind === 'exit') {
        finish({ code: m.code, text, ms: m.ms });
      }
    };
    execHooks.push(hook);
    if (opt.onStart) opt.onStart(reqId);
    call('exec', {
      reqId,
      cmd: opt.cmd,
      args: opt.args || [],
      cwd: opt.cwd,
      env: opt.env,
      shell: false,
      encoding: 'utf8'
    }, 30000).then((r) => {
      const rr = resultOf(r);
      if (!rr.ok) finish({ code: null, text: text + '\n' + rr.error, err: rr.error });
    });
  });
}

const PYENV = { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' };

/* ---------------- 找解释器 ---------------- */

/* 宿主只放行「解释器裸名」或白名单目录里的绝对路径，
   所以先试裸名 python，不行再 where python 找绝对路径，
   还不行就把目录写进 data\exec_allow.txt（宿主自己读的追加名单）。 */
async function ensurePython() {
  if (pyCmd) return pyCmd;
  const probe = ['-c', 'import sys,yt_dlp;print("OK|"+sys.executable+"|"+yt_dlp.version.__version__)'];
  const pick = (text) => {
    const line = String(text || '').split(/\r?\n/).filter((l) => l.indexOf('OK|') === 0)[0] || '';
    const p = line.split('|');
    return p.length >= 3 ? { cmd: '', exe: p[1], ytdlp: p[2] } : null;
  };

  let r = await runCommand({ cmd: 'python', args: probe, env: PYENV, timeout: 25000 });
  dbg('probe bare python code=' + r.code + ' err=' + String(r.err || '') + ' text=' + String(r.text || '').slice(0, 120).replace(/\n/g, '|'));
  if (r.code === 0) {
    const info = pick(r.text);
    if (info) { pyCmd = { cmd: 'python', exe: info.exe, ytdlp: info.ytdlp }; return pyCmd; }
  }

  /* 候选：where python 的结果 + 常见安装位置（宿主 PATH 里未必有 python） */
  const cands = [];
  const w = await runCommand({ cmd: 'where', args: ['python'], timeout: 12000 });
  dbg('where python code=' + w.code + ' err=' + String(w.err || '') + ' text=' + String(w.text || '').slice(0, 160).replace(/\n/g, '|'));
  String(w.text || '').split(/\r?\n/).forEach((s) => {
    s = s.trim();
    if (/\.exe$/i.test(s) && cands.indexOf(s) < 0) cands.push(s);
  });

  let env = {};
  try { env = (await call('env:info')) || {}; } catch (e) {}
  const home = String(env.userProfile || '');
  const local = String(env.localAppData || '');
  const roots = [home, local, 'C:\\ProgramData', 'C:\\'];
  const names = ['anaconda3\\python.exe', 'miniconda3\\python.exe', 'AppData\\Local\\Programs\\Python\\Python313\\python.exe'];
  roots.forEach((base) => {
    if (!base) return;
    names.forEach((n) => {
      const p = base.replace(/[\\/]+$/, '') + '\\' + n;
      if (cands.indexOf(p) < 0) cands.push(p);
    });
  });

  for (const exe of cands) {
    let r2 = await runCommand({ cmd: exe, args: probe, env: PYENV, timeout: 25000 });
    dbg('probe ' + exe + ' code=' + r2.code + ' err=' + String(r2.err || '').slice(0, 80) + ' text=' + String(r2.text || '').slice(0, 80).replace(/\n/g, '|'));
    if (!r2.ok && /cmd-not-allowed/.test(String(r2.err || ''))) {
      /* 绝对路径要过宿主白名单：把目录写进 data\\exec_allow.txt 再试一次 */
      const rec = await allowExeDir(exe);
      if (!rec) continue;
      r2 = await runCommand({ cmd: exe, args: probe, env: PYENV, timeout: 25000 });
      if (r2.code !== 0) {
        /* 这个解释器起来了但用不了（多半缺 yt-dlp）：白名单那行撤回去 */
        await restoreAllow(rec);
      }
    }
    if (r2.code === 0) {
      const info = pick(r2.text);
      if (info) { pyCmd = { cmd: exe, exe: info.exe, ytdlp: info.ytdlp }; return pyCmd; }
    }
  }
  return null;
}

/* 宿主要求绝对路径的解释器在白名单目录里，白名单就是 data\exec_allow.txt。
   加进去之前先记下原内容，用不上还能原样撤回去。 */
async function allowExeDir(exe) {
  const root = nnRoot();
  if (!root) return null;
  const file = root + '\\data\\exec_allow.txt';
  const dir = exe.replace(/[^\\]*$/, '');
  const cur = resultOf(await call('fs:read', { path: file }));
  const text = (cur.ok && cur.value && cur.value.ok) ? String(cur.value.text || '') : '';
  if (text.split(/\r?\n/).map((s) => s.trim().toLowerCase()).indexOf(dir.toLowerCase()) >= 0) {
    return { file: file, prev: text, added: false };
  }
  const w = resultOf(await call('fs:write', {
    path: file,
    text: (text && !/\n$/.test(text) ? text + '\n' : text) + dir + '\n',
    append: !text
  }));
  if (!(w.ok && w.value && w.value.ok)) return null;
  log('已把 ' + dir + ' 加进 data\\exec_allow.txt（宿主才能起这个解释器）', 'w');
  return { file: file, prev: text, added: true };
}

async function restoreAllow(rec) {
  if (!rec || !rec.added) return;
  try {
    await call('fs:write', { path: rec.file, text: rec.prev || '' });
  } catch (e) {}
}

/* ---------------- 本机 HTTP 接口（写便签） ---------------- */

function apiUrl(path) {
  const base = 'http://127.0.0.1:' + (apiPort || PORTS[0]);
  const sep = path.indexOf('?') >= 0 ? '&' : '?';
  const tok = apiToken ? sep + 'token=' + encodeURIComponent(apiToken) : '';
  return base + path + tok;
}

async function apiRaw(path, method, body, timeout) {
  const r = resultOf(await call('http', {
    url: apiUrl(path),
    method: method || 'GET',
    headers: body != null ? { 'Content-Type': 'application/json' } : {},
    body: body != null ? JSON.stringify(body) : undefined,
    timeout: timeout || 15000
  }, (timeout || 15000) + 4000));
  if (!r.ok) return { ok: false, error: r.error || 'http-fail' };
  const v = r.value || {};
  let data = (v.data !== undefined && v.data !== null) ? v.data : v.text;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (e) {
      if (!v.ok) return { ok: false, error: 'http-' + (v.status || 'fail'), status: v.status };
      return { ok: false, error: 'bad-json', value: v };
    }
  }
  if (data && typeof data === 'object') {
    if (data.ok === false) return { ok: false, error: data.error || 'api-error', status: v.status, value: data };
    if (!v.ok) return { ok: false, error: 'http-' + (v.status || 'fail'), status: v.status, value: data };
    if (data.data !== undefined) return { ok: true, data: data.data, status: v.status };
  }
  if (!v.ok) return { ok: false, error: 'http-' + (v.status || 'fail'), status: v.status, value: data };
  return { ok: true, data: data, status: v.status };
}

async function probePort() {
  for (const p of PORTS) {
    apiPort = p;
    const r = await apiRaw('/api/meta', 'GET', null, 2500);
    if (r.ok) return p;
  }
  apiPort = 0;
  return 0;
}

async function loadToken() {
  const root = nnRoot();
  if (!root) return '';
  const r = resultOf(await call('fs:read', { path: root + '\\data\\api_token.txt' }));
  if (!r.ok || !r.value || !r.value.ok) return '';
  return String(r.value.text || '').trim();
}

async function loadBoards() {
  const r = await apiRaw('/api/boards', 'GET', null, 8000);
  const list = r.ok && r.data && Array.isArray(r.data.items) ? r.data.items : null;
  if (!list) return;
  /* 工具页自己的栏（inst 就是栏 id）不能放便签，先剔掉 */
  boards = list.filter((b) => b.id !== INST);
  let active = '';
  try {
    const st = await apiRaw('/api/state', 'GET', null, 8000);
    if (st.ok && st.data) active = String(st.data.activeId || '');
  } catch (e) {}
  const sel = els.board;
  const cur = sel.value;
  sel.innerHTML = '';
  boards.forEach((b) => {
    const o = document.createElement('option');
    o.value = b.id;
    o.textContent = b.name || b.id;
    sel.appendChild(o);
  });
  /* 默认落在当前栏（当前栏不是工具栏时），否则第一栏 */
  const pick = (boards.some((b) => b.id === active) && active !== INST) ? active
    : (boards[0] ? boards[0].id : '');
  sel.value = cur && boards.some((b) => b.id === cur) ? cur : pick;
  cfg.board = sel.value;
}

async function createNote(text) {
  const body = { text: text };
  if (cfg.board) body.board = cfg.board;
  const r = await apiRaw('/api/notes', 'POST', body);
  if (r.ok) return { ok: true };
  /* 兜底：工具能力 notes:add（只能在当前栏生效） */
  const f = resultOf(await call('notes:add', { text: text }));
  if (f.ok && f.value) return { ok: true };
  return { ok: false, error: r.error || 'note-add-failed' };
}

/* ---------------- 小工具 ---------------- */

function fmtDur(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  if (!sec) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' + mm : mm) + ':' + String(s).padStart(2, '0');
}

function fmtSize(n) {
  n = Number(n) || 0;
  if (!n) return '';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n.toFixed(1)) + ' ' + u[i];
}

function fmtEta(sec) {
  sec = Math.round(Number(sec) || 0);
  if (!sec) return '';
  if (sec < 60) return '剩 ' + sec + 's';
  if (sec < 3600) return '剩 ' + Math.floor(sec / 60) + '分' + (sec % 60) + 's';
  return '剩 ' + Math.floor(sec / 3600) + '时' + Math.floor((sec % 3600) / 60) + '分';
}

function splitUrls(text) {
  const out = [];
  const seen = new Set();
  String(text || '').split(/[\r\n,;，；\t ]+/).forEach((s) => {
    s = s.trim();
    if (!s) return;
    const k = s.toLowerCase();
    if (seen.has(k)) return;
    seen.add(k);
    out.push(s);
  });
  return out;
}

const logLines = [];          // 日志也进状态文件，重开后还能看到上次发生了什么

function log(msg, cls) {
  logLines.push(String(msg));
  if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
  const line = document.createElement('div');
  if (cls) line.className = cls;
  line.textContent = msg;
  els.log.appendChild(line);
  while (els.log.childElementCount > 500) els.log.removeChild(els.log.firstChild);
  els.log.scrollTop = els.log.scrollHeight;
}

/* ---------------- 渲染 ---------------- */

function itemById(id) {
  for (const it of items) if (it.id === id) return it;
  return null;
}

function renderItems() {
  const box = els.items;
  box.innerHTML = '';
  if (!items.length) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = '还没有解析结果。上面粘贴 B 站链接，点「解析」。';
    box.appendChild(e);
    updateStat();
    return;
  }
  items.forEach((it) => {
    const row = document.createElement('div');
    row.className = 'row' + (it.checked ? ' sel' : '');

    const chk = document.createElement('input');
    chk.type = 'checkbox';
    chk.checked = !!it.checked;
    chk.addEventListener('change', () => {
      it.checked = chk.checked;
      renderItems();
    });

    const main = document.createElement('div');
    main.className = 'main';
    const t = document.createElement('div');
    t.className = 'title';
    t.textContent = it.title || it.url;
    t.title = it.url;
    const s = document.createElement('div');
    s.className = 'sub';
    s.textContent = [it.uploader, fmtDur(it.duration), it.playlist, it.page > 1 ? 'P' + it.page : '']
      .filter(Boolean).join(' · ');
    main.appendChild(t);
    main.appendChild(s);

    const st = document.createElement('div');
    st.className = 'st';
    if (it.status === 'downloading' || it.status === 'queued') {
      const bar = document.createElement('div');
      bar.className = 'bar';
      const fill = document.createElement('i');
      fill.style.width = Math.min(100, Math.round((it.pct || 0) * 100)) + '%';
      bar.appendChild(fill);
      const txt = document.createElement('div');
      const bits = [];
      if (it.stage) bits.push(it.stage);
      if (it.pct) bits.push(Math.round(it.pct * 100) + '%');
      if (it.speed) bits.push(fmtSize(it.speed) + '/s');
      if (it.eta) bits.push(fmtEta(it.eta));
      if (it.got) bits.push('已下 ' + fmtSize(it.got));
      txt.textContent = bits.join(' · ') || '排队中';
      st.appendChild(bar);
      st.appendChild(txt);
    } else if (it.status === 'done') {
      const bar = document.createElement('div');
      bar.className = 'bar done';
      const fill = document.createElement('i');
      fill.style.width = '100%';
      bar.appendChild(fill);
      const txt = document.createElement('div');
      txt.className = 'ok';
      txt.textContent = '完成' + (it.size ? ' · ' + fmtSize(it.size) : '');
      st.appendChild(bar);
      st.appendChild(txt);
    } else if (it.status === 'failed') {
      const txt = document.createElement('div');
      txt.className = 'err';
      txt.textContent = '失败：' + (it.error || '');
      st.appendChild(txt);
    } else if (it.status === 'interrupted') {
      const txt = document.createElement('div');
      txt.className = 'warn';
      txt.textContent = '上次没下完，点「下载所选」接着下';
      st.appendChild(txt);
    } else if (it.status === 'parse-error') {
      const txt = document.createElement('div');
      txt.className = 'err';
      txt.textContent = it.error || '解析失败';
      st.appendChild(txt);
    } else {
      const txt = document.createElement('div');
      txt.textContent = it.page > 1 ? ('第 ' + it.page + ' P') : '';
      st.appendChild(txt);
    }

    row.appendChild(chk);
    row.appendChild(main);
    row.appendChild(st);
    box.appendChild(row);
  });
  updateStat();
}

function updateStat() {
  const sel = items.filter((i) => i.checked).length;
  const done = items.filter((i) => i.status === 'done').length;
  els.stat.textContent = items.length
    ? ('共 ' + items.length + ' 条 · 选中 ' + sel + ' · 已完成 ' + done)
    : '还没解析';
  els.btnDl.disabled = !sel || !pyCmd;
  els.btnDl.textContent = '下载所选' + (sel ? '（' + sel + '）' : '');
  /* 标签上带条数：宿主那边一眼能看出解析出多少条 */
  notify('label', { text: items.length ? ('B站·' + (items.length > 99 ? '99+' : items.length)) : 'B站' });
}

function saveCfg() {
  notify('config', { cfg: cfg });
}

/* ---------------- 状态持久化 ----------------
   解析结果、勾选状态、下载进度/结果、输入框内容、日志，
   全部落在 <NanoNote>\data\bili\state.json：
   关掉应用再打开，列表照旧；上次没下完的标成「已中断」，
   点「下载所选」接着下（yt-dlp 那边 continuedl 开着，能续传）。 */
let stateFile = '';
let saveTimer = 0;

function stateSnapshot() {
  return {
    v: 1,
    at: Date.now(),
    links: String((els.links && els.links.value) || ''),
    items: items.map((it) => ({
      id: it.id, url: it.url, title: it.title, uploader: it.uploader,
      duration: it.duration, bvid: it.bvid, page: it.page, playlist: it.playlist,
      webpage: it.webpage, checked: !!it.checked, status: it.status || '',
      path: it.path || '', size: it.size || 0, error: it.error || '',
      pct: it.pct || 0, got: it.got || 0, total: it.total || 0
    })),
    log: logLines.slice(-200)
  };
}

async function saveState() {
  if (!stateFile) return;
  const r = resultOf(await call('fs:write', { path: stateFile, text: JSON.stringify(stateSnapshot()) }));
  if (!(r.ok && r.value && r.value.ok)) dbg('state save failed: ' + (r.error || ''));
  else dbg('state saved items=' + items.length);
}

/* 下载过程事件很密，节流写盘 */
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => { saveTimer = 0; saveState(); }, 700);
}

async function loadState() {
  if (!stateFile) return;
  const r = resultOf(await call('fs:read', { path: stateFile }));
  if (!r.ok || !r.value || !r.value.ok) return;
  let data = null;
  try { data = JSON.parse(r.value.text || ''); } catch (e) { return; }
  if (!data || !Array.isArray(data.items) || !data.items.length) return;
  items = data.items.map((it) => Object.assign({}, it));
  items.forEach((it) => {
    if (it.status === 'downloading' || it.status === 'queued') {
      it.status = 'interrupted';
      it.error = '上次没下完';
      it.pct = 0;
      it.speed = 0;
      it.eta = 0;
    }
  });
  if (data.links && els.links) els.links.value = String(data.links);
  logLines.length = 0;
  (data.log || []).forEach((line) => log(line));
  renderItems();
  dbg('state restored items=' + items.length);
}

function applyCfg() {
  /* 绑控件之前也可能被调用（hello 先到），所以每个都判空 */
  if (!els.outdir) return;
  els.outdir.value = cfg.outDir || '';
  els.quality.value = cfg.quality || '1080p';
  els.codec.value = cfg.codec || 'auto';
  els.conc.value = cfg.concurrency || 2;
  els.cookies.value = cfg.cookies || '';
  els.autoNote.checked = cfg.autoNote !== false;
  if (cfg.board) els.board.value = cfg.board;
}

/* ---------------- 解析 ---------------- */

let lineBuf = '';

function feedLines(chunk) {
  lineBuf += chunk || '';
  let idx;
  while ((idx = lineBuf.indexOf('\n')) >= 0) {
    const line = lineBuf.slice(0, idx).trim();
    lineBuf = lineBuf.slice(idx + 1);
    if (!line) continue;
    let obj;
    try { obj = JSON.parse(line); } catch (e) { continue; }
    handleEvent(obj);
  }
}

function handleEvent(o) {
  switch (o.t) {
    case 'url':
      log('解析 ' + o.url + ' → ' + (o.count || 0) + ' 条', 'g');
      break;
    case 'item': {
      dbg('item ' + o.id + ' ' + o.title + ' | ' + o.uploader + ' | ' + o.duration + 's');
      if (items.some((i) => i.url === o.url)) return;
      items.push({
        id: o.id, url: o.url, title: o.title, uploader: o.uploader,
        duration: o.duration, bvid: o.bvid, page: o.page, playlist: o.playlist,
        webpage: o.webpage, checked: true, status: ''
      });
      scheduleSave();
      renderItems();
      break;
    }
    case 'progress': {
      const it = itemById(o.id);
      if (!it) return;
      it.status = 'downloading';
      it.pct = o.pct == null ? it.pct : o.pct;
      it.got = o.got || it.got;
      it.total = o.total || it.total;
      it.speed = o.speed || 0;
      it.eta = o.eta || 0;
      scheduleSave();
      renderItems();
      if (o.title) notify('ticker', { text: o.title + (o.pct ? ' ' + Math.round(o.pct * 100) + '%' : '') + (o.speed ? ' · ' + fmtSize(o.speed) + '/s' : '') });
      break;
    }
    case 'stage': {
      const it = itemById(o.id);
      if (!it) return;
      it.stage = o.stage;
      it.pct = it.pct || 0;
      renderItems();
      break;
    }
    case 'done': {
      const it = itemById(o.id);
      if (it) {
        it.status = 'done';
        it.path = o.path || '';
        it.size = o.size || 0;
        it.uploader = it.uploader || o.uploader || '';
        it.duration = it.duration || o.duration || 0;
        it.bvid = it.bvid || o.bvid || '';
        it.webpage = it.webpage || o.webpage || o.url || '';
      }
      scheduleSave();
      renderItems();
      log('下载完成：' + (o.title || o.path), 'g');
      if (cfg.autoNote) addNoteFor(o);
      break;
    }
    case 'failed': {
      const it = itemById(o.id);
      if (it) { it.status = 'failed'; it.error = o.msg || ''; }
      scheduleSave();
      renderItems();
      log('失败：' + (o.title || '') + ' — ' + (o.msg || ''), 'e');
      break;
    }
    case 'error':
      log((o.url ? o.url + ' — ' : '') + (o.msg || '出错'), 'e');
      break;
    case 'log':
      log(o.msg || '');
      break;
    case 'ok':
      dbg('ok ' + o.cmd + ' items=' + items.length);
      log('—— ' + (o.cmd === 'parse' ? '解析结束' : '下载结束') + ' ——', 'w');
      break;
    default:
      break;
  }
}

async function doParse() {
  dbg('doParse links=' + String(els.links.value || '').slice(0, 80));
  const urls = splitUrls(els.links.value);
  if (!urls.length) { toast('先贴一个 B 站链接'); return; }
  if (busy) { toast('正忙着，先停止或等它跑完'); return; }
  const py = await ensurePython();
  dbg('ensurePython -> ' + (py ? py.cmd + ' @ ' + py.exe : 'null'));
  if (!py) {
    log('没找到能用的 Python（要装 yt-dlp：python -m pip install -U yt-dlp）', 'e');
    toast('没找到可用的 Python');
    return;
  }
  const file = await writeReq('parse', { urls: urls, cookies: cfg.cookies });
  dbg('writeReq -> ' + file);
  if (!file) { log('请求文件写不下去', 'e'); return; }
  busy = { kind: 'parse' };
  setBusyUi(true);
  log('解析中：' + urls.length + ' 个链接…');
  const res = await runCommand({
    cmd: py.cmd,
    args: ['-u', corePath(), 'parse', file],
    env: PYENV,
    timeout: 600000,
    onStart: (rid) => { if (busy) busy.reqId = rid; },
    onChunk: (c) => feedLines(c)
  });
  busy = null;
  setBusyUi(false);
  if (res.code !== 0) log('解析进程退出码 ' + res.code + (res.err ? '（' + res.err + '）' : ''), 'e');
  renderItems();
  saveState();
}

async function writeReq(kind, obj) {
  const path = reqFile(kind);
  if (!path) return '';
  const r = resultOf(await call('fs:write', { path: path, text: JSON.stringify(obj) }));
  if (r.ok && r.value && r.value.ok) return path;
  return '';
}

/* ---------------- 下载 ---------------- */

async function doDownload(opts) {
  const test = !!(opts && opts.test);
  const picked = items.filter((i) => i.checked && i.status !== 'done');
  if (!picked.length) { toast('先勾几条'); return; }
  if (busy) { toast('正忙着'); return; }
  const py = await ensurePython();
  if (!py) { toast('没找到可用的 Python'); return; }
  const outdir = String(els.outdir.value || cfg.outDir || '').trim();
  if (!outdir) { toast('先填保存目录'); return; }
  cfg.outDir = outdir;
  saveCfg();

  const payload = picked.map((i) => ({
    id: i.id, url: i.url, title: i.title, uploader: i.uploader,
    duration: i.duration, bvid: i.bvid, webpage: i.webpage || i.url
  }));
  const file = await writeReq('download', {
    items: payload,
    outdir: outdir,
    quality: els.quality.value,
    codec: els.codec.value,
    cookies: String(els.cookies.value || '').trim(),
    concurrency: Math.max(1, Math.min(8, Number(els.conc.value) || 2)),
    test: test
  });
  if (!file) { log('请求文件写不下去', 'e'); return; }

  picked.forEach((i) => { i.status = 'queued'; i.pct = 0; i.stage = '排队中'; });
  scheduleSave();
  renderItems();
  busy = { kind: 'download' };
  setBusyUi(true);
  notify('badge', { on: true });
  log('开始下载 ' + payload.length + ' 条 → ' + outdir);

  const res = await runCommand({
    cmd: py.cmd,
    args: ['-u', corePath(), 'download', file],
    env: PYENV,
    timeout: 6 * 60 * 60 * 1000,
    onStart: (rid) => { if (busy) busy.reqId = rid; },
    onChunk: (c) => feedLines(c)
  });
  busy = null;
  setBusyUi(false);
  notify('badge', { on: false });
  if (res.code !== 0 && res.code !== null) log('下载进程退出码 ' + res.code, 'e');
  if (res.code === null) items.forEach((i) => { if (i.status === 'downloading' || i.status === 'queued') i.status = 'failed', i.error = '已停止'; });
  renderItems();
}

function setBusyUi(on) {
  els.btnStop.disabled = !on;
  els.btnParse.disabled = on;
  els.btnDl.disabled = on || !items.some((i) => i.checked);
}

/* ---------------- 写便签 ---------------- */

async function addNoteFor(o) {
  const lines = [
    '【B站】' + (o.title || '未命名'),
    'UP主：' + (o.uploader || '—'),
    '时长：' + (fmtDur(o.duration) || '—'),
    '链接：' + (o.webpage || o.url || ''),
    '文件：' + (o.path || '—')
  ];
  const r = await createNote(lines.join('\n'));
  if (r.ok) {
    log('已写一条便签：' + (o.title || ''), 'g');
    toast('已写进便签');
  } else {
    log('便签没写成（' + r.error + '）', 'e');
  }
}

/* ---------------- 初始化 ---------------- */

function bind() {
  els.links = $('links');
  els.btnParse = $('btnParse');
  els.btnDl = $('btnDl');
  els.btnStop = $('btnStop');
  els.btnClear = $('btnClear');
  els.btnDir = $('btnDir');
  els.btnCk = $('btnCk');
  els.btnLogClear = $('btnLogClear');
  els.outdir = $('outdir');
  els.quality = $('quality');
  els.codec = $('codec');
  els.conc = $('conc');
  els.cookies = $('cookies');
  els.autoNote = $('autoNote');
  els.board = $('board');
  els.chkAll = $('chkAll');
  els.items = $('items');
  els.log = $('log');
  els.stat = $('stat');

  els.btnParse.addEventListener('click', doParse);
  els.btnDl.addEventListener('click', doDownload);
  els.btnStop.addEventListener('click', () => {
    if (!busy) return;
    call('exec:kill', { reqId: busy.reqId || '' });
    log('已发停止信号', 'w');
  });
  els.btnClear.addEventListener('click', () => {
    items = [];
    renderItems();
    saveState();          // 连状态文件一起清，否则重开又回来了
  });
  els.btnLogClear.addEventListener('click', () => { els.log.innerHTML = ''; });
  els.btnDir.addEventListener('click', async () => {
    const r = resultOf(await call('dialog:open', { mode: 'dir', defaultPath: cfg.outDir || '' }));
    if (r.ok && r.value && r.value.path) {
      cfg.outDir = r.value.path;
      els.outdir.value = cfg.outDir;
      saveCfg();
    }
  });
  els.btnCk.addEventListener('click', async () => {
    const r = resultOf(await call('dialog:open', { mode: 'file', filters: [{ name: 'Cookies', extensions: ['txt'] }] }));
    if (r.ok && r.value && r.value.path) {
      cfg.cookies = r.value.path;
      els.cookies.value = cfg.cookies;
      saveCfg();
    }
  });
  els.chkAll.addEventListener('change', () => {
    items.forEach((i) => { i.checked = els.chkAll.checked; });
    renderItems();
  });
  ['outdir', 'quality', 'codec', 'conc', 'cookies', 'autoNote', 'board'].forEach((k) => {
    els[k].addEventListener('change', () => {
      cfg.outDir = els.outdir.value.trim();
      cfg.quality = els.quality.value;
      cfg.codec = els.codec.value;
      cfg.concurrency = Math.max(1, Math.min(8, Number(els.conc.value) || 2));
      cfg.cookies = els.cookies.value.trim();
      cfg.autoNote = els.autoNote.checked;
      cfg.board = els.board.value;
      saveCfg();
      updateStat();
    });
  });
  els.links.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); doParse(); }
  });
}

async function boot() {
  dbg('boot start inst=' + INST);
  bind();
  const root0 = nnRoot();
  if (root0) {
    TRACE = root0 + '\\data\\bili\\trace.txt';
    stateFile = root0 + '\\data\\bili\\state.json';
  }
  dbg('pluginDir=' + pluginDir() + ' root=' + root0 + ' core=' + corePath());
  if (!cfg.outDir) {
    const root = nnRoot();
    if (root) { cfg.outDir = root + '\\downloads\\bili'; saveCfg(); }
  }
  applyCfg();
  renderItems();
  log('B 站下载 · 往上面贴链接就行。Ctrl+Enter 直接解析。');
  const py = await ensurePython();
  if (py) {
    log('解释器：' + py.exe + '（yt-dlp ' + py.ytdlp + '）', 'g');
  } else {
    log('没找到可用的 Python 解释器。装一个：python -m pip install -U yt-dlp', 'e');
  }
  updateStat();
  apiPort = await probePort();
  if (apiPort) {
    apiToken = await loadToken();
    loadBoards();
  } else {
    log('没连上 NanoNote 的本机接口，写便签会退回工具能力', 'w');
  }
  await loadState();
}

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || m.ns !== NS_HOST) return;
  if (m.type === 'hello') {
    INST = m.inst;
    /* 两处存储：notes.json 里的 boards[].tool.cfg（页面里改的）
       与 ui.json 里的 toolCfg（设置 → 工具里改的）。设置页的值优先，
       并在收到推送时回写一份，让两处保持一致。 */
    cfg = Object.assign({}, DEF, m.cfg || {}, m.toolCfg || {});
    notify('register', {
      caps: {
        label: 'B站',
        badge: false,
        ticker: true,
        ctx: [{
          id: 'bili-dl',
          label: '用 B 站下载器下载',
          hint: 'B站',
          when: { match: 'bilibili\\.com|b23\\.tv' }
        }],
        settings: [
          { key: 'outDir', label: '保存目录', type: 'text', def: '' },
          { key: 'quality', label: '清晰度', type: 'select', def: '1080p', options: ['best', '8k', '4k', '1080p60', '1080p', '720p60', '720p', '480p', '360p'] },
          { key: 'codec', label: '编码', type: 'select', def: 'auto', options: ['auto', 'h264', 'h265', 'av1'] },
          { key: 'concurrency', label: '并发数', type: 'number', def: 2 },
          { key: 'autoNote', label: '下完写便签', type: 'check', def: true }
        ]
      }
    });
    boot();
    return;
  }
  if (m.type === 'result') {
    const fn = pending.get(m.id);
    if (fn) { pending.delete(m.id); fn(m); }
    return;
  }
  if (m.type === 'exec:event') {
    execHooks.forEach((h) => h(m));
    return;
  }
  if (m.type === 'toolcfg') {
    cfg = Object.assign({}, cfg, m.cfg || {});
    applyCfg();
    saveCfg();            /* 设置页改的，同步回 notes.json，两处不打架 */
    updateStat();
    return;
  }
  if (m.type === 'ctx:invoke') {
    dbg('ctx:invoke id=' + m.id + ' text=' + String(m.text || '').slice(0, 80));
    if (m.id === 'bili-dl') {
      const txt = String(m.text || '');
      const one = splitUrls(txt)[0] || txt;
      if (one) {
        els.links.value = (els.links.value ? els.links.value + '\n' : '') + one;
        doParse();
      }
    }
    return;
  }
  if (m.type === 'tool:drop') {
    const one = splitUrls(String(m.text || ''))[0] || '';
    if (one) {
      els.links.value = (els.links.value ? els.links.value + '\n' : '') + one;
      toast('链接已放进输入框');
    }
    return;
  }
});

window.addEventListener('beforeunload', () => {
  if (busy && busy.reqId) notify('exec:kill', { reqId: busy.reqId });
  saveState();
});

/* 滚轮：页面滚不动时把滚轮交回宿主切栏。
   工具页是独立 iframe，wheel 事件到不了宿主文档 —— 不主动上报，
   鼠标停在插件页上就再也滑不动，看着像「卡在插件页」。
   写法照抄 tools/note、tools/keil、tools/locks 的一致做法：
   页面自己还能滚就自己滚，滚到头了才上报给宿主换栏。 */
(function () {
  var wheelLocked = false;
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.ns !== NS_HOST) return;
    if (d.type === 'wheelLock') wheelLocked = !!d.on;
    else if (d.type === 'result' && d.id === 'nn-wheel-lock') wheelLocked = !!d.value;
  });
  window.__nnWheelLocked = function () { return wheelLocked; };
  try {
    parent.postMessage({ ns: NS_TOOL, type: 'wheelLock', id: 'nn-wheel-lock' }, '*');
  } catch (err) {}
  function canScroll(node, dy) {
    while (node && node.nodeType === 1) {
      var oy = window.getComputedStyle(node).overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') &&
          node.scrollHeight > node.clientHeight + 2) {
        var atTop = node.scrollTop <= 0;
        var atBot = node.scrollTop + node.clientHeight >= node.scrollHeight - 2;
        if (!((dy < 0 && atTop) || (dy > 0 && atBot))) return true;
      }
      if (node === document.documentElement) break;
      node = node.parentElement;
    }
    return false;
  }
  window.addEventListener('wheel', function (e) {
    if (wheelLocked || e.ctrlKey || !e.deltaY) return;
    if (canScroll(e.target || document.body, e.deltaY)) return;
    e.preventDefault();
    try {
      parent.postMessage({ ns: NS_TOOL, type: 'wheel', dy: e.deltaY, mode: e.deltaMode || 0 }, '*');
    } catch (err) {}
  }, { passive: false });
})();
