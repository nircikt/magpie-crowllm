# CrowLLM 接口与鉴权逆向记录

做这个插件时对 crowllm.com 的实测结论，留档给后来的人。标 **未证实** 的是从 bundle 读出来、但没在
真账号上跑通的结论。

- 前端：React SPA（490 个异步 chunk），入口 `index.<hash>.js`，自建 i18n，响应头 `x-crowllm-version`
- 后端：new-api / one-api 系的深度定制分支（Go），Cloudflare 前置
- 两套 API 并存：
  - `/v1/*` —— OpenAI 兼容推理接口，鉴权 `Authorization: Bearer sk-…`
  - `/api/*` —— 控制台接口，鉴权 `Authorization: Bearer <access_token>`（浏览器会话令牌）

## 1. 鉴权模型

| 凭据 | 存在哪 | 谁用 | 有效期 |
|---|---|---|---|
| `sk-` API key | 控制台「令牌」页，可随时新建/禁用 | `/v1/*` | 默认永久（`expired_time: -1`） |
| `access_token` | 只在页面内存（zustand），`Authorization: Bearer` | `/api/*` | 短（配 `access_expires_at`） |
| `new_api_refresh` | **HttpOnly** Cookie，`Path=/api/user/auth` | 续 `access_token` | 长 |

结论：**外面拿不到 refresh cookie**，所以插件能用的"会话"只有用户从 DevTools 复制的 `access_token`。

### 续期

```
POST /api/user/auth/refresh      # 空 body，带 Cookie: new_api_refresh
Header: X-Auth-Session: <sid>    # 页面级会话 id
→ 新 access_token
```
**未证实**：没有 refresh cookie 时该端点的行为（插件不依赖它续期）。

### 典型响应

```jsonc
// /api/* 成功
{ "success": true, "message": "", "data": { } }
// /api/* 未认证（HTTP 401）
{ "code": "AUTH_UNAUTHORIZED", "message": "Your session is no longer valid. Sign in again.", "success": false }
// /v1/* 失败（HTTP 401）
{ "error": { "code": "", "message": "This API key is not valid. (request id: …)", "type": "api_error" } }
```

注意 `/v1/models` **不是匿名**的（文档页面写得不清楚，实测 401），所以模型目录必须走匿名的
`/api/pricing`。另外用错 key 打 `/v1/dashboard/billing/usage` 会得到 **HTTP 429 + `retry-after: 60`**，
不是 401 —— 错误分类要把这种情况和真限流区分开。

### 注册/登录的现状

- `password_register_enabled: false`，`turnstile_check: true` → 邮箱密码注册关着，登录要 Turnstile token
- 缺 token 的登录直接回 `{"message":"The Turnstile token is missing.","success":false}`
- 因此自动化拿账号的正道是：用户在浏览器登录一次，复制 `access_token` 或建一条 `sk-` key

## 2. 控制台接口（`/api/*`）

### 账号

| 端点 | 返回要点 |
|---|---|
| `GET /api/user/self` | `quota`（钱包，单位 500000=1 美元）、`earned_quota`（赠金）、`used_quota`、`group`、`role`、`id`、`username`、`email` |
| `GET /api/user/self/groups` | 可用分组及倍率 |
| `GET /api/subscription/self` | `subscriptions[].subscription.{plan_id,status,amount_total,amount_used,end_time,title}` |
| `GET /api/status` | 站点配置：`quota_per_unit`、`quota_display_type`、`usd_exchange_rate`、`checkin_enabled`、`turnstile_check`、`signup_quota`、`topup_bonus` |
| `GET /api/pricing` | **匿名可读**：`data[].{model_name,vendor_name,model_ratio,completion_ratio,model_price,enable_groups,success_rate_24h,avg_latency_ms_24h,request_count_24h}` + `official_pricing[id].facts` |
| `GET /api/log/self` | 用量流水：`p`、`page_size`、`type=2`（消费）；行含 `model_name`、`prompt_tokens`、`completion_tokens`、`quota`、`created_at` |

### 令牌（sk- key）

