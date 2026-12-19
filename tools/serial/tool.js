'use strict';

/* 串口工具页：只跟父窗口 postMessage 通信，不接触 Electron。 */

const $ = (id) => document.getElementById(id);
const outEl = $('out');
const inEl = $('in');
const portEl = $('port');
const baudEl = $('baud');
const toggleEl = $('toggle');
const hexEl = $('hex');
const ctxEl = $('ctx');

let inst = '';
let reqId = 0;
const pending = new Map();
let opened = false;
let lastAt = 0;
let autoScrollPause = false;
let selectionText = '';
let recordCount = 0;

const CFG_DEFAULT = {
  data: '8', parity: 'N', stop: '1', loop: false,
  ts: true, scroll: true, gap: true,
  port: '', baud: '115200', hex: false, autosave: false,
  sendhex: false, autosend: false, linewait: 1
};
let cfg = Object.assign({}, CFG_DEFAULT);

let rxBuf = [];          // 待成帧的字节
let rxTimer = 0;         // 帧间静默计时器

/* ---------- 通信 ---------- */
function send(type, payload, wantReply) {
  const msg = Object.assign({ ns: 'nanonote:tool', type, inst }, payload || {});
  if (wantReply) {
    const id = 'r' + (++reqId);
    msg.id = id;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      parent.postMessage(msg, '*');
    });
  }
  parent.postMessage(msg, '*');
  return Promise.resolve(true);
}

window.addEventListener('message', (e) => {
  const d = e.data;
  if (!d || d.ns !== 'nanonote:host') return;
  if (d.type === 'hello') {
    inst = d.inst || '';
    // 设置 → 工具 里的全局默认值先垫底，栏级 cfg 再覆盖
    if (d.toolCfg) Object.assign(CFG_DEFAULT, d.toolCfg);
    if (d.cfg) applyCfg(d.cfg);
    opened = !!d.opened;
    syncOpenedUI();
    register();
    refreshPorts();
    return;
  }
  // 设置页改了本工具的配置：立刻应用，不用等重新加载
  if (d.type === 'toolcfg') {
    Object.assign(CFG_DEFAULT, d.cfg || {});
    applyCfg(d.cfg || {});
    send('toast', { text: '设置已更新' });
    return;
  }
  // 宿主事件（只有 caps.events 里订阅过的才会推过来）
  if (d.type === 'event') {
    if (d.name === 'note:add' && CFG_DEFAULT.echoNote) {
      const t = (d.data && d.data.note && d.data.note.text) || '';
      if (t && insertToSend(t, false)) send('toast', { text: '便签已填入发送区' });
    }
    return;
  }
  if (d.type === 'result' && d.id && pending.has(d.id)) {
    const f = pending.get(d.id); pending.delete(d.id); f(d);
    return;
  }
  if (d.type === 'serial:event') { onSerialLine(d.line); return; }
  if (d.type === 'search') { onSearch(d.q); return; }
  if (d.type === 'ctx:invoke') { onCtxInvoke(d.id, d.text); return; }
  if (d.type === 'tool:drop') {
    // 从便签/标签拖进来：只填发送区，不覆盖用户正在编辑的内容
    if (insertToSend(d.text, false)) send('toast', { text: '已复制便签内容到发送区' });
    return;
  }
});

let lastCapsKey = '';
function register() {
  const capsKey = [cfg.port, opened ? 1 : 0].join('|');
  if (capsKey === lastCapsKey) return;   // caps 没变就别重复注册：每次 register 都会重算 contrib 并写盘
  lastCapsKey = capsKey;
  send('register', { caps: {
    label: cfg.port ? 'COM ' + cfg.port.replace(/^COM/i, '') : '串口',
    badge: opened,
    ticker: true,
    search: true,
    ctx: [
      { id: 'text', label: '以文本发送到 ' + (cfg.port || '串口'), hint: 'text', when: { kind: 'text' } },
      { id: 'bin', label: '以 HEX 发送到 ' + (cfg.port || '串口'), hint: 'bin', when: { kind: 'text' } }
    ],
    // 命令：自动进顶栏「工具命令」菜单，带 key 的还能用应用内快捷键
    commands: [
      { id: 'toggle', title: '打开 / 关闭串口', key: 'Ctrl+Alt+O' },
      { id: 'clear', title: '清空接收区', key: 'Ctrl+Alt+K' }
    ],
    // 设置项：渲染在 设置 → 工具，值存在 ui.json 的 toolCfg 里
    settings: [
      { key: 'baud', label: '默认波特率', type: 'select', def: '115200',
        options: ['9600', '19200', '38400', '57600', '115200', '230400', '460800', '921600'],
        hint: '新开串口工具时用这个值' },
      { key: 'scroll', label: '自动滚动', type: 'check', def: true,
        hint: '收到数据时自动滚到最新一行' },
      { key: 'echoNote', label: '便签填入发送区', type: 'check', def: false,
        hint: '新增便签时把内容填进发送区（不会自动发送）' }
    ],
    // 只订阅需要的事件：宿主只推这些，别的消息一条都不会来
    events: ['note:add']
  } });
}

