'use strict';

function rowIndexAt(rows, y) {
  if (!rows.length) return -1;
  for (let i = 0; i < rows.length; i++) {
    if (y < rows[i].getBoundingClientRect().bottom) return i;
  }
  return rows.length - 1;
}

function updateMq(x, y, w, h) {
  mqEl.style.left = x + 'px';
  mqEl.style.top = y + 'px';
  mqEl.style.width = w + 'px';
  mqEl.style.height = h + 'px';

  mq.els = new Set();
  const sel = mq.scope === 'arch'
    ? '#arch-list .arow, #arch-list .barow'
    : '#list .row';
  const rows = Array.from(document.querySelectorAll(sel));
  // 按「起手行 → 指针下那一行」的区间选，不按视口矩形。
  // 否则滚动之后，已经滚出视口的行会掉选，看起来就是"只能选看得见的"。
  const i1 = rowIndexAt(rows, mq.py);
  const a = Math.min(mq.i0, i1);
  const b = Math.max(mq.i0, i1);
  const on = new Set();
  rows.forEach((el, i) => {
    const inRange = mq.moved && mq.i0 >= 0 && i >= a && i <= b;
    const keep = mq.additive && mq.base.has(selKey(el));
    const yes = inRange || keep;
    el.classList.toggle('insel', yes);
    if (yes) on.add(el);
    if (inRange) mq.els.add(el);
  });
  rows.forEach((el) => {
    // 用 DOM 相邻判断，而不是数组的下一项：归档面板里中间会夹「归档的便签」、
    // 日期分组这类标题，数组下一项虽然跳过了它们，视觉上却不是紧挨着的，
    // 不收口的话框会拖一条长尾巴。
    const nx = el.nextElementSibling;
    el.classList.toggle('sel-end', on.has(el) && !(nx && on.has(nx)));
  });
}

let mqRaf = 0;

/* 找最近的可滚动祖先：列表和归档面板的滚动容器不是同一个 */
function mqScrollBox(el) {
  let p = el;
  while (p && p !== document.body) {
    const st = getComputedStyle(p);
    if (/(auto|scroll)/.test(st.overflowY) && p.scrollHeight > p.clientHeight + 1) return p;
    p = p.parentElement;
  }
  return null;
}

/* 指针贴近上下边缘时把容器滚一点：返回实际滚动的像素，0 表示没滚。
 * 框选和勾选滑动共用，指针停着不动也能继续往下选。 */
function edgeScroll(box, py) {
  if (!box) return 0;
  const r = box.getBoundingClientRect();
  const EDGE = 26, MAX = 18;
  let dy = 0;
  if (py > r.bottom - EDGE) dy = Math.ceil((py - (r.bottom - EDGE)) / 2) + 4;
  else if (py < r.top + EDGE) dy = -(Math.ceil(((r.top + EDGE) - py) / 2) + 4);
  if (!dy) return 0;
  dy = Math.max(-MAX, Math.min(MAX, dy));
  const before = box.scrollTop;
  box.scrollTop = before + dy;
  return box.scrollTop - before;
}

/* 框选拖到上下边缘时自动滚动 */
function mqAutoScroll() {
  mqRaf = 0;
  if (!mq) return;
  if (edgeScroll(mq.box, mq.py)) {
    // 指针没动但内容滚了，按当前指针重算选框
    updateMq(Math.min(mq.px, mq.x0), Math.min(mq.py, mq.y0),
      Math.abs(mq.px - mq.x0), Math.abs(mq.py - mq.y0));
  }
  mqRaf = requestAnimationFrame(mqAutoScroll);
}

function beginMarquee(e, scope, additive, startId) {
  if (e.button !== 0) return;
  if (scope === 'list' && editing) endEdit(true);
  if (!additive) clearInsel();
  const base = additive
    ? new Set(scope === 'arch' ? archSel : noteSel)
    : new Set();
  mq = {
    scope, additive: !!additive, base,
    shift: !!e.shiftKey, ctrl: !!(e.ctrlKey || e.metaKey),
    startId: startId || '',
    x0: e.clientX, y0: e.clientY, moved: false, els: new Set(),
    px: e.clientX, py: e.clientY,
    i0: -1,
    box: mqScrollBox(scope === 'arch' ? archListEl : listEl)
  };
  // 起手行：有 startId 用它，没有（空白起手）就用指针下最近的一行
  {
    const sel = scope === 'arch'
      ? '#arch-list .arow, #arch-list .barow'
      : '#list .row';
    const rows = Array.from(document.querySelectorAll(sel));
    let i0 = startId ? rows.findIndex((el) => selKey(el) === startId) : -1;
    if (i0 < 0) i0 = rowIndexAt(rows, e.clientY);
    mq.i0 = i0;
  }
  mqEl.style.display = 'block';
  updateMq(e.clientX, e.clientY, 0, 0);
  e.preventDefault();
  if (!mqRaf) mqRaf = requestAnimationFrame(mqAutoScroll);
}

