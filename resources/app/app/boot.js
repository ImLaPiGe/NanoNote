'use strict';

function hideEdActs() {
  edActsEl.classList.remove('show');
}

function showEdActs(cx, cy) {
  edActsEl.classList.add('show');
  const r = editorEl.getBoundingClientRect();
  const w = edActsEl.offsetWidth || 132;
  const h = edActsEl.offsetHeight || 30;
  // 让按钮组的中线对齐点击点，再夹进窗口内
  let left = cx - r.left - w / 2;
  let top = cy - r.top - h / 2;
  left = Math.max(6, Math.min(r.width - w - 6, left));
  top = Math.max(4, Math.min(r.height - h - 4, top));
  edActsEl.style.left = Math.round(left) + 'px';
  edActsEl.style.top = Math.round(top) + 'px';
}

edZoneEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  e.preventDefault();
  try { edZoneEl.setPointerCapture(e.pointerId); } catch (err) {}

  const x0 = e.clientX, y0 = e.clientY;
  let dragged = false;

  const move = (ev) => {
    if (dragged) return;
    if (Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
    dragged = true;
    hideEdActs();
    api.dragStart();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    if (dragged) { api.dragEnd(); return; }
    if (!edNote) return;
    if (edArea.value === edOriginal) { closeEditor(false); return; }
    showEdActs(x0, y0);
  };

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});

// 点别处（正文 / ✓）就把弹出的按钮收起来
edArea.addEventListener('pointerdown', hideEdActs);
$('ed-ok').addEventListener('pointerdown', hideEdActs);

/* ---------------- 顶栏 ---------------- */
$('btn-archive').addEventListener('click', () => {
  if (editing) endEdit(true);
  renderPanel();
  archEl.classList.toggle('show');
});
$('arch-close').addEventListener('click', () => {
  archEl.classList.remove('show');
  archSel.clear();
  updateBulkBar();
});
document.querySelectorAll('.arch-tab').forEach((t) => {
  t.addEventListener('click', () => {
    pane = t.dataset.pane;
    document.querySelectorAll('.arch-tab').forEach((x) => x.classList.toggle('on', x === t));
    renderPanel();
  });
});

/* 一键清除归档里的空便签栏 */
{
  const cleanBtn = $('arch-clean');
  if (cleanBtn) cleanBtn.addEventListener('click', () => clearEmptyBoardArchive());
}

/* 全选按钮：一键选中当前面板所有行；已经全选时再点一次取消 */
$('arch-all').addEventListener('click', () => {
  const total = archListEl.querySelectorAll('.arow, .barow').length;
  if (total && archSel.size >= total) {
    archSel.clear();
    updateBulkBar();
    clearInsel();
    return;
  }
  if (!selectAllArch()) toastMsg('这里没有可选的条目');
});

$('arch-bulk-clear').addEventListener('click', () => {
  archSel.clear();
  updateBulkBar();
  clearInsel();
});

$('arch-bulk-restore').addEventListener('click', () => {
  const items = Array.from(archSel, (s) => s.split('|'));
  if (!items.length) return;
  archSel.clear();
  updateBulkBar();
  // 整批只打一次快照：archApply 的 quiet 分支不再单独 mark
  mark('恢复');
  items.forEach(([kind, id]) => archApply(kind, id, true, true));
  renderPanel();
  save();
  toastMsg('已恢复 ' + items.length + ' 项');
});

$('arch-bulk-purge').addEventListener('click', () => {
  const items = Array.from(archSel, (s) => s.split('|'));
  if (!items.length) return;
  archSel.clear();
  updateBulkBar();
  mark('彻底删除');
  items.forEach(([kind, id]) => archApply(kind, id, false, true));
  renderPanel();
  save();
  toastMsg('已彻底删除 ' + items.length + ' 项');
});
$('btn-pin').addEventListener('click', async () => {
  pinned = await api.pin(!pinned);
  $('btn-pin').classList.toggle('on', !!pinned);
});
$('btn-min').addEventListener('click', () => api.minimize());
$('btn-close').addEventListener('click', () => api.close());

/* ==================================================================== *
 *  对外扩展接口
 * ==================================================================== */
let toolRepaired = false;   // normalize 里是否把丢了 tool 字段的栏认回来了
