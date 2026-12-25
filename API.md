# NanoNote · 数据接口（HTTP 层）

> 本文只管读写便签数据。点界面（选择器 / `eval` / `call`）看同目录 `AGENT.md`。
> 地址 `http://127.0.0.1:7719`（被占自动后移，最多后移 12 次到 7731；`el.py` 扫描同一区间），无鉴权、只监听 127.0.0.1，请求立即生效并落盘；插件开发 / 子进程 / 工具协议看 `tools/_docs/`。安装根目录 `<NN_ROOT>` = 本仓库所在目录。

## 通用约定

- **响应包**：成功一律 `{ok:true, data}`；失败一律 `{ok:false, error, detail?, hint?}`，`error` 是稳定字符串码，`detail` 是附加信息（对象/字符串），`hint` 是下一步建议。
- **HTTP 状态码**：成功 `200`；失败按错误码映射：`not-found` / `note-not-found` / `board-not-found` / `fn-missing` → `404`，`origin-forbidden` / `token-required` / `path-forbidden` / `fn-not-allowed` / `not-visible` → `403`，`last-board` / `not-in-bucket` / `needs-force` → `409`，`body-too-large` → `413`，`timeout` → `504`，`window-not-ready` / `send-failed` / `el-failed` / `api-error` → `500`，其余参数/请求错误 → `400`。错误响应体仍然是上面的 JSON，不是纯文本。
- **列表形状**：返回多项的接口统一 `data: {items:[], total}`；带分页/截断的再加 `limit`、`truncated`（如 `/api/search`、`/api/notify`）。
- **请求体**：JSON，路径都以 `/api` 开头；删除默认进垃圾站，用 `mode` 改。
- **资源形状**：`boards: [{id, name, notes[]}]`、`note: {id, text, checked, meta}`，正文可多行（`\n`）；归档 / 垃圾站列表项为 `{id, text, at, boardId}`，整栏归档为 `{id, name, at, notes[]}`。单条便签接口返回 `data: {board:{id,name}, note, bucket?}`（`bucket` 仅在归档/垃圾站命中时出现）。撤回栈全局，脚本改动也能 Ctrl+Z 撤销。

## 读

- `GET /api/state` 全部数据（boards + activeId + archive + trash）；`GET /api/meta` 版本、boards / notes / archive / trash 计数、当前真实 `dataDir`（随便携目录 / `NN_DATA_DIR` 变化，不再写死）。
- `GET /api/boards` → `data: {items:[{id,name,count}], total}`；`GET /api/notes?board=<id>` → `data: {board:{id,name}, items:[note...], total}`（不传取当前栏）；`GET /api/notes/<id>` 单条（带所在栏；归档/垃圾站里的便签额外带 `bucket`）。
- `GET /api/archive`、`GET /api/trash` → `data: {items:[...], total}`；`GET /api/clipboard` → `data: {text}`；`GET /api/plugins` → `data: {items:[...], total}`。
- `GET /api/search?q=&scope=&limit=`：`scope` 取 `all | notes | archive | trash | boardName`（默认 `all`；`board` / `arch` / `boards` 等仍作别名），`limit` 1~500 默认 50。返回 `data: {q, scope, items[], total, limit, truncated}`，`items.type` ∈ `note | barchNote | archive | trash | boardName | barch`。**不再有“不带 scope 的旧格式”**，所有调用方都走这一套。

## 写

