'use strict';

/* ==================================================================== *
 *  文件夹便签栏：把一个文件夹读成一栏便签
 *
 *  board.folder = { path }  —— 有它就说明这一栏是「文件夹视图」。
 *  空白处右键的「刷新」会重新读一遍磁盘：新出现的文件补进来，
 *  已经消失的去掉，同路径的便签（含打钩状态）原样留着。
 * ==================================================================== */

function folderCleanPath(p) {
  return String(p || '').replace(/[\\/]+$/, '');
}

function folderBoardName(dir) {
  const s = folderCleanPath(dir);
  const seg = s.split(/[\\/]/).filter(Boolean);
  return seg.length ? seg[seg.length - 1] : (s || '文件夹');
}

/* 读目录：文件夹在前、文件在后，各自按名字排（1、2、10 这种按数字大小） */
async function readFolderEntries(dir) {
  let r = null;
  try { r = await api.fsList({ dir: folderCleanPath(dir) }); } catch (e) { r = null; }
  if (!r || !r.ok || !Array.isArray(r.items)) return null;
  return r.items.slice().sort((a, b) => {
    if (!!a.dir !== !!b.dir) return a.dir ? -1 : 1;
    return String(a.name).localeCompare(String(b.name), 'zh-Hans-CN', { numeric: true });
  });
}

function folderNoteOf(entry) {
  return {
    id: uid(),
    text: entry.path,
    checked: false,
    meta: {},
    hidden: false,
    row: null
  };
}

/* 从文件夹新建一栏 */
async function createFolderBoard(dir) {
  const items = await readFolderEntries(dir);
  if (!items) { toastMsg('读取文件夹失败'); return null; }
  mark('从文件夹建栏');
  const id = uid();
  let name = folderBoardName(dir);
  if (boards.some((b) => b.name === name)) {
    let k = 2;
    while (boards.some((b) => b.name === name + ' ' + k)) k++;
    name = name + ' ' + k;
  }
  const b = {
    id,
    name,
    notes: items.map(folderNoteOf),
    folder: { path: folderCleanPath(dir) }
  };
  boards.push(b);
  switchBoard(id);
  renderTabs();
  renderList();
  save();
  toastMsg('已读取 ' + items.length + ' 项');
  emit('board:add', { id, name });
  return b;
}

/* 加号菜单入口：选一个文件夹 */
async function pickFolderBoard() {
  let r = null;
  try { r = await api.dialogOpen({ mode: 'dir' }); } catch (e) { r = null; }
  if (!r || !r.ok || !r.path) return;
  await createFolderBoard(r.path);
}

/* 重读某一栏绑定的文件夹 */
async function refreshFolderBoard(b) {
  const board = b || boardOf(activeId);
  if (!board || !board.folder) return false;
  const items = await readFolderEntries(board.folder.path);
  if (!items) { toastMsg('读取文件夹失败'); return false; }
  mark('刷新文件夹');
  const old = new Map();
  (board.notes || []).forEach((n) => { if (n && n.text) old.set(n.text, n); });
  const next = items.map((it) => {
    const keep = old.get(it.path);
    if (keep) { old.delete(it.path); keep.hidden = false; return keep; }
    return folderNoteOf(it);
  });
  const removed = old.size;
  board.notes = next;
  if (board.id === activeId) notes = board.notes;
  renderTabs();
  renderList();
  renderPanel();
  save();
  toastMsg('已刷新 ' + next.length + ' 项' + (removed ? '，去掉 ' + removed + ' 项' : ''));
  return true;
}

/* 空白处右键的「刷新」：文件夹栏重读磁盘，普通栏只是重画一遍 */
async function refreshCurrentBoard() {
  const b = boardOf(activeId);
  if (b && b.folder) { await refreshFolderBoard(b); return; }
  renderTabs();
  renderList();
  renderPanel();
  toastMsg('已刷新');
}
