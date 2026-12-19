'use strict';

window.addEventListener('contextmenu', async (e) => {
  e.preventDefault();
  hideGmenu();
  // 顶栏空白处：先把工具目录重扫一遍再出菜单。
  // toolCatalog 只在启动时加载过一次，之后往 tools/ 里放了新工具也不会更新，
  // 于是「新建工具」菜单一直是旧列表、甚至显示「没有已安装工具」。这里补上。
  if (e.target.closest('#top') && !e.target.closest('.tab, #tab-add, #addmenu, #addsub')) {
    try { await refreshToolCatalog(false); } catch (err) {}
  }
  // 标签页优先：Ctrl+右键点标签也应该出栏菜单，而不是新建便签
  const tab = e.target.closest('.tab');
  if (tab && tab.dataset.id) { showTabCtx(tab.dataset.id, e.clientX, e.clientY); return; }
  if (e.ctrlKey) {
    if (editing) endEdit(true);
    let txt = '';
    try { txt = await api.paste(); } catch (err) {}
    txt = cleanText(txt);
    if (!txt) { beginEdit(addNote('')); return; }
    const n = addNote(txt);
    if (txt.indexOf('\n') < 0) beginEdit(n);
    return;
  }
  const row = e.target.closest('.row');
  if (row && byId(row.dataset.id)) { hideTabCtx(); showCtx(row.dataset.id, e.clientX, e.clientY); return; }
  // 空白处：交给注册表（menu.js）
  if (openCtxMenu(e.target, e.clientX, e.clientY)) { hideCtx(); hideTabCtx(); return; }
  hideCtx();
  hideTabCtx();
});

/* ---------------- 注册表：顶栏右键 ---------------- *
 * 标签本身有 #tabctx，这里只接品牌行和标签行的空白处。
 * 必须注册在下面的 '#list, body' 之前：先注册先匹配。 */
registerCtx('#top', (target) => {
  if (target.closest('.tab, #tab-add, #addmenu, #addsub')) return null;
  return topMenuItems();
});

/* ---------------- 注册表：空白处右键 ---------------- *
 * 面板 / 菜单 / 工具 iframe / 顶栏上面不接管，免得盖掉它们自己的交互。 */
registerCtx('#list, body', (target, x, y) => {
  if (target.closest('#top, #editor, #settings, #arch, #toolhost, #addmenu, #addsub, #ctx, #ctx-sub, #tabctx, #gmenu, input, textarea')) return null;
  const canCopy = noteSel.size > 0 ||
    notes.some((n) => n.checked && !n.hidden && n.text) ||
    (lastActiveId && byId(lastActiveId));
  const items = [
    // 空白处拖拽起不了手时（便签铺满整屏）用它：选框跟指针走，点一下确认
    { label: '框选', act: () => beginLasso(x, y) },
    { sep: true },
    { label: '分行拆开粘贴', act: pasteNotesSplit },
    { label: '粘贴', act: pasteNotes },
    { sep: true },
    { label: '复制', act: copyChecked, disabled: !canCopy },
    // 文件夹便签栏用它重读磁盘；普通栏就是重画一遍
    {
      label: '刷新',
      act: refreshCurrentBoard,
      disabled: typeof refreshCurrentBoard !== 'function'
    }
  ];

  // 便签页级操作放最后，和顶栏右键「复制当前栏 / 删除当前栏」同一组动作。
  // 工具栏不能复制（dupBoard 对工具栏直接 return），所以那一项按类型隐藏；
  // 只剩一栏时删除禁用：删光了没有栏可显示，宿主也不允许。
  const b = boardOf(activeId);
  if (b) {
    items.push({ sep: true });
    if (!isToolBoard(b)) {
      items.push({ label: '复制当前便签页', act: () => dupBoard(b.id) });
    }
    items.push({
      label: isToolBoard(b) ? '移除当前工具栏' : '删除当前便签页',
      act: () => removeBoard(b.id),
      disabled: boards.length <= 1,
      danger: true
    });
  }
  return items;
});

window.addEventListener('mousedown', (e) => {
  altSelect = !!e.altKey;
  // 菜单内部的按下不能关菜单，否则 mouseup/click 就落不到按钮上了
  if (e.target.closest('#tabctx')) return;
  if (!e.target.closest('#gmenu')) hideGmenu();
  if (!e.target.closest('#ctx') && !e.target.closest('#ctx-sub')) hideCtx();
  hideTabCtx();
}, true);