- `POST /api/notes` `{text, board?, checked?}`（**不收 meta**）→ `data: {id, board, note}`；`PATCH /api/notes/<id>` `{text?, checked?, meta?}` → `data: {board, note}`。
- `POST /api/boards` `{name?}` → `data: {id, name}`；`PATCH /api/boards/<id>` `{name}` → `data: {id, name}`；`POST /api/boards/<id>/activate` → `data: {activeId}`。
- `DELETE /api/notes/<id>?mode=trash|archive|hard` → `data: {id, mode}`；`DELETE /api/boards/<id>` 整栏归档（名字 / 时间 / 便签连同 meta 一起进「归档」，只剩一栏时回 `last-board`）→ `data: {id, deleted:true}`。
- `POST /api/notes/<id>/restore` 从归档 / 垃圾站恢复（保留原 id，冲突才换新；meta 保留）→ `data: {id, board, restoredFrom?}`；`POST /api/notes/<id>/copy` → `data: {copied:true, id}`。
- `POST /api/clipboard` `{text}` → `data: {copied:true, length}`；`POST /api/undo`、`POST /api/redo` → `data: state`。
- `GET|POST|DELETE /api/plugins` 插件入口（`{name, url}`，http/https，最多 12 个；落 `ui.json` 的 `plugins`，注册后「API」页顶部出现同名按钮）：GET/DELETE → `data: {items, total}`，POST → `data: 插件对象`。

## 通知与系统（主进程直连，不经过渲染层）

- `GET /api/notify?since=&limit=` → `data: {items:[{id,ico,tag,message,at,read}], total, unread, limit, truncated}`（`total` 是落盘总条数，`truncated` 表示按 `since/limit` 是否截断）。
- `POST /api/notify` `{ico?, tag?, message}` → `data: {item, unread}`；缺 `message` 回 `400 need-message`。
- `POST /api/notify/read` `{ids:[...]}` 或 `{all:true}` → `data: {changed, unread}`；`POST /api/notify/clear` → `data: {unread:0, total:0}`。
- `POST /api/quit`（GET 也兼容）→ `data: {bye:true}`，随后优雅退出；外部重启请走这个接口，避免托盘残留。

## 实时推送

`GET /api/watch` 是 SSE 长连接，先收 `{type:"hello"}`，之后每次界面变更推一行 `{type, detail, at}`；常见 type：`note:add|update|remove|archive|trash`、`board:add|rename`、`clip:stash`、`app:ready`。

## 便签 meta

自由对象，`PATCH /api/notes/<id>` 按顶层键合并写，值传 `null` 删该键；新便签一律 `{}`。搜索只索引标量（string / number / boolean），数组和对象不参与检索（`search/retrieve.js` 的 `spMetaText`）；设置页「附加信息 meta」默认开。便签级归档 / 进垃圾站会保留 `checked` 与 `meta`，恢复时一起回来；只有 `mode=hard` 彻底删除才会丢。

### 已知键

| 键 | 取值 | 含义 | 生命周期 | 谁写 / 谁读 |
|---|---|---|---|---|
| `tags` | `string[]` 标签名；清空请写 `null` 删键 | 工具侧标签 | 持久标记（随 `notes.json` 落盘）；便签级归档 / 进垃圾站保留，彻底删除即丢，整栏归档保留 | 写：`tools/NanoNote增强台.html`；读：增强台列表 / 详情 chip。NanoNote 本体不显示、不检索数组 |
| `source` | 字符串，如 `web` / `clipboard` / `tool:<id>` | 来源标记 | 持久标记，同上 | 读：增强台详情「来源：」；当前仓库**无写入方**，只有存量数据或外部脚本会写 |
| `dragExported` | 不在 meta 里 | 同名的是渲染层一次性闸门变量（`interact/drag-out.js`） | 每次起手重置，不落盘 | 别用 meta 去控制拖出，见下节 |

示意（**非生产数据**，不要照抄进 `notes.json`）：`{"meta":{"source":"tool:nano-增强台","tags":["待办","项目A"]}}`

## 拖拽导出

只有真人拖拽这一条路：渲染层 `interact/drag-out.js` → 主进程 `drag:export`，没有 HTTP 入口。

