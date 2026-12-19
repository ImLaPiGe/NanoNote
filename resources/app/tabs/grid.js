'use strict';

/* ==================================================================== *
 *  顶栏便签标签栏 —— 多行网格
 *  · 行数上限在设置页配置（1~6，默认 1）；1 = 原来的单行横向滚动
 *  · 多行时标签由 flex-wrap 自动流式排列（Z 字序：行内左→右，末项接
 *    下一行行首），容器高度只按真实占用的行数撑开，主列表区自动让位
 *  · 键盘上 / 下 / 左 / 右在网格内移动并切栏（键位在设置页改）
 *  · 鼠标滚轮在标签栏或便签页空白处滑动切页，两端有边界，不回绕
 * ==================================================================== */

const TAB_ROWS_MIN = 1;
const TAB_ROWS_MAX = 6;

function clampTabRows(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return TAB_ROWS_MIN;
  return Math.max(TAB_ROWS_MIN, Math.min(TAB_ROWS_MAX, v));
}

function tabsNavEl() { return $('tabs'); }

/* 按视觉顺序把标签分行：返回 [[el, el...], ...]，行内顺序即 Z 字序 */
function tabGridRows() {
  const els = Array.from(tablistEl.querySelectorAll('.tab'));
  const rows = [];
  const tops = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    let i = tops.findIndex((y) => Math.abs(y - r.top) < 2);
    if (i < 0) { tops.push(r.top); i = tops.length - 1; rows.push([]); }
    rows[i].push(el);
  }
  return rows;
}

/* 容器高度：上限是设置值，实际高度跟随真实行数，不留空行；
 * 超过上限的部分由 #tablist 自己竖向滚动兜住。 */
function syncTabHeight() {
  const nav = tabsNavEl();
  if (!nav) return;
  const rows = tabGridRows();
  const used = Math.max(1, Math.min(rows.length || 1, tabRows || 1));
  nav.style.setProperty('--tab-rows', String(used));
  // 只有一行时不留上下内边距，避免「设成 2 行但只有一个标签」比单行模式还高
  nav.style.setProperty('--tab-pad', used > 1 ? '0.375rem' : '0rem');

  // 多行溢出的情况下，把当前选中的标签滚进可视区
  if (!nav.classList.contains('multi')) return;
  const on = tablistEl.querySelector('.tab.on');
  if (!on) return;
  const r = on.getBoundingClientRect();
  const c = tablistEl.getBoundingClientRect();
  if (r.top < c.top) tablistEl.scrollTop += r.top - c.top - 1;
  else if (r.bottom > c.bottom) tablistEl.scrollTop += r.bottom - c.bottom + 1;
}

function applyTabRows(n, persist) {
  tabRows = clampTabRows(n);
  const nav = tabsNavEl();
  if (nav) {
    nav.classList.toggle('multi', tabRows > 1);
    nav.style.setProperty('--tab-rows', String(tabRows));
  }
  syncTabHeight();
  const sel = $('set-tab-rows');
  if (sel && sel.value !== String(tabRows)) sel.value = String(tabRows);
  if (persist) { try { api.cfgSet({ tabRows }); } catch (e) {} }
}

/* 网格内移动：左右按 Z 序 ±1（到头回绕），上下按列索引对齐到目标行，
 * 目标行不足该列时落到该行末项。返回是否真的移动了。 */
function tabGridMove(dir) {
  const els = Array.from(tablistEl.querySelectorAll('.tab'));
  if (els.length < 2) return false;
  const idx = els.findIndex((el) => el.dataset.id === activeId);
  if (idx < 0) return false;

  let target = -1;
  if (dir === 'left') target = (idx - 1 + els.length) % els.length;
  else if (dir === 'right') target = (idx + 1) % els.length;
  else {
    const rows = tabGridRows();
    let cur = null;
    rows.forEach((row, ri) => row.forEach((el, ci) => {
      if (el === els[idx]) cur = { ri, ci };
    }));
    if (!cur) return false;
    const tr = dir === 'up' ? cur.ri - 1 : cur.ri + 1;
    if (tr < 0 || tr >= rows.length) return false;   // 已经到顶 / 到底
    const row = rows[tr];
    target = els.indexOf(row[Math.min(cur.ci, row.length - 1)]);
  }
  if (target < 0 || target === idx) return false;
  switchBoard(els[target].dataset.id);
  return true;
}

