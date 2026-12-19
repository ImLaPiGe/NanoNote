/* ====================================================================
 *  压制工坊 · NanoNote 工具页
 *
 *  把「番剧 mkv → 720p H.264 MP4（烧硬字幕）+ 守护进程监测新文件」
 *  这件事包成一个页面：选目录 → 生成配置 → 干跑清单 → 启动/停止守护 → 验收。
 *  真正的压制逻辑一行没动，全部交给外面的 auto_encode_watcher.py。
 *
 *  iframe 里没有 Node / fs / process，凡是页面之外的事一律 postMessage 请宿主代劳。
 *  协议见 tools/_docs/插件开发.md，后端就是那份已经跑通的 watcher 脚本。
 * ==================================================================== */
'use strict';

const NS_TOOL = 'nanonote:tool';
const NS_HOST = 'nanonote:host';

let INST = '';
let SEQ = 0;
const pending = new Map();
const execHooks = [];

const DEF = {
  src: '',
  out: '',
  name: '',
  script: 'C:\\Users\\Administrator\\Desktop\\WORKDSH\\auto_encode_watcher.py',
  cq: 20,
  threads: 8,
  nvdec: true,
  autoscroll: true
};
let cfg = Object.assign({}, DEF);

const PYENV = { PYTHONIOENCODING: 'utf-8', PYTHONUNBUFFERED: '1', PYTHONUTF8: '1' };

let py = null;              // { exe, pyw }
let fgReq = '';             // 前台进程（干跑 / 验收）的 reqId
let busyKind = '';          // '' | 'list' | 'verify'
let tickTimer = 0;
let active = true;
let rows = [];              // 清单
let daemonPid = 0;
let doneCount = 0;
let totalMkv = 0;
let lastPercent = -1;
let tailText = '';
let logEmpty = true;

let scanMap = new Map();     // 源文件全路径（小写）→ 体检结果
let scanAt = 0;              // 体检时间戳
let pvFile = '';             // 当前预览的文件
let pvTime = 0;              // 当前预览的时间（秒）
let pvCues = [];             // 这一集的全部对白开始时间
let pvIdx = -1;              // 当前停在第几句
let pvBusy = false;

const $ = (id) => document.getElementById(id);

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

/* ---------------- 路径 ---------------- */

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

/* 用户从资源管理器复制来的路径常带引号和尾空格 */
function clean(p) {
  return String(p == null ? '' : p).trim().replace(/^["']+|["']+$/g, '').trim();
}

function noSlash(p) {
  return String(p || '').replace(/[\\/]+$/, '');
}

function join(a, b) {
  return noSlash(a) + '\\' + String(b).replace(/^[\\/]+/, '');
}

function srcDir() { return clean($('src').value); }

function outDir() {
  const o = clean($('out').value);
  if (o) return o;
  const s = srcDir();
  return s ? join(s, '_MP4') : '';
}

function jobPath() {
  const r = nnRoot();
  return r ? r + '\\data\\encode\\job.json' : '';
}

function logPath() { return outDir() ? join(outDir(), '_logs\\watcher.log') : ''; }
function lockPath() { return outDir() ? join(outDir(), '_watcher.lock') : ''; }
function statePath() { return outDir() ? join(outDir(), '_state.json') : ''; }

/* ---------------- 子进程 ---------------- */

function runCommand(opt) {
  const reqId = 'enc-' + Date.now().toString(36) + '-' + (++SEQ);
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
        finish({ code: null, text: text, timeout: true, err: 'timeout' });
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
        finish({ code: m.code, text: text, ms: m.ms });
      }
    };
    execHooks.push(hook);
    if (opt.onStart) opt.onStart(reqId);
    call('exec', {
      reqId: reqId,
      cmd: opt.cmd,
      args: opt.args || [],
      cwd: opt.cwd,
      env: opt.env || PYENV,
      shell: false,
      encoding: 'utf8'
    }, 30000).then((r) => {
      const rr = resultOf(r);
      if (!rr.ok) finish({ code: null, text: text + '\n' + rr.error, err: rr.error });
    });
  });
}

/* ---------------- 找 python ---------------- */