/* 切回工具栏时， iframe 是新建的，按宿主保存的状态恢复开关外观 */
function syncOpenedUI() {
  toggleEl.textContent = opened ? '关闭' : '打开';
  toggleEl.classList.toggle('on', opened);
  send('badge', { on: opened });
}

/* ---------- 日志渲染 ---------- */
function stamp() {
  const d = new Date();
  const p = (n, w) => String(n).padStart(w, '0');
  return p(d.getHours(), 2) + ':' + p(d.getMinutes(), 2) + ':' + p(d.getSeconds(), 2) + '.' + p(d.getMilliseconds(), 3);
}

function appendLine(text, cls) {
  const now = Date.now();
  if (cfg.gap && lastAt && now - lastAt > 5000) {
    const g = document.createElement('span');
    g.className = 'gap';
    outEl.appendChild(g);
  }
  lastAt = now;

  const ln = document.createElement('span');
  ln.className = 'ln' + (cls ? ' ' + cls : '');
  ln.textContent = text;
  outEl.appendChild(ln);
  while (outEl.childNodes.length > 12000) outEl.removeChild(outEl.firstChild);
  recordCount++;

  if (cfg.scroll && !autoScrollPause) {
    outEl.scrollTop = outEl.scrollHeight;
  } else if (outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight > 24) {
    $('tobottom').classList.add('show');
  }
}

function onSerialLine(line) {
  const s = String(line || '');
  if (s === 'READY') { appendLine('内核就绪', 'meta'); return; }
  if (s.indexOf('PORTS ') === 0) { fillPorts(s.slice(6)); return; }
  if (s.indexOf('OPENED ') === 0) {
    opened = true;
    cfg.port = s.split(' ')[1];
    toggleEl.textContent = '关闭';
    toggleEl.classList.add('on');
    send('label', { text: 'COM ' + cfg.port.replace(/^COM/i, '') });
    send('badge', { on: true });
    register();
    saveCfg();
    appendLine('已打开 ' + s.slice(7), 'meta');
    return;
  }
  if (s === 'CLOSED' || s === 'CORE_EXIT' || s === 'BYE') {
    clearTimeout(rxTimer);
    flushFrame();
    opened = false;
    toggleEl.textContent = '打开';
    toggleEl.classList.remove('on');
    send('badge', { on: false });
    appendLine('已关闭', 'meta');
    return;
  }
  if (s.indexOf('DATA ') === 0) {
    const hexPart = s.slice(5).trim();
    const bytes = hexPart.split(/\s+/).filter(Boolean).map((h) => parseInt(h, 16));
    if (!bytes.length) return;
    // 按换行分帧：遇到 \n 立即输出一行，\r 丢弃。
    // 这样一行数据即使被串口拆成多个包、包间有间隙也不会断在中间。
    // linewait 只兜底没有换行的数据流：静默这么久才输出。
    for (const b of bytes) {
      if (b === 0x0A) { flushFrame(); continue; }
      if (b === 0x0D) continue;
      rxBuf.push(b);
    }
    clearTimeout(rxTimer);
    const lw = Number(cfg.linewait) || 0;
    // 1ms 视为「纯按换行分帧」，不启用静默兜底；>1ms 才用静默切没换行的数据流
    if (lw > 1) rxTimer = setTimeout(flushFrame, lw);
    return;
  }
  if (s.indexOf('ERR ') === 0) { appendLine('! ' + s.slice(4), 'meta'); return; }
  if (s.indexOf('SENT ') === 0) { $('sentinfo').textContent = '已发 ' + s.slice(5) + ' B'; return; }
  appendLine(s, 'meta');
}

