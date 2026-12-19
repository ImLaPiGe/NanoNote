# 备忘录工具 · 代码评审

> 范围：`tools/note/`（接口通道 + 通知链路 + 交互），对照宿主 `resources/app/` 的
> `tools/bridge.js`、`toolhost/*`、`api/page.js`、`api/render.js`、`main.js` 的相关段。
> 快照：`73f71d6`（2026-12-13）。**结论以代码为准**，行号对应这份快照；下一次大改后请重新核对。
>
> 本文只写「看到什么、该怎么改」，不含代码补丁。行号前缀 `note:` 指 `tools/note/tool.js`。
>
> **修复状态（2026-12-18）**：P0/P1 全部已修；采纳的改进：降级可诊断（状态灯点击重试）、notify 读盘
> mtime 缓存、通知轮询 4s→30s、未读角标（badge + `events:['notify']` 按订阅投递）、important 精确匹配、
> 删除死设置 `searchScope`、`pageSize` 接入列表截断、http 桥 `truncated` 标志、「整栏归档」可见且只读、
> notify 回执/失败提示、离开时自动存盘、右键打开复用已有便签、`Ctrl+F`/`Esc`、导出标题去重。
> 未做（仍作后续发展建议）：notify item `source/action/ttl`、写操作幂等键、通知单条删除/撤销、
> 工具页公共 runtime、SSE watch、state 增量 rev、便签提醒打通、撤销作用域、`updatedAt` 由宿主写、
> `_tooltest.js` 以外的宿主侧测试、`config.json` width。`_tooltest.js` 已更新并全过（假宿主）。

## 0. 一句话结论

工具页的通道设计是对的（HTTP 主通道 + `notes:*` 兜底），但**三条链路各有硬伤**：

1. **接口层**：端口靠猜（7719 起），多开时会把别的实例的库当成自己的；全量 `/api/state` 每 6 秒拉一次，池子涨到几千条会被 http 桥的 4MB 上限静默截断。
2. **通知层**：宿主已经把 `notify:push` 推给所有工具了，通知页还在 4 秒一次全量读盘；未读也不上标签角标，用户永远不会知道有新消息。
3. **交互层**：编辑区在「打字」和「6 秒轮询 / 点一下别处」之间互相踩——`renderEditor` 无条件把 `selNote.text`（旧的）写回 textarea，**用户正在输入的改动会被悄悄回退**。

## 1. 接口层

### 1.1 通道拓扑（现状）

```
iframe(tool.js) ──postMessage──▶ bridge.js toolHandle ──▶ api.httpFetch ──▶ node http
      ▲                                                                    │
      └──────────── result {ok,value} ◀───────────────────────────────────┘
                      │
                      └─▶ 127.0.0.1:7719..7731 /api/*  （apiGuard：拦 Origin / 可要求 token）
                               └─▶ 主进程 api:req 转发渲染层 → api/page.js handleApi
```

同时并存的第二条路：`notes:list / notes:add / notes:update`（`tools/notes-api.js`），
走宿主内存里的 `boards`，**跳过 HTTP、也跳过 apiGuard**，作为兜底。

### 1.2 用到的接口（现状核对）

| 动作 | 实际调用 | 落点 |
|---|---|---|
| 读全库 | `GET /api/state` | `note:180` → `api/page.js:24` → `stateOut()` |
| 新建 | `POST /api/notes` | `note:571` |
| 改正文 / 标签 / 勾选 | `PATCH /api/notes/:id` | `note:595`、`note:610`、`note:653` |
| 归档 / 删除 | `DELETE /api/notes/:id?mode=` | `note:622` |
| 恢复 | `POST /api/notes/:id/restore` | `note:635` |
| 撤销 / 重做 | `POST /api/undo` / `redo` | `note:797` |
| 探端口 | `GET /api/meta` | `note:151` |

`GET /api/state` 返回的是**全库全量**：`boards[].notes[] + archive[] + trash[] + boardArchive[].notes[]`（`api/render.js:13-24`）。
当前实测 `39 682` 字节 / 41 条便签 + 57 归档 + 15 垃圾 —— 平均每条约 400 字节（含 meta 与转义）。

### 1.3 问题

**P0 · 多实例串库**
`note:22-23` 固定从 7719 起逐个探端口，`probePort()`（`note:147-156`）谁先答就用谁。
主进程 `startApi()`（`main.js:867-880`）第二条实例会退到 7720。
于是**第二个 NanoNote 里的备忘录工具，会连上第一个实例的库**——读别人的便签、写进别人的栏，
而界面一切正常（`st-api` 亮绿灯）。`apiGuard` 也拦不住：token 文件是同一份、Origin 没有。