async function ensurePy() {
  if (py) return py;

  const probe = ['-c', 'import sys;print("OK|"+sys.executable)'];
  const pick = (text) => {
    const line = String(text || '').split(/\r?\n/).filter((l) => l.indexOf('OK|') === 0)[0] || '';
    return line ? line.slice(3).trim() : '';
  };

  const tryExe = async (exe) => {
    const r = await runCommand({ cmd: exe, args: probe, timeout: 20000 });
    if (r.code !== 0) return null;
    const real = pick(r.text);
    if (!real) return null;
    const pyw = real.replace(/python\.exe$/i, 'pythonw.exe');
    const st = resultOf(await call('fs:stat', { path: pyw }));
    return { exe: real, pyw: (st.ok && st.value && st.value.ok) ? pyw : real };
  };

  let got = await tryExe('python');
  if (got) { py = got; return py; }

  const cands = [];
  const w = await runCommand({ cmd: 'where', args: ['python'], timeout: 12000 });
  String(w.text || '').split(/\r?\n/).forEach((s) => {
    s = s.trim();
    if (/\.exe$/i.test(s) && cands.indexOf(s) < 0) cands.push(s);
  });

  let env = {};
  try { env = await call('env:info'); } catch (e) {}
  const home = String((env && env.userProfile) || '');
  const local = String((env && env.localAppData) || '');
  ['anaconda3\\python.exe', 'miniconda3\\python.exe',
   'AppData\\Local\\Programs\\Python\\Python313\\python.exe'].forEach((n) => {
    [home, local].forEach((b) => {
      if (!b) return;
      const p = noSlash(b) + '\\' + n;
      if (cands.indexOf(p) < 0) cands.push(p);
    });
  });

  for (const exe of cands) {
    got = await tryExe(exe);
    if (got) { py = got; log('解释器: ' + got.exe, 'g'); return py; }
  }
  return null;
}

/* ---------------- 文件小工具 ---------------- */

async function readText(path) {
  if (!path) return '';
  const r = resultOf(await call('fs:read', { path: path }));
  if (!r.ok) return '';
  const v = r.value || {};
  return v.ok ? String(v.text || '') : '';
}

async function exists(path) {
  const r = resultOf(await call('fs:stat', { path: path }));
  return !!(r.ok && r.value && r.value.ok);
}

async function isDir(path) {
  const r = resultOf(await call('fs:stat', { path: path }));
  return !!(r.ok && r.value && r.value.ok && r.value.dir);
}

async function writeText(path, text) {
  const r = resultOf(await call('fs:write', { path: path, text: text }));
  return !!(r.ok && r.value && r.value.ok);
}

/* 递归列目录（fs:list 只给一层），深度与条数都设上限 */
async function walk(dir, depth, hit) {
  if (depth < 0) return;
  const r = resultOf(await call('fs:list', { dir: dir }));
  if (!r.ok || !r.value || r.value.ok === false) return;
  const items = (r.value.items || []);
  for (const it of items) {
    if (it.dir) {
      if (it.name === '_work' || it.name.startsWith('.')) continue;
      await walk(it.path, depth - 1, hit);
    } else if (hit(it)) {
      return true;
    }
  }
  return false;
}

/* ---------------- 配置读写 ---------------- */

function formState() {
  return {
    src: clean($('src').value),
    out: clean($('out').value),
    name: clean($('name').value),
    script: clean($('script').value),
    cq: Number($('cq').value) || 20,
    threads: Number($('threads').value) || 8,
    nvdec: !!$('nvdec').checked,
    autoscroll: !!$('autoscroll').checked
  };
}

function saveForm() {
  cfg = Object.assign(cfg, formState());
  notify('config', { cfg: cfg });
}

function applyForm(c) {
  $('src').value = c.src || '';
  $('out').value = c.out || '';
  $('name').value = c.name || '';
  $('script').value = c.script || DEF.script;
  $('cq').value = c.cq || 20;
  $('threads').value = c.threads || 8;
  $('nvdec').checked = c.nvdec !== false;
  $('autoscroll').checked = c.autoscroll !== false;
}

/* 生成 watcher 的配置：字段与已经验证过的 config_fma.json 一一对应，
   720p / CQ20 / 8 线程 / NVDEC / 烧硬字幕都是默认值，只把 CQ、线程、硬解开放出来。 */
function jobObject() {
  const f = formState();
  const n = Math.max(1, Math.min(32, f.threads));
  return {
    name: f.name || 'encode',
    src: f.src,
    out: f.out || (f.src ? join(f.src, '_MP4') : ''),
    cpu_threads: n,
    cpu_affinity: n,
    stable_secs: 20,
    poll_secs: 10,
    sub_wait_secs: 900,
    max_retry: 2,
    cq: Math.max(14, Math.min(32, f.cq)),
    maxrate: '3500k',
    bufsize: '7000k',
    audio_51: '384k',
    audio_stereo: '224k',
    size: [1280, 720],
    use_nvdec: f.nvdec,
    dur_tolerance: 3.0
  };
}

async function saveJob(silent) {
  const f = formState();
  if (!f.src) { toast('先选源目录'); return null; }
  if (!(await isDir(f.src))) { toast('源目录不存在'); log('源目录不存在: ' + f.src, 'e'); return null; }
  if (!f.script || !(await exists(f.script))) {
    toast('找不到压制脚本');
    log('找不到压制脚本: ' + (f.script || '(空)'), 'e');
    return null;
  }
  const out = f.out || join(f.src, '_MP4');
  const job = jobObject();
  const path = jobPath();
  if (!path) { toast('推不出插件目录'); return null; }
  const ok = await writeText(path, JSON.stringify(job, null, 2) + '\n');
  if (!ok) { toast('写配置失败'); return null; }
  $('logpath').textContent = join(out, '_logs\\watcher.log');
  if (!silent) log('配置已写入 ' + path, 'g');
  return path;
}

