# 协议覆盖（实测，2026-12-11，匿名探测 + 站点自述）

判定法：不存在 → `404 {"error":{"message":"Invalid URL (POST /x)"}}`；存在但需鉴权 → `401`；
匿名限流 → `429 + retry-after: 60`（注意 `OPTIONS` 对任何路径都 204，不能用来判存在）。

## 已接

| 协议 | 端点 | 证据 |
|---|---|---|
| OpenAI Chat | `POST /v1/chat/completions` | `/api/pricing.supported_endpoint.openai.path`；144/144 模型声明 `openai` |
| 模型列表 | `GET /v1/models`（**匿名 200**，144 条） | 目录并集来源 |
| 定价目录 | `GET /api/pricing`（匿名 200，95 条） | 价格与事实来源 |
| 账单兼容 | `GET /v1/dashboard/billing/{subscription,usage}` | 只有 sk- key 时的额度兜底 |
| 控制台 | `/api/user/self`、`/api/subscription/self`、`/api/token/*`、`/api/crew/*` | 额度 / 换 key / 活动 |

## 站点声明、插件未接（按代价/价值排序）

| 能力 | 端点 | 站点声明规模 | 接的代价 |
|---|---|---|---|
| OpenAI Responses | `POST /v1/responses`、`/responses/compact` | 139/144 模型 | 小（模型元数据里带上 `endpoints` + `api.npm`，relay 已能透传） |
| Anthropic Messages | `POST /v1/messages`、`/messages/count_tokens` | 12 模型 | 中（新 provider 条目，需确认 Bearer vs `x-api-key`） |
| Gemini 原生 | `POST /v1beta/models/{model}:generateContent` | 14 模型 | 中（同上，注意 path 带方法后缀） |
| 联网搜索 | `POST /v1/alpha/search` | 站点自有 | 中（请求/响应形状未证实，需真 key 打一次） |
| 图像 | `POST /v1/images/{generations,edits,variations}` | 站点自有 | 中（relay 已按二进制直通，缺 provider 条目） |
| 语音 | `POST /v1/audio/{speech,transcriptions,translations}` | 站点自有 | 中 |
| 视频 | `POST /v1/video/generations`、`GET /v1/videos/{id}/content` | 站点自有 | 中（任务式，要轮询） |
| 重排 | `POST /v1/rerank` | 站点自有 | 中 |
| Embeddings | `POST /v1/embeddings` | 站点自有 | 小（但目录里没有 embedding 模型条目） |

## 明确不接

| 端点 | 理由 |
|---|---|
| `POST /api/user/checkin` | 站点 `checkin_enabled=false`，调用只会多一次 401 噪音 |
| `GET /v1/models/{id}` | 自相矛盾：列表里存在的模型它也回 `model_not_found` |
| `POST /v1/realtime` | 只有 GET/WS 升级存在；fetch 形状的 relay 带不动 WebSocket |
| `/v1/files`、`/v1/fine-tunes`、`/v1/edits`、`/v1/completions`、`/v1/moderations` | 站点遗留兼容壳，无模型声明、无 UI 入口 |
| `/api/ratio`、`/api/events`、`/api/verify`、`/api/uptime/status`、`/api/model/report-status` | 已下线 / 返回空 / 功能关闭 |
| `/api/authz/catalog`、`/api/mj/*`、`/api/task/*` | 管理端 RBAC 与网页工单语义，超出最小面 |