> 改法：不要猜端口。`hello` 消息（`toolhost/mount.js:138`）里带上 `apiPort`（渲染层已有
> `window.__apiPort`，见 `api/page.js:424`），再带 `dataDir` / `instanceId`。
> 工具拿到 `apiPort` 就直接用；顺便把 `/api/meta` 的 `dataDir` 与 `nnRoot()` 推导出的根比对，
> 不一致就红灯 + 拒绝写入。这一条改完，1.3 其他问题都变得好排查。

**P1 · 全量轮询 + 静默截断**
`ensurePolling()`（`note:856-859`）每 6 秒 `refresh()` → 一次全量 `state`。
HTTP 桥 `toolHttp()`（`main.js:2286-2322`）把响应**截到 4MB（`main.js:2304-2305`）**，超出部分直接丢，
`ok` 仍然是 true。库涨到几千条后，工具拿到的是半截 JSON → `apiRaw` 返回 `bad-json` → 整页降级成兜底模式，
而界面上只会说「本机接口不可用」。现在的量级还安全，但这是一颗定时炸弹。

> 改法（任一）：
> ① `/api/state?since=<rev>`，宿主维护 `rev`，只回增量（最省）；
> ② 主进程给桥的返回值加 `truncated:true` 字段，工具据此报错而不是当成功；
> ③ 工具改用 `GET /api/boards` + `GET /api/notes?board=` 按需拉，只在需要时才取全量。

**P1 · 非当前栏归档丢数据**
`DELETE` 分支对「不在当前激活栏」的便签走这条：
`api/page.js:303-307` —— `hit.board.notes.splice(...)` 后 `unshift({id,text,at,boardId})`，
**没有带 `checked` 和 `meta`**。而 `bucketOut()`（`api/render.js:6-11`）专门注释「入桶要带 checked/meta，
否则恢复回来变了样」——两条路自己打了架。工具页的多选归档（`note:616-631`）正好走的就是这条。

> 改法：宿主侧补两个字段（一行的事）；工具侧无法规避，先修宿主。

**P1 · 降级不可诊断**
`refresh()`（`note:719-734`）只要 `loadState()` 失败就一律降级，`st-msg` 只写一句通用文案。
真实原因（`token-required` / `timeout` / `bad-json` / `no-api`）被丢掉，`st-debug` 也没写。
用户看到「已退回工具能力（不能搜索 / 归档）」，无从下手。

> 改法：`setDebug(r.error)` + 状态栏给一个「重试」按钮；把 `no-api` / `token-required` 分开提示。

**P2 · 两个设置项是死的**
`searchScope`（`note:889`）和 `pageSize`（`note:891`）注册进了设置页，但 `viewNotes()`（`note:246-265`）
从头到尾没读过 `cfg.searchScope`，`pageSize` 也没参与任何分页。用户在设置里改了、回到工具里没反应。

> 改法：要么接上（`searchScope` 直传 `/api/search?scope=`；`pageSize` 做成列表分页/虚拟滚动），
> 要么从 `caps.settings` 里删掉。**别留着骗人。**

**P2 · 整栏归档（boardArchive）在工具里完全不可见**
`stateOut()` 带 `boardArchive`（`api/render.js:19-23`），`loadState()`（`note:186-195`）只挑
`boards / archive / trash` 三样，整栏归档的便签在工具里「消失」，状态筛也没有入口。

**P2 · 超时重试会写出重复便签**
`call()`（`note:59-68`）超时只是从 `pending` 里删掉回调，但 `postMessage` 早发出去了，宿主照旧执行。
`createNote()` 失败后若上层重试（`btn-new` 连点、导入循环），就会多出几条一模一样的便签。

> 改法：`POST /api/notes` 带客户端幂等键（`clientId+seq`），宿主按 key 去重；
> 或者工具侧对「超时的写操作」不重试、只提示「可能已写入，刷新确认」。

**P2 · http 桥的两个小毛病**
① 无域名白名单（`main.js:2286`），工具能打到任意 http/https 地址（对自用场景可接受，但意味着
   工具页有能力把内网/外网任意 URL 的内容拉进本地）；② 重定向（`main.js:2296-2299`）沿用原
   `method` + `body`，POST 被 302 到 GET 语义是不对的（实践上少见，但会让某些接口报 405）。

