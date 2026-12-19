'use strict';

/* 内置通知工具：只做「收 + 看」。
 * 数据由宿主落盘（data\notify.json），外部程序走 POST /api/notify 推入，
 * 这里通过宿主桥 notify:list / notify:read / notify:clear 读写。 */

const NS_TOOL = 'nanonote:tool';
const NS_HOST = 'nanonote:host';
/* 宿主推 notify:push 会立刻刷新；这里的轮询只当兜底（推丢了 / 后台被节流） */
const POLL_MS = 30000;
const MAX_KEEP = 200;

let INST = '';
let SEQ = 0;
const pending = new Map();
let items = [];
let unread = 0;
let alive = true;
let pollTimer = 0;
let clearArmed = 0;
let errText = '';
let lastBadge = null;

const $ = (id) => document.getElementById(id);

function call(type, data, timeoutMs) {
  return new Promise((resolve) => {
    const id = 'c' + (++SEQ);
    const t = setTimeout(() => {
      if (pending.delete(id)) resolve({ ok: false, error: 'timeout' });
    }, timeoutMs || 8000);
    pending.set(id, (v) => { clearTimeout(t); resolve(v); });
    parent.postMessage(Object.assign({ ns: NS_TOOL, type, id, inst: INST }, data || {}), '*');
  });
}

function notify(type, data) {
  parent.postMessage(Object.assign({ ns: NS_TOOL, type, inst: INST }, data || {}), '*');
}

/* 宿主回执统一形状：{ ok, value }；失败时错误文案在 value 里（跟 note 工具同一口径） */
function resultOf(r) {
  if (!r) return { ok: false, error: 'no-reply' };
  if (r.ok === false) {
    const v = r.value;
    const msg = (v && (v.error || v.message)) || (typeof v === 'string' ? v : 'unknown');
    return { ok: false, error: msg, value: v };
  }
  return { ok: true, value: r.value };
}

function toast(text) {
  notify('toast', { text: String(text == null ? '' : text).slice(0, 80) });
}

/* 未读变化时点亮/熄灭宿主标签栏上的灯（caps.badge） */
function syncBadge() {
  const on = unread > 0;
  if (on === lastBadge) return;
  lastBadge = on;
  notify('badge', { on });
}

function fmt(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  const hm = p(d.getHours()) + ':' + p(d.getMinutes());
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return hm;
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
}

function icoUrl(p) {
  if (!p) return '';
  return 'file:///' + encodeURI(String(p).replace(/\\/g, '/')).replace(/#/g, '%23');
}

function render() {
  const list = $('list');
  list.replaceChildren();
  $('empty').classList.toggle('show', !items.length);
  $('dot').classList.toggle('on', unread > 0);
  $('sum').textContent = errText
    ? ('通知 · 读取失败（' + errText + '）')
    : (unread > 0 ? ('通知 · ' + unread + ' 条未读') : '通知');
  $('sum').title = errText || '';
  items.forEach((it) => {
    const row = document.createElement('div');
    row.className = 'row' + (it.read ? '' : ' unread') + (/(^|[^a-z])important([^a-z]|$)/i.test(it.tag) ? ' imp' : '');
    row.dataset.id = it.id;

    const ico = document.createElement('div');
    ico.className = 'ico ph';
    ico.textContent = '';
    if (it.ico) {
      const img = document.createElement('img');
      img.className = 'ico';
      img.src = icoUrl(it.ico);
      img.alt = '';
      img.onerror = () => { img.replaceWith(ico); };
      ico.replaceWith(img);
    }

    const main = document.createElement('div');
    main.className = 'main';
    const top = document.createElement('div');
    top.className = 'top';
    const tag = document.createElement('span');
    tag.className = 'tag';
    tag.textContent = it.tag || 'note';
    const time = document.createElement('span');
    time.className = 'time';
    time.textContent = fmt(it.at || 0);
    top.appendChild(tag);
    top.appendChild(time);
    const msg = document.createElement('div');
    msg.className = 'msg';
    msg.textContent = it.message || '';
    main.appendChild(top);
    main.appendChild(msg);

    const mark = document.createElement('span');
    mark.className = 'mark';

    row.appendChild(ico);
    row.appendChild(main);
    row.appendChild(mark);
    row.addEventListener('click', () => { if (!it.read) readOne(it.id); });
    list.appendChild(row);
  });
}

async function refresh() {
  const res = resultOf(await call('notify:list', { limit: MAX_KEEP }));
  if (!res.ok) {
    /* 失败时保留旧列表，只在标题上说明——不能把故障装成「还没有通知」 */
    errText = res.error || '未知错误';
    render();
    return;
  }
  errText = '';
  const v = res.value || {};
  items = v.items || [];
  unread = v.unread || 0;
  render();
  syncBadge();
}

async function readOne(id) {
  const r = resultOf(await call('notify:read', { ids: [id] }));
  if (!r.ok) toast('标记已读失败：' + r.error);
  await refresh();
}

async function readAll() {
  const r = resultOf(await call('notify:read', { all: true }));
  if (!r.ok) toast('全部已读失败：' + r.error);
  await refresh();
}

async function clearAll() {
  const btn = $('btn-clear');
  const now = Date.now();
  if (now - clearArmed > 4000) {
    clearArmed = now;
    btn.textContent = '再点一次清空';
    setTimeout(() => { if (Date.now() - clearArmed >= 3900) btn.textContent = '清空'; }, 4200);
    return;
  }
  clearArmed = 0;
  btn.textContent = '清空';
  const r = resultOf(await call('notify:clear'));
  if (!r.ok) toast('清空失败：' + r.error);
  await refresh();
}

$('btn-read').addEventListener('click', readAll);
$('btn-clear').addEventListener('click', clearAll);

window.nnSetActive = (on) => {
  alive = !!on;
  if (alive) refresh();
};

function schedule() {
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (alive) refresh(); }, POLL_MS);
}

window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || m.ns !== NS_HOST) return;
  if (m.type === 'hello') {
    INST = m.inst || '';
    notify('register', {
      caps: {
        label: '通知',
        badge: false,           // 初始灭灯；未读变化由 syncBadge 推 badge 消息点亮/熄灭
        events: ['notify'],     // 只收 notify:push（bridge.js 按订阅投递，不再广播给所有工具）
        ctx: []
      }
    });
    refresh();
    schedule();
    return;
  }
  if (m.type === 'result') {
    const cb = pending.get(m.id);
    /* 宿主回执是 { ok, value }；把 ok 一并交给 resultOf，别只看 value */
    if (cb) { pending.delete(m.id); cb({ ok: m.ok !== false, value: m.value }); }
    return;
  }
  if (m.type === 'notify:push') {
    refresh();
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