/* ---------------- 界面 ---------------- */

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function lineClass(t) {
  if (/失败|错误|error|Error|Traceback|not found|拒绝/.test(t)) return 'e';
  if (/警告|WARN|warn|降级/.test(t)) return 'w';
  if (/完成 \(|全部|通过|OK/.test(t)) return 'g';
  if (/开始:|入队|守护运行/.test(t)) return 'h';
  return '';
}

function renderLog(text) {
  const box = $('log');
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const keep = lines.slice(-400);
  box.innerHTML = keep.map((t) => {
    const c = lineClass(t);
    return c ? '<div class="' + c + '">' + esc(t) + '</div>' : '<div>' + esc(t) + '</div>';
  }).join('');
  if ($('autoscroll').checked) box.scrollTop = box.scrollHeight;
  logEmpty = false;
}

function log(text, cls) {
  const box = $('log');
  if (logEmpty) { box.innerHTML = ''; logEmpty = false; }
  const d = document.createElement('div');
  if (cls) d.className = cls;
  d.textContent = String(text);
  box.appendChild(d);
  while (box.childNodes.length > 400) box.removeChild(box.firstChild);
  if ($('autoscroll').checked) box.scrollTop = box.scrollHeight;
}

function pill(kind, text) {
  const el = $('pill');
  el.className = 'pill ' + kind;
  el.textContent = text;
}

function setBusy(kind) {
  busyKind = kind;
  const on = !!kind;
  $('btnList').disabled = on;
  $('btnScan').disabled = on;
  $('btnVerify').disabled = on;
  $('btnStart').disabled = on;
  $('btnSave').disabled = on;
  $('btnStop').disabled = !daemonPid;
  if (kind === 'list') pill('busy', '扫描中…');
  else if (kind === 'scan') pill('busy', '体检中…');
  else if (kind === 'verify') pill('busy', '验收中…');
  else refreshPill();
}

function refreshPill() {
  if (busyKind) return;
  if (daemonPid) pill('run', '守护中 · PID ' + daemonPid);
  else pill('idle', '未启动');
}

function updateProgress(pct) {
  if (typeof pct === 'number' && pct >= 0) lastPercent = pct;
  $('prog').style.width = Math.max(0, Math.min(100, lastPercent)) + '%';
}

function updateCount() {
  const t = totalMkv ? totalMkv : '?';
  $('cnt').textContent = doneCount + ' / ' + t + ' 集';
}

/* 语言徽标：sc 绿 / tc 橙 / 其它红 / 无字幕灰 */
function badgeOf(s) {
  if (!s) return '';
  const lang = s.lang || '';
  const cls = (lang === 'sc') ? 'sc'
    : ((lang === 'tc' || lang === 'mixed') ? 'tc'
      : (lang === 'none' ? 'none' : (s.level === 'warn' ? 'warn' : '')));
  const txt = lang === 'none' ? '无字幕' : (s.langText || '?');
  const tip = [s.warn, s.note, s.subFrom].filter(Boolean).join(' · ');
  return '<span class="lb ' + cls + '" title="' + esc(tip) + '">' + esc(txt) + '</span>';
}

function renderRows() {
  const box = $('items');
  if (!rows.length) {
    box.innerHTML = '<div class="empty">还没有清单。选好源目录后点「干跑清单」，先看看会压哪些、输出到哪。</div>';
    return;
  }
  box.innerHTML = rows.map((r, i) => {
    const sub = r.out ? r.out : '';
    const s = scanMap.get(String(r.full || '').toLowerCase());
    const note = s && s.note ? '<span class="dim"> · ' + esc(s.note) + '</span>' : '';
    const st = r.exists ? '<span class="st ok">已有成品</span>'
      : (r.dur ? '<span class="st">' + r.dur + ' min</span>' : '<span class="st"></span>');
    return '<div class="row" data-i="' + i + '" title="点开预览字幕"><div class="n">' + (i + 1) + '</div>' +
      '<div class="main"><div class="title">' + esc(r.name) + '</div>' +
      '<div class="sub">' + esc(sub) + note + '</div></div>' + badgeOf(s) + st + '</div>';
  }).join('');
  $('listhead').textContent = '清单 ' + rows.length + ' 个'
    + (scanAt ? '（字幕已体检）' : '');
}

function renderWarnBar(items, counts) {
  const bar = $('warnbar');
  const warns = items.filter((x) => x.level === 'warn');
  const infos = items.filter((x) => x.level === 'info');
  const c = counts || { sc: 0, tc: 0, none: 0, other: 0 };
  const stat = '共 ' + items.length + ' 集：简体 ' + c.sc + ' · 繁体/混杂 ' + c.tc + ' · 无软字幕 ' + c.none + ' · 其它 ' + c.other;
  if (!items.length) { bar.hidden = true; return; }
  bar.hidden = false;
  if (!warns.length && !infos.length) {
    bar.className = 'warnbar';
    bar.style.borderColor = '#bfe6cf';
    bar.style.background = '#f1fbf5';
    bar.style.color = '#1f7a45';
    bar.innerHTML = '字幕体检通过 — ' + esc(stat);
    return;
  }
  bar.className = 'warnbar';
  bar.style.borderColor = '';
  bar.style.background = '';
  bar.style.color = '';
  const lines = [];
  if (warns.length) {
    lines.push('<b>⚠ ' + warns.length + ' 集需要留意</b> — ' + esc(stat));
    warns.slice(0, 6).forEach((w) => {
      lines.push('<span class="wi">· ' + esc(w.name) + '：' + esc(w.warn || '') + '</span>');
    });
    if (warns.length > 6) lines.push('<span class="wi">… 还有 ' + (warns.length - 6) + ' 集</span>');
  } else {
    lines.push('<b>没有硬伤</b> — ' + esc(stat));
  }
  if (infos.length) {
    lines.push('<span class="wi">· ' + infos.length + ' 集没有软字幕（多半是硬字幕，画面里已有字）：点清单里任意一集预览确认</span>');
  }
  bar.innerHTML = lines.join('<br>');
}

/* ---------------- 干跑 ---------------- */

async function doList() {
  if (busyKind) return;
  const jp = await saveJob(true);
  if (!jp) return;
  const p = await ensurePy();
  if (!p) { log('找不到 python，检查 PATH 或装个 Python', 'e'); return; }

  const job = jobObject();
  rows = [];
  renderRows();
  logEmpty = true;
  setBusy('list');
  log('干跑：' + job.src, 'h');
  log('  → ' + job.out);

  const r = await runCommand({
    cmd: p.exe,
    args: ['-u', formState().script, '--config', jp, '--list'],
    cwd: pluginDir(),
    timeout: 300000,
    onStart: (id) => { fgReq = id; },
    onChunk: (chunk) => {
      const lines = String(chunk || '').replace(/\r/g, '').split('\n');
      lines.forEach((t) => { if (t.trim()) log(t); });
    }
  });
  fgReq = '';
  setBusy('');

  const text = String(r.text || '');
  const map = new Map();
  const reEnq = /入队 \((\d+(?:\.\d+)?)min\):\s*(.+\.mkv)\s*$/;
  text.replace(/\r/g, '').split('\n').forEach((t) => {
    const m = t.match(reEnq);
    if (m) { map.set(clean(m[2]), m[1]); return; }
    const bare = t.trim();
    if (/^[A-Za-z]:[\\/].*\.mkv$/i.test(bare) && !map.has(bare)) map.set(bare, '');
  });

  const out = job.out;
  for (const full of map.keys()) {
    const name = full.replace(/^.*[\\/]/, '');
    rows.push({
      name: name,
      dur: map.get(full),
      full: full,
      out: join(out, name.replace(/\.mkv$/i, '.mp4')),
      exists: await exists(join(out, name.replace(/\.mkv$/i, '.mp4')))
    });
  }
  renderRows();

  if (r.timeout) { log('扫描超时', 'e'); toast('扫描超时'); }
  else if (r.code !== 0) { log('干跑退出码 ' + r.code + '，看上面的输出', 'e'); }
  else {
    log('干跑结束：' + rows.length + ' 个待处理' + (rows.length ? '（已存在的会跳过）' : ''), 'g');
  }
  if (rows.length) { totalMkv = rows.length; }
  await refreshStatus();
}

/* ---------------- 字幕体检 / 预览 ----------------
   都交给 preview.py（只读）：--scan 摸底，--file 出一张「字幕烧进画面」的图。
   字幕解析复用 watcher 的 find_external_ass / pick_embedded_sub，
   所以预览里看到的字幕就是真压时会烧上去的那一条。 */

function pvScript() { return join(pluginDir(), 'preview.py'); }

function pickMarker(text, marker) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const t = lines[i].trim();
    if (t.indexOf(marker) === 0) {
      try { return JSON.parse(t.slice(marker.length)); } catch (e) { return null; }
    }
  }
  return null;
}

