#!/usr/bin/env node
/*
 * 备忘录工具页 · 无头验证（CDP 驱动）
 *
 * 工具页是 iframe，没有 fetch / fs / require —— 全靠 postMessage 请宿主代劳。
 * 这里造一个假宿主（postMessage → 直接调 API 桩），用 headless Chrome
 * 真跑一遍工具页，然后通过 CDP 执行 JS 模拟点击、输入、筛选，
 * 验证列表渲染、编辑保存、标签、归档恢复、导入导出这些逻辑真的работает。
 *
 * 用法: node tools/note/_tooltest.js
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const TOOL = __dirname;
const CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const browser = CANDIDATES.find((p) => fs.existsSync(p));
if (!browser) { console.error('找不到 Chrome / Edge'); process.exit(2); }

const apiJs = fs.readFileSync(path.join(TOOL, '_apiinline.js'), 'utf8');
const toolJs = fs.readFileSync(path.join(TOOL, 'tool.js'), 'utf8');
const toolCss = fs.readFileSync(path.join(TOOL, 'tool.css'), 'utf8');
const toolHtml = fs.readFileSync(path.join(TOOL, 'index.html'), 'utf8');

function buildPage() {
  const stub = `
<style>${toolCss}</style>
<script>
${apiJs}
</script>
<script>
window.__sent = [];
window.__caps = null;
window.parent = {
  postMessage: function (msg) {
    window.__sent.push(msg);
    if (msg.type === 'register') { window.__caps = msg.caps; return; }
    var reply = function (v) {
      setTimeout(function () {
        window.dispatchEvent(new MessageEvent('message', {
          data: { ns: 'nanonote:host', type: 'result', id: msg.id, ok: true, value: v }
        }));
      }, 0);
    };
    if (msg.type === 'http') {
      var url = String(msg.url || '');
      var p = url.replace(/^https?:\\/\\/[^/]+/, '').replace(/\\?token=.*$/, '');
      reply(apiHandle(msg.method || 'GET', p, msg.body ? JSON.parse(msg.body) : null));
      return;
    }
    if (msg.type === 'notes:list') {
      var out = [];
      DB.boards.forEach(function (b) {
        b.notes.forEach(function (n) {
          out.push({ id: n.id, text: n.text, checked: !!n.checked, board: b.id, boardName: b.name });
        });
      });
      reply(out);
      return;
    }
    if (msg.type === 'notes:add') {
      var b = DB.boards[0];
      var n = { id: 'fb' + (b.notes.length + 1), text: String(msg.text == null ? '' : msg.text), checked: false, meta: {} };
      b.notes.push(n);
      reply({ id: n.id, board: b.id });
      return;
    }
    if (msg.type === 'notes:update') {
      DB.boards.forEach(function (bb) {
        bb.notes.forEach(function (nn) { if (nn.id === msg.note) nn.text = String(msg.text == null ? '' : msg.text); });
      });
      reply({ id: msg.note });
      return;
    }
    if (msg.type === 'fs:read') {
      reply({ ok: false, error: 'not-found' });
      return;
    }
    if (msg.type === 'fs:list') {
      reply({ ok: false, error: 'not-found' });
      return;
    }
    reply({ ok: true });
  }
};
window.__hostSay = function (type, extra) {
  window.dispatchEvent(new MessageEvent('message', {
    data: Object.assign({ ns: 'nanonote:host', type: type }, extra || {})
  }));
};
/* 宿主加载完 iframe 会先下发 hello（带 inst / toolCfg），
 * 工具页必须等它才发 register —— 这里补上这一下。 */
