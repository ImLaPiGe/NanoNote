'use strict';

/* 行内编辑时右侧按钮的 ✓（和勾选框同一套 12 视口线描） */
const EDIT_OK_SVG = '<svg viewBox="0 0 12 12"><path d="M2.4 6.4l2.5 2.5L9.8 3.4"/></svg>';

function beginEdit(n) {
  // .lnk 快捷方式：路径不给编辑，直接打开（双击 / 回车 / 别的入口都走这里）
  if (typeof isShortcutNote === 'function' && isShortcutNote(n)) { openNoteTarget(n); return; }
  if (editing) endEdit(true);
  if (!n.row) n.row = makeRow(n);
  if (n.text.indexOf('\n') >= 0) { openEditor(n); return; }

  const wrap = n.row.querySelector('.txt');
  const span = wrap.querySelector('span');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'edit';
  input.spellcheck = false;
  input.value = n.text;
  input.style.fontSize = 'calc(' + BASE_SIZE + 'px * var(--z))';

  span.style.display = 'none';
  wrap.appendChild(input);
  n.row.classList.add('editing');
  // 行内编辑时右边的 X（归档）临时变成 ✓（保存）：编辑时它不再是“删掉这条”
  const del = n.row.querySelector('.del');
  if (del) {
    delete del.dataset.okAt;
    del.classList.add('ok');
    del.title = '保存 (Enter)';
    del.innerHTML = EDIT_OK_SVG;
  }

  editing = { n, input, span };

  input.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    // 光标在这儿、没框选任何字时，Ctrl+C 复制这一整条（框选了就照常复制选中的）
    if ((ev.ctrlKey || ev.metaKey) && (ev.key === 'c' || ev.key === 'C') &&
        input.selectionStart === input.selectionEnd) {
      ev.preventDefault();
      copyText(input.value);
      return;
    }
    // Ctrl+Z：和代码编辑器一个口径 —— 直接退出，不保存
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && String(ev.key).toLowerCase() === 'z') {
      ev.preventDefault();
      const changed = input.value !== n.text;
      endEdit(false);
      if (changed) toastMsg('已放弃改动');
      return;
    }
    if (ev.key === 'Escape') { ev.preventDefault(); endEdit(true); return; }
    if (ev.key === 'Enter') { ev.preventDefault(); endEdit(true); return; }
    // 点进来还没改动、光标在末尾时按 Del = 删掉这条便签
    // （此时原生 Del 本来就无事可做，不会和改字冲突）
    if (ev.key === 'Delete') {
      const atEnd = input.selectionStart === input.value.length &&
                    input.selectionStart === input.selectionEnd;
      if (atEnd && input.value === n.text) {
        ev.preventDefault();
        endEdit(false);
        trashNote(n.id);
      }
    }
  });
  input.addEventListener('blur', () => {
    if (editing && editing.input === input) endEdit(true);
  });

  input.focus();
  try {
    input.setSelectionRange(input.value.length, input.value.length);
    n.row.scrollIntoView({ block: 'nearest' });
  } catch (e) {}
}

function endEdit(commit) {
  if (!editing) return;
  const { n, input, span } = editing;
  editing = null;

  const val = commit ? input.value.replace(/^\s+|\s+$/g, '') : n.text;
  input.remove();
  span.style.display = '';
  n.row.classList.remove('editing');
  // ✓ 还原成 X（归档）
  const del = n.row.querySelector('.del');
  if (del) {
    del.classList.remove('ok');
    del.removeAttribute('title');
    del.innerHTML = DEL_SVG;
    // 记下提交时刻：真实鼠标点击时 blur 可能先于 click，那一瞬间落到 X 上的 click
    // 还是冲着 ✓ 来的，不能算删除（见 events/list.js 的 .del 点击分支）
    if (commit) del.dataset.okAt = String(Date.now());
    else delete del.dataset.okAt;
  }

  if (!val) { removeNote(n.id); return; }
  if (val !== n.text) setText(n, val);
}

/* 全屏多行编辑 */
function openEditor(n) {
  if (editing) endEdit(true);
  edNote = n;
  edOriginal = n.text;
  edArea.value = n.text;
  if (edActsEl) edActsEl.classList.remove('show');
  editorEl.classList.add('show');
  edArea.focus();
  try { edArea.setSelectionRange(edArea.value.length, edArea.value.length); } catch (e) {}
}

function closeEditor(commit) {
  if (!edNote) return;
  const n = edNote;
  edNote = null;
  if (edActsEl) edActsEl.classList.remove('show');
  editorEl.classList.remove('show');
  const val = commit ? edArea.value.replace(/^\s+|\s+$/g, '') : n.text;
  if (!val) { removeNote(n.id); return; }
  if (val !== n.text) setText(n, val);
}

/* ==================================================================== *
 *  便签栏
 * ==================================================================== */
