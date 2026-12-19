'use strict';

/* ==================================================================== *
 *  工具扩展层（通用能力注册）
 *
 *  任何工具页通过 postMessage 注册能力，宿主按需路由，无需改宿主代码：
 *    { ns:'nanonote:tool', type:'register', inst, caps:{
 *        label: 'COM3',                     // 标签动态标题
 *        badge: true,                       // 标签高亮（打开态）
 *        ticker: true,                      // 参与底部信息条
 *        search: true,                      // 内容可被搜索
 *        ctx: [{id,label}]                  // 注入便签右键菜单
 *      }}
 *    { ns:'nanonote:tool', type:'label', inst, text }        改标签名
 *    { ns:'nanonote:tool', type:'badge', inst, on }          改标签高亮
 *    { ns:'nanonote:tool', type:'ticker', inst, text }       底部信息条
 *    { ns:'nanonote:tool', type:'toast', text }
 *    { ns:'nanonote:tool', type:'serial:*', inst, line }     串口命令
 *    { ns:'nanonote:tool', type:'fs:read' | 'fs:write' | 'fs:list' | 'fs:stat' }
 *    { ns:'nanonote:tool', type:'http' }
 *    { ns:'nanonote:tool', type:'notes:list' | 'notes:add' | 'notes:update' }
 *    { ns:'nanonote:tool', type:'exec', reqId, cmd, args, cwd, env, shell, encoding }
 *    { ns:'nanonote:tool', type:'exec:stdin' | 'exec:kill' | 'exec:list' }
 *    { ns:'nanonote:tool', type:'dialog:open', mode:'file'|'dir' }
 *    { ns:'nanonote:tool', type:'env:info' }
 *
 *  宿主 → 工具：
 *    hello / result / serial:event / ctx:invoke / search / tool:drop
 *    exec:event（kind: out / err / exit / error）
 *    event（订阅的宿主事件）/ toolcfg
 *
 *  子进程输出按 reqId 路由：发起 exec 时记下 inst，回程时找回对应工具。
 *  完整文档见 tools/_docs/插件开发.md（按场景拆成 8 份，入口文件有路由表）。
 * ==================================================================== */

const toolFrames = new Set();
const toolReg = new Map();       // inst -> { frame, caps }；frame 为 null 表示工具在后台
const ctxHooks = [];
const execOwner = new Map();     // reqId -> inst，子进程输出按这个路由回发起的工具

/* 工具读写便签：工具页拿不到渲染层状态，这些在这里代劳 */
function rebuildCtxHooks() {
  ctxHooks.length = 0;
  toolReg.forEach((r, inst) => {
    const list = (r.caps && r.caps.ctx) || [];
    list.forEach((c) => ctxHooks.push({
      inst, id: c.id, label: c.label, hint: c.hint || '',
      // when：这条菜单项适用的便签类型。不写 = 所有便签都出现。
      // 具体匹配在 toolhost.js 的 ctxToolMatch()，打开菜单时按当前便签现算。
      when: c.when || null
    }));
  });
  if (window.refreshCtxMenu) window.refreshCtxMenu();
}
