# @kite/server
内核的 HTTP/SSE 外壳（桌面端、手机端用）。
- `POST /api/command`：body 是协议里的 Command，返回 `{sessionId?}`。
- `GET /api/events?sessionId=..`：SSE，事件 id 即 seq；断线重连浏览器自动带 Last-Event-ID，内核补发。
- `GET /api/health`；可选 token（Bearer 或 `?token=`，给 EventSource 用）。
