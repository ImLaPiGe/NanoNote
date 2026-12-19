'use strict';

/* Keil 工具
 *   最近工程：递归扫描一个根目录里的 *.uvprojx，按修改时间排，点一下用系统默认程序打开。
 *   批量加文件：读 .uvprojx 的 XML 文本，在目标 <Group> 末尾插 <File> 节点。
 *   插入走文本级改写而不是 DOM 序列化 —— 序列化会把整份工程重排，Keil 里看着乱。
 */

const NS_TOOL = 'nanonote:tool';
const NS_HOST = 'nanonote:host';

let INST = '';
let SEQ = 0;
const pending = new Map();
let cfg = {};
let alive = true;
let root = '';
let projects = [];
let project = null;      // { path, text, groups: [{ name, count }] }
let pickedFiles = [];

const $ = (id) => document.getElementById(id);

function call(type, data, timeoutMs) {
  return new Promise((resolve) => {
    const id = 'c' + (++SEQ);
    const t = setTimeout(() => { if (pending.delete(id)) resolve({ ok: false, error: 'timeout' }); }, timeoutMs || 15000);
    pending.set(id, (v) => { clearTimeout(t); resolve(v); });
    parent.postMessage(Object.assign({ ns: NS_TOOL, type, id, inst: INST }, data || {}), '*');
  });
}

function pushcfg(patch) {
  cfg = Object.assign({}, cfg, patch);
  parent.postMessage({ ns: NS_TOOL, type: 'config', inst: INST, cfg: patch }, '*');
}

function say(text) { $('msg').textContent = text || ''; }

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return s + ' 秒前';
  if (s < 3600) return Math.round(s / 60) + ' 分钟前';
  if (s < 86400) return Math.round(s / 3600) + ' 小时前';
  return Math.round(s / 86400) + ' 天前';
}

/* ---------------- 最近工程 ---------------- */

const SKIP = /^(\.git|\.svn|node_modules|object|objects|listings|output|bin|build|\.vscode)$/i;

async function scanDir(dir, depth, out) {
  if (depth < 0 || out.length > 400) return;
  const r = await call('fs:list', { dir });
  if (!r || !r.ok) return;
  for (const it of r.items || []) {
    if (it.dir) {
      if (SKIP.test(it.name)) continue;
      await scanDir(it.path, depth - 1, out);
    } else if (/\.uvprojx?$/i.test(it.name)) {
      out.push({ path: it.path, name: it.name.replace(/\.uvprojx?$/i, ''), mtime: it.mtime, dir: dir });
    }
  }
}

async function scan() {
  const d = ($('root').value || '').trim();
  if (!d) { say('先选根目录'); return; }
  root = d;
  pushcfg({ root: d });
  say('扫描中…');
  const found = [];
  await scanDir(d, 5, found);
  found.sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
  projects = found.slice(0, 40);
  say('找到 ' + found.length + ' 个工程' + (found.length > 40 ? '（只列最近 40）' : ''));
  renderRecent();
}

function renderRecent() {
  const list = $('list');
  list.replaceChildren();
  if (!projects.length) { list.appendChild(el('div', 'hint', '没有找到 .uvprojx')); return; }
  projects.forEach((p) => {
    const row = el('div', 'item');
    row.appendChild(el('span', 'nm', p.name));
    row.appendChild(el('span', 'sub', ago(p.mtime) + ' · ' + p.dir));
    const go = el('button', 'act go', '打开');
    go.addEventListener('click', () => call('open:path', { path: p.path }));
    row.appendChild(go);
    const loc = el('button', 'act go', '定位');
    loc.addEventListener('click', () => call('open:path', { path: p.dir }));
    row.appendChild(loc);
    list.appendChild(row);
  });
}

/* ---------------- 批量加文件 ---------------- */

function parseGroups(text) {
  const out = [];
  const re = /<Group\b[\s\S]*?<\/Group>/g;
  let m;
  while ((m = re.exec(text))) {
    const block = m[0];
    const nm = /<GroupName>([\s\S]*?)<\/GroupName>/.exec(block);
    const files = (block.match(/<File>/g) || []).length;
    out.push({ name: nm ? nm[1] : '?', count: files, start: m.index, end: m.index + block.length });
  }
  return out;
}

