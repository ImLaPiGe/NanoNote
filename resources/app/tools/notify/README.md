# notify · 内置通知工具

外部程序把通知推进来，这里只负责「收 + 看」；tag 为 `Important` 时由主进程再转发一条系统通知。

## 外部接口（本机 HTTP，默认 7719，被占则 7720…7731）

只认三个字段：

| 字段 | 说明 |
| --- | --- |
| `ico` | 图标路径，只收 `.png`（惯例是 `xxx-ico.png`）；相对路径按 `data\` 解析 |
| `tag` | 标签，默认 `note`；含 `important`（不分大小写）会额外弹系统通知 |
| `message` | 正文，必填 |

```powershell
# 推一条
curl.exe -s -X POST http://127.0.0.1:7719/api/notify `
  -H "Content-Type: application/json" `
  -d '{"ico":"icons/abc-ico.png","tag":"build","message":"打包完成"}'

# 取最新的（since 是毫秒时间戳，可省）
curl.exe -s "http://127.0.0.1:7719/api/notify?limit=20"
```

所有接口统一返回 `{"ok":true,"data":...}`，失败返回 `{"ok":false,"error":"...","hint?":"..."}` 并配对应 HTTP 状态码（缺 `message` 为 400）。

- `GET /api/notify?since=&limit=` → `data: { unread, total, items:[{id,ico,tag,message,at,read}], limit, truncated }`
- `POST /api/notify` → `data: { item, unread }`
- `POST /api/notify/read` `{ids:[...]}` 或 `{all:true}` → `data: { changed, unread }`
- `POST /api/notify/clear` → `data: { unread: 0, total: 0 }`

数据落在 `data\notify.json`，最多留 300 条。