/* 指示器不随 renderTabs() 重建：切页时可以从旧位置平滑滑向新位置。 */
function updateTabIndicator() {
  const nav = tabsNavEl();
  const on = tablistEl.querySelector('.tab.on');
  if (!nav || !on) return;
  let indicator = nav.querySelector('#tab-indicator');
  if (!indicator) {
    indicator = document.createElement('div');
    indicator.id = 'tab-indicator';
    nav.insertBefore(indicator, tablistEl);
  }
  // 单行标签超出宽度时先把目标标签移进视口，再计算背景位置。
  if (!nav.classList.contains('multi')) {
    const c = tablistEl.getBoundingClientRect();
    const r = on.getBoundingClientRect();
    if (r.left < c.left) tablistEl.scrollLeft += r.left - c.left;
    else if (r.right > c.right) tablistEl.scrollLeft += r.right - c.right;
  }
  const a = nav.getBoundingClientRect();
  const b = on.getBoundingClientRect();
  const first = !indicator.style.width;
  if (first) indicator.style.transition = 'none';
  indicator.style.left = (b.left - a.left) + 'px';
  indicator.style.top = (b.top - a.top) + 'px';
  indicator.style.width = b.width + 'px';
  indicator.style.height = b.height + 'px';
  if (first) requestAnimationFrame(() => { indicator.style.transition = ''; });
}


/* 滚轮切页：位移累积；快滑跨多页；到头停住，不回绕。 */
const TAB_WHEEL_STEP = 90;
const TAB_WHEEL_IDLE_MS = 190;
const TAB_WHEEL_SPEED_MIN = 1;
const TAB_WHEEL_SPEED_MAX = 10;
const TAB_WHEEL_SPEED_DEFAULT = 6;

function clampTabWheelSpeed(v) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return TAB_WHEEL_SPEED_DEFAULT;
  return Math.max(TAB_WHEEL_SPEED_MIN, Math.min(TAB_WHEEL_SPEED_MAX, n));
}

/* 速度 1 → 每格约 0.6 档，速度 10 → 每格约 2.2 档 */
function tabWheelGain() {
  const s = clampTabWheelSpeed(typeof tabWheelSpeed === 'undefined' ? TAB_WHEEL_SPEED_DEFAULT : tabWheelSpeed);
  return 0.6 + (s - TAB_WHEEL_SPEED_MIN) * (1.6 / (TAB_WHEEL_SPEED_MAX - TAB_WHEEL_SPEED_MIN));
}

function syncTabSpeedUI() {
  const el = $('set-tab-speed');
  const out = $('set-tab-speed-v');
  const s = clampTabWheelSpeed(typeof tabWheelSpeed === 'undefined' ? TAB_WHEEL_SPEED_DEFAULT : tabWheelSpeed);
  if (el && String(el.value) !== String(s)) el.value = String(s);
  if (out) out.textContent = String(s);
}
function newTabWheelState() { return { amount: 0, lastAt: 0, pending: 0, raf: 0, timer: 0, at: 0 }; }
const tabBarWheel = newTabWheelState();

function cancelWheelFlush(state) {
  if (state.raf) { cancelAnimationFrame(state.raf); state.raf = 0; }
  if (state.timer) { clearTimeout(state.timer); state.timer = 0; }
}

/* 排一次刷新：rAF 优先，另挂一个 90ms 兜底定时器。
 * 只靠 rAF 会出事——窗口被别的程序盖住（比如双击便签用默认程序打开文件）时，
 * Chromium 会停掉被遮挡窗口的 BeginFrame，rAF 压根不回调，
 * 而 state.raf 又是「非 0 即已排队」的判据，于是它永远挂着，滚轮从此再也切不了页。 */
function scheduleWheelFlush(state) {
  if (state.raf || state.timer) return;
  state.at = Date.now();
  const run = () => { cancelWheelFlush(state); flushTabWheel(state); };
  state.raf = requestAnimationFrame(run);
  state.timer = setTimeout(run, 90);
}

function tabEdgeNudge(dir) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const list = $('list');
  if (!list || !list.animate) return;
  if (list._tabEdgeAnimation) list._tabEdgeAnimation.cancel();
  list._tabEdgeAnimation = list.animate([
    { transform: 'translateX(0)' },
    { transform: 'translateX(' + (dir > 0 ? 5 : -5) + 'px)' },
    { transform: 'translateX(0)' }
  ], { duration: 200, easing: 'cubic-bezier(.22,.61,.36,1)' });
}

