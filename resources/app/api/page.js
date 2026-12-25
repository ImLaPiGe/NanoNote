'use strict';

/* 统一响应契约：
 *   成功：{ ok:true, data }
 *   失败：{ ok:false, error, detail?, hint? }（HTTP 状态码由 main.js 按 error 映射）
 * 列表类 data 统一为 { items, total, limit?, truncated? }。 */
function apiErr(code, detail, hint) {
  const o = { ok: false, error: String(code || 'api-error') };
  if (detail !== undefined) o.detail = detail;
  if (hint) o.hint = String(hint);
  return o;
}

function apiList(items, extra) {
  const arr = Array.isArray(items) ? items : [];
  const o = { items: arr, total: arr.length };
  if (extra && typeof extra === 'object') Object.assign(o, extra);
  return o;
}

function apiElResult(v) {
  if (!v || typeof v !== 'object') return apiErr('el-failed', v);
  if (v.ok === true) return { ok: true, data: v.data === undefined ? null : v.data };
  const o = { ok: false, error: String(v.error || 'el-failed') };
  if (v.hint) o.hint = String(v.hint);
  const extras = {};
  for (const k of Object.keys(v)) {
    if (k !== 'ok' && k !== 'error' && k !== 'hint' && k !== 'detail') extras[k] = v[k];
  }
  const hasExtras = Object.keys(extras).length > 0;
  if (v.detail !== undefined && hasExtras) o.detail = Object.assign({ value: v.detail }, extras);
  else if (v.detail !== undefined) o.detail = v.detail;
  else if (hasExtras) o.detail = extras;
  return o;
}

