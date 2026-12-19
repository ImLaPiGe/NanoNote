'use strict';

let dragDepth = 0;

/* 工具页铺满时列表是 display:none，落点只能靠标签栏认领 */
function dropTabAt(x, y) {
  const el = document.elementFromPoint(x, y);
  const tab = el && el.closest ? el.closest('.tab') : null;
  return tab && tab.dataset.id ? tab : null;
}

function paintDropTab(tab) {
  document.querySelectorAll('.tab.dragover').forEach((t) => { if (t !== tab) t.classList.remove('dragover'); });
  if (tab) tab.classList.add('dragover');
}

window.addEventListener('dragenter', (e) => {
  e.preventDefault();
  dragDepth++;
  appEl.classList.add('dropping');
});
window.addEventListener('dragleave', (e) => {
  e.preventDefault();
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) {
    appEl.classList.remove('dropping');
    paintDropTab(null);
  }
});
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = 'copy';
  paintDropTab(dropTabAt(e.clientX, e.clientY));
});
/* 拖到工具 iframe 里落点时父窗口收不到 drop，靠 dragend 收尾，避免描边和高亮残留 */
window.addEventListener('dragend', () => {
  dragDepth = 0;
  appEl.classList.remove('dropping');
  paintDropTab(null);
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  appEl.classList.remove('dropping');
  const tab = dropTabAt(e.clientX, e.clientY);
  paintDropTab(null);

  const files = Array.from(e.dataTransfer.files || []);
  const text = (e.dataTransfer.getData('text/plain') || '').trim();
  if (!files.length && !text) return;
  if (editing) endEdit(true);

  // 落点：指针下的标签栏优先，否则当前栏
  let target = boardOf(activeId);
  if (tab) {
    const tb = boardOf(tab.dataset.id);
    if (tb) target = tb;
  }
  if (!target || isToolBoard(target)) {
    // 拖到工具标签 = 把文本交给工具（串口进发送区），便签不受影响
    if (target && isToolBoard(target) && text) {
      const inst = toolInstOf(target.id);
      if (inst && window.NanoNoteTools) {
        NanoNoteTools.drop(inst, text);
        toastMsg('已发送到「' + target.name + '」');
        setTimeout(() => { if (boardOf(target.id)) switchBoard(target.id); }, 80);
        return;
      }
    }
    // 绝不把便签丢进工具栏：那栏的列表是隐藏的，写进去就成了看不见的脏数据
    toastMsg('拖到某个便签栏标签上');
    return;
  }
  if (target.id !== activeId) switchBoard(target.id);

  if (files.length) {
    for (const f of files) {
      let p = '';
      try { p = api.getPath(f); } catch (err) {}
      addNote(p || f.name);
    }
  } else {
    addNote(text);
    toastMsg('已放入「' + target.name + '」');
  }
});

/* ---------------- 搜索 ---------------- */

/* ---------------- 手动拖拽窗口 ---------------- *
 * 放弃 -webkit-app-region: drag：在 175% 缩放下 Chromium 会把拖拽
 * 命中区算错并向下溢出，盖住顶栏下方的按钮（只有露在外面的底部能点）。 */
function bindWindowDrag(el) {
  if (!el) return;
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    // 按住 Shift = 标签框选，这个手势不能再顺带把窗口拖走
    if (e.shiftKey) return;
    if (e.target.closest('button, input, textarea, .tab, .tool, .arch-tab')) return;

    e.preventDefault();
    // 捕获指针：窗口在移动，指针容易"离开窗口"，不捕获就可能收不到松手事件
    try { el.setPointerCapture(e.pointerId); } catch (err) {}

    const x0 = e.clientX, y0 = e.clientY;
    let started = false;

    // 真的移动了 3px 才开始拖，单纯按住不动什么都不做
    const onMove = (ev) => {
      if (started) return;
      if (Math.abs(ev.clientX - x0) < 3 && Math.abs(ev.clientY - y0) < 3) return;
      started = true;
      api.dragStart();
    };
    const end = () => {
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', end);
      el.removeEventListener('pointercancel', end);
      if (started) api.dragEnd();
    };

    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  });
}
bindWindowDrag($('bar'));
bindWindowDrag(document.querySelector('.arch-head'));
// 设置面板是 inset:0 的全屏层，把顶栏整个盖住了，必须给它的标题行单独接一份拖拽
bindWindowDrag(document.querySelector('.set-head'));

/* 双击顶栏（品牌行 + 标签行）= 最小化。
 * 直接吃原生 dblclick：时间/位移阈值就是系统的「双击速度」，不用自己造计时器，
 * 系统里把双击速度调慢的人也能用。pointerdown 里的 preventDefault 不会吞掉 dblclick
 * （Chromium 只吞 pointerdown 之后的兼容事件，click/dblclick 照常派发），所以 #bar 也能收到。
 * 只排除真正需要点击的控件。 */
{
  const topEl = $('top');
  if (topEl) {
    topEl.addEventListener('dblclick', (e) => {
      // 标签栏是重命名区，不是最小化区。.tab / #tablist / #tabs 都要排除，
      // 否则双击标签（或标签栏空白）会连着把窗口缩到托盘。
      if (e.target.closest('button, input, textarea, .addmi, #addmenu, #addsub, #ctx, #tabctx, .tab, #tablist, #tabs')) return;
      api.minimize();
    });
  }
}

/* ---------------- 设置 ---------------- */