async function doScan() {
  if (busyKind) return;
  const jp = await saveJob(true);
  if (!jp) return;
  const p = await ensurePy();
  if (!p) { log('找不到 python，检查 PATH 或装个 Python', 'e'); return; }
  if (!(await exists(pvScript()))) { log('缺少 preview.py', 'e'); toast('缺少 preview.py'); return; }

  setBusy('scan');
  log('字幕体检：' + srcDir(), 'h');
  const r = await runCommand({
    cmd: p.exe,
    args: ['-u', pvScript(), '--config', jp, '--script', formState().script, '--scan'],
    cwd: pluginDir(),
    timeout: 600000,
    onStart: (id) => { fgReq = id; }
  });
  fgReq = '';
  setBusy('');

  const res = pickMarker(r.text, '@@SCAN@@');
  if (!res || !res.ok) {
    log('体检失败：' + ((res && res.error) || r.text || '').toString().slice(-300), 'e');
    toast('体检失败');
    return;
  }

  scanAt = Date.now();
  scanMap = new Map();
  const items = res.items || [];
  items.forEach((it) => {
    if (it.file) scanMap.set(String(it.file).toLowerCase(), it);
  });

  /* 只体检还没干跑过：顺手把清单也建起来 */
  if (!rows.length) {
    const out = jobObject().out;
    rows = items.map((it) => ({
      name: it.name,
      dur: it.dur ? (it.dur / 60).toFixed(1) : '',
      full: it.file,
      out: join(out, String(it.name).replace(/\.mkv$/i, '.mp4')),
      exists: false
    }));
  }
  renderRows();
  renderWarnBar(items, res.counts);

  const c = res.counts || {};
  log('体检完成：' + items.length + ' 集 — 简体 ' + (c.sc || 0) + ' / 繁体 ' + (c.tc || 0)
    + ' / 无软字幕 ' + (c.none || 0) + ' / 其它 ' + (c.other || 0),
    (res.warns || []).length ? 'w' : 'g');
  (res.warns || []).forEach((w) => log('  ⚠ ' + w.name + '：' + w.warn, 'w'));
  toast((res.warns || []).length ? ('发现 ' + res.warns.length + ' 个要注意的字幕问题') : '字幕体检通过');

  /* 别让「体检」和「干跑」两套清单打架：都体检过了就按体检结果给每行补上成品状态 */
  for (const r2 of rows) {
    if (!r2.exists) r2.exists = await exists(r2.out);
  }
  renderRows();
}