/* 行尾热区：所有便签都用右侧固定一小段，宽度可在「设置 → 外观」里分别调。
 * 带后缀和纯文本各一个值，默认都是 52px。
 * 删除按钮那一块也算进来：点一下是删除，按住拖动才是框选，两者不冲突。
 * 按在文字字符上不算热区——那里要留给「拖动排序 / 双击编辑」。 */
/* 行尾热区：行右沿往左 w 像素。w 取设置值，但不会小于删除按钮的宽度
 * （删除键那一整条也要能按住拖动框选，点=删除、拖=框选）。
 *
 * 这里**不**排除文字。以前只要鼠标下面是字就判 false，结果长文本便签的
 * 行尾永远拖不动 —— 设置调多大都没用，看着像热区设置失效。
 * 单击行为不受影响：tailDragMarquee 只在位移超过 4px 才真的起手，
 * 单击照常落到 #list 的 click 上（选中 / 打开 / 编辑）。 */
function inTailZone(e, row) {
  const rr = row.getBoundingClientRect();
  if (e.clientX > rr.right) return false;
  const del = row.querySelector('.del');
  const delW = del ? Math.max(0, rr.right - del.getBoundingClientRect().left) : 0;
  const bdg = row.querySelector('.bdg');
  const hasBdg = !!bdg && bdg.style.display !== 'none';
  const set = Number(hasBdg ? look.tailBdg : look.tailText) || 52;
  return e.clientX >= rr.right - Math.max(set, delW);
}

/* 行尾按住：位移超过 4px 才真正起手框选，否则让 click 照常走 */
function tailDragMarquee(e, scope, row) {
  const x0 = e.clientX, y0 = e.clientY;
  const move = (ev) => {
    if (Math.abs(ev.clientX - x0) < 4 && Math.abs(ev.clientY - y0) < 4) return;
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
    beginMarquee(ev, scope, false, selKey(row));
    if (mq) {
      // 起手点还原到真正按下的位置，框选不会少掉前面那几像素
      mq.x0 = x0;
      mq.y0 = y0;
      mq.moved = true;
      updateMq(Math.min(ev.clientX, x0), Math.min(ev.clientY, y0),
        Math.abs(ev.clientX - x0), Math.abs(ev.clientY - y0));
    }
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
}

/* 悬停行尾热区：底色压一点灰，提示这里可以按住拖动 */
let tailHotRow = null;

listEl.addEventListener('mousemove', (e) => {
  if (tailHotRow && !tailHotRow.isConnected) tailHotRow = null;
  const row = e.target.closest && e.target.closest('.row');
  const hit = (row && !editing && inTailZone(e, row)) ? row : null;
  if (hit === tailHotRow) return;
  if (tailHotRow) tailHotRow.classList.remove('tail-hot');
  tailHotRow = hit;
  if (tailHotRow) tailHotRow.classList.add('tail-hot');
});

listEl.addEventListener('mouseleave', () => {
  if (tailHotRow) tailHotRow.classList.remove('tail-hot');
  tailHotRow = null;
});

listEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  // 点在编辑框里：交给浏览器定位光标，不要起手框选
  if (editing && e.target.closest('.edit')) return;
  // 勾选框保持原样；删除按钮不排除——单击删除，长按拖动框选
  if (e.target.closest('.cb')) return;
  const row = e.target.closest('.row');
  // 空白（含列表顶端 / 底端）直接框选；Ctrl 拖动为追加选择
  if (!row) { beginMarquee(e, 'list', e.ctrlKey || e.metaKey); return; }
  const ctrl = e.ctrlKey || e.metaKey;
  // Shift / Ctrl 直接起手框选
  if (ctrl || e.shiftKey) {
    beginMarquee(e, 'list', ctrl, row.dataset.id);
    return;
  }
  // 行尾热区：单击要留给「打开 / 编辑」，只有真的拖动才起手框选。
  // 之前这里一按下就起手，松手时置 suppressClick 把 click 吞掉，后缀永远点不开。
  if (!inTailZone(e, row)) return;
  tailDragMarquee(e, 'list', row);
});

/* 归档 / 垃圾站：Shift 拖动框选，Ctrl 拖动追加选择；行尾同样可以起手 */
archListEl.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  if (e.target.closest('.acts, button')) return;
  const row = e.target.closest('.arow, .barow');
  // 空白（含顶端 / 底端留白）也能起手，和便签列表保持一致
  if (!row) { beginMarquee(e, 'arch', e.ctrlKey || e.metaKey); return; }
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    beginMarquee(e, 'arch', e.ctrlKey || e.metaKey, selKey(row));
    return;
  }
  // 归档行整行都能起手：单击行为不变，只有拖动才框选
  tailDragMarquee(e, 'arch', row);
});

