'use strict';

/* ==================================================================== *
 *  可注册的右键菜单
 *
 *  registerCtx(selector, provider)
 *    · 右键点中 selector 匹配的元素时，用这个 provider 生成菜单
 *    · provider(target, x, y) 返回菜单项数组；返回 null / 空数组 = 不接管，
 *      继续问下一个注册项
 *    · 注册顺序就是优先级：越具体的越先注册
 *    · 菜单项：{ label, act, disabled, danger } / { label, sub: [...] } / { sep: true }
 *
 *  二级菜单用 data-path（"2.0"）定位，嵌套多少层都行。
 *  想给别的地方加菜单，只要 registerCtx 一次，不用碰这里的事件和定位逻辑。
 * ==================================================================== */

let gmenuItems = [];

function hideGmenu() {
  const el = $('gmenu');
  if (!el) return;
  el.classList.remove('show');
  // 顺手清掉按钮：留着的话它们还带着上一次的坐标，容易被误命中
  el.replaceChildren();
  gmenuItems = [];
}

/* 按 data-path 取菜单项："1" → items[1]，"2.0" → items[2].sub[0] */
function gmenuItemAt(path) {
  let cur = gmenuItems;
  let it = null;
  for (const seg of String(path).split('.')) {
    if (!cur) return null;
    it = cur[Number(seg)];
    if (!it) return null;
    cur = it.sub;
  }
  return it;
}

function buildGmenu(box, items, prefix) {
  items.forEach((it, i) => {
    const path = prefix ? prefix + '.' + i : String(i);
    if (it.sep) {
      const d = document.createElement('div');
      d.className = 'ctx-sep';
      box.appendChild(d);
      return;
    }
    const b = document.createElement('button');
    b.className = 'ctx-item' + (it.danger ? ' danger' : '');
    b.dataset.path = path;
    b.textContent = it.label;
    if (it.disabled) b.disabled = true;
    if (!it.sub || !it.sub.length) {
      box.appendChild(b);
      return;
    }
    // 带子菜单：包一层，子菜单绝对定位在右边，hover 展开
    b.classList.add('has-sub');
    const ar = document.createElement('span');
    ar.className = 'sub-arrow';
    ar.textContent = '›';
    b.appendChild(ar);
    const wrap = document.createElement('div');
    wrap.className = 'ctx-wrap';
    const sub = document.createElement('div');
    sub.className = 'ctx-sub';
    buildGmenu(sub, it.sub, path);
    wrap.appendChild(b);
    wrap.appendChild(sub);
    box.appendChild(wrap);
  });
}

function renderGmenu(items, x, y) {
  const el = $('gmenu');
  if (!el) return;
  el.replaceChildren();
  gmenuItems = items;
  buildGmenu(el, items, '');
  el.classList.add('show');
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(4, Math.min(x, window.innerWidth - r.width - 6)) + 'px';
  el.style.top = Math.max(4, Math.min(y, window.innerHeight - r.height - 6)) + 'px';

  /* 二级菜单贴边处理：右边放不下就翻到左侧，下边放不下就往上顶。
   * 子菜单平时 display:none，量尺寸前先临时撑开（visibility 藏住，不闪）。 */
  el.querySelectorAll('.ctx-sub').forEach((sub) => {
    sub.style.visibility = 'hidden';
    sub.style.display = 'block';
    const sw = sub.offsetWidth;
    const sh = sub.offsetHeight;
    sub.style.display = '';
    sub.style.visibility = '';
    const wr = sub.parentElement.getBoundingClientRect();
    sub.classList.toggle('flip', wr.right + sw > window.innerWidth - 6);
    sub.classList.toggle('up', wr.top + sh > window.innerHeight - 6);
  });
}

const gmEl = $('gmenu');
if (gmEl) {
  gmEl.addEventListener('click', (e) => {
    const b = e.target.closest('.ctx-item');
    if (!b || b.disabled) return;
    const it = gmenuItemAt(b.dataset.path);
    // 带子菜单的那一项只是入口，点了不执行
    if (!it || (it.sub && it.sub.length)) return;
    hideGmenu();
    if (typeof it.act === 'function') it.act();
  });
}
