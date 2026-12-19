'use strict';

const SVG_NS = 'http://www.w3.org/2000/svg';

function renderTopbar() {
  const box = document.querySelector('#bar .tools');
  if (!box) return;
  box.querySelectorAll('.tool.contrib').forEach((el) => el.remove());
  if (!contrib.topbar.length) return;
  const frag = document.createDocumentFragment();
  contrib.topbar.forEach((c) => {
    const b = document.createElement('button');
    b.className = 'tool contrib';
    b.title = c.title || c.id;
    b.dataset.owner = c.owner;
    b.dataset.cid = c.id;
    // 真 SVG path 一定以 M 加坐标开头；只认这一种，免得 "TS" 这种文字图标被当成路径
    if (/^M\s*-?[\d.]/i.test(c.icon)) {
      const svg = document.createElementNS(SVG_NS, 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', c.icon);
      svg.appendChild(p);
      b.appendChild(svg);
    } else {
      b.classList.add('txt');
      b.textContent = c.icon || (c.title || c.id).slice(0, 2);
    }
    frag.appendChild(b);
  });
  // 放在宿主按钮前面，工具永远不挤到最右边的关闭键
  box.insertBefore(frag, box.firstChild);
}

{
  const barTools = document.querySelector('#bar .tools');
  if (barTools) {
    barTools.addEventListener('click', (e) => {
      const b = e.target.closest('.tool.contrib');
      if (!b) return;
      NanoNoteTools.invokeCtx(b.dataset.owner, b.dataset.cid, '');
    });
  }
}

/* ---------- 工具贡献的菜单项 ---------- */