function fmtTime(t) {
  t = Math.max(0, Math.floor(Number(t) || 0));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const p2 = (n) => (n < 10 ? '0' + n : '' + n);
  return p2(h) + ':' + p2(m) + ':' + p2(s);
}

function parseTime(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return -1;
  const m = s.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?$/);
  if (m) {
    return m[3] !== undefined
      ? (+m[1]) * 3600 + (+m[2]) * 60 + (+m[3])
      : (+m[1]) * 60 + (+m[2]);
  }
  const n = Number(s);
  return isFinite(n) ? n : -1;
}

function hexToDataUrl(hex, mime) {
  let bin = '';
  for (let i = 0; i + 1 < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.substr(i, 2), 16));
  }
  return 'data:' + mime + ';base64,' + btoa(bin);
}

function mmsg(kind, text) {
  const el = $('mmsg');
  if (!text) { el.className = 'mmsg'; el.textContent = ''; return; }
  el.className = 'mmsg show ' + kind;
  el.textContent = text;
}

async function openPreview(full, tSec) {
  const p = await ensurePy();
  if (!p) { toast('找不到 python'); return; }
  const jp = jobPath();
  if (!jp || !(await exists(jp))) { toast('先保存配置'); return; }

  pvFile = full;
  $('modal').hidden = false;
  $('mtitle').textContent = String(full).replace(/^.*[\\/]/, '');
  mmsg('info', '正在出图…');
  $('mimg').removeAttribute('src');

  /* 固定一个文件名，反复预览只覆盖这一张，不在 data 目录里堆垃圾 */
  const out = join(nnRoot(), 'data\\encode\\pv.jpg');
  const args = ['-u', pvScript(), '--config', jp, '--script', formState().script,
    '--file', full, '--out', out];
  if (typeof tSec === 'number' && tSec >= 0) args.push('--time', String(tSec));

  const r = await runCommand({ cmd: p.exe, args: args, cwd: pluginDir(), timeout: 180000 });
  const res = pickMarker(r.text, '@@PREVIEW@@');
  if (!res) {
    mmsg('err', '预览失败：' + String(r.text || '').slice(-200));
    return;
  }
  pvTime = Number(res.time) || 0;
  pvCues = (res.cues || []).map((x) => x.t);
  pvIdx = -1;
  for (let i = 0; i < pvCues.length; i++) {
    if (Math.abs(pvCues[i] - pvTime) < 1.2) { pvIdx = i; break; }
  }
  $('mtime').value = fmtTime(pvTime);
  $('mwhere').textContent = '第 ' + (pvIdx >= 0 ? (pvIdx + 1) : '-') + ' / ' + (res.cueCount || 0) + ' 句'
    + ' · ' + (res.kind === 'none' ? '无软字幕' : (res.kind === 'external' ? '外挂' : '内嵌'));

  if (!res.ok) {
    mmsg('err', '出图失败：' + (res.error || '未知原因'));
    return;
  }
  if (res.lang === 'tc' || res.lang === 'mixed') {
    mmsg('warn', '⚠ 字幕不是简体（' + (res.langText || '') + '，繁体 ' + res.trad + ' 字 / 简体 ' + res.simp + ' 字）—— 压出来就是这个样子');
  } else if (res.kind === 'none') {
    mmsg('warn', res.notice || '这一集没有软字幕 / 外挂字幕，不会被烧字幕');
  } else if (res.lang === 'unknown' || res.lang === 'ja' || res.lang === 'other') {
    mmsg('warn', '字幕语言：' + (res.langText || '?') + '，建议肉眼核对这一帧');
  } else {
    mmsg('info', '字幕来源：' + (res.subFrom || '') + (res.langText ? '（' + res.langText + '）' : ''));
  }

  /* 图片走 fs:read(hex) 转 data URL，不走文件路径（iframe 里没有 file:// 权限） */
  const rd = resultOf(await call('fs:read', { path: out, encoding: 'hex' }, 30000));
  if (!rd.ok || !rd.value || rd.value.ok === false) {
    mmsg('err', '图读不出来：' + (rd.error || ''));
    return;
  }
  try {
    $('mimg').src = hexToDataUrl(String(rd.value.text || ''), 'image/jpeg');
  } catch (e) {
    mmsg('err', '图解码失败');
    return;
  }
  $('mfoot').textContent = '时间 ' + fmtTime(pvTime) + ' / 全片 ' + fmtTime(res.dur || 0)
    + ' · 字幕文件 ' + (res.ass || '无')
    + (res.fonts ? ' · 字体目录 ' + res.fonts : '');
}