let wheelSwitchAt = 0;
function flushTabWheel(state) {
  cancelWheelFlush(state);
  let steps = state.pending;
  state.pending = 0;
  if (!steps || boards.length < 2) return;
  const i = boards.findIndex((b) => b.id === activeId);
  if (i < 0) return;
  // 节流：一次切栏要把整份列表重排一遍，连滑时按帧切没必要，攒够 55ms 再动
  const now = Date.now();
  if (wheelSwitchAt && now - wheelSwitchAt < 55) {
    state.pending += steps;
    scheduleWheelFlush(state);
    return;
  }
  /* 一次只挪一栏，剩下的留在 pending 里下一拍接着挪。
   * 以前是把 pending 一次性加进 i：滚得快的时候（默认速度 6，一格滚轮约 1.5 档）
   * 一步就跨两栏，中间那栏根本没被画出来 —— 手感就是「卡一下跳过去」。 */
  if (steps > 1) { state.pending += steps - 1; steps = 1; }
  else if (steps < -1) { state.pending += steps + 1; steps = -1; }
  const target = Math.max(0, Math.min(boards.length - 1, i + steps));
  if (target === i) {
    // 到头的余量直接丢，留着会让它在回头时先空挪几下
    state.pending = 0;
    tabEdgeNudge(steps);
    return;
  }
  wheelSwitchAt = now;
  switchBoard(boards[target].id);
}

function feedTabWheel(state, e) {
  // 全局锁：滚轮一律不切页（设置 → 通用 里开）
  if (typeof tabWheelLock !== 'undefined' && tabWheelLock) return;
  const now = Date.now();
  const gap = now - state.lastAt;
  if (gap > TAB_WHEEL_IDLE_MS) state.amount = 0;
  state.lastAt = now;
  if (boards.length < 2) return;
  const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
  // 先按单次事件裁剪原始位移，再乘速度增益，避免高速度被同一个上限压平
  const base = Math.max(-360, Math.min(360, e.deltaY * scale));
  const amount = Math.max(-800, Math.min(800, base * tabWheelGain()));
  if (state.amount && Math.sign(state.amount) !== Math.sign(amount)) state.amount = 0;
  // 同方向快速滚动更容易连续跨页；慢速滚动仍可一点点累计。
  state.amount += amount * (gap > 0 && gap < 85 ? 1.4 : 1);
  const steps = Math.trunc(state.amount / TAB_WHEEL_STEP);
  if (!steps) return;
  state.amount -= steps * TAB_WHEEL_STEP;
  state.pending += steps;
  // 积压别无限涨：滚得再猛也最多排 3 栏，否则松手后还要继续往前跳一截
  if (state.pending > 3) state.pending = 3;
  else if (state.pending < -3) state.pending = -3;
  // 排刷新：还在排就复用；排了超过 400ms 还没跑（rAF 被系统掐了）就重排一次
  if (!state.raf && !state.timer) scheduleWheelFlush(state);
  else if (state.at && now - state.at > 400) { cancelWheelFlush(state); scheduleWheelFlush(state); }
}

/* 工具页上报的滚轮（tools/bridge.js 收到 {type:'wheel'} 后调这里）。
 * 工具页是独立 iframe，wheel 到不了宿主：只能由工具页自己 postMessage 上报，
 * 否则鼠标停在工具页上就再也滑不动，看起来像「卡在插件页」。
 * 有的工具自己也会上报同一件事，50ms 内去重一次，避免一滚跳两栏。 */
let toolWheelAt = 0;
function HostToolWheel(dy, mode) {
  if (typeof tabWheelLock !== 'undefined' && tabWheelLock) return;
  const now = Date.now();
  if (now - toolWheelAt < 50) return;
  toolWheelAt = now;
  const y = Number(dy) || 0;
  if (!y) return;
  feedTabWheel(tabBarWheel, { deltaY: y, deltaMode: Number(mode) || 0, ctrlKey: false });
}
window.HostToolWheel = HostToolWheel;

/* 顶栏那把锁：滚轮切页的总开关，和设置 → 通用里的「滚轮切页」是同一个值 */
function syncTabLockBtn() {
  const b = $('tab-lock');
  if (!b) return;
  const on = typeof tabWheelLock !== 'undefined' && !!tabWheelLock;
  b.classList.toggle('on', on);
  b.title = on ? '滚轮切页已锁：点一下恢复' : '锁定滚轮切页（滚轮不再换便签栏）';
  if (typeof window.nnWheelLock === 'function') window.nnWheelLock(on);   // 工具页也要知道
}
window.syncTabLockBtn = syncTabLockBtn;

function HostWheelLocked() { return typeof tabWheelLock !== 'undefined' && !!tabWheelLock; }
window.HostWheelLocked = HostWheelLocked;

