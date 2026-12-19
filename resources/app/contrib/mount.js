'use strict';

/* 统一挂载点：menu.js / topbar.js 里的函数全部定义完之后再执行，
 * 避免顶层提前引用尚未加载的函数导致 ReferenceError，
 * 那会让 events/keys.js 的快捷键分发整体中断。 */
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