```
GET  /api/token/?p=1&size=50                 → data.items[]（含 id/name/status/expired_time/created_time）
POST /api/token/                             → 新建
     { name, remain_quota: 0, expired_time: -1, unlimited_quota: true,
       model_limits_enabled: false, model_limits: "", allow_ips: "",
       group: "", auto_groups: [], cross_group_retry: false }
POST /api/token/{id}/key                     → data.key（**不含 `sk-` 前缀，客户端自己拼**）
PUT  /api/token/?status_only=true            → { id, status }   # 1 启用 / 2 禁用
```

站点开验证码时，新建和取明文要带 `X-Hcaptcha-Token`（当前未开）。

### 价格换算

```
美元 = quota / quota_per_unit          # 实测 quota_per_unit = 500000
$/1M 输入 = model_ratio × 2            # glm-5.4 ratio 0.495 ↔ $0.99/M
$/1M 输出 = 上式 × completion_ratio
按次 = model_price（>0 时优先，部分图像/音频模型）
```

## 3. Crew 活动（站点真正的"签到"）

`/api/status` 的 `checkin_enabled: false`，前端 bundle 里没有任何 `/api/user/checkin` 调用 ——
传统签到已关（该路由仍在，匿名 401，未知路由才是 404）。每日能白拿的东西在 crew：

| 端点 | 作用 | 成功判据 |
|---|---|---|
| `GET /api/crew/status` | **匿名可读**：`active`、`pool`、`platforms[]`、`repost_url`、`free_models` | `data.active === true` |
| `GET /api/crew/wheel` | `bank.small.{earned,spent}`、`bank.big.{…}`、`bank.daily.{available,resets_at}`、`bank.tasks[]`、`clicks`、`collected`、`thresholds[]` | — |
| `POST /api/crew/wheel/daily` | 领每日免费那一转 | `data.granted === true` |
| `POST /api/crew/wheel/spin` body `{wheel:"small"\|"big"}` | 转盘；返回 `data.spin.{id,kind,quota,tier}` + 新 `bank` | `success && data.spin.id` |
| `POST /api/crew/wheel/collect` | 按点击数里程碑结算，换转数 | `data.granted > 0` |
| `POST /api/crew/task/repost` | 转帖任务（`repost_url` 非空且 `repost` 不在 `bank.tasks`） | `data.granted === true` |
| `POST /api/crew/visit` body `{platform}` | 关注任务第一步，回 `data.{token,hop_url,dwell_seconds}` | — |
| `POST /api/crew/visit/redeem` body `{token}` | 停留够了才结算 | `data.granted === true`；太早会回 `stay on the page N more seconds` |
| `GET /api/crew/wins` | 中奖记录 | — |

- 每日重置是 **UTC 零点**（`bank.daily.resets_at`），不是北京零点。
- 所有失败都用顶层 `message` 描述原因，不是 HTTP 状态码。
- 关注任务必须真人停留（约 120 秒），插件不自动做，也不伪造停留时间。

## 4. 反代要点

1. **先判响应、再判请求**：`stream: true` 的请求也可能回 JSON 错误，SSE 判定要看响应 `content-type`。
2. **200 也可能是错误**：网关中间件会把业务错误塞进 200，必须嗅探 `code`/`error` 再决定。
3. **错误分级**：`model not available` → 404（只搁置模型）；`API key is not valid` → 401（整号）；欠费 →
   429（换号）；5xx → 502。401 用错地方会把好账号全废掉。
4. **POST 不重试**，GET 只在连接层失败重试一次。
5. `retry-after` 原样透传（站点常给 60s）。

## 5. 未证实 / 没做的事

- `/api/user/auth/refresh` 在没有 refresh cookie 时的行为
- `/v1/dashboard/billing/subscription` 实测 200 回 `{hard_limit_usd:…}`（语义=剩余额度，插件当 balance 展示）；
  `/usage` 实测 200 回 `{total_usage:…}`（插件目前未读取，无法给「已用 X%」）；`credit_grants` 实测 404。
  sk- only 账号走 subscription 的 hard_limit_usd，失败就退回"需要控制台令牌"提示
- `bank.big`（大转盘）的准入条件与次数来源
- `POST /api/crew/claim` 的语义（bundle 里存在，插件未调用）
- 站点未开放的注册/登录自动化（Turnstile）