/* ---------------- 勾选区滑动多选 ---------------- *
 * 按住任一勾选框上下滑，划过的行统一变成同一个状态（像手机相册滑动选图）：
 * 起手行是未勾 → 划过的全勾；起手行已勾 → 划过的全取消。
 * 按「区间」算：起点行 ↔ 当前行 之间的都刷成目标状态，离开区间的恢复原样，
 * 所以拉过头了往回拉就能取消，不用松手重来。 */
function endMq() {
  if (!mq) return;
  const { els, moved, scope, shift, ctrl, startId, additive, free } = mq;
  if (mqRaf) { cancelAnimationFrame(mqRaf); mqRaf = 0; }
  mqEl.style.display = 'none';
  mq = null;
  clearInsel();
  document.body.classList.remove('lasso');
  // 自由框选没拖动就确认 = 没框到东西，保持原样，别把已有选择清掉
  if (free && !moved) { paintNoteSel(); return; }
  suppressClick = true;
  setTimeout(() => { suppressClick = false; }, 40);

  /* 单击：Shift 清空，Ctrl 切换起点行 */
  if (!moved) {
    if (scope === 'arch') {
      if (ctrl && startId) {
        if (archSel.has(startId)) archSel.delete(startId);
        else archSel.add(startId);
      } else if (shift || !startId) archSel.clear();
      paintArchSel();
      updateBulkBar();
    } else {
      if (ctrl && startId) {
        if (noteSel.has(startId)) noteSel.delete(startId);
        else noteSel.add(startId);
      } else if (shift || !startId) noteSel.clear();
      paintNoteSel();
    }
    return;
  }

  if (scope === 'arch') {
    const next = additive ? new Set(archSel) : new Set();
    els.forEach((el) => next.add(selKey(el)));
    archSel.clear();
    next.forEach((k) => archSel.add(k));
    paintArchSel();
    updateBulkBar();
    return;
  }

  /* 选中与打钩彻底分开：这里只改 noteSel，不碰 n.checked */
  const next = additive ? new Set(noteSel) : new Set();
  els.forEach((el) => next.add(el.dataset.id));
  noteSel.clear();
  next.forEach((id) => noteSel.add(id));
  paintNoteSel();
}

window.addEventListener('mouseup', () => {
  // 自由框选不等 mouseup：它起手时本来就没有按住鼠标，等的是确认点击
  if (!mq || mq.free) return;
  endMq();
});

/* ---------------- 自由框选（右键菜单起手） ---------------- *
 * 空白处太小、或者便签铺满整屏根本没地方按下时，拖拽框选起不了手。
 * 从空白处右键菜单点「框选」：选框跟着指针走，左键点一下确认，
 * 右键 / Esc 取消。区间算法和拖拽框选完全一样，只是不用按住鼠标。 */
function beginLasso(x, y) {
  if (mq) endMq();
  if (editing) endEdit(true);
  clearInsel();
  const rows = Array.from(listEl.querySelectorAll('.row'));
  mq = {
    scope: 'list', additive: false, base: new Set(),
    shift: false, ctrl: false, startId: '',
    x0: x, y0: y, moved: false, els: new Set(),
    px: x, py: y,
    i0: rowIndexAt(rows, y),
    box: mqScrollBox(listEl),
    free: true
  };
  mqEl.style.display = 'block';
  updateMq(x, y, 0, 0);
  document.body.classList.add('lasso');
  toastMsg('移动鼠标框选，左键确认 / Esc 取消');
  if (!mqRaf) mqRaf = requestAnimationFrame(mqAutoScroll);
}

/* 取消：选择恢复成起手前的样子 */
function cancelMq() {
  if (!mq) return;
  if (mqRaf) { cancelAnimationFrame(mqRaf); mqRaf = 0; }
  mqEl.style.display = 'none';
  mq = null;
  clearInsel();
  document.body.classList.remove('lasso');
  paintNoteSel();
}

/* 按下：吞掉，别让它起手别的框选 / 拖动 / 编辑；右键直接取消
 * 确认放在 click 上而不是 mousedown：按着不放还能继续调范围，松手才落定。
 * 也不能靠 endMq 里的 suppressClick 挡 —— 那只有 40ms，慢一点松手就挡不住了。 */
window.addEventListener('mousedown', (e) => {
  if (!mq || !mq.free) return;
  if (e.button !== 0) { cancelMq(); return; }
  e.preventDefault();
  e.stopPropagation();
}, true);

window.addEventListener('click', (e) => {
  if (!mq || !mq.free) return;
  e.preventDefault();
  e.stopPropagation();
  endMq();
}, true);

window.addEventListener('keydown', (e) => {
  if (!mq || !mq.free) return;
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancelMq(); }
}, true);

/* ==================================================================== *
 *  右键菜单
 * ==================================================================== */