/* 把攒够一帧的字节输出成一行 */
function flushFrame() {
  if (!rxBuf.length) return;
  const bytes = rxBuf;
  rxBuf = [];
  let text;
  if (cfg.hex) {
    text = bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
  } else {
    text = decodeAuto(bytes);
  }
  const line = (cfg.ts ? '[' + stamp() + '] ' : '') + text;
  appendLine(line);
  if (cfg.autosave) send('serial:append', { text: line + '\n' });
  // 底部信息条只发这一帧的纯文本
  if (window.parent) {
    parent.postMessage({ ns: 'nanonote:tool', type: 'ticker', inst, text }, '*');
  }
}

/* 自动识别文本格式：UTF-8 优先，否则 HEX */
function decodeAuto(bytes) {
  try {
    const s = new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
    if (isPrintable(s)) return s;
  } catch (e) {}
  return bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');
}

function isPrintable(s) {
  let ok = 0;
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    if (ch === '\n' || ch === '\r' || ch === '\t' || (c >= 32 && c < 127)) ok++;
    else if (c >= 0x80) ok++;
    else return false;
  }
  return ok > 0;
}

/* ---------- 端口 ---------- */
function fillPorts(s) {
  const list = s.split(',').map((x) => x.trim()).filter(Boolean);
  const cur = portEl.value || cfg.port;
  portEl.replaceChildren();
  if (!list.length) {
    const o = document.createElement('option'); o.value = ''; o.textContent = 'COM?'; portEl.appendChild(o);
  }
  for (const p of list) {
    const o = document.createElement('option'); o.value = p; o.textContent = p; portEl.appendChild(o);
  }
  if (cur && list.indexOf(cur) >= 0) portEl.value = cur;
}
async function refreshPorts() {
  // 扫端口要内核在跑；没开串口时临时起一个内核，扫完就关。
  const st = await send('serial:status', {}, true);
  const wasRunning = !!(st && st.value && st.value.running);
  if (!wasRunning) await send('serial:start', {}, true);
  await send('serial:cmd', { line: 'LIST' }, true);
  await new Promise((r) => setTimeout(r, 150));
  if (!wasRunning) await send('serial:stop', {}, true);
}

/* ---------- 操作 ---------- */
async function togglePort() {
  if (opened) {
    await send('serial:cmd', { line: 'CLOSE' }, true);
    return;
  }
  const port = portEl.value;
  if (!port) { send('toast', { text: '先选串口号' }); return; }
  cfg.port = port; cfg.baud = baudEl.value;
  saveCfg();
  await send('serial:start', {}, true);
  await send('serial:cmd', { line: 'OPEN ' + port + ' ' + baudEl.value + ' ' + cfg.data + ' ' + cfg.parity + ' ' + cfg.stop }, true);
  if (cfg.loop) await send('serial:cmd', { line: 'LOOP 1' }, true);
}

async function doSend() {
  const text = inEl.value;
  if (!text) return;
  const line = cfg.sendhex ? 'SEND ' + text.replace(/[^0-9a-fA-F\s]/g, '').trim() : 'SENDT ' + text;
  await send('serial:cmd', { line }, true);
  clearDropped();
  if (!cfg.autosend) inEl.value = '';
}

/* ---------- 框选 ---------- */
function currentSelection() {
  const s = window.getSelection();
  return s ? String(s).trim() : '';
}

outEl.addEventListener('mouseup', () => {
  setTimeout(() => { selectionText = currentSelection(); }, 0);
});
/* 接收区里任何鼠标操作（滚轮 / 左键 / 右键）都暂停跟随，
 * 且不会因新数据自动恢复——只有点向下气泡才重新跟随。 */
function pauseScroll() {
  autoScrollPause = true;
  if (outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight > 24) {
    $('tobottom').classList.add('show');
  }
}
outEl.addEventListener('mousedown', pauseScroll);
outEl.addEventListener('wheel', () => { pauseScroll(); setTimeout(pauseScroll, 60); }, { passive: true });
outEl.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!currentSelection()) selectionText = currentSelection();
  ctxEl.style.left = Math.min(e.clientX, window.innerWidth - 120) + 'px';
  ctxEl.style.top = Math.min(e.clientY, window.innerHeight - 90) + 'px';
  ctxEl.classList.add('show');
});
document.addEventListener('mousedown', (e) => {
  if (!e.target.closest('#ctx')) ctxEl.classList.remove('show');
});

ctxEl.addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  ctxEl.classList.remove('show');
  const text = currentSelection() || selectionText;
  if (b.dataset.act === 'copy' || b.dataset.act === 'copyts') {
    const val = b.dataset.act === 'copyts' ? '[' + stamp() + '] ' + text : text;
    parent.postMessage({ ns: 'nanonote:tool', type: 'clipboard', text: val, inst }, '*');
    return;
  }
  if (b.dataset.act === 'save') { await saveAsFile(text); return; }
});

