'use strict';

const DEFAULT_KEYS = { prevBoard: 'a', nextBoard: 'f', gridUp: 'w', gridDown: 's', wheelLock: 'Tab' };
// 按键配置项 → 设置页按钮 id
const KEY_BTNS = {
  prevBoard: 'key-prev',
  nextBoard: 'key-next',
  gridUp: 'key-up',
  gridDown: 'key-down',
  wheelLock: 'key-wheel'
};

/* ---------- 自定义按键 ---------- */
let capKey = '';   // 正在等待按键的配置项

function keyLabel(k) {
  if (!k) return '—';
  const alias = {
    ' ': 'Space', arrowleft: '←', arrowright: '→', arrowup: '↑', arrowdown: '↓',
    pageup: 'PgUp', pagedown: 'PgDn', home: 'Home', end: 'End', backspace: '⌫',
    tab: 'Tab', escape: 'Esc', enter: 'Enter', delete: 'Del'
  };
  if (alias[k]) return alias[k];
  return k.length === 1 ? k.toUpperCase() : k.charAt(0).toUpperCase() + k.slice(1);
}

function syncKeysUI() {
  if (!capKey) {
    Object.keys(KEY_BTNS).forEach((k) => {
      const b = $(KEY_BTNS[k]);
      if (b) b.textContent = keyLabel(keymap[k]);
    });
  }
  const sel = $('set-tab-rows');
  if (sel) sel.value = String(clampTabRows(tabRows));
}

document.querySelectorAll('.key-cap').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.key-cap').forEach((x) => x.classList.remove('cap'));
    capKey = btn.dataset.key;
    btn.classList.add('cap');
    btn.textContent = '按任意键…';
    btn.blur();
  });
});

/* ---------- 托盘唤醒键（全局快捷键，必须带修饰键） ---------- */
const SOLO_OK = new Set([
  'F1', 'F2', 'F3', 'F4', 'F5', 'F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12',
  'F13', 'F14', 'F15', 'F16', 'F17', 'F18', 'F19', 'F20', 'F21', 'F22', 'F23', 'F24',
  'PrintScreen', 'ScrollLock', 'Pause',
  'MediaPlayPause', 'MediaNextTrack', 'MediaPreviousTrack', 'MediaStop'
]);
const KEY_ALIAS = {
  printscreen: 'PrintScreen', scrolllock: 'ScrollLock', pause: 'Pause',
  mediaplaypause: 'MediaPlayPause', medianexttrack: 'MediaNextTrack',
  mediaprevioustrack: 'MediaPreviousTrack', mediastop: 'MediaStop'
};

function accelFromEvent(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  const k = String(e.key || '');
  if (/^(Control|Alt|Shift|Meta|CapsLock)$/i.test(k)) return null;

  let name = '';
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(k)) name = k.toUpperCase();
  else if (/^[a-zA-Z]$/.test(k)) name = k.toUpperCase();
  else if (/^[0-9]$/.test(k)) name = k;
  else if (KEY_ALIAS[k.toLowerCase()]) name = KEY_ALIAS[k.toLowerCase()];
  else return { err: '这个键不支持，用 F1~F12，或 Ctrl / Alt / Shift + 字母数字' };

  if (!mods.length) {
    if (!SOLO_OK.has(name)) {
      return { err: '单键只能用 F1~F12 / PrintScreen 这类；字母数字会把系统输入吃掉' };
    }
    return { accel: name };
  }
  return { accel: mods.join('+') + '+' + name };
}