**P3 · token 文件对工具不设防**
`loadToken()`（`note:106-112`）读 `data\api_token.txt`，而 `toolGuardPath()`（`main.js:2201-2210`）
只挡系统目录。也就是说 `api_token.txt` 的「挡外部网页」作用，对任何工具页都无效。
自用无所谓，但要知道它不是安全边界。

**P3 · 错误码没有细分处理**
`board-not-found` / `no-board` / `note-not-found` / `token-required` 在工具里全都变成
`toast('操作失败')` 或 `toast('保存失败：' + error)`。像 `no-board`（当前栏是工具页）这种
本可以给出人话提示的分支，现在只能靠拼音猜。

## 2. 通知链路（`tools/notify/` + 宿主 notify 管道）

### 2.1 现状链路

```
外部程序 POST /api/notify {ico, tag, message}
   → notifyPush()          main.js:588-613   落 data\notify.json（上限 300 条）
   → notifySystem()        main.js:570-586   tag 含 important → 系统通知
   → webContents.send      'notify:push'
   → api.onNotifyPush      preload → bridge.js:239-241
   → toolBroadcast         ← 广播给「所有」工具 iframe
   → 通知页 refresh()      notify/app.js:104-111 → notify:list（每次同步读盘 + JSON.parse）
```

工具页自己还有一条 4 秒轮询（`notify/app.js:9`、`146-149`）。也就是说**同一条数据被两条路径拉**。

### 2.2 问题

**P1 · 轮询与推送并存，且每次全量读盘**
`notifyLoad()`（`main.js:546-550`）每次调用都 `readJson` + 过滤，`notify:list` 每条请求都跑一遍；
通知页 4 秒一次、`limit` 给到 200。300 条上限 × 4 秒一次的同步 IO，属于白白付出的成本。

> 改法：主进程内存缓存 `notifyCache`，`notifyPush/read/clear` 时失效；
> 通知页把轮询降到 30 秒兜底（push 到达即刷新，已在 `notify/app.js:166-168` 做了）。

**P2 · 未读没有任何外部可见的提示**
通知页 register 只给了 `{label:'通知', ctx:[]}`（`notify/app.js:156`），没有 `badge`。
宿主 `onToolBadge()`（`toolhost/caps.js:118-126`）能把标签点亮（`.live`），现在永远是灭的。
用户必须先切进通知页，才知道有 3 条未读。

> 改法：register 里 `badge:true`，`refresh()` 后 `notify('badge', {on: unread > 0})`。
> 更好的是宿主在 tab 上支持一个数字角标（`live` 只是小圆点）。

**P2 · 回执解析和 note 工具不一致**
`note` 用 `resultOf()` 统一包成 `{ok, value}`（`note:79-86`），通知页直接 `cb(m.value)`
（`notify/app.js:161-164`），`ok:false` 被完全忽略；一旦 `notify:list` 失败，
`r.items` 是 `undefined` → `items = []` → **界面显示「还没有通知」，把真实故障伪装成空列表**。

> 改法：抄 `resultOf()`；失败时保留旧 items，只在状态栏报错。

**P2 · 通知项缺少「来源 / 动作 / 时效」**
`notifyPush` 只收 `ico / tag / message`（`main.js:588-602`），item 里也没有 `source`。
于是：点击只能置读（`notify/app.js:99`），没法「跳到那条便签 / 那个工具页」；
也没法按来源过滤（「酷狗刷屏」只能全清）；没有 `ttl`，过期提醒永远躺在列表里。

> 改法：item 增加 `source`（`inst` 或外部程序标识）、`action`（`{kind:'board'|'note', id}` 或 `url`）、
> 可选 `ttl`。宿主 `notify:click` 把 action 交给 `NanoNoteTools.invokeCtx` 或 `switchBoard`。

**P3 · `important` 判定太宽，标题太生硬**
`/important/i.test(it.tag)`（`main.js:571`）会把 `notimportant` 也判成重要；
系统通知的 `title` 直接用 `tag`（`main.js:574-575`），用户看到的是标题「important」+ 正文。

> 改法：`/(^|[^a-z])important([^a-z]|$)/i` 或干脆约定 `tag === 'important'`；
> `title` 用 `'NanoNote · ' + tag` 之类的可读名。

