'use strict';

/* 锁视图：只读 local-agent-bus 的总线快照（默认 7660/api/state）。
 * 三页：锁 / 成员 / 汇报。不提供任何抢锁、改锁的操作 —— 只负责"看 + 转述"。 */

const NS_TOOL = 'nanonote:tool';
const NS_HOST = 'nanonote:host';

let INST = '';
let SEQ = 0;
const pending = new Map();
let alive = true;
let timer = 0;
let tab = 'locks';
let cfg = { port: 7660, interval: 5 };
let snap = null;
let err = '';

const $ = (id) => document.getElementById(id);

function call(type, data, timeoutMs) {
  return new Promise((resolve) => {
    const id = 'c' + (++SEQ);
    const t = setTimeout(() => { if (pending.delete(id)) resolve({ ok: false, error: 'timeout' }); }, timeoutMs || 8000);
    pending.set(id, (v) => { clearTimeout(t); resolve(v); });
    parent.postMessage(Object.assign({ ns: NS_TOOL, type, id, inst: INST }, data || {}), '*');
  });
}

function pushcfg(patch) {
  cfg = Object.assign({}, cfg, patch);
  parent.postMessage({ ns: NS_TOOL, type: 'config', inst: INST, cfg: patch }, '*');
}

function tail(p, n) {
  const parts = String(p || '').split(/[\\/]+/).filter(Boolean);
  return parts.slice(-(n || 2)).join('\\');
}

function secs(until) {
  const s = Math.round((until * 1000 - Date.now()) / 1000);
  return s;
}