function closePreview() {
  $('modal').hidden = true;
  $('mimg').removeAttribute('src');
  pvFile = '';
}

async function pvNext() {
  if (!pvFile) return;
  if (!pvCues.length) { toast('这一集没有软字幕，按对白跳不了；手填时间吧'); return; }
  let i = pvIdx + 1;
  if (i >= pvCues.length) i = 0;
  pvIdx = i;
  await openPreview(pvFile, pvCues[i] + 0.5);
}



/* ---------------- 守护进程 ---------------- */

async function readLock() {
  const t = clean(await readText(lockPath()));
  const pid = parseInt(t, 10);
  return isNaN(pid) ? 0 : pid;
}

async function pidAlive(pid) {
  if (!pid) return false;
  const r = await runCommand({ cmd: 'tasklist', args: ['/FI', 'PID eq ' + pid, '/NH'], timeout: 12000 });
  return String(r.text || '').indexOf(String(pid)) >= 0;
}

async function doStart() {
  if (busyKind) return;
  const jp = await saveJob(true);
  if (!jp) return;

  const old = await readLock();
  if (old && await pidAlive(old)) {
    daemonPid = old;
    refreshPill();
    toast('已经在跑了（PID ' + old + '）');
    log('已有实例在运行，PID ' + old + '，不重复启动', 'w');
    await refreshStatus();
    return;
  }

  const p = await ensurePy();
  if (!p) { log('找不到 python', 'e'); return; }

  const job = jobObject();
  daemonPid = 0;
  log('启动守护：' + (p.pyw || p.exe), 'h');
  log('  src = ' + job.src);
  log('  out = ' + job.out);

  /* persist: 关掉 NanoNote 也继续压；代价是收不到它的 stdout，
     所以进度一律以 out\_logs\watcher.log 为准（这个脚本本来就会写日志）。 */
  const r = await call('exec', {
    reqId: 'enc-daemon-' + Date.now().toString(36),
    cmd: p.pyw || p.exe,
    args: [formState().script, '--config', jp],
    cwd: pluginDir(),
    env: PYENV,
    shell: false,
    persist: true
  }, 30000);
  const rr = resultOf(r);
  if (!rr.ok) { log('启动失败: ' + rr.error, 'e'); toast('启动失败'); return; }

  await sleep(4000);
  const pid = await readLock();
  if (pid && await pidAlive(pid)) {
    daemonPid = pid;
    pill('run', '守护中 · PID ' + pid);
    log('守护进程已起来，PID ' + pid + '（日志 2 秒刷一次）', 'g');
    toast('守护已启动');
    startTick();
    await refreshStatus();
  } else {
    log('没等到 lock 文件，可能启动即退出了，看下面的日志', 'w');
    await refreshStatus();
  }
}

