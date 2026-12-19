'use strict';

/* ---------------- 状态 ---------------- */
let Z = 1;
let boards = [];
let activeId = '';
let notes = [];          // 当前便签栏的 notes（引用）
let archive = [];
let trash = [];
let boardArchive = [];   // 被删掉的整个便签栏：[{id,name,at,notes[]}]
let editing = null;      // 行内编辑
let edNote = null;       // 全屏编辑中的便签
let query = '';
let suppressClick = false;
let suppressTabClick = false;
let pinned = true;
let pane = 'archive';
let ctxNoteId = '';
let ctxIds = [];         // 右键作用的便签集合：多选时是整组
let lastActiveId = '';   // 最近点击的便签，Del 键用
let edOriginal = '';     // 打开全屏编辑器时的原文，用于判断是否有改动
let saveExts = ['.txt', '.md', '.py', '.js', '.json', '.html', '.css', '.sh', '.bat', '.log'];
// 外观：缩略图 / 窗口背景
let look = { thumbFit: 'cover', thumbMask: 70, bgMask: 85, bgBlur: 0, tailBdg: 52, tailText: 52, icoStyle: 'badge', icoMask: 55 };
// 可自定义的按键：没有选中便签时用来在顶栏标签网格里移动并切栏
// prevBoard/nextBoard = 左/右，gridUp/gridDown = 上/下
let keymap = { prevBoard: 'a', nextBoard: 'f', gridUp: 'w', gridDown: 's', wheelLock: 'Tab' };
// 顶栏标签栏最多显示几行（1~6）。1 = 原来的单行横向滚动；>1 时自动换行成网格
let tabRows = 1;
// 滚轮切页速度 1~10：越大，同样一次滑动跨过的标签越多
let tabWheelSpeed = 6;
// 全局锁：true 时任何位置的滚轮都不切页（串口终端这类需要独占滚轮的工具靠它）
let tabWheelLock = false;
// 拖出纯文本阈值（字符）：不超过就复制文字，超过才生成文件
let dragTextMax = 200;
let mq = null;
let noteSel = new Set();  // 列表选中集合（选中 ≠ 打钩）
let toastTimer = 0;
// 工具扩展
let toolCatalog = [];             // 已安装工具清单
let toolFramesById = new Map();   // boardId -> { frame, inst, toolId }
let toolLabelById = new Map();    // inst -> 动态标签
let tickerTimer = 0;
