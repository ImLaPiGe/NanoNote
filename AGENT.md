# NanoNote · Agent 入口契约（只管界面操作）

> 读者是 agent。本文只回答「怎么点这个应用」；怎么读写便签数据看同目录 `API.md`。
> 禁止鼠标坐标、截图估位、win32 焦点脚本——DPI、多显示器、窗口遮挡都会让你失败。
> 机器可读契约在 `GET /api/el` 的 `data.contract`，与本文件冲突时以接口返回为准。

**安装根目录**：`<NN_ROOT>` = 本仓库所在目录（下文 `<NN_ROOT>\...` 按此展开）。

## 1. 三十秒接入

```powershell
cd <NN_ROOT>
python el.py state        # 当前栏 / 设置开没开 / 便签数 / 报错数
python el.py map          # 可点元素的 path（不知道选择器就跑到这儿）
python el.py click "#btn-settings"
python el.py errors --clear
```

纯 HTTP 等价 `GET http://127.0.0.1:7719/api/el/state`。端口 7719 起，被占则 7720…7731（主进程最多后移 12 次，上限 7731；`el.py` 同样扫 7719~7731）。

## 2. 五条硬规则

1. **先问状态再动手**：点击前先 `state`，确认当前栏、目标控件可见。
2. **选择器不要猜**：`map` / `map <容器>` 返回的 `path` 直接当 `sel`；猜的 `#xxx` 多半 `not-found`。
3. **动作返回里的 `state` 才是断言依据**：`ok:true` 只代表事件发出去了。
4. **危险元素要人确认**：命中 `danger` 默认拒绝，加 `force:true` 前必须问人。
5. **收尾查报错**：`errors --clear` 的 `items` 非空就是界面报错了，如实上报，别说「已完成」。

## 3. 接口表

统一返回 `{ok, data}` 或 `{ok:false, error, hint, detail}`；`map` 的 `rect` 是 `[x, y, w, h]`。

| 方法 | 路径 | 用途 |
|---|---|---|
| GET | `/api/el` | 自描述：endpoints / `fns` / `danger` / `contract` |
| GET | `/api/el/state` | 语义快照：app、board、tabs、notes、panels（settings/archive/editor/search/addmenu/ctx/tabctx/gmenu/toast）、errors |
| GET | `/api/el/map?sel=&limit=&all=1` | 可交互元素清单：path、tag、text、rect、visible、disabled |
| GET | `/api/el/find?sel=&limit=&all=` | 按选择器查元素；`/api/el/tree?sel=&depth=&limit=` 看结构树 |
| GET | `/api/el/wait?sel=&until=visible\|hidden\|count\|text&timeout=` | 等异步渲染落定 |
| GET | `/api/el/errors?clear=1` | 渲染层报错（保留最近 80 条） |
| GET | `/api/el/shot?save=<绝对路径>&clip=x,y,w,h` | 截图：`save` 落盘、否则回 base64；`clip` 坐标取 `map`/`find` 的 rect。禁写 `C:\Windows`、`Program Files`、`ProgramData` |
| POST | `/api/el/click` | `{sel, index, which: left\|right\|dblclick\|press, at, dx, dy, force, wait}` |
| POST | `/api/el/input`、`/api/el/key` | `input:{sel, value, enter, focus, wait}`；`key:{key, ctrl, shift, alt, sel, times}` |
| POST | `/api/el/call` | `{fn, args}` — 白名单函数，见 §4 |
| POST | `/api/el/eval` | `{code}` — 口径见 §5 |
| POST | `/api/el/do` | `{steps:[{op,...}]}` — op ∈ click/input/key/call/eval/wait/find/state |

## 4. `call` 白名单：不抄表，现查

**白名单以 `GET /api/el` 返回的 `fns` 为准**（真值是 `resources\app\api\el.js` 的 `EL_FNS`）。这里不复制清单，代码加函数时就不会第四次不同步。高频六个：`python el.py call openSettings`、`... call setSettingsPane tools`、`... call refreshAllTools`、`... call addToolBoard python-runner`、`... call renderToolList`、`... call reloadApp`（重载整个渲染层，等价设置里的「全局刷新」；返回 `{ok:true}` 表示已发起，回执会被重载掐断一次属正常）。

## 5. `eval` 的唯一口径

**先用 `call`，别用 `eval`。** 页面有 `Content-Security-Policy: script-src 'self'`，`elEval()` 的 `(0, eval)(code)` 会被浏览器直接拒掉，返回的 `error` 是 `Refused to evaluate a string as JavaScript because 'unsafe-eval' is not an allowed source...`，不是标准错误码——看到这句就是撞了 CSP，不是代码写错。

取值改走 `GET /api/el/state`、`state` 里没有的字段就 `call` 白名单函数再读 state；确实需要页面里现算一个值，走 `GET /api/state` 拿全量数据，或给 `el.js` 加一个只读的 `call` 函数（白名单 + 只读，两道都要）。

