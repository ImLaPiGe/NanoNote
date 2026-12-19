'use strict';

/* ==================================================================== *
 *  行渲染
 * ==================================================================== */

const CB_SVG = '<svg viewBox="0 0 12 12"><path d="M2 6.4l2.6 2.6L10 3.6"/></svg>';
const DEL_SVG = '<svg viewBox="0 0 12 12"><path d="M3.2 3.2l5.6 5.6M8.8 3.2L3.2 8.8"/></svg>';

function makeRow(n) {
  const d = document.createElement('div');
  d.className = 'row';
  d.dataset.id = n.id;
  d.innerHTML = '<div class="thumb"></div>' +
                '<div class="cb">' + CB_SVG + '</div>' +
                '<div class="ico"></div>' +
                '<div class="main">' +
                  '<div class="txt"><span></span></div>' +
                  '<span class="bdg"></span>' +
                '</div>' +
                '<div class="del">' + DEL_SVG + '</div>';
  return d;
}

function paintRow(n) {
  if (!n.row) return;
  const row = n.row;

  const t = detectType(n.text);
  const bdg = row.querySelector('.bdg');
  if (t) {
    row.classList.add('badged');
    bdg.style.display = '';
    bdg.textContent = t.label;
    bdg.dataset.cat = t.cat || 'other';
    bdg.classList.toggle('click', !!t.clickable);
    bdg.classList.toggle('img', t.cat === 'img' && t.id === 'file');
    const rawExt = extOf(t.text);
    const ext = rawExt ? '.' + rawExt.toLowerCase() : '';
    const ec = look.extColors && look.extColors[ext];
    if (ec) bdg.style.setProperty('--bdg-user', ec);
    else bdg.style.removeProperty('--bdg-user');
  } else {
    row.classList.remove('badged');
    bdg.style.display = 'none';
    bdg.textContent = '';
    bdg.removeAttribute('data-cat');
    bdg.classList.remove('click');
    bdg.classList.remove('img');
    bdg.style.removeProperty('--bdg-user');
  }

  if (t && t.cat === 'img' && t.id === 'file') ensureThumb(row, n.text.trim());
  else clearThumb(row);

  // 文件便签：左侧贴系统图标，右侧渐隐到正文。
  // 图片除外 —— 图片已经有整行缩略图了，再叠一个图标就乱了。
  const raw = n.text.trim();
  if (t && t.id === 'file' && t.cat !== 'img') ensureIco(row, raw);
  else clearIco(row);

  // .lnk 快捷方式：路径不可编辑，给个提示让「双击打开」这件事被发现
  if (row.dataset.id && typeof isShortcutNote === 'function' && isShortcutNote(n)) {
    row.classList.add('shortcut');
    row.title = '双击用系统默认方式打开';
  } else {
    row.classList.remove('shortcut');
    row.removeAttribute('title');
  }

  row.querySelector('.txt span').innerHTML = highlightHTML(n.text, query);
  row.querySelector('.txt').style.fontSize = 'calc(' + BASE_SIZE + 'px * var(--z))';
  row.classList.toggle('on', !!n.checked);
}
