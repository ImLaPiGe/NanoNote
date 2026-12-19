'use strict';

function renderTabs() {
  tablistEl.replaceChildren();
  for (const b of boards) {
    const el = document.createElement('div');
    el.className = 'tab' + (b.id === activeId ? ' on' : '');
    el.dataset.id = b.id;
    // 不再带 × 按钮：删除改走标签右键菜单，避免误触
    el.innerHTML = '<span class="t-name"></span>';
    el.querySelector('.t-name').textContent = b.name;
    if (isToolBoard(b)) {
      el.classList.add('tool-tab');
      // 指示灯在建标签这一下就带上，别等 refreshToolTabs() 补
      if (b.tool && b.tool.live) el.classList.add('live');
    }
    tablistEl.appendChild(el);
  }
  // 标签变了 → 重算高度，并把选中背景平滑移动到新标签
  syncTabHeight();
  updateTabIndicator();
  // 重画之后把多选高亮补回去（选中集不跟着重建）
  if (typeof paintTabSel === 'function') paintTabSel();
}

/* 切栏只挪「选中」这一下，不重建整条标签栏。
 * 重建等于把每个 .tab 重新 createElement 一遍：工具标签的指示灯（.live）、
 * 名字、悬停态都得等后面的 refreshToolTabs() 补回来，中间露出任何一帧，
 * 看着就是那几盏绿灯在闪。 */
function paintActiveTab() {
  const tabs = tablistEl.querySelectorAll('.tab');
  // 标签数和 boards 对不上说明这份 DOM 是旧的（增删栏没走 renderTabs），退回重画
  if (tabs.length !== boards.length) { renderTabs(); return; }
  tabs.forEach((el) => el.classList.toggle('on', el.dataset.id === activeId));
  syncTabHeight();
  updateTabIndicator();
}

function switchBoard(id) {
  if (id === activeId) return;
  const b = boardOf(id);
  if (!b) return;
  if (editing) endEdit(true);
  if (edNote) closeEditor(true);

  activeId = id;
  notes = b.notes;
  searchEl.value = '';
  query = '';
  clearBtn.classList.remove('on');
  notes.forEach((n) => { n.hidden = false; });

  paintActiveTab();
  const switched = boardOf(id);
  const prev = boards.find((b) => b.id !== id && toolFramesById.has(b.id));
  if (prev && prev.id !== id) unmountToolFrame(prev);
  mountToolFrame(switched);
  refreshToolTabs();
  resetHoverBg();          // 换栏后旧图的悬停背景必须散掉
  renderList();
  save();
  emit('board:switch', { id });
}

function addBoard() {
  mark('新建便签栏');
  const id = uid();
  const b = { id, name: '便签 ' + (boards.length + 1), notes: [] };
  boards.push(b);
  switchBoard(id);
  renderTabs();
  save();
  emit('board:add', { id, name: b.name });
  return b;
}

/* 复制便签页：整栏内容原样复制一份，插在原栏右边 */
function dupBoard(id) {
  const b = boardOf(id);
  if (!b || isToolBoard(b)) return;
  mark('复制便签页');
  let name = b.name + ' 副本';
  let k = 2;
  while (boards.some((x) => x.name === name)) { name = b.name + ' 副本 ' + k; k++; }
  const nb = {
    id: uid(),
    name,
    notes: b.notes.map((n) => ({
      id: uid(),
      text: n.text,
      checked: !!n.checked,
      meta: n.meta ? JSON.parse(JSON.stringify(n.meta)) : {},
      hidden: false,
      row: null
    }))
  };
  const at = boards.findIndex((x) => x.id === id);
  boards.splice(at < 0 ? boards.length : at + 1, 0, nb);
  switchBoard(nb.id);
  toastMsg('已复制为「' + name + '」');
  return nb;
}

/* 把这一批便签原样复制进一个新建的便签栏，原便签一条不动。
 * 和 mergeBoardsToNew 是一对：那个按栏合，这个按条摘。 */
