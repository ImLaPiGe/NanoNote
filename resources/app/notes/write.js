'use strict';

function addNote(text, noMark) {
  // noMark：批量新增时由调用方先打一次快照，避免一次操作塞进 N 层撤销
  if (!noMark) mark('新增便签');
  const n = { id: uid(), text: String(text == null ? '' : text), checked: false, meta: {}, hidden: false, row: null };
  n.row = makeRow(n);
  notes.push(n);

  if (query) { searchEl.value = ''; query = ''; clearBtn.classList.remove('on'); notes.forEach((x) => { x.hidden = false; }); }

  paintRow(n);
  listEl.appendChild(n.row);

  const h = n.row.getBoundingClientRect().height;
  n.row.animate(
    [{ height: '0px', opacity: 0 }, { height: h + 'px', opacity: 1 }],
    { duration: 220, easing: 'cubic-bezier(.22,.61,.36,1)' }
  );

  updateEmpty();
  save();
  emit('note:add', { note: { id: n.id, text: n.text } });
  return n;
}

function setText(n, text) {
  mark('修改文本');
  n.text = text;
  paintRow(n);
  save();
  emit('note:update', { id: n.id, text });
}

/* ==================================================================== *
 *  全局撤回：快照式，覆盖删除 / 归档 / 文本修改 / 便签栏操作
 * ==================================================================== */