**P3 · 只有「全部已读 / 全清」，没有单条**
`notify:read` 支持 `ids`（`main.js:623-631`），但通知页只用了 `all`（`notify/app.js:118-121`）；
也没有单条删除（`notify:clear` 是全清，`main.js:633-635`）。`清空` 的唯一保护是 4 秒内点第二次
（`notify/app.js:123-136`），点错了没有撤销。

**P3 · 图标约束**
`notifyIco()`（`main.js:562-568`）只认 `.png` 且必须在 `data\` 下或绝对存在路径，
工具侧 `icoUrl()`（`notify/app.js:47-50`）拼 `file:///`。svg / ico 一律被静默丢掉。

**P3 · bridge 无差别广播**
`toolBroadcast`（`bridge.js:239-241`）把 `notify:push` 推给**每一个**工具 iframe（包括隐藏的、
和通知无关的）。工具越多，一次通知唤醒越多页面。

> 改法：跟 `emitToolEvent`（`bridge.js:54-64`）一样按订阅投递——`caps.events` 里加 `'notify'` 的工具才收。

## 3. 交互层

### 3.1 P0：编辑内容会被自己「回滚」

- `renderEditor()`（`note:433-462`）无条件执行 `$('ed-text').value = has ? String(n.text||'') : ''`（`note:444`）。
- `selNote.text` **只在保存成功时**才更新（`note:600`），输入时只置 `dirty = true`（`note:816-821`）。
- 而 `render()` 由三条路径随时触发：6 秒轮询（`note:856`）、宿主事件（`note:935-941`）、
  点击左栏 / 打钩 / 切标签页（`note:284`、`note:291`、`note:374`）。
- 任意一条命中，textarea 就被写回「打开时那份旧文本」，光标跳到开头；`dirty` 还是 true，
  「保存」按钮还亮着，用户以为自己没丢字。

**复现**：选一条便签 → 在右栏打几行字（先别保存）→ 等 6 秒，或者点一下左边任意一个栏名。

**改法**（必须修）：`renderEditor()` 里对 textarea 只在 `!dirty` 时写值；`dirty` 时保留 DOM 现状，
只更新标题 / 字数 / 按钮态。标签行同理（`note:441`）。

### 3.2 其他交互问题

| 现象 | 位置 | 说明 / 改法 |
|---|---|---|
| 切走再回来改动蒸发 | `note:49`、`note:719` | 「全局刷新」重建 iframe 时，`dirty` 的正文没有任何提示就丢了。离开前 `if (dirty) saveCurrent()`，或弹一次「有未保存改动」 |
| 多选能力太窄 | `note:616`、`note:643` | 只支持 归档 / 删除 / 打标签；没有「批量勾选完成」「批量移到某栏」 |
| 不能行内编辑 | `index.html:53` | 列表行只能点开、到右栏改。双击直接改、Esc 取消，是列表类界面的基本预期 |
| 拖放没接 | `bridge.js:265-267` | 宿主已有 `tool:drop`（`NanoNoteTools.drop`），备忘录没监听；把 .md / 文本拖进工具页应当变成新便签 |
| 键盘几乎没接 | `note:837-842` | 只有 Ctrl+S。缺 Esc（取消选中）、↑↓（切行）、Ctrl+F（聚焦搜索）、Ctrl+N。顶栏「撤销」的提示写着 Ctrl+Z，但工具页自己没绑 |
| 顶栏「导出」语义错位 | `note:794` → `note:700` | 顶栏「导出」和底部「导出为 .md」绑同一个 `doExport`，都只导**当前选中一条**；顶栏那个看起来像整库导出 |
| 导出会重复加标题 | `note:704` | 正文已以 `# ` 开头时仍会再加一行 `# 标题`，导出的 md 多一个假标题 |
| 导入落栏不可控 | `note:670-698` | 只能选目录（不能选文件）；目标是「当前 selBoard」，选「全部便签」时落进**当前激活栏**——用户没法指定 |
| 垃圾站只能逐条恢复 | `note:633-641` | 没有批量恢复、没有「彻底删除」、没有「清空垃圾站」；README 写了 `mode=hard` 但工具没暴露 |
| 批量摘标签无进度 | `note:340-352` | 逐条串行 PATCH，几十条时连续打宿主，中途没有进度条、没有中断、没有撤销 |
| 右键入口会复制便签 | `note:917-933` | 「用备忘录打开这条便签」每次都 `createNote` 新建一条，不认 id；连点两次就有两条重复，且丢掉原便签的 tags |
| 空态 / 错误态单薄 | `index.html:54`、`note:542` | 只有「没有匹配的便签」；接口挂了只是一句状态文字，没有横幅、没有重试按钮 |
| 状态灯没有时间语义 | `note:541-544` | 绿灯可能是旧连接（`api()` 只在 `net-fail/timeout/bad-url` 时重探，`bad-json` 不会重探）。状态栏加「最后同步 12:47:03」 |
| 双通道重复刷新 | `note:850`、`note:935` | 自己保存 → 宿主发事件 → 又 `refresh()` 一次全量。同一次操作拉两遍 state |
| 全量重建列表 | `note:384-427` | 每次 refresh 都 `replaceChildren()` 全量建行。几千条时要虚拟滚动；顺带 `pageSize` 才有意义 |

