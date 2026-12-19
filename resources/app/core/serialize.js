'use strict';

/* ==================================================================== *
 *  数据形状：唯一序列化出口
 *  save / snapState / applyState / normalize 全走这里。
 *  新增结构性字段（tool / cfg / live）只改这一处，不要在四处手抄。
 * ==================================================================== */
function serializeNote(n) {
  return {
    id: n.id,
    text: n.text,
    checked: !!n.checked,
    meta: n.meta || {}
  };
}

function serializeBoard(b) {
  return {
    id: b.id,
    name: b.name,
    // tool 是结构字段：丢了就会被当成普通便签栏，删栏时连内核都不停
    ...(b.tool && b.tool.id ? { tool: { ...b.tool } } : {}),
    // folder = 文件夹便签栏：刷新时要照着这个路径重读磁盘
    ...(b.folder && b.folder.path ? { folder: { path: b.folder.path } } : {}),
    notes: (b.notes || []).map(serializeNote)
  };
}

function serializeBoardArchive(g) {
  return {
    id: g.id,
    name: g.name,
    at: g.at,
    notes: (g.notes || []).map(serializeNote)
  };
}

/* 反序列化：补回运行时字段，tool 原样带回 */
function hydrateBoard(b) {
  return {
    id: b.id,
    name: b.name,
    ...(b.tool && b.tool.id ? { tool: { ...b.tool } } : {}),
    ...(b.folder && b.folder.path ? { folder: { path: b.folder.path } } : {}),
    notes: (b.notes || []).map((n) => ({ ...serializeNote(n), hidden: false, row: null }))
  };
}
