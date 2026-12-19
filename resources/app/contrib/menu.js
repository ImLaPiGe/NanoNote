'use strict';

function contribSettingGroups() {
  const map = new Map();
  contrib.settings.forEach((s) => {
    let g = map.get(s.owner);
    if (!g) { g = { owner: s.owner, name: s.name, items: [] }; map.set(s.owner, g); }
    g.items.push(s);
  });
  return Array.from(map.values());
}

/* ---------- 顶栏按钮 ---------- */
function contribMenuItems() {
  const out = contrib.menu.map((m) => ({
    label: m.label,
    act: () => NanoNoteTools.invokeCtx(m.owner, m.id, '')
  }));
  // 命令自动进菜单，带快捷键的显示在右边（全角空格隔开，等宽对齐）
  contrib.commands.forEach((c) => {
    out.push({
      label: c.title + (c.key ? '　' + c.key : ''),
      act: () => NanoNoteTools.invokeCtx(c.owner, c.id, '')
    });
  });
  return out;
}

/* ---------- 顶栏右键菜单（宿主自带部分） ---------- */
function topMenuItems() {
  const b = boardOf(activeId);
  const tabs = boards.map((x) => ({
    label: (x.id === activeId ? '✓ ' : '　') + (x.name || '未命名'),
    act: () => { if (x.id !== activeId) switchBoard(x.id); }
  }));
  const tools = toolCatalog.map((t) => ({
    label: t.name || t.id,
    act: () => addToolBoard(t.id)
  }));

  const items = [
    { label: '新建便签栏', act: addBoard },
    { label: '新建工具', sub: tools.length ? tools : [{ label: '没有已安装工具', disabled: true }] },
    { label: '打开', sub: tabs.length ? tabs : [{ label: '还没有便签栏', disabled: true }] }
  ];

  const cm = contribMenuItems();
  if (cm.length) items.push({ label: '工具命令', sub: cm });

  /* 「全局刷新」「打开数据目录」不放在这里：两者设置页都有
   * （`#set-tools-reload` / `#set-open-data`），顶栏右键是高频菜单，别塞低频运维项。 */

  if (b) {
    items.push({ sep: true });
    if (!isToolBoard(b)) items.push({ label: '复制当前栏', act: () => dupBoard(b.id) });
    items.push({
      label: isToolBoard(b) ? '移除当前工具栏' : '删除当前栏',
      act: () => removeBoard(b.id),
      disabled: boards.length <= 1,
      danger: true
    });
  }
  return items;
}

window.NanoNoteContrib = {
  list: contrib,
  set: contribSet,
  remove: contribRemove,
  renderTopbar,
  menuItems: contribMenuItems,
  topMenu: topMenuItems,
  settingGroups: contribSettingGroups,
  accelOf,
  findCommand: contribFindCommand,
  builtin: BUILTIN_ACCEL
};