function fmtLeft(s) {
  if (s <= 0) return '已到期';
  if (s < 60) return s + 's';
  const m = Math.floor(s / 60);
  return m + 'm' + String(s % 60).padStart(2, '0');
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function render() {
  const view = $('view');
  view.replaceChildren();
  const ok = !!snap;
  $('dot').className = 'dot' + (ok ? ' on' : ' bad');
  const locks = ok ? (snap.locks || []) : [];
  const agents = ok ? (snap.agents || []) : [];
  $('sum').textContent = ok
    ? ('锁视图 · ' + locks.length + ' 把 / ' + agents.length + ' 个 agent')
    : '锁视图 · 总线未连上';
  $('empty').classList.toggle('show', !ok);
  if (!ok) { $('empty').textContent = err || '读不到总线'; return; }

  if (tab === 'agents') {
    if (!agents.length) { view.appendChild(el('div', 'hint', '当前没有 agent 在线')); return; }
    agents.forEach((a) => {
      const row = el('div', 'agent');
      row.appendChild(el('span', 'n', a.name || '?'));
      row.appendChild(el('span', 'caps', (a.caps || []).join(' · ')));
      row.appendChild(el('span', 'st', a.status || (a.idle ? '空闲' : '')));
      view.appendChild(row);
    });
    return;
  }

  if (tab === 'reports') {
    const reps = (snap.reports || []).slice().reverse();
    if (!reps.length) { view.appendChild(el('div', 'hint', '还没有汇报')); return; }
    reps.slice(0, 40).forEach((r) => {
      const box = el('div', 'rep');
      const who = r.agent || r.from || '';
      const at = r.at ? new Date(r.at * 1000) : null;
      const hh = at ? String(at.getHours()).padStart(2, '0') + ':' + String(at.getMinutes()).padStart(2, '0') : '';
      box.appendChild(el('div', 'h', (hh ? hh + ' · ' : '') + who));
      box.appendChild(el('div', 't', String(r.text || '')));
      view.appendChild(box);
    });
    return;
  }

  // 锁
  const waiting = snap.waiting || {};
  if (!locks.length && !Object.keys(waiting).length) {
    view.appendChild(el('div', 'hint', '现在没有锁'));
    return;
  }
  locks.slice().sort((a, b) => (a.until || 0) - (b.until || 0)).forEach((l) => {
    const item = el('div', 'item');
    const l1 = el('div', 'line1');
    l1.appendChild(el('span', 'name', tail(l.path, 2)));
    const who = el('span', 'who' + (l.owner === 'human' ? ' me' : ''), l.owner || '?');
    l1.appendChild(who);
    const left = secs(l.until);
    const lf = el('span', 'left' + (l.expiring || left < 15 ? ' warn' : ''), fmtLeft(left));
    l1.appendChild(lf);
    item.appendChild(l1);
    item.appendChild(el('div', 'path', String(l.path || '')));
    const q = waiting[l.path];
    if (q && q.length) item.appendChild(el('div', 'q', '排队：' + q.join(' → ')));
    view.appendChild(item);
  });
  Object.keys(waiting).forEach((p) => {
    if (locks.some((l) => l.path === p)) return;
    const item = el('div', 'item');
    const l1 = el('div', 'line1');
    l1.appendChild(el('span', 'name', tail(p, 2)));
    l1.appendChild(el('span', 'left', '排队中'));
    item.appendChild(l1);
    item.appendChild(el('div', 'path', p));
    item.appendChild(el('div', 'q', '排队：' + (waiting[p] || []).join(' → ')));
    view.appendChild(item);
  });
}

async function refresh() {
  const url = 'http://127.0.0.1:' + (Number(cfg.port) || 7660) + '/api/state';
  const r = await call('http', { url, method: 'GET', timeout: 3500 }, 6000);
  if (!r || !r.ok) {
    snap = null;
    err = (r && r.status ? ('HTTP ' + r.status) : (r && r.error) || '') + '｜总线没起？先跑 python hub.py';
    render();
    return;
  }
  try {
    snap = JSON.parse(r.text || '{}');
    err = '';
  } catch (e) {
    snap = null;
    err = '总线返回的不是 JSON';
  }
  render();
}

function asText() {
  if (!snap) return '总线未连上';
  const lines = [];
  const now = new Date();
  lines.push('锁视图 ' + now.toLocaleString() + '（' + (cfg.port || 7660) + '）');
  (snap.locks || []).forEach((l) => {
    lines.push('· ' + l.path + '  ← ' + l.owner + '  剩 ' + fmtLeft(secs(l.until)) +
      (l.expiring ? '（到期待续）' : ''));
  });
  if (!(snap.locks || []).length) lines.push('（当前没有锁）');
  Object.keys(snap.waiting || {}).forEach((p) => {
    lines.push('  排队 ' + p + ' : ' + (snap.waiting[p] || []).join(' → '));
  });
  lines.push('agent: ' + (snap.agents || []).map((a) => a.name + (a.idle ? '(闲)' : '')).join('、'));
  return lines.join('\n');
}

async function copyText() {
  const txt = asText();
  await call('clipboard', { text: txt });
  const btn = $('btn-copy');
  btn.textContent = '已复制';
  setTimeout(() => { btn.textContent = '复制为文字'; }, 1200);
}

$('btn-refresh').addEventListener('click', refresh);
$('btn-copy').addEventListener('click', copyText);

function schedule() {
  clearInterval(timer);
  timer = setInterval(() => { if (alive) refresh(); }, Math.max(2, Number(cfg.interval) || 5) * 1000);
}

window.nnSetActive = (on) => { alive = !!on; if (alive) refresh(); };

window.addEventListener('message', (ev) => {
  const m = ev.data;
  if (!m || m.ns !== NS_HOST) return;
  if (m.type === 'hello') {
    INST = m.inst || '';
    cfg = Object.assign(cfg, m.toolCfg || {}, m.cfg || {});
    parent.postMessage({
      ns: NS_TOOL, type: 'register', inst: INST,
      caps: {
        label: '锁',
        tabs: [
          { id: 'locks', label: '锁' },
          { id: 'agents', label: '成员' },
          { id: 'reports', label: '汇报' }
        ],
        settings: [
          { key: 'port', label: '总线端口', type: 'number', def: 7660, hint: '看板默认 7660' },
          { key: 'interval', label: '刷新间隔(秒)', type: 'number', def: 5, hint: '2~120' }
        ]
      }
    }, '*');
    refresh();
    schedule();
    return;
  }
  if (m.type === 'result') {
    const cb = pending.get(m.id);
    if (cb) { pending.delete(m.id); cb(m.value); }
    return;
  }
  if (m.type === 'tab') {
    tab = String(m.id || 'locks');
    render();
    return;
  }
  if (m.type === 'config') {
    cfg = Object.assign(cfg, m.cfg || {});
    refresh();
    schedule();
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