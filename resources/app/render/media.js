'use strict';

/* 图片便签：缩略图铺在行底。路径相同只取一次，失败就记空串不再重试。 */
const thumbCache = new Map();
const thumbPending = new Set();

function applyThumb(row, url) {
  const el = row.querySelector('.thumb');
  if (!el) return;
  if (!url) { row.classList.remove('has-thumb'); el.style.backgroundImage = ''; return; }
  row.classList.add('has-thumb');
  el.style.backgroundImage = 'url("' + url + '")';
}

function ensureThumb(row, p) {
  const hit = thumbCache.get(p);
  if (hit !== undefined) { applyThumb(row, hit); return; }
  row.classList.add('has-thumb');
  if (thumbPending.has(p)) return;
  thumbPending.add(p);
  api.imgThumb(p).then((url) => {
    thumbPending.delete(p);
    thumbCache.set(p, url || '');
    for (const r of listEl.querySelectorAll('.row')) {
      const n = byId(r.dataset.id);
      if (!n || n.text.trim() !== p) continue;
      applyThumb(r, url || '');
    }
  }).catch(() => { thumbPending.delete(p); thumbCache.set(p, ''); });
}

function clearThumb(row) {
  row.classList.remove('has-thumb');
  const el = row.querySelector('.thumb');
  if (el) el.style.backgroundImage = '';
}

/* 文件图标：贴在便签行左侧，右侧用渐变淡出到文字。
 * 图片不画图标（整行缩略图已经占了），其余文件便签都画。
 *
 * 主进程给三样东西：
 *   url     图标 dataURL
 *   accent  图标主色（做斜渐变 + 辉光）
 *   h       按 PPI 算好的渲染像素高度（≤70px，且不超过源图实际像素）
 * h 是关键：图标按源图分辨率定尺寸，只缩不放，所以边缘永远不带锯齿；
 * 小图标源（32px）就按 32px 显示，不会为了"显得大"去插值放大。
 *
 * 同一路径只取一次，失败记空不再重试（跟缩略图一个路子）。 */
const icoCache = new Map();
const icoPending = new Set();
/* 等待同一个路径图标返回的行。
 * 以前是「回来之后全列表扫一遍找匹配行」—— 行数一多就是 O(行数) 的
 * querySelectorAll + getElementById，而每次重绘都会触发一次。
 * 现在每行在发起请求时就登记好，回来只刷自己那一小撮。 */
const icoWaiters = new Map();
const ICO_EMPTY = { url: '', accent: '', h: 0 };

function applyIco(row, data) {
  const url = (data && data.url) || '';
  if (!url) {
    row.classList.remove('has-ico', 'has-accent', 'has-wash');
    row.style.removeProperty('--ico-img');
    row.style.removeProperty('--ico-accent');
    row.style.removeProperty('--ico-h');
    row.style.removeProperty('--ico-wash');
    return;
  }
  row.classList.add('has-ico');
  // 图标图走 CSS 变量：.ico::after 用它当 background-image，
  // 这样 ::before 的辉光和 ::after 的图标能分开控制
  row.style.setProperty('--ico-img', 'url("' + url + '")');

  // 色晕条：由 tools/icon-wash 离线逐像素算好（图标左右边缘取色 → 向两侧铺满整行）。
  // 有它就取代旧的「单一主色椭圆」，没有才退回主色渐变。
  const wash = (data && data.wash) || '';
  if (wash) {
    row.classList.add('has-wash');
    row.style.setProperty('--ico-wash', 'url("' + wash + '")');
  } else {
    row.classList.remove('has-wash');
    row.style.removeProperty('--ico-wash');
  }

  // 渲染高度：px 数值，CSS 里用 calc 换算成 rem 跟着 --z 缩放
  const h = Number(data && data.h) || 0;
  if (h > 0) row.style.setProperty('--ico-h', h + 'px');
  else row.style.removeProperty('--ico-h');
  // 主色：拿不到（纯灰图标）就关掉辉光，免得糊一团灰
  const accent = (data && data.accent) || '';
  if (accent) {
    row.classList.add('has-accent');
    row.style.setProperty('--ico-accent', accent);
  } else {
    row.classList.remove('has-accent');
    row.style.removeProperty('--ico-accent');
  }
}

function ensureIco(row, p) {
  const hit = icoCache.get(p);
  if (hit !== undefined) { applyIco(row, hit); return; }
  /* 扩展名能查表的，同步就能给出图标和渲染高度（typeIcoOf 里 h=70）。
   * 别为了同一份数据先过一次 IPC —— --ico-h 参与 .main 的 margin-left，
   * 晚一帧回填，开局就看着这一行正文从默认缩进横向跳一下。
   * 顺带也省掉这些便签的 icon:file 往返（反正回来也是被 typeIcoOf 盖掉）。 */
  const typed = typeIcoOf(p);
  if (typed) { icoCache.set(p, typed); applyIco(row, typed); return; }
  // 已经在取了：把这一行登记进去，回来一起刷
  const waiting = icoWaiters.get(p);
  if (icoPending.has(p) && waiting) { waiting.push(row); return; }

  icoPending.add(p);
  icoWaiters.set(p, [row]);
  api.fileIcon(p).then((data) => {
    icoPending.delete(p);
    // 扩展名命中类型图标时优先用它 —— 保证 py/pyw/js/ts/md… 全是同一套视觉，
    // 不会有的行是 Material 彩色图标、有的行是系统抽出来的灰白纸页图标。
    // 没命中的（exe、压缩包等）继续用主进程抽的真实图标。
    const v = typeIcoOf(p) || ((data && data.url) ? data : ICO_EMPTY);
    icoCache.set(p, v);
    // 只刷「等这次请求」的行；不再全列表 querySelectorAll 扫一遍
    const rows = icoWaiters.get(p) || [];
    icoWaiters.delete(p);
    for (const r of rows) {
      if (r.isConnected) applyIco(r, v);
    }
  }).catch(() => {
    icoPending.delete(p);
    icoWaiters.delete(p);
    icoCache.set(p, typeIcoOf(p) || ICO_EMPTY);
  });
}

function clearIco(row) {
  row.classList.remove('has-ico', 'has-accent', 'has-wash');
  row.style.removeProperty('--ico-img');
  row.style.removeProperty('--ico-accent');
  row.style.removeProperty('--ico-h');
  row.style.removeProperty('--ico-wash');
}

function imgPathOf(el) {
  if (!el || !el.closest) return '';
  // 整条图片便签都算命中区，不再要求停在后缀标签上
  const row = el.closest('.row');
  if (!row) return '';
  const n = byId(row.dataset.id);
  if (!n) return '';
  const t = detectType(n.text);
  if (!t || t.cat !== 'img' || t.id !== 'file') return '';
  return n.text.trim();
}
