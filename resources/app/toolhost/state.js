'use strict';

/* ==================================================================== *
 *  工具宿主：把工具页作为特殊便签栏接入主界面
 *  依赖 NanoNoteTools 扩展层，宿主逻辑集中在这里。
 * ==================================================================== */

const toolhostEl = $('toolhost');
const addmenuEl = $('addmenu');
const addsubEl = $('addsub');
const tickerEl = $('ticker');
const ctxToolsEl = $('ctx-tools');
/* inst -> [{id,label}]：工具通过 caps.tabs 注册的页内标签 */
const toolTabsById = new Map();

function isToolBoard(b) {
  return !!(b && b.tool && b.tool.id);
}

function currentIsTool() {
  return isToolBoard(boardOf(activeId));
}

function toolInstOf(boardId) {
  const f = toolFramesById.get(boardId);
  return f ? f.inst : '';
}

/* 收起工具层：只隐藏，不销毁 iframe（保留工具页自身状态） */
let addOpen = false;
let addSubOpen = false;