async function openProject() {
  const r = await call('dialog:open', {
    mode: 'file',
    filters: [{ name: 'Keil 工程', extensions: ['uvprojx', 'uvproj'] }]
  });
  if (!r || !r.ok || !r.path) return;
  const f = await call('fs:read', { path: r.path });
  if (!f || !f.ok) { say('读不了这个工程：' + ((f && f.error) || '')); return; }
  project = { path: r.path, text: f.text || '', groups: parseGroups(f.text || '') };
  pickedFiles = [];
  $('projname').textContent = r.path.split('\\').pop();
  $('projname').title = r.path;
  const sel = $('group');
  sel.replaceChildren();
  project.groups.forEach((g, i) => {
    const op = document.createElement('option');
    op.value = String(i);
    op.textContent = g.name + '（' + g.count + ' 个文件）';
    sel.appendChild(op);
  });
  $('grouprow').style.display = project.groups.length ? '' : 'none';
  $('actrow').style.display = 'none';
  $('picked').replaceChildren();
  say(project.groups.length ? ('已读工程，' + project.groups.length + ' 个组') : '这个工程里没找到 <Group>');
}

async function pickFiles() {
  if (!project) { say('先选工程'); return; }
  const r = await call('dialog:open', {
    mode: 'file',
    filters: [{ name: '源文件', extensions: ['c', 'h', 'cpp', 'cc', 's', 'asm', 'inc'] }]
  });
  if (!r || !r.ok) return;
  pickedFiles = r.paths || [r.path];
  const box = $('picked');
  box.replaceChildren();
  pickedFiles.forEach((p) => {
    const row = el('div', 'item');
    row.appendChild(el('span', 'sub', p));
    box.appendChild(row);
  });
  $('actrow').style.display = pickedFiles.length ? '' : 'none';
  say('选了 ' + pickedFiles.length + ' 个文件');
}

function fileTypeOf(p) {
  const e = (p.split('.').pop() || '').toLowerCase();
  if (e === 'c') return '1';
  if (e === 'cpp' || e === 'cc') return '8';
  if (e === 's' || e === 'asm') return '2';
  return '5';
}

