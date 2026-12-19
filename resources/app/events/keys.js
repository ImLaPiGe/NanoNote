'use strict';

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;

  const mod = e.ctrlKey || e.metaKey;
  const k = (e.key || '').toLowerCase();

  // 复制优先处理：编辑态、焦点异常都要能复制，不能被下面的 return 吞掉
  if (mod && k === 'c') {
    const sel = window.getSelection();
    if (sel && String(sel).length > 0) return; // 有真实选区，交给原生复制
    e.preventDefault();
    copyChecked();
    return;
  }

  const ae = document.activeElement;
  if (ae && ae.tagName === 'BUTTON') ae.blur();
  /* 编辑态：Esc / Ctrl+S / Ctrl+Z / Ctrl+Y 都是「退出并保存」。
   * 行内编辑和全屏编辑统一走 endEdit(true) / closeEditor(true)，
   * 不会因为按了 Esc 把刚改的字丢掉。 */
  if (editing || edNote) {
    const quit = e.key === 'Escape' || (mod && (k === 's' || k === 'z' || k === 'y'));
    if (quit) {
      e.preventDefault();
      if (editing) endEdit(true);
      if (edNote) closeEditor(true);
    }
    return;
  }

  // 工具贡献的命令快捷键（只在应用内生效，不抢系统全局）。
  // 位置在 Ctrl+C 之后、内置组合之前：内置的复制/粘贴/查找不会被工具劫持。
  {
    const accel = NanoNoteContrib.accelOf(e);
    if (accel && !NanoNoteContrib.builtin.has(accel)) {
      const cmd = NanoNoteContrib.findCommand(accel);
      if (cmd) {
        e.preventDefault();
        NanoNoteTools.invokeCtx(cmd.owner, cmd.id, '');
        return;
      }
    }
  }

  if (mod && k === 'f') { e.preventDefault(); searchEl.focus(); searchEl.select(); return; }
  if (mod && k === 'a') {
    // 全选：归档面板选归档项，便签列表选当前栏所有可见便签。
    // 输入框 / 全屏编辑 / 设置页里不接管（前面已经 return，或者让原生 Ctrl+A 生效）
    if (settingsEl.classList.contains('show')) return;
    e.preventDefault();
    if (archEl.classList.contains('show')) {
      const n = selectAllArch();
      if (!n) toastMsg('这里没有可选的条目');
    } else {
      selectAllNotes();
    }
    return;
  }
  if (mod && k === 'v') { e.preventDefault(); pasteNotes(); return; }
  if (mod && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (e.key === 'Delete') {
    e.preventDefault();
    // 归档 / 垃圾站打开时 Del 作用于框选的归档项，不能落到便签列表上
    if (archEl.classList.contains('show')) deleteArchSel();
    // 顶栏选中了便签栏：Del 删的是这几栏，不能穿过去落到便签上
    else if (tabSel.size) tabMenuAct('del', []);
    else deleteCurrent();
    return;
  }
  if (e.key === 'Escape') {
    hideCtx();
    if (settingsEl.classList.contains('show')) { closeSettings(); return; }
    if (searchEl.value) { searchEl.value = ''; applyFilter(); }
    clearChecks();
    clearNoteSel();
    clearTabSel();
    if (archEl.classList.contains('show')) {
      archEl.classList.remove('show');
      archSel.clear();
      updateBulkBar();
    }
    return;
  }
  if (mod || e.altKey || e.metaKey) return;

  // 滚轮切页的锁定开关（默认 Tab，可在 设置 → 按键 里改）
  {
    const lockKey = String((typeof keymap !== 'undefined' && keymap.wheelLock) || 'tab').toLowerCase();
    if (k === lockKey) {
      // 设置面板里 Tab 要留给键盘导航，不抢
      if (settingsEl.classList.contains('show')) return;
      e.preventDefault();
      if (typeof toggleTabWheelLock === 'function') toggleTabWheelLock();
      return;
    }
  }

  // 没有选中任何便签时：在顶栏标签网格里上下左右移动并切栏
  // 按键可在设置里改（a/f 左/右，w/s 上/下），左/右到头回绕，上/下到边界停住
  if (!noteSel.size && boards.length > 1) {
    let dir = '';
    if (k === keymap.prevBoard) dir = 'left';
    else if (k === keymap.nextBoard) dir = 'right';
    else if (k === keymap.gridUp) dir = 'up';
    else if (k === keymap.gridDown) dir = 'down';
    if (dir) {
      if (archEl.classList.contains('show') || settingsEl.classList.contains('show')) return;
      if (typeof tabGridMove === 'function' && tabGridMove(dir)) return;
      if (dir === 'up' || dir === 'down') return;   // 已到网格边缘，别让页面跟着滚
      // 兜底：标签还没渲染出来时按数据顺序回绕切栏
      const i = boards.findIndex((b) => b.id === activeId);
      if (i >= 0) {
        const step = dir === 'right' ? 1 : -1;
        switchBoard(boards[(i + step + boards.length) % boards.length].id);
      }
      return;
    }
  }
});

window.addEventListener('paste', (e) => {
  if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
  e.preventDefault();
});

/* 只有按住 Alt 才允许选便签正文：普通拖动留给排序 */
let altSelect = false;

document.addEventListener('selectstart', (e) => {
  const t = e.target;
  if (t && t.closest && t.closest('input, textarea')) return;
  if (altSelect && t && t.closest && t.closest('.row .txt')) return;
  e.preventDefault();
});

/* ---------------- 拖入文件 / 从工具拖入文本 ---------------- */
