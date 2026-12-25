/* ==================================================================== *
 *  备忘录（NanoNote 工具页）
 *
 *  形态：C 型（文件型）—— 读写 NanoNote 自己的便签库。
 *  协议：iframe 里没有 fetch / fs / require，一律 postMessage 请宿主代劳。
 *
 *  数据通道：
 *    1) 主通道 —— NanoNote 本机 HTTP 接口（127.0.0.1:7719…7731），走宿主
 *       的 http 桥接。接口能做全库搜索 / 归档 / 垃圾站 / 恢复 / 建栏 / 改栏名，
 *       工具侧能力（notes:*）只覆盖「列当前栏 / 加便签 / 改便签」，不够用。
 *    2) 兜底 —— http 桥接不可用时，列表/新建/改写退回 notes:* 能力，
 *       至少还能看和写，不至于整页空白。
 * ==================================================================== */

'use strict';

const NS_TOOL = 'nanonote:tool';
const NS_HOST = 'nanonote:host';

/* ---------------- 常量 ---------------- */

const PORTS = [];
for (let p = 7719; p <= 7731; p++) PORTS.push(p);

const DEF = {
  defaultBoard: '',      // 打开时定位到的栏名（空 = 全部栏）
  autoPreview: false,    // 选中便签后默认切到预览
  pageSize: 200,
  sideOpen: false        // 窄窗口下左栏是否展开
};
let cfg = Object.assign({}, DEF);

let INST = '';
let SEQ = 0;
const pending = new Map();

/* 运行时状态 */
let apiPort = 0;         // 已探明的本机接口端口
let apiToken = '';       // data/api_token.txt 的内容（没有就是空）
let apiReady = false;    // http 通道是否可用
let hostPort = 0;        // hello 给的「本实例」接口端口（多开时必须认它，不能盲探）
let hostDataDir = '';    // hello 给的本实例数据目录（用来核对连的是不是自己）
let apiBlocked = false;  // 探到的接口属于别的实例：本次会话不再连，避免读错库/写错栏
let state = null;        // { boards:[{id,name,notes}], archive:[], trash:[] }
let selBoard = '';       // 选中的栏 id；'__all__' = 全部栏
let selTag = '';         // 选中的标签；'' = 全部
let selStatus = 'all';   // all | open | done | archive | trash
let selNote = null;      // 当前编辑的便签 {id,text,checked,meta,boardId,boardName}
let selIds = new Set();  // 列表里多选的便签 id
let query = '';          // 搜索词
let dirty = false;       // 编辑区有未保存改动
let alive = true;        // 页面可见（切到别的栏时暂停刷新）
let pollTimer = 0;
let mode = 'edit';       // edit | prev
let pane = 'note';       // note | tag（宿主 tabs 的两页）
let lastErr = '';        // 最近一次接口失败的错误码（降级时写进状态栏，别把原因吞掉）
let refreshing = false;  // refresh 进行中（轮询与宿主事件撞车时合并成一次）
let refreshAgain = false;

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

function toast(text) {
  notify('toast', { text: String(text == null ? '' : text).slice(0, 80) });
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

/* ---------------- 路径推导（找 api_token.txt 用） ---------------- */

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

async function loadToken() {
  const root = nnRoot();
  if (!root) return '';
  const r = resultOf(await call('fs:read', { path: root + '\\data\\api_token.txt' }));
  if (!r.ok || !r.value || !r.value.ok) return '';
  return String(r.value.text || '').trim();
}

/* ---------------- HTTP 通道 ---------------- */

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
  /* 宿主的 http 桥接不解析 body：{ ok, status, headers, size, text }，
   * 真正的 JSON 在 text 里。错误响应也带 JSON（HTTP 4xx/5xx），先解出来再判。 */
  let data = (v.data !== undefined && v.data !== null) ? v.data : v.text;
  if (typeof data === 'string') {
    try { data = JSON.parse(data); } catch (e) {
      if (!v.ok) return { ok: false, error: 'http-' + (v.status || 'fail'), status: v.status };
      return { ok: false, error: 'bad-json', value: v };
    }
  }
  if (data && typeof data === 'object') {
    if (data.ok === false) {
      const o = { ok: false, error: data.error || 'api-error', status: v.status, value: data };
      if (data.hint) o.hint = data.hint;
      return o;
    }
    if (!v.ok) return { ok: false, error: 'http-' + (v.status || 'fail'), status: v.status, value: data };
    if (data.data !== undefined) return { ok: true, data: data.data, status: v.status };
  }
  if (!v.ok) return { ok: false, error: 'http-' + (v.status || 'fail'), status: v.status, value: data };
  return { ok: true, data: data, status: v.status };
}

