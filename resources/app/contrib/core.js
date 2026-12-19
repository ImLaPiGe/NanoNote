'use strict';

/* ==================================================================== *
 *  UI 贡献注册表 —— 工具往界面里加东西的唯一入口
 *
 *  工具在 register 的 caps 里声明：
 *    menu:     [{ id, label }]                  顶栏右键菜单（归到「工具命令」二级菜单）
 *    topbar:   [{ id, title, icon }]            顶栏按钮（排在设置按钮左边）
 *    commands: [{ id, title, key }]             命令：自动进「工具命令」菜单，
 *                                               带 key 的还能用应用内快捷键触发
 *
 *  icon：以 M + 坐标开头当 SVG path 画图标，否则当 1~2 个字符的文字图标。
 *  key：形如 "Ctrl+Alt+O" / "F9" / "Shift+F5"，只在应用内生效（不抢系统全局）。
 *  点击/按键时给工具发 ctx:invoke，id 就是这里的 id，text 为空串。
 *
 *  宿主自己的菜单项在 topMenuItems()，不经过 contrib，
 *  免得工具一多就把宿主的功能挤乱。
 * ==================================================================== */

const contrib = {
  menu: [],
  topbar: [],
  commands: [],
  settings: []
};

/* 宿主自己占用的组合：工具命令不许覆盖，否则复制/粘贴会被劫持 */
const BUILTIN_ACCEL = new Set([
  'Ctrl+C', 'Ctrl+F', 'Ctrl+A', 'Ctrl+V', 'Ctrl+Z', 'Ctrl+Shift+Z', 'Ctrl+Y'
]);

function contribToolName(inst) {
  const b = boards.find((x) => x.tool && x.tool.inst === inst);
  return (b && b.name) || toolLabelById.get(inst) || '工具';
}

/* 键盘事件 → "Ctrl+Alt+O" 这种统一写法，跟 caps.commands[].key 对齐 */
function accelOf(e) {
  if (!e) return '';
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  let k = String(e.key || '');
  if (!k || /^(Control|Alt|Shift|Meta|CapsLock|Dead|Unidentified)$/i.test(k)) return '';
  if (k === ' ') k = 'Space';
  else if (k === 'Escape') k = 'Esc';
  else if (k === 'ArrowUp') k = 'Up';
  else if (k === 'ArrowDown') k = 'Down';
  else if (k === 'ArrowLeft') k = 'Left';
  else if (k === 'ArrowRight') k = 'Right';
  else if (k.length === 1 || /^F\d+$/i.test(k)) k = k.toUpperCase();
  return mods.concat(k).join('+');
}

function contribFindCommand(accel) {
  const a = String(accel || '').toLowerCase();
  if (!a) return null;
  return contrib.commands.find((c) => c.key && c.key.toLowerCase() === a) || null;
}

/* 工具 register 时整体替换自己的贡献；重复注册不会叠加 */
function contribSet(owner, caps) {
  const key = String(owner || '');
  if (!key) return;
  contribRemove(key);
  const name = contribToolName(key);
  ((caps && caps.menu) || []).forEach((m) => {
    if (!m || !m.id) return;
    contrib.menu.push({
      owner: key,
      id: String(m.id),
      label: String(m.label || m.id),
      name
    });
  });
  ((caps && caps.topbar) || []).forEach((b) => {
    if (!b || !b.id) return;
    contrib.topbar.push({
      owner: key,
      id: String(b.id),
      title: String(b.title || b.label || b.id),
      icon: String(b.icon || '')
    });
  });
  ((caps && caps.commands) || []).forEach((c) => {
    if (!c || !c.id) return;
    const k = String(c.key || '');
    // 跟宿主内置组合撞车的不收，免得工具把复制/粘贴吃掉
    if (k && BUILTIN_ACCEL.has(k)) return;
    // 裸字母 / 裸数字也不收：会跟切栏键和打字打架。F1~F24 例外。
    if (k && !/^F\d+$/i.test(k) && k.indexOf('+') < 0) return;
    contrib.commands.push({
      owner: key,
      id: String(c.id),
      title: String(c.title || c.label || c.id),
      key: k,
      name
    });
  });
  ((caps && caps.settings) || []).forEach((s) => {
    if (!s || !s.key) return;
    const type = ['text', 'number', 'check', 'select'].indexOf(String(s.type || 'text')) >= 0
      ? String(s.type || 'text') : 'text';
    contrib.settings.push({
      owner: key,
      key: String(s.key),
      label: String(s.label || s.key),
      type,
      options: Array.isArray(s.options) ? s.options : [],
      def: ('def' in s) ? s.def : (type === 'check' ? false : ''),
      hint: String(s.hint || ''),
      name
    });
  });
  renderTopbar();
}

function contribRemove(owner) {
  const key = String(owner || '');
  if (!key) return;
  const before = contrib.menu.length + contrib.topbar.length + contrib.commands.length;
  contrib.menu = contrib.menu.filter((x) => x.owner !== key);
  contrib.topbar = contrib.topbar.filter((x) => x.owner !== key);
  contrib.commands = contrib.commands.filter((x) => x.owner !== key);
  contrib.settings = contrib.settings.filter((x) => x.owner !== key);
  if (before !== contrib.menu.length + contrib.topbar.length + contrib.commands.length) renderTopbar();
}

/* 设置页按工具分组：只返回真正有设置项的工具 */
function refreshAllTools() {
  refreshToolCatalog(true).then((r) => {
    if (r.missing) toastMsg('工具「' + r.missing + '」已不在目录里');
    else if (r.reloaded) toastMsg('已重新加载「' + r.reloaded + '」');
    else toastMsg('工具列表已刷新（' + r.n + ' 个）');
  });
}