## 4. 修改建议（按优先级）

| # | 优先级 | 落点 | 改法 | 一次改动影响面 |
|---|---|---|---|---|
| 1 | P0 | `note:444`、`note:441` | `dirty` 时不回写 textarea / 标签输入框 | 交互正确性，1 行判断 |
| 2 | P0 | `mount.js:138` + `note:147-156` | `hello` 带 `apiPort`/`dataDir`，删掉「从 7719 猜」 | 多实例不再串库；顺带省掉 1~12 次探端口请求 |
| 3 | P1 | `api/page.js:303-307` | 非当前栏归档 / 删除补 `checked`、`meta` | 数据完整性 |
| 4 | P1 | `note:719-734` | 降级时 `setDebug(r.error)` + 重试按钮 | 可诊断性 |
| 5 | P1 | `main.js:546-556`、`notify/app.js:9` | 通知加内存缓存；轮询 4s → 30s 兜底 | 减少无谓 IO |
| 6 | P1 | `notify/app.js:156`、`104-111` | `badge:true` + 未读变化时 `notify('badge')` | 未读可见 |
| 7 | P2 | `note:889-891` | 接上 `searchScope`/`pageSize`，或删掉这两项 | 别留死设置 |
| 8 | P2 | `main.js:2304-2305` | http 桥返回 `truncated` 标志 | 截断不再伪装成功 |
| 9 | P2 | `note:186-195` | 收下 `boardArchive`，状态筛加「整栏归档」 | 功能补洞 |
| 10 | P2 | `notify/app.js:161-164` | 用 `resultOf()`，失败保留旧列表 | 故障不再伪装成空 |
| 11 | P2 | `main.js:588-602` | item 加 `source` / `action` / `ttl` | 通知可跳转、可过滤 |
| 12 | P2 | `note:571`、`note:650` | 写操作带幂等键；超时不重试 | 不再产生重复便签 |
| 13 | P3 | `main.js:571`、`574` | important 精确匹配；系统通知标题用可读名 | 系统通知可读 |
| 14 | P3 | `bridge.js:239-241` | 按 `caps.events` 订阅投递 `notify:push` | 少唤醒无关工具 |

## 5. 发展建议

**① 抽一份工具页公共 runtime（最划算的一件事）**
`call / notify / toast / resultOf / 回执超时 / nnSetActive / 滚轮上报 / hello 处理` 这七段，
现在 note、notify、serial、kugou 各抄一份（`note:57-86` vs `notify/app.js:23-36` vs 各自 born 的 wheel 段）。
每次修一个 bug 要改四遍——第 1 节的「回执解析不统一」就是这么来的。

> 做法：`tools/_shared/runtime.js`（`<script>` 引入即可，不进 iframe 沙箱），只暴露
> `nn.call(type, data, ms)` / `nn.on('message')` / `nn.toast()` / `nn.active()`。
> 工具页只留业务。

**② 把「订阅」变成真的订阅**
宿主已有 `/api/watch`（SSE，`main.js:778-792` + `sseClients`），但 iframe 拿不到流。
给 bridge 加一个 `watch` 能力：主进程持一条 SSE，变更解析后 `toolPost` 成
`{type:'data:changed', rev}`。工具页就不用轮询了，`note` 的 6 秒定时器可以彻底删掉。

**③ `state` 增量 + 版本号**
`stateOut()` 加 `rev`（每次 `save()` 自增），`/api/state?since=rev` 返回 diff。
这一条同时解决 ①2MB 截断风险和 ③双通道重复刷新。

**④ 备忘录与通知打通（这件最有产品价值）**
便签 `meta.remindAt` 是现成的钩子：到点由宿主 `POST /api/notify`（管道已通，不用新写）
推一条 `{tag:'便签提醒', action:{kind:'note', id}}`；通知页点一下直接跳回那条便签。
比现在的「纯收信」通知页有用得多。