function samePath(a, b) {
  const norm = (s) => String(s || '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/* 探端口：优先用 hello 给的「本实例」端口，探不到才按 7719..7731 兜底。
 * 无论走哪条，都要拿 /api/meta 的 dataDir 跟自己推导出的根对一遍——
 * 对不上就说明是另一个 NanoNote 实例的接口，宁可断开也不能读错库。 */
async function probePort() {
  if (apiBlocked) return 0;
  const order = hostPort ? [hostPort].concat(PORTS.filter((p) => p !== hostPort)) : PORTS;
  for (const p of order) {
    const old = apiPort;
    apiPort = p;
    const r = await apiRaw('/api/meta', 'GET', null, 3000);
    if (r.ok) {
      const md = r.data && r.data.dataDir;
      const root = nnRoot();
      if (md && root && !samePath(md, root + '\\data')) {
        apiBlocked = true;
        apiPort = old;
        setMsg('接口连到了另一个 NanoNote 实例（' + md + '），已停止连接');
        setDebug('dataDir-mismatch');
        return 0;
      }
      apiPort = p;
      return p;
    }
    apiPort = old;
  }
  return 0;
}

async function api(path, method, body, timeout) {
  if (!apiReady && !apiPort) {
    const p = await probePort();
    if (!p) return { ok: false, error: 'no-api' };
    apiReady = true;
  }
  let r = await apiRaw(path, method, body, timeout);
  if (!r.ok && (r.error === 'net-fail' || r.error === 'timeout' || r.error === 'bad-url')) {
    // 端口可能变了（应用重启），重探一次再试
    apiReady = false;
    const p = await probePort();
    if (p) {
      r = await apiRaw(path, method, body, timeout);
      apiReady = true;
    }
  }
  return r;
}

/* ---------------- 数据读取 ---------------- */

async function loadState() {
  const r = await api('/api/state', 'GET', null, 15000);
  if (!r.ok) {
    lastErr = r.error || 'unknown';
    setDebug('state 失败：' + lastErr);
    return null;
  }
  lastErr = '';
  const d = r.data || {};
  state = {
    boards: (d.boards || []).map((b) => ({
      id: b.id,
      name: b.name,
      notes: (b.notes || []).map((n) => Object.assign({}, n, { boardId: b.id, boardName: b.name }))
    })),
    archive: (d.archive || []).map((a) => Object.assign({}, a, { boardId: a.boardId || '', bucket: 'archive' })),
    trash: (d.trash || []).map((a) => Object.assign({}, a, { boardId: a.boardId || '', bucket: 'trash' })),
    boardArchive: (d.boardArchive || []).map((g) => ({
      id: g.id, name: g.name, at: g.at,
      notes: (g.notes || []).map((n) => Object.assign({}, n, {
        boardId: g.id, boardName: g.name, bucket: 'boardarchive'
      }))
    }))
  };
  return state;
}

/* 兜底：工具能力拿当前栏的便签 */
async function loadStateFallback() {
  const r = resultOf(await call('notes:list', { scope: 'all' }));
  if (!r.ok || !Array.isArray(r.value)) return null;
  const map = {};
  r.value.forEach((n) => {
    if (!map[n.board]) map[n.board] = { id: n.board, name: n.boardName || n.board, notes: [] };
    map[n.board].notes.push({
      id: n.id, text: n.text, checked: !!n.checked, meta: {},
      boardId: n.board, boardName: n.boardName || n.board
    });
  });
  state = { boards: Object.keys(map).map((k) => map[k]), archive: [], trash: [], boardArchive: [] };
  return state;
}

/* ---------------- 派生视图 ---------------- */

function allNotes() {
  if (!state) return [];
  const out = [];
  state.boards.forEach((b) => (b.notes || []).forEach((n) => out.push(n)));
  return out;
}

function tagOf(n) {
  const m = n && n.meta;
  if (!m) return [];
  const t = m.tags;
  if (Array.isArray(t)) return t.map(String).filter(Boolean);
  if (typeof t === 'string' && t.trim()) return t.split(/[,，]/).map((x) => x.trim()).filter(Boolean);
  return [];
}

function allTags() {
  const cnt = new Map();
  allNotes().forEach((n) => tagOf(n).forEach((t) => cnt.set(t, (cnt.get(t) || 0) + 1)));
  return Array.from(cnt.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

function bucketNotes(kind) {
  if (!state) return [];
  if (kind === 'archive') return state.archive || [];
  if (kind === 'trash') return state.trash || [];
  if (kind === 'boardarchive') {
    const out = [];
    (state.boardArchive || []).forEach((g) => (g.notes || []).forEach((n) => out.push(n)));
    return out;
  }
  return [];
}

/* 当前视图应该显示的便签 */
function viewNotes() {
  let list = [];
  if (selStatus === 'archive' || selStatus === 'trash' || selStatus === 'boardarchive') {
    list = bucketNotes(selStatus);
  } else {
    list = allNotes();
    if (selBoard && selBoard !== '__all__') list = list.filter((n) => n.boardId === selBoard);
  }
  if (selStatus === 'open') list = list.filter((n) => !n.checked);
  else if (selStatus === 'done') list = list.filter((n) => n.checked);
  if (selTag) list = list.filter((n) => tagOf(n).indexOf(selTag) >= 0);
  if (query) {
    const q = query.toLowerCase();
    list = list.filter((n) => {
      if (String(n.text || '').toLowerCase().indexOf(q) >= 0) return true;
      return tagOf(n).some((t) => t.toLowerCase().indexOf(q) >= 0);
    });
  }
  return list;
}

/* ---------------- 渲染 ---------------- */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function renderBoards() {
  const box = $('boards');
  box.replaceChildren();
  if (!state) return;

  const all = el('div', 'item' + (selBoard === '__all__' ? ' on' : ''));
  all.appendChild(el('span', 'name', '全部便签'));
  all.appendChild(el('span', 'cnt', String(allNotes().length)));
  all.addEventListener('click', () => { selBoard = '__all__'; selTag = ''; render(); });
  box.appendChild(all);

  state.boards.forEach((b) => {
    const it = el('div', 'item' + (selBoard === b.id ? ' on' : ''));
    it.appendChild(el('span', 'name', b.name));
    it.appendChild(el('span', 'cnt', String((b.notes || []).length)));
    it.addEventListener('click', () => { selBoard = b.id; selTag = ''; render(); });
    box.appendChild(it);
  });
}

function renderTags() {
  const box = $('tags');
  box.replaceChildren();
  const all = el('div', 'item' + (!selTag ? ' on' : ''));
  all.appendChild(el('span', 'name', '全部标签'));
  /* 「全部标签」是清除筛选，不是「切到空标签」——selTag 为 '' 时再点它不该变成别的东西 */
  all.addEventListener('click', () => { selTag = ''; render(); });
  box.appendChild(all);
  allTags().forEach(([t, c]) => {
    const it = el('div', 'item' + (selTag === t ? ' on' : ''));
    it.appendChild(el('span', 'name', t));
    it.appendChild(el('span', 'cnt', String(c)));
    it.addEventListener('click', () => { selTag = (selTag === t ? '' : t); render(); });
    box.appendChild(it);
  });
}

/* 标签管理页：列出所有标签 + 用法，能一键筛选、也能给选中便签打标 */
function renderTagPane() {
  const box = $('taglist');
  box.replaceChildren();
  const tags = allTags();
  if (!tags.length) {
    box.appendChild(el('div', 'empty', '还没有任何标签。在「便签」页选一条便签，填右边的「标签」栏即可添加。'));
    return;
  }
  tags.forEach(([t, c]) => {
    const row = el('div', 'trow' + (selTag === t ? ' on' : ''));
    const nm = el('span', 'tname', t);
    nm.addEventListener('click', () => { selTag = (selTag === t ? '' : t); render(); renderTagPane(); });
    row.appendChild(nm);
    row.appendChild(el('span', 'tcnt', c + ' 条'));
    const sp = el('span', 'sp');
    row.appendChild(sp);

    const view = el('button', 'btn tiny', '看这些便签');
    view.addEventListener('click', () => {
      selTag = t;
      showPane('note');
      render();
    });
    row.appendChild(view);

    const del = el('button', 'btn tiny danger', '从所有便签移除');
    del.addEventListener('click', async () => {
      const ids = allNotes().filter((n) => tagOf(n).indexOf(t) >= 0).map((n) => n.id);
      for (const id of ids) {
        const n = findNote(id);
        if (!n) continue;
        const meta = Object.assign({}, n.meta || {});
        meta.tags = tagOf(n).filter((x) => x !== t);
        await api('/api/notes/' + encodeURIComponent(id), 'PATCH', { meta: meta });
      }
      await refresh();
      renderTagPane();
      setMsg('已从 ' + ids.length + ' 条便签移除标签「' + t + '」');
    });
    row.appendChild(del);
    box.appendChild(row);
  });
}

const STATUSES = [
  ['all', '全部'],
  ['open', '未完成'],
  ['done', '已完成'],
  ['archive', '归档'],
  ['boardarchive', '整栏归档'],
  ['trash', '垃圾站']
];

function renderChecks() {
  const box = $('checks');
  box.replaceChildren();
  STATUSES.forEach(([id, label]) => {
    const it = el('div', 'item' + (selStatus === id ? ' on' : ''));
    it.appendChild(el('span', 'name', label));
    if (id === 'archive' && state) it.appendChild(el('span', 'cnt', String((state.archive || []).length)));
    if (id === 'boardarchive' && state) it.appendChild(el('span', 'cnt', String(bucketNotes('boardarchive').length)));
    if (id === 'trash' && state) it.appendChild(el('span', 'cnt', String((state.trash || []).length)));
    it.addEventListener('click', () => { selStatus = id; render(); });
    box.appendChild(it);
  });
}

function snippet(text, n) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > (n || 90) ? s.slice(0, n || 90) + '…' : s;
}

function renderList() {
  const box = $('list');
  box.replaceChildren();
  const matches = viewNotes();
  /* pageSize 设置接在列表渲染上：超出的部分不建行，避免几千条时一次 replaceChildren 卡住 */
  const cap = Math.max(20, Number(cfg.pageSize) || 200);
  const list = matches.slice(0, cap);
  $('list-empty').hidden = matches.length > 0;
  $('list-count').textContent = matches.length
    ? (matches.length + ' 条' + (matches.length > list.length ? '（显示前 ' + list.length + ' 条，可在设置里调大「单页条数」）' : ''))
    : '无';

  list.forEach((n) => {
    const row = el('div', 'nrow' + (selNote && selNote.id === n.id ? ' on' : ''));
    const cb = el('input', 'ncb');
    cb.type = 'checkbox';
    cb.checked = selIds.has(n.id);
    cb.addEventListener('click', (e) => e.stopPropagation());
    cb.addEventListener('change', () => {
      if (cb.checked) selIds.add(n.id); else selIds.delete(n.id);
      updateFoot();
    });
    row.appendChild(cb);

    const body = el('div', 'nbody');
    const line1 = el('div', 'nline1');
    line1.appendChild(el('span', 'ntext' + (n.checked ? ' done' : ''), snippet(n.text, 120)));
    body.appendChild(line1);
    const line2 = el('div', 'nline2');
    line2.appendChild(el('span', 'nm', n.boardName || '—'));
    const ts = tagOf(n);
    if (ts.length) {
      const tg = el('span', 'ntags');
      ts.forEach((t) => {
        const chip = el('span', 'chip', t);
        chip.addEventListener('click', (e) => { e.stopPropagation(); selTag = t; render(); });
        tg.appendChild(chip);
      });
      line2.appendChild(tg);
    }
    body.appendChild(line2);
    row.appendChild(body);

    row.addEventListener('click', () => selectNote(n));
    box.appendChild(row);
  });
}

function updateFoot() {
  $('st-count').textContent = selIds.size ? ('已选 ' + selIds.size + ' 条') : '';
}

function renderEditor() {
  const n = selNote;
  const has = !!n;
  /* P0：有未保存改动时，编辑区归用户——轮询 / 宿主事件 / 点左栏都会走到这里，
   * 不能再把 selNote.text（打开时那份旧的）写回 textarea，否则打到一半的字被悄悄回退。
   * 标题、字数、预览都读编辑区里的实时文本。 */
  const liveText = (has && dirty) ? $('ed-text').value : (has ? String(n.text || '') : '');
  /* 整栏归档里的便签在宿主那边只能整组恢复，这里只读展示，别让改/删发出了也是错 */
  const ro = has && n.bucket === 'boardarchive';
  $('ed-title').textContent = has ? snippet(liveText, 40) : '未选中便签';
  $('ed-title').className = has ? 't' : 't dim';
  $('ed-board').textContent = has ? (n.boardName || '—') : '—';
  $('ed-time').textContent = has && n.meta && n.meta.updatedAt
    ? new Date(n.meta.updatedAt).toLocaleString() : (has ? '—' : '—');
  if (!(has && dirty)) {
    $('ed-tags').value = has ? tagOf(n).join(', ') : '';
    $('ed-text').value = has ? String(n.text || '') : '';
  }
  $('ed-tags').disabled = !has || ro;

  $('ed-text').disabled = !has || ro;
  $('ed-modes').hidden = !has;
  $('ed-prev').hidden = mode !== 'prev' || !has;
  $('ed-text').hidden = mode === 'prev';
  if (mode === 'prev' && has) $('ed-prev').innerHTML = mdRender(liveText);

  ['btn-save', 'btn-check', 'btn-arch', 'btn-trash', 'btn-copy', 'btn-saveas'].forEach((id) => {
    $(id).disabled = !has || ro;
  });
  if (ro) $('btn-copy').disabled = false;   // 只读也能复制
  $('btn-restore').hidden = !(has && (selStatus === 'archive' || selStatus === 'trash'));
  $('btn-check').textContent = has && n.checked ? '标记未完成' : '标记完成';

  const txt = liveText;
  $('ed-stat').textContent = has
    ? (txt.length + ' 字 · ' + txt.split(/\r?\n/).length + ' 行')
    : '—';
  $('btn-save').disabled = !has || !dirty;
}

function selectNote(n) {
  /* 有未保存改动时先自动存盘，别把用户的字丢了 */
  if (dirty) {
    saveCurrent().then(() => {
      selNote = {
        id: n.id, text: String(n.text || ''), checked: !!n.checked,
        meta: Object.assign({}, n.meta || {}), boardId: n.boardId, boardName: n.boardName,
        bucket: n.bucket || ''
      };
      dirty = false;
      mode = cfg.autoPreview ? 'prev' : 'edit';
      syncModeBtns();
      renderList();
      renderEditor();
    });
    return;
  }
  selNote = {
    id: n.id, text: String(n.text || ''), checked: !!n.checked,
    meta: Object.assign({}, n.meta || {}), boardId: n.boardId, boardName: n.boardName,
    bucket: n.bucket || ''
  };
  dirty = false;
  mode = cfg.autoPreview ? 'prev' : 'edit';
  syncModeBtns();
  renderList();
  renderEditor();
}

/* 极简 Markdown 预览：标题 / 列表 / 引用 / 代码块 / 加粗 / 行内代码 */
function mdRender(text) {
  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) => esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\W)\*([^*\n]+)\*/g, '$1<em>$2</em>');
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  let inCode = false;
  let inList = false;
  const closeList = () => { if (inList) { out.push('</ul>'); inList = false; } };
  lines.forEach((raw) => {
    const line = esc(raw);
    if (/^```/.test(raw.trim())) {
      closeList();
      out.push(inCode ? '</pre>' : '<pre>');
      inCode = !inCode;
      return;
    }
    if (inCode) { out.push(line); return; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { closeList(); out.push('<h' + h[1].length + '>' + inline(h[2]) + '</h' + h[1].length + '>'); return; }
    const q = /^&gt;\s?(.*)$/.exec(line);
    if (q) { closeList(); out.push('<blockquote>' + inline(q[1]) + '</blockquote>'); return; }
    const li = /^[-*+]\s+(.*)$/.exec(line);
    if (li) {
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push('<li>' + inline(li[1]) + '</li>');
      return;
    }
    closeList();
    if (!line.trim()) { out.push('<p class="sp">&nbsp;</p>'); return; }
    out.push('<p>' + inline(line) + '</p>');
  });
  closeList();
  if (inCode) out.push('</pre>');
  return out.join('');
}

function render() {
  renderBoards();
  renderTags();
  renderChecks();
  renderList();
  renderEditor();
  updateFoot();
  const ok = apiReady;
  $('st-api').className = 'dot' + (ok ? ' on' : ' bad');
  $('st-api').title = (ok ? ('本机接口 ' + apiPort) : '本机接口不可用（已退回工具能力）') + ' · 点击重试';
}

function setMsg(t) {
  $('st-msg').textContent = t;
}

/* 切页：note = 便签页，tag = 标签管理页 */
function showPane(id) {
  pane = id === 'tag' ? 'tag' : 'note';
  $('ed-body').hidden = pane === 'tag';
  $('tagpane').hidden = pane !== 'tag';
  $('ed-head').hidden = pane === 'tag';
  if (pane === 'tag') renderTagPane();
  else renderEditor();
}

function setDebug(t) {
  $('st-debug').textContent = t ? ('· ' + t) : '';
}

/* ---------------- 写操作 ---------------- */

async function createNote(text) {
  const t = String(text == null ? '' : text);
  if (!t.trim()) return null;
  const body = { text: t };
  if (selBoard && selBoard !== '__all__') body.board = selBoard;
  const r = await api('/api/notes', 'POST', body);
  if (r.ok) return r.data && r.data.id;
  // 兜底：走工具能力
  const f = resultOf(await call('notes:add', { text: t, board: (selBoard && selBoard !== '__all__') ? selBoard : undefined }));
  return (f.ok && f.value) ? f.value.id : null;
}

async function patchNote(id, patch) {
  const r = await api('/api/notes/' + encodeURIComponent(id), 'PATCH', patch);
  if (r.ok) return true;
  if (typeof patch.text === 'string') {
    const f = resultOf(await call('notes:update', { note: id, text: patch.text }));
    return f.ok;
  }
  return false;
}

async function saveCurrent() {
  if (!selNote) return;
  const txt = $('ed-text').value;
  const tags = $('ed-tags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const meta = Object.assign({}, selNote.meta || {}, { updatedAt: Date.now() });
  if (tags.length) meta.tags = tags; else delete meta.tags;

  const r = await api('/api/notes/' + encodeURIComponent(selNote.id), 'PATCH', { text: txt, meta: meta });
  if (!r.ok) {
    const f = resultOf(await call('notes:update', { note: selNote.id, text: txt }));
    if (!f.ok) { toast('保存失败：' + (f.error || '未知错误')); setMsg('保存失败'); return; }
  }
  selNote.text = txt;
  selNote.meta = meta;
  dirty = false;
  await refresh();
  setMsg('已保存');
}

async function toggleCheck() {
  if (!selNote) return;
  const next = !selNote.checked;
  const ok = await patchNote(selNote.id, { checked: next });
  if (!ok) { toast('操作失败'); return; }
  selNote.checked = next;
  await refresh();
}

async function moveSelected(mode2) {
  const ids = Array.from(selIds);
  const list = ids.length ? ids : (selNote ? [selNote.id] : []);
  if (!list.length) { toast('先选一条便签'); return; }
  let n = 0;
  for (const id of list) {
    const q = '/api/notes/' + encodeURIComponent(id) + '?mode=' + mode2;
    const r = await api(q, 'DELETE');
    if (r.ok) n++;
  }
  selIds.clear();
  if (selNote && list.indexOf(selNote.id) >= 0) selNote = null;
  await refresh();
  setMsg(mode2 === 'trash' ? ('已删除 ' + n + ' 条') : ('已归档 ' + n + ' 条'));
  toast(mode2 === 'trash' ? ('已删除 ' + n + ' 条') : ('已归档 ' + n + ' 条'));
}

async function restoreSelected() {
  if (!selNote) return;
  const r = await api('/api/notes/' + encodeURIComponent(selNote.id) + '/restore', 'POST');
  if (!r.ok) { toast('恢复失败：' + (r.error || '')); return; }
  selNote = null;
  await refresh();
  setMsg('已恢复');
  toast('已恢复');
}

async function addTagToSelected(tag) {
  const ids = selIds.size ? Array.from(selIds) : (selNote ? [selNote.id] : []);
  if (!ids.length || !tag) return;
  for (const id of ids) {
    const n = findNote(id);
    if (!n) continue;
    const meta = Object.assign({}, n.meta || {});
    const ts = tagOf(n);
    if (ts.indexOf(tag) < 0) ts.push(tag);
    meta.tags = ts;
    await api('/api/notes/' + encodeURIComponent(id), 'PATCH', { meta: meta });
  }
  await refresh();
  setMsg('已打标签：' + tag);
}

/* 在当前视图里找一条便签 */
function findNote(id) {
  let hit = allNotes().find((n) => n.id === id);
  if (hit) return hit;
  hit = (state.archive || []).find((n) => n.id === id);
  if (hit) return hit;
  hit = (state.trash || []).find((n) => n.id === id);
  if (hit) return hit;
  hit = bucketNotes('boardarchive').find((n) => n.id === id);
  return hit || undefined;
}

/* ---------------- 导入 / 导出 ---------------- */

async function doImport() {
  const d = resultOf(await call('dialog:open', {
    mode: 'dir',
    defaultPath: nnRoot() || undefined
  }));
  if (!d.ok || !d.value) return;
  const v = d.value;
  if (v.ok === false || v.canceled) { setMsg('已取消导入'); return; }
  const dir = v.path || (v.paths && v.paths[0]);
  if (!dir) return;

  const ls = resultOf(await call('fs:list', { dir }));
  if (!ls.ok || !ls.value || !ls.value.ok) { toast('读不了目录：' + (ls.error || '')); return; }
  const files = (ls.value.items || []).filter((it) => !it.dir && /\.(md|txt|markdown)$/i.test(it.name));
  if (!files.length) { toast('目录里没有 .md / .txt'); setMsg('没有可导入的文件'); return; }

  let n = 0;
  for (const f of files) {
    const rd = resultOf(await call('fs:read', { path: f.path }));
    if (!rd.ok || !rd.value || !rd.value.ok) continue;
    const text = String(rd.value.text || '');
    const title = f.name.replace(/\.(md|txt|markdown)$/i, '');
    const body = /^#\s+/.test(text) ? text : ('# ' + title + '\n\n' + text);
    if (await createNote(body)) n++;
  }
  await refresh();
  setMsg('已导入 ' + n + ' 个文件');
  toast('已导入 ' + n + ' 个文件');
}

async function doExport() {
  const n = selNote;
  if (!n) { toast('先选一条便签'); return; }
  const name = (snippet(n.text, 24) || '便签').replace(/[\\/:*?"<>|]/g, '_');
  const raw = String(n.text || '');
  /* 正文自己已经有 # 标题就别再套一层，否则导出的 md 多一个假标题 */
  const body = /^#\s/.test(raw) ? raw : ('# ' + name + '\n\n' + raw);
  const r = resultOf(await call('saveas', { text: body, ext: '.md', name: name }));
  if (r.ok && r.value) { setMsg('已导出'); toast('已导出为 .md'); }
  else setMsg('已取消导出');
}

async function copyBody() {
  if (!selNote) return;
  const body = dirty ? $('ed-text').value : String(selNote.text || '');
  const r = resultOf(await call('clipboard', { text: body }));
  if (r.ok) { setMsg('已复制正文'); toast('已复制正文'); }
  else toast('复制失败');
}

/* ---------------- 刷新 ---------------- */

async function refresh() {
  if (refreshing) { refreshAgain = true; return; }
  refreshing = true;
  try {
    let s = await loadState();
    if (!s) {
      s = await loadStateFallback();
      apiReady = false;
      setMsg('本机接口不可用，已退回工具能力（不能搜索 / 归档）' + (lastErr ? ' · ' + lastErr : ''));
      if (lastErr) setDebug(lastErr);
    } else {
      apiReady = true;
    }
    // 选中项可能已经被删了
    if (selNote && !findNote(selNote.id)) {
      selNote = null;
      dirty = false;
    }
    render();
  } finally {
    refreshing = false;
  }
  if (refreshAgain) { refreshAgain = false; refresh(); }
}

/* ---------------- 事件绑定 ---------------- */

function syncModeBtns() {
  $('btn-edit').classList.toggle('on', mode === 'edit');
  $('btn-prev').classList.toggle('on', mode === 'prev');
  $('ed-text').hidden = mode === 'prev';
  $('ed-prev').hidden = mode !== 'prev';
  if (mode === 'prev' && selNote) $('ed-prev').innerHTML = mdRender(String(selNote.text || ''));
}

$('tag-add').addEventListener('click', () => {
  const tag = $('tag-new').value.trim();
  if (!tag) { setMsg('先填一个标签名'); return; }
  addTagToSelected(tag).then(() => {
    $('tag-new').value = '';
    renderTagPane();
  });
});

$('tag-new').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('tag-add').click(); }
});

$('btn-side').addEventListener('click', () => {
  const root = $('root');
  root.classList.toggle('side-open');
  notify('config', { cfg: { sideOpen: root.classList.contains('side-open') } });
});

$('q').addEventListener('input', () => {  query = $('q').value.trim();
  $('btn-clear').hidden = !query;
  renderList();
});

$('btn-clear').addEventListener('click', () => {
  $('q').value = '';
  query = '';
  $('btn-clear').hidden = true;
  renderList();
});

/* 状态灯点一下 = 重新探接口（降级后不用刷新整页） */
$('st-api').addEventListener('click', async () => {
  apiBlocked = false;
  apiReady = false;
  apiPort = 0;
  apiToken = await loadToken();
  const p = await probePort();
  apiReady = !!p;
  await refresh();
  setMsg(p ? ('已重新连接本机接口 ' + p) : '还是连不上（已退回工具能力）');
});

$('btn-new').addEventListener('click', async () => {
  const id = await createNote('新便签 ' + new Date().toLocaleTimeString());
  await refresh();
  if (id) {
    const n = findNote(id);
    if (n) selectNote(n);
  }
});

$('btn-save').addEventListener('click', saveCurrent);
$('btn-check').addEventListener('click', toggleCheck);
$('btn-arch').addEventListener('click', () => moveSelected('archive'));
$('btn-trash').addEventListener('click', () => moveSelected('trash'));
$('btn-restore').addEventListener('click', restoreSelected);
$('btn-copy').addEventListener('click', copyBody);
$('btn-saveas').addEventListener('click', doExport);
$('btn-import').addEventListener('click', doImport);
$('btn-export').addEventListener('click', doExport);

$('btn-undo').addEventListener('click', async () => {
  const r = await api('/api/undo', 'POST');
  if (r.ok) { await refresh(); setMsg('已撤销'); }
});
$('btn-redo').addEventListener('click', async () => {
  const r = await api('/api/redo', 'POST');
  if (r.ok) { await refresh(); setMsg('已重做'); }
});

$('btn-edit').addEventListener('click', () => { mode = 'edit'; syncModeBtns(); renderEditor(); });
$('btn-prev').addEventListener('click', () => { mode = 'prev'; syncModeBtns(); renderEditor(); });

$('chk-all').addEventListener('change', () => {
  const list = viewNotes();
  if ($('chk-all').checked) list.forEach((n) => selIds.add(n.id));
  else selIds.clear();
  renderList();
  updateFoot();
});

$('ed-text').addEventListener('input', () => {
  dirty = true;
  const txt = $('ed-text').value;
  $('ed-stat').textContent = txt.length + ' 字 · ' + txt.split(/\r?\n/).length + ' 行';
  $('btn-save').disabled = false;
});

$('ed-tags').addEventListener('change', () => {
  if (!selNote) return;
  const tags = $('ed-tags').value.split(/[,，]/).map((s) => s.trim()).filter(Boolean);
  const meta = Object.assign({}, selNote.meta || {}, { updatedAt: Date.now() });
  if (tags.length) meta.tags = tags; else delete meta.tags;
  api('/api/notes/' + encodeURIComponent(selNote.id), 'PATCH', { meta: meta }).then(async (r) => {
    if (!r.ok) { toast('标签保存失败'); return; }
    selNote.meta = meta;
    await refresh();
    setMsg('标签已保存');
  });
});

/* 快捷键：Ctrl+S 保存 · Ctrl+F 聚焦搜索 · Esc 退出编辑区 / 取消选中 */
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
    e.preventDefault();
    saveCurrent();
    return;
  }
  if ((e.ctrlKey || e.metaKey) && (e.key === 'f' || e.key === 'F')) {
    e.preventDefault();
    $('q').focus();
    $('q').select();
    return;
  }
  if (e.key === 'Escape') {
    if (document.activeElement === $('ed-text') || document.activeElement === $('ed-tags')) {
      document.activeElement.blur();
    } else if (!$('q').value) {
      selNote = null; dirty = false;
      renderList(); renderEditor();
    }
  }
});

/* 切到别的栏时暂停刷新，回来再刷；切走前有未保存改动就先自动存盘（别把字丢了） */
window.nnSetActive = (on) => {
  alive = !!on;
  clearInterval(pollTimer);
  if (alive) {
    refresh();
    pollTimer = setInterval(() => { if (alive) refresh(); }, 6000);
  } else if (dirty) {
    saveCurrent();
  }
};

/* 轮询开关：页面首次加载时 nnSetActive 可能不会被调用，
 * 这里自己保证轮询起来（避免只有第一次数据、之后不更新）。 */
function ensurePolling() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (alive) refresh(); }, 6000);
}

/* ---------------- 宿主消息 ---------------- */

window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || m.ns !== NS_HOST) return;

  if (m.type === 'hello') {
    INST = m.inst || '';
    hostPort = Number(m.apiPort) || 0;
    hostDataDir = String(m.dataDir || '');
    cfg = Object.assign({}, DEF, m.toolCfg || {}, m.cfg || {});
    $('root').classList.toggle('side-open', !!cfg.sideOpen);
    notify('register', {
      caps: {
        label: '备忘录',
        badge: false,
        ticker: false,
        search: false,
        tabs: [
          { id: 'note', label: '便签' },
          { id: 'tag', label: '标签' }
        ],
        ctx: [
          { id: 'open', label: '用备忘录打开这条便签', hint: '备忘录', when: { kind: 'text' } }
        ],
        commands: [
          { id: 'new', title: '新建便签', key: 'Ctrl+Alt+M' }
        ],
        settings: [
          { key: 'defaultBoard', label: '默认便签栏', type: 'text', def: '', hint: '栏名，留空 = 全部栏' },
          { key: 'autoPreview', label: '选中即预览', type: 'check', def: false },
          { key: 'pageSize', label: '单页条数', type: 'number', def: 200, hint: '列表最多渲染多少条，默认 200' }
        ],
        events: ['note:add', 'note:update', 'note:remove', 'board:add', 'board:remove']
      }
    });
    boot();
    return;
  }

  if (m.type === 'result') {
    const cb = pending.get(m.id);
    /* 宿主回执是 { ok, value }；失败时错误文案在 value 里（不是 error 字段） */
    if (cb) { pending.delete(m.id); cb({ ok: m.ok !== false, value: m.value }); }
    return;
  }

  if (m.type === 'toolcfg') {
    cfg = Object.assign({}, cfg, m.cfg || {});
    return;
  }

  if (m.type === 'tab') {
    showPane(String(m.id || 'note'));
    return;
  }

  if (m.type === 'ctx:invoke') {
    if (m.id === 'open') {
      const t = String(m.text || '');
      if (t) {
        query = '';
        $('q').value = '';
        /* 同一条便签已经在库里就直接定位过去，别每次右键都再复制出一条重复的 */
        const exist = allNotes().find((x) => x.text === t);
        if (exist) {
          selBoard = '__all__'; selStatus = 'all'; selTag = '';
          render();
          selectNote(exist);
          return;
        }
        createNote(t).then(async (id) => {
          await refresh();
          if (id) {
            const n = findNote(id);
            if (n) selectNote(n);
          }
        });
      }
    }
    return;
  }

  if (m.type === 'event') {
    const nm = String(m.name || '');
    if (nm.indexOf('note:') === 0 || nm.indexOf('board:') === 0) {
      if (!dirty) refresh();
    }
    return;
  }
});

/* ---------------- 启动 ---------------- */

async function boot() {
  apiToken = await loadToken();
  const p = await probePort();
  apiReady = !!p;
  if (p) setMsg('已连接本机接口 ' + p);
  else setMsg('本机接口未就绪，退回工具能力');
  await refresh();

  // 默认定位到设置里指定的栏
  const want = String(cfg.defaultBoard || '').trim();
  if (want && state) {
    const b = state.boards.find((x) => x.name === want);
    if (b) selBoard = b.id;
  }
  if (!selBoard) selBoard = '__all__';
  render();
  ensurePolling();
}

/* 页面销毁前把自己起的进程停掉（本工具没起进程，留着占位） */
window.addEventListener('beforeunload', () => {
  alive = false;
  clearInterval(pollTimer);
});

/* 滚轮：页面滚不动时把滚轮交回宿主切栏 */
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