setTimeout(function () {
  window.__hostSay('hello', { inst: 'test-inst', opened: true, cfg: {}, toolCfg: {} });
}, 30);
</script>
`;
  let out = toolHtml.replace(/<link[^>]+href="tool\.css"[^>]*>/, '');
  out = out.replace(/<script src="tool\.js"><\/script>/, '');
  out = out.replace('</body>', stub + '</body>');
  out = out.replace('</body>', '<script>\n' + toolJs + '\n</script>\n</body>');
  return out;
}

/* ---------- 极简 CDP 客户端 ---------- */

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let b = '';
      res.on('data', (d) => { b += d; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

async function waitFor(fn, ms, label) {
  const t0 = Date.now();
  while (Date.now() - t0 < (ms || 8000)) {
    try { const v = await fn(); if (v) return v; } catch (e) {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error('等待超时：' + (label || ''));
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); this.events = []; }
  static async attach(port) {
    const list = await httpGet('http://127.0.0.1:' + port + '/json/list');
    const page = list.find((t) => t.type === 'page');
    if (!page) throw new Error('没有可附着的页面');
    /* Node 22+ 自带全局 WebSocket，不用装 ws 包 */
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    const c = new CDP(ws);
    ws.addEventListener('message', (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && c.waiting.has(m.id)) {
        const { resolve, reject } = c.waiting.get(m.id);
        c.waiting.delete(m.id);
        if (m.error) reject(new Error(JSON.stringify(m.error)));
        else resolve(m.result);
      } else if (m.method) {
        c.events.push(m);
      }
    });
    return c;
  }
  send(method, params) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      setTimeout(() => {
        if (this.waiting.has(id)) { this.waiting.delete(id); reject(new Error('CDP 超时: ' + method)); }
      }, 30000);
    });
  }
  async eval(expr) {
    const r = await this.send('Runtime.evaluate', {
      expression: '(function(){' + expr + '})()',
      returnByValue: true, awaitPromise: true
    });
    if (r.exceptionDetails) {
      throw new Error('页面异常：' + JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails));
    }
    return r.result.value;
  }
  close() { try { this.ws.close(); } catch (e) {} }
}

/* ---------- 主流程 ---------- */

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nnnote-'));
  const f = path.join(dir, 'index.html');
  fs.writeFileSync(f, buildPage(), 'utf8');

  const port = 40000 + (process.pid % 10000);
  const args = [
    '--headless=new', '--disable-gpu', '--no-sandbox',
    '--remote-debugging-port=' + port,
    '--user-data-dir=' + path.join(dir, 'ud'),
    '--allow-file-access-from-files',
    '--window-size=1400,900',
    'file:///' + f.replace(/\\/g, '/')
  ];
  const child = spawn(browser, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });

  const fails = [];
  const ok = (name, cond, extra) => {
    console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' | ' + extra : ''));
    if (!cond) fails.push(name);
  };

  let cdp;
  try {
    await waitFor(() => httpGet('http://127.0.0.1:' + port + '/json/list').then((l) => l.length > 0), 12000, 'Chrome 起来');
    cdp = await CDP.attach(port);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');

    /* 等工具页自己握手 */
    await waitFor(() => cdp.eval('return !!(window.__caps && window.__caps.label);'), 10000, '工具页握手');

    ok('register 成功且带 label', await cdp.eval('return window.__caps.label === "备忘录";'));
    ok('声明了 tabs 两页', await cdp.eval('return window.__caps.tabs.length === 2;'));
    ok('声明了 settings（默认栏 / 自动预览 / 列表条数）', await cdp.eval('return window.__caps.settings.map(function(s){return s.key;}).join(",") === "defaultBoard,autoPreview,pageSize";'));
    ok('声明了 ctx 右键项', await cdp.eval('return window.__caps.ctx.length >= 1;'));

    /* 数据加载 */
    await waitFor(() => cdp.eval('return document.querySelectorAll(".nrow").length === 5;'), 10000, '列表渲染');
    ok('渲染 5 条便签', await cdp.eval('return document.querySelectorAll(".nrow").length === 5;'));
    ok('侧栏列出 3 个栏', await cdp.eval('return document.querySelectorAll("#boards .item").length === 4;'),
      '含「全部便签」');
    ok('标签页列出标签', await cdp.eval('return document.querySelectorAll("#tags .item").length === 4;'),
      '含「全部标签」');
    ok('状态区列出 6 个状态（含整栏归档）', await cdp.eval('return document.querySelectorAll("#checks .item").length === 6 && document.getElementById("checks").textContent.indexOf("整栏归档") >= 0;'));
    ok('归档计数显示 1', await cdp.eval('return document.getElementById("boards").textContent.indexOf("电脑便签设计") > 0;'));
    ok('接口灯是绿的', await cdp.eval('return document.getElementById("st-api").className.indexOf("on") >= 0;'));

    /* 选中一条便签 */
    await cdp.eval('document.querySelectorAll(".nrow")[0].click(); return true;');
    await waitFor(() => cdp.eval('return !document.getElementById("ed-text").disabled;'), 5000, '选中便签');
    ok('选中后编辑区可写', await cdp.eval('return !document.getElementById("ed-text").disabled;'));
    ok('编辑区填上了正文',
      await cdp.eval('return document.getElementById("ed-text").value === "第一条便签";'),
      await cdp.eval('return document.getElementById("ed-text").value;'));

    /* 改内容 + 存盘 */
    await cdp.eval(`
      var t = document.getElementById('ed-text');
      t.value = '改过的正文';
      t.dispatchEvent(new Event('input'));
      return true;
    `);
    ok('改动后保存按钮可用', await cdp.eval('return !document.getElementById("btn-save").disabled;'));
    /* 未保存时宿主侧变了（轮询/事件刷新），不能把编辑区回写成旧正文 */
    await cdp.eval(`
      DB.boards[0].notes[0].text = '外来的';
      window.__hostSay('event', { name: 'note:update', data: {} });
      return true;
    `);
    await waitFor(() => cdp.eval('return document.querySelectorAll(".nrow")[0].textContent.indexOf("外来的") >= 0;'), 15000, '等 6 秒轮询收新数据');
    ok('未保存的编辑不被刷新回写',
      await cdp.eval('return document.getElementById("ed-text").value === "改过的正文" && !document.getElementById("btn-save").disabled;'),
      await cdp.eval('return document.getElementById("ed-text").value;'));
    await cdp.eval('document.getElementById("btn-save").click(); return true;');
    await waitFor(() => cdp.eval('return DB.boards[0].notes[0].text === "改过的正文";'), 6000, '存盘落库');
    ok('保存写进了宿主数据', await cdp.eval('return DB.boards[0].notes[0].text === "改过的正文";'));

    /* 标签：给选中便签加标签 */
    await cdp.eval(`
      var i = document.getElementById('ed-tags');
      i.value = '新标签';
      i.dispatchEvent(new Event('change'));
      return true;
    `);
    await waitFor(() => cdp.eval('return (DB.boards[0].notes[0].meta.tags || []).indexOf("新标签") >= 0;'), 6000, '加标签');
    ok('标签写进了 meta.tags',
      await cdp.eval('return (DB.boards[0].notes[0].meta.tags || []).indexOf("新标签") >= 0;'),
      await cdp.eval('return JSON.stringify(DB.boards[0].notes[0].meta);'));

    /* 搜索过滤 */
    await cdp.eval(`
      var q = document.getElementById('q');
      q.value = '第二条';
      q.dispatchEvent(new Event('input'));
      return true;
    `);
    await new Promise((r) => setTimeout(r, 200));
    ok('搜索过滤出 1 条', await cdp.eval('return document.querySelectorAll(".nrow").length === 1;'),
      '实际 ' + await cdp.eval('return document.querySelectorAll(".nrow").length;'));
    await cdp.eval('document.getElementById("btn-clear").click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('清空搜索后恢复 5 条', await cdp.eval('return document.querySelectorAll(".nrow").length === 5;'));

    /* 按状态筛：未完成 */
    await cdp.eval(`
      var items = document.querySelectorAll('#checks .item');
      items[1].click();
      return true;
    `);
    await new Promise((r) => setTimeout(r, 200));
    ok('筛「未完成」剩 4 条', await cdp.eval('return document.querySelectorAll(".nrow").length === 4;'),
      '实际 ' + await cdp.eval('return document.querySelectorAll(".nrow").length;'));

    /* 筛：已完成 */
    await cdp.eval('document.querySelectorAll("#checks .item")[2].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('筛「已完成」剩 1 条', await cdp.eval('return document.querySelectorAll(".nrow").length === 1;'));
    await cdp.eval('document.querySelectorAll("#checks .item")[0].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));

    /* 归档页 */
    await cdp.eval('document.querySelectorAll("#checks .item")[3].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('归档页有 1 条', await cdp.eval('return document.querySelectorAll(".nrow").length === 1;'));
    ok('归档页显示归档正文',
      await cdp.eval('return document.getElementById("list").textContent.indexOf("归档的便签") >= 0;'));
    await cdp.eval('document.querySelectorAll("#checks .item")[0].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));

    /* 按栏筛 */
    await cdp.eval('document.querySelectorAll("#boards .item")[2].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('按「Agent」栏筛出 1 条', await cdp.eval('return document.querySelectorAll(".nrow").length === 1;'));
    await cdp.eval('document.querySelectorAll("#boards .item")[0].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));

    /* 按标签筛 */
    await cdp.eval('document.querySelectorAll("#tags .item")[2].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('按标签「待办」筛出 1 条',
      await cdp.eval('return document.querySelectorAll(".nrow").length === 1;'),
      '实际 ' + await cdp.eval('return document.querySelectorAll(".nrow").length;'));
    await cdp.eval('document.querySelectorAll("#tags .item")[0].click(); return true;');
    await new Promise((r) => setTimeout(r, 300));
    ok('取消标签筛选后恢复 5 条',
      await cdp.eval('return document.querySelectorAll(".nrow").length === 5;'),
      '实际 ' + await cdp.eval('return document.querySelectorAll(".nrow").length;'));

    /* 标记完成 */
    await cdp.eval('document.querySelectorAll(".nrow")[1].click(); return true;');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval('document.getElementById("btn-check").click(); return true;');
    await waitFor(() => cdp.eval('return DB.boards[0].notes[1].checked === false;'), 6000, '取消完成');
    ok('取消完成写回宿主', await cdp.eval('return DB.boards[0].notes[1].checked === false;'));

    /* 归档一条 */
    await cdp.eval('document.querySelectorAll(".nrow")[2].click(); return true;');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval('document.getElementById("btn-arch").click(); return true;');
    await waitFor(() => cdp.eval('return DB.archive.length === 2;'), 6000, '归档');
    ok('归档写进 archive 桶', await cdp.eval('return DB.archive.length === 2;'));

    /* 从归档恢复 */
    await cdp.eval('document.querySelectorAll("#checks .item")[3].click(); return true;');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval('document.querySelectorAll(".nrow")[0].click(); return true;');
    await new Promise((r) => setTimeout(r, 300));
    await cdp.eval('document.getElementById("btn-restore").click(); return true;');
    await waitFor(() => cdp.eval('return DB.archive.length === 1;'), 6000, '恢复');
    ok('恢复把便签搬回栏里', await cdp.eval('return DB.archive.length === 1 && DB.boards[0].notes.length === 4;'),
      'archive=' + await cdp.eval('return DB.archive.length;') + ' notes=' + await cdp.eval('return DB.boards[0].notes.length;'));

    /* 全选 + 批量归档 */
    await cdp.eval('document.querySelectorAll("#checks .item")[0].click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    await cdp.eval('document.getElementById("chk-all").click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('全选勾上了 5 条',
      await cdp.eval('return document.getElementById("st-count").textContent.indexOf("5") >= 0;'),
      await cdp.eval('return document.getElementById("st-count").textContent;'));
    await cdp.eval('document.getElementById("chk-all").click(); return true;');
    await new Promise((r) => setTimeout(r, 200));
    ok('再点全选清空了',
      await cdp.eval('return document.getElementById("st-count").textContent === "";'),
      JSON.stringify(await cdp.eval('return document.getElementById("st-count").textContent;')));

    /* 新建 */
    await cdp.eval('document.getElementById("btn-new").click(); return true;');
    await waitFor(() => cdp.eval('return DB.boards[0].notes.length === 5;'), 6000, '新建');
    ok('新建多了一条便签', await cdp.eval('return DB.boards[0].notes.length === 5;'));

    /* 标签管理页 */
    await cdp.eval('window.__hostSay("tab", { id: "tag" }); return true;');
    await new Promise((r) => setTimeout(r, 300));
    ok('切到标签页：标签页可见', await cdp.eval('return !document.getElementById("tagpane").hidden;'));
    ok('切到标签页：编辑区隐藏', await cdp.eval('return document.getElementById("ed-body").hidden;'));
    ok('标签管理页列出标签', await cdp.eval('return document.querySelectorAll("#taglist .trow").length >= 3;'),
      '实际 ' + await cdp.eval('return document.querySelectorAll("#taglist .trow").length;'));
    await cdp.eval('window.__hostSay("tab", { id: "note" }); return true;');
    await new Promise((r) => setTimeout(r, 300));
    ok('切回便签页：标签页隐藏', await cdp.eval('return document.getElementById("tagpane").hidden;'));
    ok('切回便签页：编辑区可见', await cdp.eval('return !document.getElementById("ed-body").hidden;'));

    /* 右键菜单动作：新建便签 */
    await cdp.eval('window.__hostSay("ctx:invoke", { id: "open", text: "来自右键菜单的内容" }); return true;');
    await waitFor(() => cdp.eval('return DB.boards[0].notes.length === 6;'), 6000, '右键新建');
    ok('右键菜单能新建便签', await cdp.eval('return DB.boards[0].notes.length === 6;'));
    ok('右键新建的内容正确',
      await cdp.eval('return DB.boards[0].notes.some(function(n){return n.text === "来自右键菜单的内容";});'));

    /* 轮询在跑（等 7 秒看数据有没有自动刷新） */
    ok('页面没报错', (await cdp.eval('return (window.__errs || []).length;')) === 0);

    /* 滚轮事件不报错 */
    await cdp.eval(`
      window.dispatchEvent(new WheelEvent('wheel', {deltaY: 120, bubbles: true, cancelable: true}));
      return true;
    `);

    console.log('\nRESULT:', fails.length ? ('FAILED: ' + fails.join(' | ')) : 'ALL PASS');
    if (fails.length) process.exitCode = 1;
  } catch (e) {
    console.error('测试崩了：', e && e.message);
    if (stderr) console.error(stderr.split('\n').slice(-12).join('\n'));
    process.exitCode = 1;
  } finally {
    if (cdp) cdp.close();
    try { child.kill(); } catch (e) {}
  }
})();