/* 拖出选中文本：dataTransfer 交给宿主 drop 处理 */
outEl.addEventListener('dragstart', (e) => {
  const text = currentSelection() || selectionText;
  if (!text) return;
  e.dataTransfer.setData('text/plain', text);
  e.dataTransfer.effectAllowed = 'copy';
});

/* ---------- 从便签拖入：复制到发送区，蓝色标注 ---------- */
function markDropped() {
  inEl.classList.add('dropped');
}
function clearDropped() {
  inEl.classList.remove('dropped');
}

window.addEventListener('dragover', (e) => {
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
});

/* 把外部文本放进发送区：为空则直接填，有内容则换行追加 */
function insertToSend(text, doFocus) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return false;
  const cur = inEl.value;
  inEl.value = cur.trim() ? cur.replace(/\s*$/, '') + '\n' + s : s;
  markDropped();
  if (doFocus) {
    inEl.focus();
    try { inEl.setSelectionRange(inEl.value.length, inEl.value.length); } catch (err) {}
  }
  return true;
}

window.addEventListener('drop', (e) => {
  e.preventDefault();
  e.stopPropagation();
  let text = '';
  try { text = String(e.dataTransfer.getData('text/plain') || '').trim(); } catch (err) {}
  if (!text) {
    // 图片/文件拿不到路径，别静默吞掉，也别让 iframe 去导航
    if (e.dataTransfer.files && e.dataTransfer.files.length) {
      send('toast', { text: '发送区只接收文本' });
    }
    return;
  }
  if (insertToSend(text, true)) send('toast', { text: '已复制便签内容到发送区' });
});

/* 把键盘交给宿主：焦点在工具页里时，a/f 这类全局键仍要能用。
 * 输入框里不拦，否则打不了字。 */
window.addEventListener('keydown', (e) => {
  if (e.repeat || e.isComposing) return;
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const t = e.target;
  if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
  parent.postMessage({ ns: 'nanonote:tool', type: 'key', key: e.key }, '*');
});

/* ---------- 保存 ---------- */
async function saveAsFile(text) {
  if (!text) return;
  parent.postMessage({ ns: 'nanonote:tool', type: 'saveas', text, inst }, '*');
}

/* ---------- 设置 ---------- */
function applyCfg(c) {
  cfg = Object.assign({}, CFG_DEFAULT, c || {});
  portEl.value = cfg.port || '';
  baudEl.value = cfg.baud || '115200';
  hexEl.checked = !!cfg.hex;
  $('ts').checked = cfg.ts !== false;
  $('autosave').checked = !!cfg.autosave;
  $('sendhex').checked = !!cfg.sendhex;
  $('autosend').checked = !!cfg.autosend;
  $('cfg-data').value = cfg.data;
  $('cfg-parity').value = cfg.parity;
  $('cfg-stop').value = cfg.stop;
  $('cfg-loop').checked = !!cfg.loop;
  $('cfg-linewait').value = cfg.linewait == null ? 1 : cfg.linewait;
  $('cfg-scroll').checked = !!cfg.scroll;
  $('cfg-gap').checked = !!cfg.gap;
}

function collectCfg() {
  return Object.assign({}, cfg, {
    port: portEl.value, baud: baudEl.value,
    hex: hexEl.checked, ts: $('ts').checked, autosave: $('autosave').checked,
    sendhex: $('sendhex').checked, autosend: $('autosend').checked,
    linewait: Math.max(0, Math.min(500, Number($('cfg-linewait').value) || 0))
  });
}

function saveCfg() {
  cfg = collectCfg();
  send('config', { cfg });
}

/* ---------- 搜索：只在本工具页生效 ---------- */
function onSearch(q) {
  const needle = String(q || '').toLowerCase();
  outEl.querySelectorAll('.ln').forEach((ln) => {
    ln.classList.toggle('sel', !!needle && ln.textContent.toLowerCase().indexOf(needle) >= 0);
  });
  if (needle) {
    const hit = outEl.querySelector('.ln.sel');
    if (hit) hit.scrollIntoView({ block: 'center' });
  }
}