- `startDrag` 阻塞到用户松手，必须放 `setImmediate`，直接写在 IPC 回调里会堵死主进程事件循环。
- `PAD = 24`（`outOfWindow`）：出窗口 24px 才算拖出。调大在窗口最大化时永远触发不了，调小会和「贴边排序」抢手势。
- 起手门槛 4px 且 `dragNote` 已建立，单击不会导出；`dragExported` 是一次性闸门，一次拖动只发一次 IPC。
- 文件便签（正文就是本地路径，`existsSync` + `isFile`）走 `fs.copyFileSync` 交原文件；目录直接交原路径，不复制。
- 文本用 `openSync → writeSync → fsyncSync → closeSync`，写完自检，0 字节就放弃；导出不删便签。
- 缓存在 `data\drag\drag-<ts>\`，松手后 5 分钟删；每次导出顺手 `sweepDragDirs()` 清掉 10 分钟以上的旧目录；`data\drag.log` 只留最后 20 行，导出前后各记一条。
- **红线：禁止程序化调 `api.dragExport()` 做测试**——没有真实按键时 `startDrag` 会永久阻塞，连 CDP 一起死，只能 taskkill 重启。要验证就单独验 `dragSourcePath()` / `copyFileSync`。

## 数据写入边界

- `data\notes.json`：**不能碰**。唯一写入方是主进程 `flush`（120ms 防抖），内容由 `core/serialize.js` 产出；手改会被下一次 save 覆盖，且绕过撤回栈和备份。改便签走 `/api/notes`。
- `data\ui.json`：**能碰，但只能通过接口**——写它的是 `POST/DELETE /api/plugins` 与设置页（`cfg:set` IPC，存 `toolCfg` / `searchCfg` / `keys` / `look` / `tabRows` 等）。没有通用配置 HTTP 端点；直接改文件要重启才读得到，还会和运行中主进程的内存态打架。
- `data\thumbs`、`data\drag`、`data\drag.log` 是缓存和日志，可删，别当数据源。界面侧契约见 `<NN_ROOT>\AGENT.md`。

## 安全与超时契约（P0~P2 加固，2026-12-06）

本地 HTTP 服务仍只绑 `127.0.0.1`，但多了三道闸。curl / `el.py` / 脚本调用不带 `Origin`、`Referer` 时行为与以前一致。

1. **跨源请求直接 403**：带 `Origin` 或 `Referer: http(s)://…` 的请求一律拒，不再回 `Access-Control-Allow-Origin`。任何网页里的 `fetch` 都挡在这里。
2. **可选 token**：存在 `data\api_token.txt`（内容非空）时，`/api/*` 必须带 `X-NN-Token: <token>` 或 `?token=<token>`；文件不存在则不校验，保持旧用法。
3. **工具接口白名单**：
   - 工具 `fs*` 拒绝 `C:\Windows`、`C:\Program Files`、`C:\Program Files (x86)`、`C:\ProgramData`，返回 `{ok:false,error:'path-forbidden'}`。
   - `exec:start` 只接受解释器裸名（python / python3 / pythonw / py / pyw / node / npm / npx / pip / pip3 / git / where）或白名单目录内的绝对路径（`LOCALAPPDATA`、`<NN_ROOT>\tools`、`data\exec_allow.txt` 每行一个目录）。`shell:true` 时出现 `& | < > ; ^ `` ` `` $` 换行 直接拒（`shell-not-allowed`）。
   - `req.env` 不能覆盖 `PATH` / `PATHEXT` / `COMSPEC`，避免用替换解释器绕过裸名白名单。

超时语义已改：`/api/el/call`（4s）、`/api/el/eval`（5s）超时返回 `{ok:false,error:'timeout'}`，不再返回 `ok:true` 的伪成功；`/api/el/wait` 的 `timeout` 上限 30000ms，主进程代理超时按它自动加余量，不会再出现「代理先断、渲染层还在等」。`/api/el/map` 增加 `limit` 字段，`truncated:true` 表示因上限被截断（以前这个字段恒为 false）。

数据侧保真：删除进回收站、栏归档、跨栏拖动、回收站恢复全部保留 `checked` 与 `meta`；恢复时保留原 note id（仅当 id 冲突才换新）。便签 GET/POST 指定了不存在的 `board` 时返回 `board-not-found`，不再静默落在当前栏。