## 6. `danger` 列表（全文唯一一处）

`#btn-close`（最小化到托盘）、`#btn-min`、`#set-quit`、`#arch-bulk-purge` 默认回 `needs-force` 拒绝，`force:true` 才动、动前必须问人。**实际列表以 `GET /api/el` 的 `danger` 为准。**

## 7. 标准回路

```python
state = GET /api/el/state                            # 断言目标控件存在
sel = GET /api/el/map?sel=<容器> 的 items[0].path     # 不知道选择器时
r = POST /api/el/click {sel: sel, wait: 300}          # 或 input / call
assert r.data.state.<字段> == 期望值 or GET /api/el/wait {sel: <结果元素>, until: "visible"}
assert GET /api/el/errors?clear=1 .data.items == []
```

要串连就一次 `do`：`python el.py do - < steps.json`，形如 `{"steps":[{"op":"click","sel":"#btn-settings"},{"op":"wait","sel":".set-nav-i[data-pane=tools]","until":"visible"},{"op":"call","fn":"setSettingsPane","args":["tools"]},{"op":"state"}]}`。JSON 走 shell 容易被引号吃掉，长串写文件或走 stdin。

## 8. 高频任务怎么写

| 任务 | 写法 | 断言 |
|---|---|---|
| 看当前栏 | `GET /state` | `tabs` 里 `active:true` 的 `name` |
| 打开设置并切分类 | `call {"fn":"setSettingsPane","args":["tools"]}` | `panels.settings.pane == "tools"` |
| 搜索便签 | `input {"sel":"#search","value":"关键词","enter":true}` | 列表行数量 |
| 顶栏右键菜单 | `click {"sel":"#top","which":"right","wait":300}` | `panels.gmenu.items` 含目标项 |
| 退掉设置 / 菜单 | `key Escape` 或 `call closeSettings` | `panels.settings.on == false` |
| 核对外观 | `python el.py shot <NN_ROOT>\tmp\nn.png`，加 `--sel "#settings"` 只截一块，或 `--clip 0,0,400,300` | 文件存在、宽高合理（像素 = CSS × 缩放） |

实测锚点：`#btn-settings` `#btn-archive` `#btn-pin` `#top` `#tablist .tab` `#tab-add` `#list` `#search` `#settings` `.set-nav-i` `.arch-tab`。便签行 `#list > div.row:nth-of-type(n)` 每次刷新会变，用 `map "#list"` 现取现用。

## 9. 错误码怎么处置

先读 `hint`，那就是下一步动作。HTTP 层统一返回 `{ok:true,data}` / `{ok:false,error,detail?,hint?}`，错误带 4xx/5xx 状态码；`el` 的附加信息（如 `sel`、`count`）收进了 `detail`。`need-sel` 补 `sel`；`bad-selector` 换 `map` 给的 `path`；`not-found` 重新 `map`/`tree` 或用「容器 + index」；`not-visible` 先点开父级面板、确需盲点加 `force`；`needs-force` 先问人；`timeout` 加 `timeout` 或先触发渲染；`fn-not-allowed` 改用 click/input 或从 `detail.allowed` 里挑；`fn-missing` 换等价 UI 操作；`bad-op` 查 `do` 的 `op`；`need-key`/`need-code`/`need-steps` 是参数没给。

`/api/el/*` 还有两个包一层的外错：`code-too-long` 是 `eval` 的 `code` 超 200000 字符，拆成几段发；`el-failed` 是 `el` 分支内部抛了异常，异常原文在 `detail`，先看 `detail` 再看 `/api/el/logs`，别重试同一条。数据接口的错（`bad-scope` / `board-not-found` / `no-board` / `note-not-found` / `not-in-bucket`）见 `tools/_docs/02-接口参考.md` §5.1。

## 10. 不要做的事

- 不要用 `pyautogui` / `SetCursorPos` / 屏幕坐标兜底——这正是本接口存在的意义。
- 不要在 `ok:true` 后就宣布成功，`state` 没变就是没生效。
- 不要在没有 `state` 依据时对 `#btn-close`、`#arch-bulk-purge` 用 `force`。
- 不要手改数据文件：`data\notes.json` 只读，`ui.json` 的边界见 `API.md`「数据写入边界」；改 `resources\app` 后要同步 `<NN_ROOT>\..\anonote-src\app`，且改前先备份（用户红线）。

## 11. 出问题找我

界面接口在 `<NN_ROOT>\resources\app\api\el.js`（渲染层），`api/page.js` 分发 `/api/el/*`，截图走主进程 `main.js` 的 `/api/el/shot` 分支，CLI 是 `<NN_ROOT>\el.py`；数据层说明见同目录 `API.md`。
