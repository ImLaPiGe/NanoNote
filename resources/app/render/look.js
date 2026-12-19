'use strict';

/* 外观设置落到位 */
function applyLook() {
  const root = document.documentElement.style;
  root.setProperty('--thumb-fit', look.thumbFit === 'contain' ? 'contain' : 'cover');
  root.setProperty('--thumb-mask', String(Math.max(0, Math.min(100, look.thumbMask)) / 100));
  // 图标/色晕遮罩：0 全通透，100 几乎白底。CSS 里拿它当不透明度用。
  root.setProperty('--ico-mask',
    String(Math.max(0, Math.min(100, Number(look.icoMask) || 0)) / 100));
  appEl.style.setProperty('--bg-mask', String(Math.max(0, Math.min(100, look.bgMask)) / 100));
  appEl.style.setProperty('--bg-blur', Math.max(0, look.bgBlur) + 'px');
  const c = /^#[0-9a-f]{6}$/i.test(String(look.selColor || '')) ? look.selColor.toUpperCase() : '#2BDE72';
  const w = Number(look.selWidth);
  root.setProperty('--sel-color', c);
  root.setProperty('--sel-width', (Number.isFinite(w) && w > 0 ? w : 1.5) + 'px');
  applyIcoStyle();
}

/* 正文不再为图标让位。
 *
 * 图标现在是背景装饰（z-index 0），文字压在它上层（z-index 3），
 * 所以不需要再把正文往右推 —— 保持和普通行一样的缩进，整列才对齐。
 * 这个变量留着是为了以后想微调时有个入口，默认 0。 */
const ICO_INDENT = { badge: '5.6rem', glow: '6.8rem' };

function applyIcoStyle() {
  const style = look.icoStyle === 'glow' ? 'glow' : 'badge';
  document.documentElement.setAttribute('data-ico-style', style);
  document.documentElement.style.setProperty('--ico-indent', ICO_INDENT[style]);
}