async function handleApi(req) {
  const method = String(req.method || 'GET').toUpperCase();
  let u;
  try { u = new URL(String(req.path || '/'), 'http://127.0.0.1'); } catch (e) { return apiErr('bad-url'); }

  const seg = u.pathname.split('/').filter(Boolean);
  if (!seg.length || seg[0] !== 'api') return apiErr('not-found');
  const q = u.searchParams;
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const r = seg.slice(1);
  const res = r[0] || '';
  const id = r[1] ? decodeURIComponent(r[1]) : '';
  const act = r[2] ? decodeURIComponent(r[2]) : '';

  // ---- el：元素级 UI 调试接口（api/el.js） ----
  if (res === 'el') {
    try { return apiElResult(await handleEl(method, r.slice(1), q, body)); }
    catch (e) { return apiErr('el-failed', String((e && e.message) || e)); }
  }

  // ---- 全局 ----
  if (res === 'state' && method === 'GET') return { ok: true, data: stateOut() };

  if (res === 'meta' && method === 'GET') {
    let dataDir = '';
    try { dataDir = String(await api.dataDir() || ''); } catch (e) {}
    return {
      ok: true,
      data: {
        version: window.NanoNote.version,
        boards: boards.length,
        notes: boards.reduce((s, b) => s + b.notes.length, 0),
        archive: archive.length,
        trash: trash.length,
        dataDir
      }
    };
  }

  if (res === 'undo' && method === 'POST') { undo(); return { ok: true, data: stateOut() }; }
  if (res === 'redo' && method === 'POST') { redo(); return { ok: true, data: stateOut() }; }

  if (res === 'archive' && method === 'GET') return { ok: true, data: apiList(archive.map(bucketOut)) };
  if (res === 'trash' && method === 'GET') return { ok: true, data: apiList(trash.map(bucketOut)) };

  if (res === 'search' && method === 'GET') {
    const rawQ = String(q.get('q') || '');
    const kw = rawQ.trim().toLowerCase();
    const scopeRaw = String(q.get('scope') || '').trim().toLowerCase();
    const scope = scopeRaw === 'board' ? 'boardName'
      : (scopeRaw === 'notes' || scopeRaw === 'note') ? 'notes'
      : (scopeRaw === 'archive' || scopeRaw === 'arch') ? 'archive'
      : (scopeRaw === 'trash') ? 'trash'
      : (scopeRaw === 'boardname' || scopeRaw === 'boards') ? 'boardName'
      : (scopeRaw === 'all' || !scopeRaw) ? 'all' : '';
    if (!scope) return apiErr('bad-scope', { scope: scopeRaw }, 'scope=all|notes|archive|trash|boardName');

    const limRaw = Number(q.get('limit'));
    const limit = Math.max(1, Math.min(500, Number.isFinite(limRaw) && limRaw > 0 ? Math.round(limRaw) : 50));
    const tokens = kw.split(/\s+/).filter(Boolean);
    if (!tokens.length) {
      return { ok: true, data: { q: rawQ, scope, items: [], total: 0, limit, truncated: false } };
    }

    const items = apSearchItems(tokens, scope).sort((a, b) => b.score - a.score);
    const total = items.length;
    return { ok: true, data: { q: rawQ, scope, items: items.slice(0, limit), total, limit, truncated: total > limit } };
  }

  if (res === 'clipboard') {
    if (method === 'GET') {
      const v = await api.paste();
      const text = typeof v === 'string' ? v : String((v && v.text) || '');
      return { ok: true, data: { text } };
    }
    if (method === 'POST') {
      const text = String(body.text == null ? '' : body.text);
      await api.copy(text);
      return { ok: true, data: { copied: true, length: text.length } };
    }
  }

  if (res === 'plugins') {
    let list = [];
    try { list = await api.pluginsGet(); } catch (e) { list = []; }
    if (method === 'GET') return { ok: true, data: apiList(list) };
    if (method === 'POST') {
      const url = String(body.url || '').trim();
      if (!/^https?:\/\//i.test(url)) return apiErr('bad-url', { url });
      const item = {
        id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        name: String(body.name || '插件').slice(0, 20),
        url
      };
      const next = list.filter((x) => x.url !== url).concat([item]);
      try { list = await api.pluginsSet(next); } catch (e) {}
      return { ok: true, data: item };
    }
    if (method === 'DELETE' && id) {
      try { list = await api.pluginsSet(list.filter((x) => x.id !== id)); } catch (e) {}
      return { ok: true, data: apiList(list) };
    }
  }

  // ---- 便签栏 ----
  if (res === 'boards') {
    if (!id) {
      if (method === 'GET') return { ok: true, data: apiList(boards.map((b) => ({ id: b.id, name: b.name, count: b.notes.length }))) };
      if (method === 'POST') {
        const b = addBoard();
        if (body.name) { b.name = String(body.name); renderTabs(); save(); }
        return { ok: true, data: { id: b.id, name: b.name } };
      }
    }
    const b = boardOf(id);
    if (!b) return apiErr('board-not-found', { id });
    if (act === 'activate' && method === 'POST') { switchBoard(id); return { ok: true, data: { activeId } }; }
    if (method === 'PATCH') {
      if (typeof body.name === 'string' && body.name.trim()) {
        mark('重命名便签栏');
        b.name = body.name.trim();
        renderTabs(); save();
      }
      return { ok: true, data: { id: b.id, name: b.name } };
    }
    if (method === 'DELETE') {
      if (boards.length <= 1) return apiErr('last-board', { id });
      removeBoard(id);
      return { ok: true, data: { id, deleted: true } };
    }
  }

  // ---- 便签 ----
  if (res === 'notes') {
    /* 归档 / 垃圾站里的便签不在 boards 里，findNoteAnywhere 找不到它们，
     * 于是 POST /api/notes/:id/restore 这类「按 id 找便签」的接口全都会
     * 撞上 note-not-found —— 归档进去的便签再也恢复不回来。
     * 所以分两段：先在 boards 里找，找不到再去 archive / trash 里找。 */
    const findBucketNote = (nid) => {
      const ti = trash.findIndex((x) => x.id === nid);
      if (ti >= 0) return { bucket: 'trash', item: trash[ti], index: ti };
      const ai = archive.findIndex((x) => x.id === nid);
      if (ai >= 0) return { bucket: 'archive', item: archive[ai], index: ai };
      return null;
    };
    if (!id) {
      if (method === 'GET') {
        const wantBoard = String(q.get('board') || '');
        const b = boardStrict(wantBoard);
        if (!b) return apiErr(wantBoard ? 'board-not-found' : 'no-board', { board: wantBoard || null });
        const items = b.notes.map(noteOut);
        return { ok: true, data: { board: { id: b.id, name: b.name }, items, total: items.length } };
      }
      if (method === 'POST') {
        const wantBoard = body.board == null ? '' : String(body.board);
        const b = boardStrict(wantBoard);
        if (!b) return apiErr(wantBoard ? 'board-not-found' : 'no-board', { board: wantBoard || null });
        const text = String(body.text == null ? '' : body.text);
        let n;
        if (b.id === activeId) {
          n = addNote(text);
          if (body.checked) { n.checked = true; paintRow(n); save(); }
        } else {
          mark('新增便签');
          n = { id: uid(), text, checked: !!body.checked, hidden: false, row: null };
          b.notes.push(n);
          save();
        }
        return { ok: true, data: { id: n.id, board: b.id, note: noteOut(n) } };
      }
    }

    const hit = findNoteAnywhere(id);
    /* 归档 / 垃圾站里的便签：boards 里没有，单独走一条路 */
    const bh = hit ? null : findBucketNote(id);

    if (!hit && !bh) return apiErr('note-not-found', { id });

    if (!hit) {
      /* 桶里的便签：只支持读元信息 / 恢复 / 彻底删除 */
      const a = bh.item;
      if (method === 'GET') {
        const b = boardOf(a.boardId);
        return {
          ok: true,
          data: {
            board: { id: a.boardId || '', name: b ? b.name : '' },
            note: { id: a.id, text: a.text, checked: !!a.checked, meta: a.meta || {} },
            bucket: bh.bucket
          }
        };
      }

      if (act === 'restore' && method === 'POST') {
        const bucket = bh.bucket === 'trash' ? trash : archive;
        const bi = bh.index;
        const target = boardOf(a.boardId) || boardOf(activeId) || boards[0];
        if (!target) return apiErr('no-board', { board: a.boardId || null });
        mark(bh.bucket === 'trash' ? '恢复便签' : '取消归档');
        bucket.splice(bi, 1);
        // 恢复要保住勾选态和 meta：否则「恢复回来变了样」
        const keepChecked = !!a.checked;
        const keepMeta = a.meta || {};
        // 尽量沿用原 id：调用方（工具页）握着 id 恢复的，换了 id 就跟丢了这条便签。
        // 真撞了才换新的。
        let keepId = a.id;
        if (boards.some((b) => (b.notes || []).some((x) => x.id === keepId))) keepId = uid();
        let nn;
        if (target.id === activeId) {
          /* addNote 返回的是便签对象（不是 {id}） */
          nn = addNote(a.text, true);
          if (nn) {
            nn.id = keepId;
            nn.checked = keepChecked;
            nn.meta = keepMeta;
            /* 行已经建好了，dataset.id 还指着旧 id —— 不同步的话点这一行会找不到 */
            if (nn.row) nn.row.dataset.id = keepId;
            renderList();
          }
        } else {
          nn = { id: keepId, text: a.text, checked: keepChecked, meta: keepMeta, hidden: false, row: null };
          target.notes.push(nn);
        }
        renderPanel(); save();
        return { ok: true, data: { id: nn.id, board: target.id, restoredFrom: bh.bucket } };
      }

      if (method === 'DELETE') {
        const mode = String(q.get('mode') || 'hard').toLowerCase();
        if (mode === 'hard') {
          const bucket = bh.bucket === 'trash' ? trash : archive;
          bucket.splice(bh.index, 1);
          mark('彻底删除');
          renderPanel(); save();
          return { ok: true, data: { id, mode: 'hard' } };
        }
        return apiErr('not-in-bucket', { id, bucket: bh.bucket, mode }, '桶里的便签只能用 mode=hard 删除');
      }

      return apiErr('not-found');
    }

    const n = hit.note;

    if (method === 'GET') return { ok: true, data: { board: { id: hit.board.id, name: hit.board.name }, note: noteOut(n) } };

    if (act === 'copy' && method === 'POST') { await copyText(n.text); return { ok: true, data: { copied: true, id } }; }

    if (act === 'restore' && method === 'POST') {
      /* 便签已经在 boards 里（没进桶）：不是「从桶里恢复」，没有可恢复的东西 */
      const inTrash = trash.some((x) => x.id === id);
      const bucket = inTrash ? trash : archive;
      const bi = bucket.findIndex((x) => x.id === id);
      if (bi < 0) return apiErr('not-in-bucket', { id });
      const a = bucket[bi];
      const target = boardOf(a.boardId) || boardOf(activeId) || boards[0];
      if (target.id === activeId) {
        bucket.splice(bi, 1);
        const nn = addNote(a.text);
        renderPanel(); save();
        return { ok: true, data: { id: nn.id, board: target.id } };
      }
      mark(inTrash ? '恢复便签' : '取消归档');
      bucket.splice(bi, 1);
      const nn = { id: uid(), text: a.text, checked: !!a.checked, meta: a.meta || {}, hidden: false, row: null };
      target.notes.push(nn);
      renderPanel(); save();
      return { ok: true, data: { id: nn.id, board: target.id } };
    }

    if (method === 'PATCH') {
      if (typeof body.text === 'string') {
        if (hit.board.id === activeId) setText(n, body.text);
        else { mark('修改文本'); n.text = body.text; save(); }
      }
      if ('checked' in body) {
        n.checked = !!body.checked;
        if (n.row) paintRow(n);
        save();
      }
      if (body.meta && typeof body.meta === 'object' && !Array.isArray(body.meta)) {
        const merged = Object.assign({}, n.meta || {});
        for (const k in body.meta) {
          if (body.meta[k] === null) delete merged[k];
          else merged[k] = body.meta[k];
        }
        n.meta = merged;
        save();
      }
      return { ok: true, data: { board: { id: hit.board.id, name: hit.board.name }, note: noteOut(n) } };
    }

    if (method === 'DELETE') {
      const mode = String(q.get('mode') || 'trash').toLowerCase();
      if (hit.board.id === activeId) {
        if (mode === 'archive') archiveNote(n.id);
        else if (mode === 'hard') removeNote(n.id);
        else trashNote(n.id);
      } else {
        mark(mode === 'hard' ? '彻底删除' : mode === 'archive' ? '归档' : '删除便签');
        hit.board.notes.splice(hit.index, 1);
        if (mode !== 'hard') {
          /* 入桶必须带上 checked / meta：否则从归档、垃圾站恢复回来勾选态和标签全丢 */
          (mode === 'archive' ? archive : trash).unshift({
            id: n.id, text: n.text, at: Date.now(), boardId: hit.board.id,
            checked: !!n.checked, meta: n.meta || {}
          });
        }
        renderPanel(); save();
      }
      return { ok: true, data: { id, mode } };
    }
  }

  return apiErr('not-found');
}

api.onApiRequest(async (msg) => {
  let payload;
  try { payload = await handleApi(msg); } catch (e) { payload = apiErr('api-error', String((e && e.message) || e)); }
  api.replyApi(msg.id, payload);
});

/* ---------------- 接口页面 ---------------- */
/* 接口清单唯一来源：页面渲染与「复制说明」都由这份生成，别处不得再抄 */
const API_ENDPOINTS = [
  { g: '读取', m: 'GET', p: '/api/state', d: '全量（boards + activeId + archive + trash）' },
  { g: '读取', m: 'GET', p: '/api/meta', d: '版本与统计' },
  { g: '读取', m: 'GET', p: '/api/boards', d: '便签栏列表' },
  { g: '读取', m: 'GET', p: '/api/notes?board=:id', d: '某栏便签（不传取当前栏）' },
  { g: '读取', m: 'GET', p: '/api/notes/:id', d: '单条便签' },
  { g: '读取', m: 'GET', p: '/api/archive', d: '归档列表' },
  { g: '读取', m: 'GET', p: '/api/trash', d: '垃圾站列表' },
  { g: '读取', m: 'GET', p: '/api/search?q=&scope=&limit=', d: '全库搜索（scope: all|notes|archive|trash|boardName）' },
  { g: '读取', m: 'GET', p: '/api/clipboard', d: '读剪贴板' },
  { g: '读取', m: 'GET', p: '/api/plugins', d: '插件列表' },
  { g: '读取', m: 'GET', p: '/api/watch', d: 'SSE 实时推送（主进程长连接）' },
  { g: '写入', m: 'POST', p: '/api/boards', d: '新建便签栏 {name}' },
  { g: '写入', m: 'PATCH', p: '/api/boards/:id', d: '重命名 {name}' },
  { g: '写入', m: 'POST', p: '/api/boards/:id/activate', d: '切换当前栏' },
  { g: '写入', m: 'POST', p: '/api/notes', d: '新建便签 {text,board,checked}' },
  { g: '写入', m: 'PATCH', p: '/api/notes/:id', d: '改文本 / 勾选 / meta' },
  { g: '写入', m: 'POST', p: '/api/notes/:id/copy', d: '复制到剪贴板' },
  { g: '写入', m: 'POST', p: '/api/notes/:id/restore', d: '从归档 / 垃圾站恢复' },
  { g: '写入', m: 'POST', p: '/api/clipboard', d: '写剪贴板 {text}' },
  { g: '写入', m: 'POST', p: '/api/undo', d: '撤回' },
  { g: '写入', m: 'POST', p: '/api/redo', d: '重做' },
  { g: '写入', m: 'POST', p: '/api/plugins', d: '注册插件 {name,url}' },
  { g: '删除', m: 'DELETE', p: '/api/boards/:id', d: '删便签栏（最后一栏拒绝）' },
  { g: '删除', m: 'DELETE', p: '/api/notes/:id?mode=', d: 'mode: trash|archive|hard' },
  { g: '删除', m: 'DELETE', p: '/api/plugins/:id', d: '删插件' },
  { g: '系统', m: 'GET|POST', p: '/api/notify', d: '通知列表 / 推送 {ico,tag,message}' },
  { g: '系统', m: 'POST', p: '/api/notify/read', d: '标记已读 {ids} 或 {all:true}' },
  { g: '系统', m: 'POST', p: '/api/notify/clear', d: '清空通知' },
  { g: '系统', m: 'POST', p: '/api/quit', d: '优雅退出应用' },
  { g: 'el', m: 'GET', p: '/api/el', d: '自描述：endpoints / fns / danger / contract' },
  { g: 'el', m: 'GET', p: '/api/el/state', d: '界面语义快照（面板、当前栏、工具、报错数）' },
  { g: 'el', m: 'GET', p: '/api/el/map', d: '可交互元素清单（找选择器优先用）' },
  { g: 'el', m: 'GET', p: '/api/el/find?sel=', d: '按选择器查元素' },
  { g: 'el', m: 'GET', p: '/api/el/tree?sel=', d: '结构树' },
  { g: 'el', m: 'GET', p: '/api/el/wait?sel=', d: '等元素出现 / 消失' },
  { g: 'el', m: 'GET', p: '/api/el/errors', d: '渲染层报错' },
  { g: 'el', m: 'GET', p: '/api/el/shot', d: '截图（可 save=路径）' },
  { g: 'el', m: 'POST', p: '/api/el/click', d: '按选择器点击 {sel,which}' },
  { g: 'el', m: 'POST', p: '/api/el/input', d: '输入 {sel,value}' },
  { g: 'el', m: 'POST', p: '/api/el/key', d: '按键 {key,ctrl}' },
  { g: 'el', m: 'POST', p: '/api/el/call', d: '调白名单函数 {fn,args}' },
  { g: 'el', m: 'POST', p: '/api/el/eval', d: '执行表达式 {code}' },
  { g: 'el', m: 'POST', p: '/api/el/do', d: '批量 {steps}' }
];

let guideText = '';

/* 速查文本由 API_ENDPOINTS 生成，不再从主进程取，避免两份清单各自漂移 */
function buildGuide(info) {
  const out = [
    '# NanoNote 本机 HTTP 接口（速查）',
    '',
    '> 本文件不落盘，由页面接口清单自动生成，唯一来源 resources/app/api/page.js 的 API_ENDPOINTS。',
    '> 完整契约见安装根目录 API.md；运行时自描述见 GET /api/el。',
    '',
    '当前地址：' + ((info && info.running && info.url) || '未启动'),
    '只绑 127.0.0.1。成功统一 {"ok":true,"data":...}；失败 {"ok":false,"error":"...","detail?":...,"hint?":"..."}，并配 4xx/5xx 状态码。列表 data 统一 {"items":[],"total":N}，路径均以 /api 开头。',
    ''
  ];
  const groups = [];
  for (const e of API_ENDPOINTS) if (groups.indexOf(e.g) < 0) groups.push(e.g);
  for (const g of groups) {
    out.push('## ' + g);
    for (const e of API_ENDPOINTS) {
      if (e.g !== g) continue;
      out.push('- ' + (e.m + '       ').slice(0, 7) + ' ' + e.p);
    }
    out.push('');
  }
  out.push('参数、错误码、插件与子进程协议以 API.md 为准；el 命令行为 el.py。');
  return out.join('\n');
}

function renderApiPage(info) {
  guideText = buildGuide(info);
  apiUrlEl.textContent = info && info.running ? info.url : '未启动';
  apiDotEl.classList.toggle('on', !!(info && info.running));

  apiListEl.replaceChildren();
  const frag = document.createDocumentFragment();
  for (const e of API_ENDPOINTS) {
    const row = document.createElement('div');
    row.className = 'api-ep';
    const m = document.createElement('span');
    m.className = 'm ' + e.m;
    m.textContent = e.m;
    const c = document.createElement('code');
    c.textContent = e.p;
    const d = document.createElement('span');
    d.className = 'd';
    d.textContent = e.d;
    c.appendChild(d);
    row.appendChild(m);
    row.appendChild(c);
    frag.appendChild(row);
  }
  apiListEl.appendChild(frag);
}

async function refreshApiPane() {
  let info = { running: false, url: '' };
  try { info = await api.apiInfo(); } catch (e) {}
  if (info && info.port) window.__apiPort = info.port;
  renderApiPage(info);
  renderPlugins();
}

$('api-refresh').addEventListener('click', async () => {
  let info = { running: false, url: '' };
  try { info = await api.apiInfo(); } catch (e) {}
  renderApiPage(info);
  toastMsg(info.running ? '接口在线' : '接口未启动');
});
$('api-copy').addEventListener('click', async () => {
  if (!guideText) return;
  await api.copy(guideText);
  toastMsg('说明已复制');
});

/* 全局刷新：重新加载整个渲染层。
 * 平时由主进程热载自动触发，这里是给 el / 脚本调用的程序化入口，返回 ok 表示已发起重载。 */
function reloadApp() {
  // 不 await：重载会掐断本次请求的回执，等了也只会变 timeout。
  // 返回 ok 表示"已发起重载"，要确认就重载后再取一次 state。
  try { api.reloadApp(); return { ok: true }; }
  catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}

/* 插件入口：外部程序 POST /api/plugins 注册后，这里出现按钮 */
async function renderPlugins() {
  const box = $('api-plugins');
  let list = [];
  try { list = await api.pluginsGet(); } catch (e) { list = []; }
  box.replaceChildren();
  for (const p of list) {
    const b = document.createElement('button');
    b.className = 'plug';
    b.textContent = p.name || '插件';
    b.title = p.url;
    b.addEventListener('click', () => { try { api.openExternal(p.url); } catch (e) {} });
    box.appendChild(b);
  }
}

/* 接口控制台：直接在页面里发请求 */
$('api-send').addEventListener('click', async () => {
  const out = $('api-out');
  const m = $('api-method').value;
  let path = $('api-path').value.trim();
  if (!path) path = '/api/state';
  if (path[0] !== '/') path = '/' + path;
  const raw = $('api-body').value.trim();
  out.textContent = '…';
  try {
    const opts = { method: m, headers: {} };
    if (raw && m !== 'GET') {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = raw;
    }
    const r = await fetch('http://127.0.0.1:' + (window.__apiPort || 7719) + path, opts);
    const txt = await r.text();
    try { out.textContent = JSON.stringify(JSON.parse(txt), null, 2); }
    catch (e) { out.textContent = txt; }
  } catch (e) {
    out.textContent = '请求失败：' + ((e && e.message) || e);
  }
});

/* ---------------- 全屏编辑器 ---------------- */
edArea.addEventListener('keydown', (e) => {
  e.stopPropagation();
  // 没有框选时 Ctrl+C = 复制整篇；框选了就交给浏览器
  if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C') &&
      edArea.selectionStart === edArea.selectionEnd) {
    e.preventDefault();
    copyText(edArea.value);
    return;
  }
  if (e.key === 'Escape') { e.preventDefault(); closeEditor(true); }
  else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); closeEditor(true); }
  // Ctrl+Z：和代码编辑器同一个口径 —— 直接退出，不保存（Shift+Ctrl+Z 留给原生重做）
  else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && String(e.key).toLowerCase() === 'z') {
    e.preventDefault();
    const changed = edArea.value !== edOriginal;
    closeEditor(false);
    if (changed) toastMsg('已放弃改动');
  }
});
$('ed-ok').addEventListener('click', () => closeEditor(true));
$('ed-save').addEventListener('click', () => closeEditor(true));
$('ed-exit').addEventListener('click', () => closeEditor(false));

/* 顶部空白区：
 *   按住并移动 → 拖窗口
 *   单击       → 没改动就直接退出；有改动就在点击位置弹出「保存 / 直接退出」
 * 两个按钮出现在点击处，第二下不用再去找它们。 */
