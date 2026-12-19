'use strict';

const ctxReg = [];

function registerCtx(selector, provider) {
  if (typeof provider !== 'function') return;
  ctxReg.push({ selector, provider });
}

/* 依次问每个注册项，谁先给出菜单项就谁接管。返回 true = 已弹出 */
function openCtxMenu(target, x, y) {
  if (!target || !target.closest) return false;
  for (const r of ctxReg) {
    if (!target.closest(r.selector)) continue;
    let items = null;
    try { items = r.provider(target, x, y); } catch (e) { items = null; }
    if (!items || !items.length) continue;
    renderGmenu(items, x, y);
    return true;
  }
  return false;
}