/* 从别的程序切回来：清掉可能被掐断的排队；有积压就立刻补一次，
 * 不然那一下会像「回到窗口才猛地跳一栏」。 */
window.addEventListener('focus', () => {
  if (tabBarWheel.pending) { cancelWheelFlush(tabBarWheel); flushTabWheel(tabBarWheel); }
  else cancelWheelFlush(tabBarWheel);
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) cancelWheelFlush(tabBarWheel);
});

function initTabWheel() {
  const nav = tabsNavEl();
  if (!nav) return;

  /* 顶栏唯一的滚轮处理：内容页不再自己写一套，直接把事件转进来。
   * 两条路走完全一样的代码和同一份累积状态，行为与手感天然一致，
   * 也不会出现「顶栏顺、内容页卡」这种两套逻辑各自飘的情况。 */
  function handleTabWheel(e) {
    if (e.ctrlKey) return;
    // 多行标签溢出时，竖向滚动留给标签栏自己
    if (tablistEl.scrollHeight > tablistEl.clientHeight + 1) {
      tabBarWheel.amount = 0;
      return 'nav-scrolls';
    }
    if (!e.deltaY) return;
    if (typeof tabWheelLock !== 'undefined' && tabWheelLock) {
      // 锁定只关掉「滚轮换栏」，标签条本身还要能用滚轮推开去看后面的标签
      e.preventDefault();
      tablistEl.scrollLeft += e.deltaY;
      return 'locked';
    }
    e.preventDefault();
    feedTabWheel(tabBarWheel, e);
    return 'fed';
  }
  window.handleTabWheel = handleTabWheel;

  nav.addEventListener('wheel', handleTabWheel, { passive: false });

  // 便签页任意位置都能滑页：转给顶栏，和顶栏是同一段逻辑
  const list = $('list');
  if (!list) return;
  list.addEventListener('wheel', (e) => {
    if (e.ctrlKey || !e.deltaY) return;
    if (typeof editing !== 'undefined' && editing) return;
    if (typeof tabWheelLock !== 'undefined' && tabWheelLock) return;   // 锁定态：列表照常滚
    e.preventDefault();
    // 直接调顶栏那段处理：就一棵逻辑，没有第二份
    if (handleTabWheel(e) === 'nav-scrolls') {
      // 多行标签自己还要竖向滚：这种情况才退回「按滚轮换栏」
      feedTabWheel(tabBarWheel, { deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: false });
    }
  }, { passive: false });

  /* 工具层也要能滚：切到工具栏的那一下，工具页往往还没画出来（「加载中」占位，
   * 或者 iframe 还在 pending），鼠标在占位层上，`#list` 是它的兄弟节点，
   * 根本收不到这个 wheel —— 表现就是「切到工具栏要滚两下才有反应」。
   * 真工具页画出来以后就不再插手：那时候滚轮归工具自己，它滚到边界才上报给宿主。 */
  const th = document.getElementById('toolhost');
  if (th) {
    th.addEventListener('wheel', (e) => {
      if (e.ctrlKey || !e.deltaY) return;
      if (typeof tabWheelLock !== 'undefined' && tabWheelLock) return;
      if (th.querySelector('.tool-frame:not(.tool-off):not(.pending)')) return;
      if (handleTabWheel(e) !== 'fed') feedTabWheel(tabBarWheel, { deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: false });
      e.preventDefault();
    }, { passive: false });
  }
}

/* 窗口宽度变化会改变每行能放几个标签 → 实际行数跟着变，要重新量 */
let tabResizeRaf = 0;
function onTabResize() {
  if (tabResizeRaf) return;
  tabResizeRaf = requestAnimationFrame(() => {
    tabResizeRaf = 0;
    syncTabHeight();
    updateTabIndicator();
  });
}

syncTabLockBtn();
/* 锁定 / 恢复滚轮切页：顶栏那把锁、设置里的复选框、快捷键 Tab 都走这一个入口 */
function toggleTabWheelLock() {
  tabWheelLock = !tabWheelLock;
  try { api.cfgSet({ tabWheelLock }); } catch (e) {}
  if (typeof syncWheelLockUI === 'function') syncWheelLockUI();
  syncTabLockBtn();
  toastMsg(tabWheelLock ? '滚轮切页已锁定（Tab 恢复）' : '滚轮切页已恢复');
  return tabWheelLock;
}
window.toggleTabWheelLock = toggleTabWheelLock;

(function bindTabLockBtn() {
  const b = $('tab-lock');
  if (!b) return;
  b.addEventListener('click', () => { toggleTabWheelLock(); });
})();
initTabWheel();
window.addEventListener('resize', onTabResize);
