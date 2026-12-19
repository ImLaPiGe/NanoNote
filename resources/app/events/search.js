'use strict';

searchEl.addEventListener('input', () => {
  // 面板接管：走 search.js 的防抖入口，applyFilter() 由它在防抖后内部调用
  if (typeof spInput === 'function') { spInput(); return; }
  applyFilter();
});
searchEl.addEventListener('keydown', (e) => {
  // 面板导航：↑↓ 移动选中、Enter 打开命中、Tab 切分组；被面板吃掉就不再往下传
  if (typeof spHandleKey === 'function' && spHandleKey(e)) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  e.stopPropagation();
  if (e.key === 'Escape') {
    e.preventDefault();
    searchEl.value = '';
    applyFilter();
    searchEl.blur();
  }
});
clearBtn.addEventListener('click', () => {
  searchEl.value = '';
  applyFilter();
  if (typeof spSyncPanel === 'function') spSyncPanel();
  searchEl.focus();
});
