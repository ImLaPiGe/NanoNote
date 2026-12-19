'use strict';

/* AI 取名：右键便签栏 →「AI 取名」，把这一栏前几十条便签的正文丢给模型，
 * 让它回一个 2~6 字的短语当栏名。
 *
 * 配置存在 ui.json 的 ai 段（设置 → 通用 → AI）。三项没填齐就什么都不做 ——
 * 不填地址不发请求。请求走 api.httpFetch（主进程发），
 * 渲染层 file:// 直连外部 https 会被 CORS 挡。 */

let aiCfg = { base: '', key: '', model: '' };
let aiCfgLoaded = false;

function aiReady(c) {
  return !!(c && c.base && c.key && c.model);
}

async function aiConfig() {
  if (!aiCfgLoaded) {
    try {
      const all = await api.cfgGet();
      aiCfg = Object.assign(aiCfg, (all && all.ai) || {});
    } catch (e) {}
    aiCfgLoaded = true;
  }
  return aiCfg;
}

function aiCleanName(s) {
  let t = String(s || '').trim().split('\n')[0] || '';
  t = t.replace(/^["'“”‘’《》「」\s]+|["'“”‘’《》「」\s]+$/g, '');
  t = t.replace(/[，。、；：,.;:!！?？~～]+$/g, '');
  t = t.replace(/^(便签|便签栏|主题|名称|标题)\s*[:：]\s*/, '');
  return t.slice(0, 12).trim();
}

async function aiNameBoard(b) {
  const board = b || (typeof boardOf === 'function' ? boardOf(activeId) : null);
  if (!board) return;
  if (typeof isToolBoard === 'function' && isToolBoard(board)) return;
  const c = await aiConfig();
  if (!aiReady(c)) {
    toastMsg('先到 设置 → 通用 → AI 里填 接口地址 / 密钥 / 模型');
    return;
  }
  const texts = (board.notes || [])
    .map((n) => String(n.text || '').replace(/\s+/g, ' ').trim())
    .filter((t) => t && !/^[A-Za-z]:[\\/]/.test(t))
    .slice(0, 40)
    .map((t) => '· ' + t.slice(0, 120));
  if (!texts.length) { toastMsg('这一栏是空的，没东西可取'); return; }

  toastMsg('AI 取名中…');
  const prompt = '下面是一组便签的正文。请用一个 2~6 个汉字的短语概括它们的共同主题，'
    + '只输出这个短语本身，不要引号、标点、解释。\n\n' + texts.join('\n');

  let r;
  try {
    r = await api.httpFetch({
      url: c.base.replace(/\/+$/, '') + '/chat/completions',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + c.key
      },
      body: JSON.stringify({
        model: c.model,
        temperature: 0.3,
        max_tokens: 24,
        messages: [{ role: 'user', content: prompt }]
      }),
      timeout: 25000
    });
  } catch (e) {
    toastMsg('取名失败：' + String((e && e.message) || e));
    return;
  }
  if (!r || !r.ok) {
    const t = (r && r.text) || '';
    toastMsg('取名失败：HTTP ' + ((r && r.status) || '?') + (t ? ' ' + t.slice(0, 60) : ''));
    return;
  }
  let name = '';
  try {
    const j = JSON.parse(r.text || '{}');
    const msg = j.choices && j.choices[0] && j.choices[0].message;
    name = aiCleanName(msg && msg.content);
  } catch (e) {}
  if (!name) { toastMsg('模型没给出能用的名字'); return; }

  try { mark('AI 取名'); } catch (e) {}
  board.name = name;
  renderTabs();
  try { if (typeof paintTabSel === 'function') paintTabSel(); } catch (e) {}
  try { renderPanel(); } catch (e) {}
  save();
  toastMsg('已取名为「' + name + '」');
}

/* 设置面板三个输入框：改完立刻落盘 */
async function bindAiSettings() {
  const base = document.getElementById('set-ai-base');
  const key = document.getElementById('set-ai-key');
  const model = document.getElementById('set-ai-model');
  if (!base || !key || !model) return;
  const c = await aiConfig();
  base.value = c.base || '';
  key.value = c.key || '';
  model.value = c.model || '';
  const put = async () => {
    aiCfg = { base: base.value.trim(), key: key.value.trim(), model: model.value.trim() };
    aiCfgLoaded = true;
    try { await api.cfgSet({ ai: aiCfg }); } catch (e) {}
  };
  [base, key, model].forEach((el) => el.addEventListener('change', put));
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { bindAiSettings(); });
} else {
  bindAiSettings();
}
