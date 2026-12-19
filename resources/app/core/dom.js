'use strict';

/* ==================================================================== *
 *  NanoNote 2 — 桌面便签
 *  · 多条便签栏（顶部切换）
 *  · 单条最多两行，超出省略；多行内容全屏编辑
 *  · 自动识别 cmd / 网址 / 文件类型并打徽标
 *  · 支持拖入文件、右键菜单、归档 + 垃圾站
 *  · 对外暴露 window.NanoNote 扩展接口
 * ==================================================================== */

const BASE_SIZE = 15;

const $ = (id) => document.getElementById(id);
const appEl = $('app');
const listEl = $('list');
const emptyEl = $('empty');
const tablistEl = $('tablist');
const searchEl = $('search');
const clearBtn = $('search-clear');
const mqEl = $('marquee');
const toastEl = $('toast');
const archEl = $('archive');
const archListEl = $('arch-list');
const ctxEl = $('ctx');
const ctxSubEl = $('ctx-sub');
const tabctxEl = $('tabctx');
const editorEl = $('editor');
const edArea = $('ed-area');
const edZoneEl = $('ed-zone');
const edActsEl = $('ed-acts');
const settingsEl = $('settings');
const setExtsEl = $('set-exts');
const apiUrlEl = $('api-url');
const apiDotEl = $('api-dot');
const apiListEl = $('api-list');