async function doStop() {
  const pid = daemonPid || await readLock();
  if (!pid) { toast('没有在跑的实例'); return; }
  log('停止守护 PID ' + pid, 'w');
  await runCommand({ cmd: 'taskkill', args: ['/PID', String(pid), '/T', '/F'], timeout: 20000 });
  await sleep(600);
  if (await pidAlive(pid)) {
    log('PID ' + pid + ' 还在，可能权限不够', 'e');
  } else {
    log('已停止', 'g');
  }
  daemonPid = 0;
  lastPercent = -1;
  updateProgress(0);
  try { await call('fs:write', { path: lockPath(), text: '' }); } catch (e) {}
  refreshPill();
  $('btnStop').disabled = true;
  startTick();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/* ---------------- 状态刷新 ---------------- */

let countAt = 0;

/* 源目录里有多少 mkv、输出目录里有多少成品：数文件要走 fs:list，
   别每个 tick 都数一遍，隔 8 秒以上才重数。 */
async function recount(force) {
  const now = Date.now();
  if (!force && now - countAt < 8000) return;
  countAt = now;
  const s = srcDir();
  if (s && await isDir(s)) {
    let n = 0;
    await walk(s, 4, (it) => {
      if (/\.mkv$/i.test(it.name)) n++;
      return false;
    });
    if (n) totalMkv = n;
  }
  const o = outDir();
  if (o && await isDir(o)) {
    let m = 0;
    await walk(o, 4, (it) => {
      if (/\.mp4$/i.test(it.name) && !/\.part\.mp4$/i.test(it.name)) m++;
      return false;
    });
    doneCount = Math.max(doneCount, m);
  }
  updateCount();
}

async function refreshStatus() {
  try {
    const pid = await readLock();
    daemonPid = (pid && await pidAlive(pid)) ? pid : 0;
    refreshPill();
    $('btnStop').disabled = !daemonPid;

    let fail = 0;
    let done = 0;
    if (statePath()) {
      const st = await readText(statePath());
      if (st) {
        try {
          const o = JSON.parse(st);
          done = (o.done || []).length;
          fail = Object.keys(o.failed || {}).length;
          if (done) doneCount = Math.max(doneCount, done);
        } catch (e) {}
      }
    }

    await recount(false);

    if (fail) $('stat').textContent = '失败 ' + fail + ' 个，看日志';
    else if (daemonPid) $('stat').textContent = '守护中，新文件会自动入队';
    else if (doneCount) $('stat').textContent = '已停，成品 ' + doneCount + ' 个';
    else $('stat').textContent = '选好目录点「干跑清单」';

    await tailLog();
  } catch (e) {
    /* 状态刷新失败不吵用户 */
  }
}

async function tailLog() {
  const lp = logPath();
  if (!lp) return;
  if (busyKind) return;
  const t = await readText(lp);
  if (!t) return;
  const lines = t.replace(/\r/g, '').split('\n');
  const tail = lines.slice(-260).join('\n');
  if (tail === tailText) return;
  tailText = tail;
  renderLog(tail);

  const prog = [...lines].reverse().find((l) => /进度\s+[\d.]+\/[\d.]+\s+min/.test(l));
  if (prog) {
    const m = prog.match(/\((\d+)%\)/);
    if (m) updateProgress(Number(m[1]));
  }
  const doneLines = lines.filter((l) => /完成 \(/.test(l)).length;
  if (doneLines > doneCount) { doneCount = doneLines; updateCount(); }
  if (!daemonPid && totalMkv && doneCount >= totalMkv) updateProgress(100);
}

let tickN = 0;

/* 2 秒一次：光读日志；每 10 秒顺带核一次 PID / 计数（tasklist 要起进程，别每 2 秒起一次）。 */
function startTick() {
  if (tickTimer) return;
  tickTimer = setInterval(() => {
    if (!active) return;
    tickN++;
    if (tickN % 5 === 0) refreshStatus();
    else tailLog();
  }, 2000);
}

window.nnSetActive = (on) => {
  active = !!on;
  if (on) refreshStatus();
};

/* ---------------- 验收 ---------------- */

async function doVerify() {
  if (busyKind) return;
  const f = formState();
  if (!f.src || !(await isDir(f.src))) { toast('先选源目录'); return; }
  const out = f.out || join(f.src, '_MP4');
  if (!(await isDir(out))) { toast('输出目录还不存在'); return; }
  const p = await ensurePy();
  if (!p) { log('找不到 python', 'e'); return; }
  const vp = join(pluginDir(), 'verify.py');
  if (!(await exists(vp))) { log('缺少 verify.py', 'e'); return; }

  logEmpty = true;
  setBusy('verify');
  log('验收：' + f.src, 'h');
  const r = await runCommand({
    cmd: p.exe,
    args: ['-u', vp, '--src', f.src, '--out', out],
    cwd: pluginDir(),
    timeout: 900000,
    onStart: (id) => { fgReq = id; },
    onChunk: (chunk) => {
      String(chunk || '').replace(/\r/g, '').split('\n').forEach((t) => { if (t.trim()) log(t); });
    }
  });
  fgReq = '';
  setBusy('');
  if (r.timeout) log('验收超时', 'e');
  else if (r.code === 0) { log('验收通过', 'g'); toast('验收通过'); }
  else { log('验收发现问题，见上表', 'e'); toast('验收未通过'); }
  await refreshStatus();
}

/* ---------------- 宿主消息 ---------------- */

window.addEventListener('message', (e) => {
  const m = e.data;
  if (!m || m.ns !== NS_HOST) return;

  if (m.type === 'result') {
    if (pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    return;
  }
  if (m.type === 'exec:event') {
    for (let i = execHooks.length - 1; i >= 0; i--) {
      try { execHooks[i](m); } catch (err) {}
    }
    return;
  }
  if (m.type === 'hello') {
    INST = m.inst;
    cfg = Object.assign({}, DEF, m.cfg || {});
    if (m.toolCfg) Object.assign(cfg, m.toolCfg);
    applyForm(cfg);

    notify('register', {
      caps: {
        label: '压制',
        badge: false,
        ctx: [{ id: 'src', label: '设为压制源目录', hint: '压制工坊', when: { kind: 'file' } }]
      }
    });
    log('就绪。选源目录 → 干跑清单 → 启动守护。');
    initOnce();
    return;
  }
  if (m.type === 'config') {
    cfg = Object.assign(cfg, m.cfg || {});
    if (!$('src').value) applyForm(cfg);
    return;
  }
  if (m.type === 'toolcfg') {
    Object.assign(cfg, m.cfg || {});
    return;
  }
  if (m.type === 'ctx:invoke') {
    if (m.id === 'src') {
      const p = clean(m.text);
      if (p) {
        $('src').value = p;
        if (!$('out').value) $('out').value = join(p, '_MP4');
        saveForm();
        toast('源目录已设为 ' + p);
      }
    }
  }
});

let inited = false;
async function initOnce() {
  if (inited) return;
  inited = true;
  startTick();
  await refreshStatus();
  if (daemonPid) {
    log('发现正在运行的实例（PID ' + daemonPid + '），已接上日志', 'g');
  }
}

/* ---------------- 绑定 ---------------- */

function bind() {
  $('btnSrc').onclick = async () => {
    const r = await call('dialog:open', { mode: 'dir' });
    if (r && r.ok && r.value && r.value.ok && r.value.path) {
      $('src').value = r.value.path;
      if (!$('out').value) $('out').value = join(r.value.path, '_MP4');
      if (!$('name').value) $('name').value = String(r.value.path).replace(/^.*[\\/]/, '');
      saveForm();
    }
  };
  $('btnOut').onclick = async () => {
    const r = await call('dialog:open', { mode: 'dir', defaultPath: outDir() });
    if (r && r.ok && r.value && r.value.ok && r.value.path) {
      $('out').value = r.value.path;
      saveForm();
    }
  };
  $('btnScript').onclick = async () => {
    const r = await call('dialog:open', {
      mode: 'file',
      filters: [{ name: 'Python 脚本', extensions: ['py'] }],
      defaultPath: clean($('script').value)
    });
    if (r && r.ok && r.value && r.value.ok && r.value.path) {
      $('script').value = r.value.path;
      saveForm();
    }
  };
  $('btnSave').onclick = async () => { if (await saveJob(false)) { toast('已保存'); saveForm(); } };
  $('btnList').onclick = doList;
  $('btnScan').onclick = doScan;
  $('btnStart').onclick = doStart;
  $('btnStop').onclick = doStop;
  $('btnVerify').onclick = doVerify;

  /* 清单行 → 预览这一集的字幕 */
  $('items').addEventListener('click', (e) => {
    const row = e.target.closest ? e.target.closest('.row') : null;
    if (!row) return;
    const i = Number(row.getAttribute('data-i'));
    const r = rows[i];
    if (!r || !r.full) return;
    openPreview(r.full, -1);     // -1 = 自动落到第一句对白
  });

  $('mclose').onclick = closePreview;
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closePreview(); });
  $('mgo').onclick = () => {
    const t = parseTime($('mtime').value);
    if (t < 0) { toast('时间格式：hh:mm:ss 或 mm:ss'); return; }
    if (pvFile) openPreview(pvFile, t);
  };
  $('mnext').onclick = pvNext;
  $('mtime').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('mgo').click(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('modal').hidden) closePreview();
  });
  $('btnOpen').onclick = async () => {
    const o = outDir();
    if (!o) { toast('先选源目录'); return; }
    const r = await call('open:path', { path: o });
    if (!(r && r.ok && r.value !== false)) toast('路径不存在或打不开');
  };
  $('btnClear').onclick = () => {
    $('log').innerHTML = '';
    logEmpty = true;
    tailText = '';
  };

  ['src', 'out', 'name', 'script', 'cq', 'threads'].forEach((id) => {
    $(id).addEventListener('change', saveForm);
  });

  /* 换源目录 → 上一份体检结果作废，别拿旧徽标误导 */
  $('src').addEventListener('change', () => {
    scanMap = new Map();
    scanAt = 0;
    renderWarnBar([], null);
    if (rows.length) renderRows();
  });
  ['nvdec', 'autoscroll'].forEach((id) => {
    $(id).addEventListener('change', saveForm);
  });
}

bind();

window.addEventListener('beforeunload', () => {
  try {
    if (fgReq) notify('exec:kill', { reqId: fgReq });
  } catch (e) {}
});
