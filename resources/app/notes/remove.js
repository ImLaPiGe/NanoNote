'use strict';

function removeNote(id) {
  const i = notes.findIndex((n) => n.id === id);
  if (i < 0) return;
  mark('删除便签');
  const n = notes[i];
  if (n.row) n.row.remove();
  notes.splice(i, 1);
  updateEmpty();
  save();
  emit('note:remove', { id });
}

// 退出动画：只做视觉残影，不参与数据流程。
// 数据变更必须同步完成，否则动画被打断就会静默丢操作。
function animateOut(row) {
  if (!row || !row.parentNode) return;
  const r = row.getBoundingClientRect();
  if (!r.height) return;
  const ghost = row.cloneNode(true);
  ghost.className = row.className + ' ghost';
  const s = ghost.style;
  s.position = 'fixed';
  s.left = r.left + 'px';
  s.top = r.top + 'px';
  s.width = r.width + 'px';
  s.height = r.height + 'px';
  s.margin = '0';
  s.pointerEvents = 'none';
  s.zIndex = '9';
  s.transition = 'height .24s cubic-bezier(.22,.61,.36,1), opacity .16s ease, transform .24s cubic-bezier(.22,.61,.36,1)';
  document.body.appendChild(ghost);
  requestAnimationFrame(() => {
    s.height = '0px';
    s.opacity = '0';
    s.transform = 'translateX(10px)';
  });
  setTimeout(() => ghost.remove(), 300);
}

function moveOut(id, bucket, quiet) {
  const i = notes.findIndex((n) => n.id === id);
  if (i < 0) return;
  if (!quiet) mark(bucket === trash ? '彻底删除' : '归档');
  const n = notes[i];
  const row = n.hidden ? null : n.row;

  // 1) 同步落数据：删便签 → 入桶 → 存盘（任何情况下都不会丢）
  notes.splice(i, 1);
  n.row = null;
  // P1：入桶保留勾选态和 meta，恢复时才不会“变回未勾选、链接和提醒全丢”
  bucket.unshift({
    id: n.id, text: n.text, at: Date.now(), boardId: activeId,
    checked: !!n.checked, meta: n.meta || {}
  });

  // 2) 视觉残影
  if (row) animateOut(row);

  // 3) 立即重排
  renderList();
  save();
  renderPanel();
  emit(bucket === trash ? 'note:trash' : 'note:archive', { id: n.id, text: n.text });
}

const archiveNote = (id) => moveOut(id, archive);
const trashNote = (id) => moveOut(id, trash);

// Del：优先删勾选项，否则删最近操作的那条
function deleteCurrent() {
  if (archEl.classList.contains('show') || settingsEl.classList.contains('show')) return;
  if (editing || edNote) return;
  // 框选优先：有选中集就整组删除（一次性移除，不要一条条消失）
  if (noteSel.size) {
    const ids = new Set(Array.from(noteSel).filter((id) => !!byId(id)));
    noteSel.clear();
    if (!ids.size) { paintNoteSel(); return; }
    mark('删除便签');

    // 整组同时淡出，动画结束再重建列表
    const aid = activeId;
    Array.from(listEl.querySelectorAll('.row')).forEach((el) => {
      if (ids.has(el.dataset.id)) el.classList.add('gone');
    });

    const now = Date.now();
    const keep = [];
    for (const n of notes) {
      if (ids.has(n.id)) {
        n.row = null;
        trash.unshift({
          id: n.id, text: n.text, at: now, boardId: activeId,
          checked: !!n.checked, meta: n.meta || {}
        });
      } else {
        keep.push(n);
      }
    }
    // 原地替换，保住 notes 对当前栏数组的引用
    notes.length = 0;
    keep.forEach((n) => notes.push(n));
    if (ids.has(lastActiveId)) lastActiveId = '';
    save();
    toastMsg('已删除 ' + ids.size + ' 条');
    setTimeout(() => {
      if (activeId !== aid) return;
      renderList();
    }, 170);
    return;
  }
  const sel = notes.filter((n) => n.checked && !n.hidden);
  if (sel.length) {
    mark('删除便签');
    sel.forEach((n) => moveOut(n.id, trash, true));
    return;
  }
  const id = lastActiveId && byId(lastActiveId) ? lastActiveId : (notes.length ? notes[notes.length - 1].id : '');
  if (!id) return;
  trashNote(id);
}
