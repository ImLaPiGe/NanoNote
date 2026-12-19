'use strict';

const TOAST_ICON = toastEl.innerHTML;

function flash() {
  if (toastEl.classList.contains('msg')) {
    toastEl.classList.remove('msg');
    toastEl.innerHTML = TOAST_ICON;
  }
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 760);
}

// 文字提示：用于「文件不存在」等需要说明的情况
function toastMsg(text) {
  toastEl.classList.add('msg');
  toastEl.textContent = text;
  void toastEl.offsetWidth;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.remove('show');
    setTimeout(() => {
      if (toastEl.classList.contains('show')) return;
      toastEl.classList.remove('msg');
      toastEl.innerHTML = TOAST_ICON;
    }, 200);
  }, 1700);
}

// 复制前先把用户当前剪贴板里的内容留成一条便签，
// 避免这次写入把上一份内容直接冲掉。
async function stashClipboard(incoming) {
  // P1：默认不再自动落盘。复制任何东西都会把旧剪贴板内容变成一条便签，
  // 密码 / 验证码 / token 会静默写进 notes.json，且凭空多出便签。
  // 想要老行为：设置里 cfg.clipStash = true。
  let on = false;
  try { const c = await api.cfgGet(); on = !!(c && c.clipStash); } catch (e) { on = false; }
  if (!on) return;
  let cur = '';
  try { cur = cleanText(await api.paste()); } catch (e) { return; }
  if (!cur) return;
  const next = cleanText(incoming);
  if (cur === next) return;                        // 就是要复制的这份，不用留
  if (notes.some((n) => n.text === cur)) return;    // 已经作为便签存在，不重复留
  addNote(cur);
  emit('clip:stash', { text: cur });
}

async function copyText(t) {
  // P1：复制失败要如实说，不能先 flash 再让异常静默冒泡（用户以为复制成功了）
  try { await stashClipboard(t); } catch (e) {}
  try {
    await api.copy(t);
    flash();
  } catch (e) {
    toastMsg('复制失败：' + String((e && e.message) || e));
  }
}

async function copyChecked() {
  // 只复制勾选的：Ctrl+C 不再回退到「列表选中」或「最后点过的那条」，
  // 没勾就是没得复制，免得以为复制了别的东西。
  const sel = notes.filter((n) => n.checked && !n.hidden && n.text);
  if (!sel.length) { toastMsg('没有勾选的便签'); return; }
  const text = sel.map((n) => n.text).join('\n');
  await stashClipboard(text);
  await api.copy(text);
  toastMsg(sel.length > 1 ? '已复制 ' + sel.length + ' 条' : '已复制');
}

function cleanText(s) {
  return String(s || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/^\s+|\s+$/g, '');
}

async function pasteNotes() {
  let txt = '';
  try { txt = await api.paste(); } catch (e) {}
  txt = cleanText(txt);
  if (!txt) { toastMsg('剪贴板里没有文字'); return; }
  addNote(txt);
}

/* 分行拆开粘贴：剪贴板按行拆成多条便签；只有一行时退化成普通粘贴 */
async function pasteNotesSplit() {
  let txt = '';
  try { txt = await api.paste(); } catch (e) {}
  txt = cleanText(txt);
  if (!txt) { toastMsg('剪贴板里没有文字'); return; }
  const lines = txt.split('\n').map((s) => s.replace(/\s+$/, '')).filter((s) => s.length);
  if (lines.length < 2) { addNote(txt); return; }
  // 整批只打一次快照：撤销一次就能全部撤掉
  mark('分行粘贴');
  lines.forEach((s) => addNote(s, true));
  toastMsg('已拆成 ' + lines.length + ' 条');
}

async function openNoteTarget(n) {
  const t = detectType(n.text);
  if (!t || !t.open) return;
  let ok = false;
  try { ok = await t.open(t.text); } catch (e) { ok = false; }
  if (!ok) toastMsg(t.id === 'file' ? '文件不存在或已被移动' : '无法打开该链接');
}

/* ==================================================================== *
 *  框选
 * ==================================================================== */
