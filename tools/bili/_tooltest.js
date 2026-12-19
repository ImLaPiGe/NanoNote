/* ====================================================================
 *  bili 工具页自测（无头，不碰真实数据）
 *
 *  仿一个最小 DOM + 假宿主，跑一遍 tool.js：
 *    - 收到 hello 后有没有发 register
 *    - caps 里有没有 ctx / settings / label
 *    - 解析有没有用后端脚本起进程（命令 / 参数对不对）
 *    - 解析出来有没有进列表
 *
 *  跑法：node _tooltest.js
 * ==================================================================== */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* ---------------- 假 DOM ---------------- */

class El {
  constructor(tag) {
    this.tagName = (tag || 'div').toUpperCase();
    this.nodeType = 1;                 // 真实 DOM 才有，canScroll 靠它往上找
    this.parentElement = null;
    this.children = [];
    this.style = {};
    this.className = '';
    this._text = '';
    this.value = '';
    this.checked = false;
    this.innerHTML = '';
    this.classList = { add() {}, remove() {}, toggle() {}, contains() { return false; } };
    this.__h = {};
    this.__overflowY = 'visible';
    this.scrollTop = 0;
    this.scrollHeight = 100;
    this.clientHeight = 100;
  }
  addEventListener(type, fn) { (this.__h[type] = this.__h[type] || []).push(fn); }
  fire(type) { (this.__h[type] || []).forEach((f) => f({ target: this, preventDefault() {} })); }
  get textContent() { return this._text; }
  set textContent(v) { this._text = String(v); }
  get childElementCount() { return this.children.length; }
  get firstChild() { return this.children[0] || null; }
  appendChild(c) { this.children.push(c); return c; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  removeEventListener() {}
  setAttribute() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  focus() {}
}

const elements = new Map();
function el(id) {
  if (!elements.has(id)) elements.set(id, new El('div'));
  return elements.get(id);
}

const sandbox = {
  console,
  setTimeout, clearTimeout, setInterval, clearInterval,
  Promise, JSON, Math, Date, Object, Array, String, Number, Boolean, Error, RegExp, Map, Set
};
sandbox.document = {
  getElementById: (id) => el(id),
  createElement: (t) => new El(t),
  body: new El('body')
};
sandbox.window = {
  addEventListener(type, fn) {
    sandbox.window.__h = sandbox.window.__h || {};
    (sandbox.window.__h[type] = sandbox.window.__h[type] || []).push(fn);
  }
};
sandbox.getComputedStyle = (node) => ({
  overflowY: (node && node.__overflowY) || 'visible'
});
/* 工具页里用的是 window.getComputedStyle，桩也得挂在 window 上 */
sandbox.window.getComputedStyle = sandbox.getComputedStyle;
sandbox.location = {
  pathname: 'E:\\Copy_LAPIGE\\NanoNote\\tools\\bili\\index.html',
  href: 'file:///E:/Copy_LAPIGE/NanoNote/tools/bili/index.html'
};

/* ---------------- 假宿主 ---------------- */

const sent = [];
const execCalls = [];
const fsWrites = [];
const httpCalls = [];
const store = {};          // 假文件系统：写进去的内容能再读出来

function hostSend(msg) {
  (sandbox.window.__h.message || []).forEach((fn) => fn({ data: msg }));
}

sandbox.parent = {
  postMessage(msg) {
    sent.push(msg);
    if (msg.type === 'exec') {
      execCalls.push(msg);
      const reqId = msg.reqId;
      const args = (msg.args || []).join(' ');
      /* 回执：exec 只是「进程起来了」 */
      hostSend({ ns: 'nanonote:host', type: 'result', id: msg.id, ok: true, value: { ok: true, reqId, pid: 4242 } });
      const out = (o) => hostSend({ ns: 'nanonote:host', type: 'exec:event', reqId, kind: 'out', chunk: JSON.stringify(o) + '\n' });
      if (args.indexOf('-c') >= 0) {
        /* 解释器探测 */
        out({ t: 'probe', python: 'C:\\Python313\\python.exe' });
        hostSend({ ns: 'nanonote:host', type: 'exec:event', reqId, kind: 'out', chunk: 'OK|C:\\Python313\\python.exe|2026.08.19\n' });
      } else if (args.indexOf('parse') >= 0) {
        out({ t: 'url', url: 'BV1xx411c7mD', count: 1 });
        out({
          t: 'item', id: 'v1',
          url: 'https://www.bilibili.com/video/BV1xx411c7mD',
          title: '标题', uploader: 'UP', duration: 2055,
          bvid: 'BV1xx411c7mD', page: 1, playlist: '',
          webpage: 'https://www.bilibili.com/video/BV1xx411c7mD'
        });
        out({ t: 'ok', cmd: 'parse' });
      }
      hostSend({ ns: 'nanonote:host', type: 'exec:event', reqId, kind: 'exit', code: 0, ms: 12 });
      return;
    }
    if (msg.type === 'fs:write') {
      fsWrites.push(msg);
      store[msg.path] = String(msg.text || '');
      hostSend({ ns: 'nanonote:host', type: 'result', id: msg.id, ok: true, value: { ok: true, path: msg.path, size: (msg.text || '').length } });
      return;
    }
    if (msg.type === 'fs:read') {
      const has = Object.prototype.hasOwnProperty.call(store, msg.path);
      const text = has ? store[msg.path] : '';
      hostSend({ ns: 'nanonote:host', type: 'result', id: msg.id, ok: true, value: { ok: has, path: msg.path, size: text.length, text: text } });
      return;
    }
    if (msg.type === 'http') {
      httpCalls.push(msg);
      const body = msg.url.indexOf('/api/notes') >= 0 ? JSON.stringify({ ok: true, data: { id: 'n1' } }) : JSON.stringify({ ok: true, data: { version: '2.0.0' } });
      hostSend({
        ns: 'nanonote:host', type: 'result', id: msg.id, ok: true,
        value: { ok: true, status: 200, headers: {}, size: body.length, text: body }
      });
      return;
    }
    if (msg.id) {
      /* 宿主回「滚轮切页」锁状态：这里假装没锁 */
      const value = msg.type === 'wheelLock' ? false : true;
      hostSend({ ns: 'nanonote:host', type: 'result', id: msg.id, ok: true, value: value });
    }
  }
};

/* ---------------- 载入 tool.js ---------------- */

const src = fs.readFileSync(path.join(__dirname, 'tool.js'), 'utf8');
vm.createContext(sandbox);
vm.runInContext(src, sandbox, { filename: 'tool.js' });

/* ---------------- 断言 ---------------- */

let failed = 0;
function ok(cond, name, extra) {
  if (cond) console.log('  ✓ ' + name);
  else { failed++; console.log('  ✗ ' + name + (extra ? '  → ' + extra : '')); }
}

console.log('bili 工具页自测');

(async () => {
  /* 1) hello → register */
  hostSend({ ns: 'nanonote:host', type: 'hello', inst: 'test-inst', opened: false, cfg: {}, toolCfg: {} });
  await new Promise((r) => setTimeout(r, 30));

  const reg = sent.find((m) => m.type === 'register');
  ok(!!reg, 'hello 后发出 register');
  ok(!!(reg && reg.caps && reg.caps.ctx && reg.caps.ctx.length === 1), 'caps 里有 ctx 项',
    reg && JSON.stringify(reg.caps && reg.caps.ctx));
  ok(!!(reg && reg.caps && reg.caps.settings && reg.caps.settings.length >= 4), 'caps 里有设置项');
  ok(!!(reg && reg.caps && reg.caps.label === 'B站'), 'caps.label 合法');
  ok(!!sent.find((m) => m.type === 'label'), '有 label 回报');

  /* 2) 解析 */
  el('links').value = 'BV1xx411c7mD';
  el('outdir').value = 'E:\\tmp\\bili';
  el('btnParse').fire('click');
  await new Promise((r) => setTimeout(r, 400));

  const cmds = execCalls.map((c) => (c.args || []).join(' '));
  ok(cmds.some((a) => a.indexOf('bili_core.py parse') >= 0), '用后端脚本跑解析', cmds.join(' | '));
  ok(cmds.some((a) => a.indexOf('-u') >= 0), 'python 用 -u 跑（不缓冲）');
  ok(fsWrites.some((w) => String(w.path).indexOf('req-parse.json') >= 0), '解析请求写进了 data\\bili');

  /* 3) 设置页改的值：页面要跟着变，并回写一份到工具自己的 config */
  hostSend({ ns: 'nanonote:host', type: 'toolcfg', cfg: { quality: '4k' } });
  await new Promise((r) => setTimeout(r, 60));
  ok(el('quality').value === '4k', '设置页改的值，页面控件跟着变');
  const savedCfg = sent.filter((m) => m.type === 'config').pop();
  ok(!!(savedCfg && savedCfg.cfg && savedCfg.cfg.quality === '4k'), '改动回写进工具自己的配置');

  /* 4) 持久化：解析结果写进 state.json；重开后能恢复，没下完的标成中断 */
  const statePath = 'E:\\Copy_LAPIGE\\NanoNote\\data\\bili\\state.json';
  const stateWrite = fsWrites.filter((w) => w.path === statePath).pop();
  ok(!!stateWrite, '解析结果写进了 state.json');
  ok(!!stateWrite && String(stateWrite.text).indexOf('BV1xx411c7mD') >= 0, '状态文件里有条目链接');
  ok(!!stateWrite && String(stateWrite.text).indexOf('"checked":true') >= 0, '状态文件里带着勾选状态');

  store[statePath] = JSON.stringify({
    v: 1,
    items: [{ id: 'v1', url: 'https://www.bilibili.com/video/BV1xx411c7mD', title: '上次的条目', checked: true, status: 'downloading' }],
    log: ['上次的日志']
  });
  await sandbox.loadState();
  const allText = (node) => {
    let out = '';
    (function walk(n) { out += (n.textContent || '') + '|'; (n.children || []).forEach(walk); })(node);
    return out;
  };
  ok(el('items').children.length > 0, '重开后列表恢复了上次的条目');
  ok(allText(el('items')).indexOf('上次没下完') >= 0, '没下完的条目标成「已中断」');
  ok(allText(el('log')).indexOf('上次的日志') >= 0, '上次的日志也恢复了');

  /* 5) 滚轮：页面滚不动时上报给宿主换栏；页面自己能滚就不抢 */
  const wheelMsgs = () => sent.filter((m) => m.type === 'wheel');
  const fireWheel = (target, dy) => {
    (sandbox.window.__h.wheel || []).forEach((fn) => fn({
      target: target, deltaY: dy, deltaMode: 0, ctrlKey: false, preventDefault() {}
    }));
  };

  el('log').__overflowY = 'auto';
  el('log').scrollHeight = 900;
  el('log').clientHeight = 200;
  el('log').scrollTop = 100;          // 中间位置 → 还能滚
  const before = wheelMsgs().length;
  fireWheel(el('log'), 120);
  ok(wheelMsgs().length === before, '列表还能滚时不抢滚轮（页面自己滚）');

  el('log').scrollTop = 0;           // 滚到顶了 → 交给宿主换栏
  const before2 = wheelMsgs().length;
  fireWheel(el('log'), -120);
  ok(wheelMsgs().length === before2 + 1, '页面滚不动时把滚轮上报给宿主换栏');
  ok(wheelMsgs().length && wheelMsgs()[wheelMsgs().length - 1].dy === -120, '上报里带了滚动量');
  ok(sent.some((m) => m.type === 'wheelLock' && m.id === 'nn-wheel-lock'), '开机问宿主滚轮锁状态');

  console.log(failed ? ('\n' + failed + ' 项没通过') : '\n全部通过');
  process.exit(failed ? 1 : 0);
})();