/* ---------- 右键菜单来自便签 ---------- */
async function onCtxInvoke(action, text) {
  // 顶栏按钮 / 命令快捷键来的没有文本，先处理掉
  if (action === 'toggle') { await togglePort(); return; }
  if (action === 'clear') { $('clear-out').click(); return; }
  if (!text) return;
  if (action === 'text') {
    await send('serial:cmd', { line: 'SENDT ' + text }, true);
  } else if (action === 'bin') {
    const hex = Array.from(new TextEncoder().encode(text)).map((b) => b.toString(16).padStart(2, '0')).join(' ');
    await send('serial:cmd', { line: 'SEND ' + hex }, true);
  }
  send('toast', { text: '已发送到 ' + (cfg.port || '串口') });
}

/* ---------- 绑定 ---------- */
toggleEl.addEventListener('click', togglePort);
$('send').addEventListener('click', doSend);

/* 光标在发送栏里：暂停自动滚动，出现向下气泡 */
inEl.addEventListener('focus', pauseScroll);
$('tobottom').addEventListener('click', () => {
  outEl.scrollTop = outEl.scrollHeight;
  $('tobottom').classList.remove('show');
  autoScrollPause = false;
});
outEl.addEventListener('scroll', () => {
  if (outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight < 24) {
    $('tobottom').classList.remove('show');
  }
});

$('clear-out').addEventListener('click', () => {
  outEl.replaceChildren();
  recordCount = 0;
  lastAt = 0;
});
$('clear-in').addEventListener('click', () => { inEl.value = ''; clearDropped(); });
/* 用户一动手改内容，就撤掉「来自便签」的蓝色标注 */
inEl.addEventListener('input', clearDropped);

/* 波特率热切换：打开状态下改动直接重开串口 */
baudEl.addEventListener('change', async () => {
  cfg.baud = baudEl.value;
  saveCfg();
  if (opened) {
    await send('serial:cmd', { line: 'CLOSE' }, true);
    await send('serial:cmd', { line: 'OPEN ' + cfg.port + ' ' + baudEl.value + ' ' + cfg.data + ' ' + cfg.parity + ' ' + cfg.stop }, true);
    if (cfg.loop) await send('serial:cmd', { line: 'LOOP 1' }, true);
  }
});
$('ts').addEventListener('change', saveCfg);
$('autosave').addEventListener('change', saveCfg);
$('sendhex').addEventListener('change', saveCfg);
$('autosend').addEventListener('change', saveCfg);
$('cfg-linewait').addEventListener('change', saveCfg);
inEl.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
});
hexEl.addEventListener('change', saveCfg);
$('settings').addEventListener('click', () => $('settings-panel').classList.toggle('show'));
$('set-close').addEventListener('click', () => $('settings-panel').classList.remove('show'));

/* ---------- 本地日志（128MB 环形缓存）查看 ---------- */
$('log-open').addEventListener('click', async () => {
  const d = await send('serial:logTail', { bytes: 512 * 1024 }, true);
  const v = (d && d.value) || {};
  if (!d || !d.ok || !v.ok) { send('toast', { text: '日志读取失败' }); return; }
  const mb = (Number(v.size) / 1048576).toFixed(2);
  $('lv-title').textContent = '本地日志 ' + mb + ' MB · 显示最近 ' + Math.max(1, Math.round(String(v.text || '').length / 1024)) + ' KB';
  $('lv-body').textContent = v.text || '（空）';
  $('logview').classList.add('show');
  $('lv-body').scrollTop = $('lv-body').scrollHeight;
});

$('lv-close').addEventListener('click', () => $('logview').classList.remove('show'));

$('lv-save').addEventListener('click', () => {
  send('saveas', { text: $('lv-body').textContent, ext: '.log', name: 'serial-log' });
});

$('log-clear').addEventListener('click', async () => {
  const d = await send('serial:logClear', {}, true);
  if (d && d.ok) {
    $('lv-body').textContent = '（空）';
    $('lv-title').textContent = '本地日志 0.00 MB';
    send('toast', { text: '日志已清空' });
  }
});
$('cfg-save').addEventListener('click', () => {
  cfg = Object.assign({}, collectCfg(), {
    data: $('cfg-data').value, parity: $('cfg-parity').value, stop: $('cfg-stop').value,
    loop: $('cfg-loop').checked, scroll: $('cfg-scroll').checked, gap: $('cfg-gap').checked
  });
  saveCfg();
  register();
  $('settings-panel').classList.remove('show');
  send('toast', { text: '设置已保存' });
});
$('saveas').addEventListener('click', () => saveAsFile(currentSelection() || selectionText));



/* 滚轮：本页自己滚。宿主不再接收工具页的滚轮上报，
 * 需要整页锁定滚动时用「设置 → 通用 → 锁定滚轮切页」。 */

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