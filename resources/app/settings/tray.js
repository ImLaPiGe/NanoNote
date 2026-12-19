'use strict';

let trayHotkey = '';
let capTray = false;

function prettyAccel(a) {
  return String(a || '').split('+').join(' + ');
}

function syncTrayUI() {
  const b = $('key-tray');
  if (!b || capTray) return;
  b.textContent = trayHotkey ? prettyAccel(trayHotkey) : '未设置';
}

/* 键盘事件 → Electron accelerator。
 * null = 只按了修饰键（继续等）；{ err } = 这个键不支持；{ accel } = 可以注册。
 * 允许单键，但只放行「不会影响正常打字」的：F1~F24 / 媒体键 / PrintScreen 这类。
 * 裸字母和数字绝对不能注册 —— 那会把整个系统的这个键吃掉，别处就打不出来了。 */
async function applyTrayHotkey(accel, okMsg) {
  let res = null;
  try { res = await api.traySetHotkey(accel); } catch (e) { res = null; }
  if (res && res.ok) {
    trayHotkey = res.accel || '';
    if (okMsg) toastMsg(okMsg);
  } else {
    toastMsg((res && res.error) || '设置失败');
  }
  capTray = false;
  const b = $('key-tray');
  if (b) b.classList.remove('cap');
  syncTrayUI();
}

$('key-tray').addEventListener('click', () => {
  // 两个捕获互斥，别让上一组还等着吃键
  if (capKey) {
    capKey = '';
    document.querySelectorAll('.key-cap.cap').forEach((x) => x.classList.remove('cap'));
    syncKeysUI();
  }
  capTray = true;
  const b = $('key-tray');
  b.classList.add('cap');
  b.textContent = '按组合键…';
  b.blur();
});

/* 启动时把主进程里已注册的键显示出来 */
try {
  api.trayHotkey().then((a) => { trayHotkey = a || ''; syncTrayUI(); }).catch(() => {});
} catch (e) {}

/* 捕获阶段拦截：不然按下的键会先被主界面的快捷键吃掉 */
window.addEventListener('keydown', (e) => {
  /* 托盘唤醒键优先：它接受组合键，和下面单键绑定的规则完全不同 */
  if (capTray) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') {
      capTray = false;
      $('key-tray').classList.remove('cap');
      syncTrayUI();
      return;
    }
    if (e.key === 'Backspace') { applyTrayHotkey('', '已清除唤醒键'); return; }
    const r = accelFromEvent(e);
    if (!r) return;                     // 只按了修饰键，继续等
    if (r.err) { toastMsg(r.err); return; }
    applyTrayHotkey(r.accel, '唤醒键：' + prettyAccel(r.accel));
    return;
  }

  if (!capKey) return;
  e.preventDefault();
  e.stopPropagation();
  const btn = document.querySelector('.key-cap.cap');
  if (e.key === 'Escape') {
    capKey = '';
    if (btn) btn.classList.remove('cap');
    syncKeysUI();
    return;
  }
  // 修饰键单独按下不绑定
  if (/^(Shift|Control|Alt|Meta|CapsLock)$/i.test(e.key)) return;   // Tab 允许绑定（默认就是它锁滚轮）
  const k = e.key.toLowerCase();
  // 这几个键已经有固定行为，抢不过来
  if (['delete', 'enter', 'backspace'].indexOf(k) >= 0) {
    toastMsg('这个键已被占用');
    return;
  }
  // 与其它按键撞车就互换，四项之间任意两两都不留空
  const old = keymap[capKey];
  const clash = Object.keys(keymap).filter((kk) => kk !== capKey && keymap[kk] === k);
  clash.forEach((kk) => { keymap[kk] = old; });
  keymap[capKey] = k;
  capKey = '';
  if (btn) btn.classList.remove('cap');
  syncKeysUI();
  try { api.cfgSet({ keys: keymap }); } catch (err) {}
  toastMsg('已设为 ' + keyLabel(k));
}, true);

/* ---------- 工具贡献的设置项 ---------- *
 * 工具在 register 的 caps.settings 里声明，宿主统一渲染，
 * 值存 ui.json 的 toolCfg[inst][key]，改完立刻推给工具（type: toolcfg）。 */