**⑤ 「工具页 / 内置页」二选一，别再两边都想**
`tools/note` 是「把宿主的库当三方 app 用」——它能做全库视图，但代价是异步、丢手感、双份数据副本。
真要做重（提醒、多端、协作），建议走「silent 后台实例 + 宿主页面入口」：
`config.json` 加 `silent: true`，由 `mountSilentTools()`（`mount.js:254-269`）常驻，
再在宿主侧把它注册成可选的高级面板。只当样例的话，就明确写进 README「这是桥能力的示例」。

**⑥ 检索升级**
前端全量 `filter`（`note:257-264`）换成 `/api/search`（`api/page.js:46-80`）：多词 AND、按位置打分、
`limit` 截断、返回 `tokens` 供高亮。现在列表里的 `snippet()` 纯截字，搜到的关键词在长便签里看不见。

**⑦ 撤销要分作用域**
`btn-undo` 调的是宿主**全局**撤销栈（`note:797`），而工具每次 `PATCH` 都会 `mark()` 推一条
（`api/page.js:276`、`note` 保存一次就一条）。于是：在主界面按 Ctrl+Z，可能撤销的是半小时前
工具页保存的那次标签修改；在工具页按撤销，可能回退你在主列表里的编辑。
> 改法：工具侧维护自己的小撤销栈（最近 20 次本页写操作），宿主提供
> `POST /api/undo?scope=tool:<inst>` 或干脆不给工具碰全局栈。

**⑧ `updatedAt` 由宿主写**
工具页自己写 `Date.now()`（`note:592`），宿主 `setText()` 不写（`notes/write.js:27`）。
结果同一张便签，从主界面改和从工具改，`updatedAt` 语义不一致，「更新」列成了半真半假。
> 改法：`PATCH` 由宿主统一打时间戳，工具只传正文/标签。

**⑨ 测试补洞**
`_tooltest.js` 用假宿主跑交互（`tools/note/_apiinline.js`），覆盖了渲染 / 保存 / 筛选 / 归档 / 标签，
但**没覆盖**：编辑中轮询覆盖（3.1 的 P0）、超时重复写、非当前栏归档丢 meta、`boardArchive`、
降级路径。建议把 3.1 加进去——这条 bug 之所以活到今天，就是因为测试里没有「打字时等下 6 秒」这种用例。

**⑩ `config.json` 补字段**
note 的清单只有 `id/name/entry`（`config.json`），而宿主支持 `width/height/silent`（`mount.js:88-103`）。
三栏工作区在窄窗口（`tool.css:101-110` 已经压到单列）下体验一般，给 `width: 900` 之类的约束更稳。

## 6. 明确不建议做的

- **不要**在工具里继续「猜端口」。`hello` 带 `apiPort` 是最省事也最正确的做法；`probePort()` 留着只能当最后兜底，且必须校验 `dataDir`。
- **不要**给通知页加「自动切到前台 / 弹无边框窗口」这类强提醒。现在的通道是「收 + 看」，越权会打断用户正在做的事。
- **不要**为了「功能完整」把 `tools/note` 做成第二套编辑器（语法高亮、多标签、版本历史）。宿主自己的 `#codeed` 已经有全屏编辑，重复建设只会两头维护。
- **不要**放开工具的 `fs` 到全盘。现在 `toolGuardPath()` 挡了系统目录，够用；`api_token.txt` 能被工具读这件事，认了就好，别在这上面加复杂度。

## 7. 验收清单

- [ ] 打开一条便签，打字 10 秒不打钩不保存，内容与光标都不动（3.1）
- [ ] 打字时点左栏任意栏名，回到原便签，文字仍在（3.1）
- [ ] 开两个 NanoNote 实例，第二个实例里的备忘录连的是自己的库（1.3 P0）
- [ ] 在「Agent」栏（非激活栏）归档一条带标签的便签，恢复后标签与勾选态都在（1.3 P1）
- [ ] 断掉 `/api`（改端口或退出），工具给出可读原因与「重试」（1.3 P1）
- [ ] 有未读通知时，通知工具在标签栏上亮起（2.2 P2）
- [ ] 通知列表拉取失败时，界面保留旧列表并报错，而不是显示「还没有通知」（2.2 P2）
- [ ] 连点两次「新建」，只多一条（1.3 P2 幂等）
- [ ] 右键「用备忘录打开这条便签」两次，不产生两条重复（3.2）