function relPath(p) {
  // 工程目录为基准，写成 Keil 习惯的 .\src\a.c
  const base = project.path.replace(/\\[^\\]+$/, '');
  const np = p.replace(/\//g, '\\');
  if (np.toLowerCase().indexOf(base.toLowerCase() + '\\') === 0) return '.\\' + np.slice(base.length + 1);
  return np;
}

function xmlEsc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

async function addToProject() {
  if (!project) return;
  const gi = Number($('group').value);
  const g = project.groups[gi];
  if (!g) { say('先选组'); return; }
  const block = project.text.slice(g.start, g.end);
  const exists = new Set();
  const fre = /<FilePath>([\s\S]*?)<\/FilePath>/g;
  let fm;
  while ((fm = fre.exec(block))) exists.add(fm[1].toLowerCase());

  const add = [];
  pickedFiles.forEach((p) => {
    const rel = relPath(p);
    if (exists.has(rel.toLowerCase())) return;
    add.push({ name: p.split('\\').pop(), rel, type: fileTypeOf(p) });
  });
  if (!add.length) { say('这些文件都已经在组里了'); return; }

  const indent = '        ';
  const chunk = add.map((f) =>
    '\n' + indent + '<File>\n' +
    indent + '  <FileName>' + xmlEsc(f.name) + '</FileName>\n' +
    indent + '  <FileType>' + f.type + '</FileType>\n' +
    indent + '  <FilePath>' + xmlEsc(f.rel) + '</FilePath>\n' +
    indent + '</File>'
  ).join('');

  const closeAt = project.text.lastIndexOf('</Group>', g.end);
  if (closeAt < 0) { say('这个组结构看不懂，没敢改'); return; }

  // 备份 + 写回
  const bak = await call('fs:write', { path: project.path + '.nnbak', text: project.text });
  if (!bak || !bak.ok) { say('备份失败，停手：' + ((bak && bak.error) || '')); return; }
  const next = project.text.slice(0, closeAt) + chunk + '\n      ' + project.text.slice(closeAt);
  const w = await call('fs:write', { path: project.path, text: next });
  if (!w || !w.ok) { say('写回失败：' + ((w && w.error) || '')); return; }

  project.text = next;
  project.groups = parseGroups(next);
  say('已加入 ' + add.length + ' 个文件（原工程备份为 .nnbak）');
  // 刷新组文件数
  const sel = $('group');
  const idx = gi;
  sel.replaceChildren();
  project.groups.forEach((gg, i) => {
    const op = document.createElement('option');
    op.value = String(i);
    op.textContent = gg.name + '（' + gg.count + ' 个文件）';
    sel.appendChild(op);
  });
  sel.value = String(Math.min(idx, project.groups.length - 1));
  pickedFiles = [];
  $('picked').replaceChildren();
  $('actrow').style.display = 'none';
}

/* ---------------- 事件 ---------------- */

$('pick').addEventListener('click', async () => {
  const r = await call('dialog:open', { mode: 'dir' });
  if (r && r.ok && r.path) { $('root').value = r.path; scan(); }
});
$('scan').addEventListener('click', scan);
$('pickproj').addEventListener('click', openProject);
$('pickfiles').addEventListener('click', pickFiles);
$('doit').addEventListener('click', addToProject);
$('root').addEventListener('keydown', (e) => { if (e.key === 'Return') scan(); });

window.nnSetActive = (on) => { alive = !!on; };

window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || m.ns !== NS_HOST) return;
  if (m.type === 'hello') {
    INST = m.inst || '';
    cfg = Object.assign({}, m.toolCfg || {}, m.cfg || {});
    parent.postMessage({
      ns: NS_TOOL, type: 'register', inst: INST,
      caps: {
        label: 'Keil',
        tabs: [
          { id: 'recent', label: '最近工程' },
          { id: 'add', label: '批量加文件' }
        ],
        settings: [
          { key: 'root', label: '工程根目录', type: 'text', def: '', hint: '递归扫描 .uvprojx' }
        ]
      }
    }, '*');
    if (cfg.root) $('root').value = cfg.root;
    return;
  }
  if (m.type === 'result') {
    const cb = pending.get(m.id);
    if (cb) { pending.delete(m.id); cb(m.value); }
    return;
  }
  if (m.type === 'tab') {
    const t = String(m.id || 'recent');
    $('recent').style.display = t === 'recent' ? '' : 'none';
    $('add').style.display = t === 'add' ? '' : 'none';
    return;
  }
  if (m.type === 'config') {
    cfg = Object.assign(cfg, m.cfg || {});
    if (cfg.root && !$('root').value) $('root').value = cfg.root;
  }
});

/* ---- 滚轮切便签栏：工具页是独立 iframe，wheel 事件到不了宿主，只能自己上报 ----
 * 页面自己能滚的位置（日志框、列表、代码区）留给页面，滚到滚不动的地方才交给宿主切栏。
 * 宿主把「滚轮切页」锁上时，滚轮全部还给页面，只关掉换栏。 */
(function () {
  var wheelLocked = false;
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (!d || d.ns !== 'nanonote:host') return;
    if (d.type === 'wheelLock') wheelLocked = !!d.on;
    else if (d.type === 'result' && d.id === 'nn-wheel-lock') wheelLocked = !!d.value;
  });
  window.__nnWheelLocked = function () { return wheelLocked; };
  try {
    parent.postMessage({ ns: 'nanonote:tool', type: 'wheelLock', id: 'nn-wheel-lock' }, '*');
  } catch (err) {}
  function nnCanScroll(node, dy) {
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
    if (nnCanScroll(e.target || document.body, e.deltaY)) return;
    e.preventDefault();
    try {
      parent.postMessage({ ns: 'nanonote:tool', type: 'wheel', dy: e.deltaY, mode: e.deltaMode || 0 }, '*');
    } catch (err) {}
  }, { passive: false });
})();