function copyNotesToNewBoard(list) {
  const src = (list || []).filter(Boolean);
  if (!src.length) return null;
  mark('复制为新便签栏');
  let name = '摘出 ' + src.length + ' 条';
  let k = 2;
  while (boards.some((x) => x.name === name)) { name = '摘出 ' + src.length + ' 条 ' + k; k++; }
  const nb = {
    id: uid(),
    name,
    notes: src.map((n) => ({
      id: uid(),
      text: n.text,
      checked: !!n.checked,
      meta: n.meta ? JSON.parse(JSON.stringify(n.meta)) : {},
      hidden: false,
      row: null
    }))
  };
  // 插在当前栏右边，紧挨着，切过去就能看到
  const at = boards.findIndex((x) => x.id === activeId);
  boards.splice(at < 0 ? boards.length : at + 1, 0, nb);
  switchBoard(nb.id);
  renderTabs();
  save();
  toastMsg('已复制为「' + name + '」');
  return nb;
}

/* 把这几栏的便签并进一个新建的便签栏，原栏一条都不动。
 * 多选标签后右键用：想留原样、又要一份合起来的看。 */
function mergeBoardsToNew(ids) {
  const src = (ids || []).map((id) => boardOf(id)).filter((x) => !!x && !isToolBoard(x));
  if (!src.length) return null;
  mark('复制为新便签栏');
  let name = '合并 ' + src.length + ' 栏';
  let k = 2;
  while (boards.some((x) => x.name === name)) { name = '合并 ' + src.length + ' 栏 ' + k; k++; }
  const nb = { id: uid(), name, notes: [] };
  for (const sb of src) {
    for (const n of sb.notes) {
      nb.notes.push({
        id: uid(),
        text: n.text,
        checked: !!n.checked,
        meta: n.meta ? JSON.parse(JSON.stringify(n.meta)) : {},
        hidden: false,
        row: null
      });
    }
  }
  // 落在选中组的最后一栏右边，紧挨着才看得出来是刚合并出来的
  const last = src[src.length - 1];
  const at = boards.findIndex((x) => x.id === last.id);
  boards.splice(at < 0 ? boards.length : at + 1, 0, nb);
  switchBoard(nb.id);
  renderTabs();
  save();
  toastMsg('已复制为「' + name + '」（' + nb.notes.length + ' 条）');
  return nb;
}

/* quiet=true：批量删除时用，只干活不记账 —— 快照和提示由调用方给一次 */
function removeBoard(id, quiet) {
  if (boards.length <= 1) return;
  const idx = boards.findIndex((b) => b.id === id);
  if (idx < 0) return;
  const b = boards[idx];
  // 只要挂过 iframe 就按工具栏处理：即使 tool 字段意外丢了，也不能当便签栏归档、更不能漏停内核
  const toolBoard = isToolBoard(b) || toolFramesById.has(b.id);
  if (!quiet) mark(toolBoard ? '移除工具栏' : '删除便签栏');
  if (toolBoard) {
    // inst 以栏上的记录为准：这一栏可能还没挂过 iframe，toolFramesById 里查不到
    const inst = toolInstOf(b.id) || (b.tool && b.tool.inst) || '';
    if (inst) {
      api.serialStop(inst);
      toolLabelById.delete(inst);
    }
    unmountToolFrame(b, true);
    // 历史上被误归档的同名空记录一并清掉，归档里不该出现工具栏
    for (let i = boardArchive.length - 1; i >= 0; i--) {
      const g = boardArchive[i];
      if (g && ((g.tool && g.tool.id) || (g.name === b.name && !(g.notes || []).length))) {
        boardArchive.splice(i, 1);
      }
    }
  } else {
    // 整栏归档：便签不进回收站，而是连名字、条数、时间一起存进「归档」
    boardArchive.unshift({
      id: b.id,
      name: b.name,
      at: Date.now(),
      notes: b.notes.map((n) => ({ id: n.id, text: n.text, checked: !!n.checked, meta: n.meta || {} }))
    });
  }
  boards.splice(idx, 1);
  if (activeId === id) {
    activeId = '';
    switchBoard(boards[Math.max(0, idx - 1)].id);
  } else {
    renderTabs();
  }
  save();
  if (!toolBoard) renderPanel();
  emit('board:remove', { id });
  if (!quiet) toastMsg(toolBoard ? '已移除工具栏「' + b.name + '」' : '已归档便签栏「' + b.name + '」');
}

/* ==================================================================== *
 *  归档 / 垃圾站
 * ==================================================================== */
