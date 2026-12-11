# magpie-crowllm

把 [CrowLLM](https://crowllm.com) 接进 magpie：**一个 provider 反代 + 7 个工具 + 自动领奖**。

CrowLLM 是 new-api 系的聚合站（144 个模型，20 个免费），前端是重度定制的 React SPA。这个插件把它的
`/v1/*` 原样反代给 magpie 的模型选择器用，同时把控制台侧的额度、API key 管理和 **Crew 每日活动**
做成 magpie 能自动跑的东西。

```
登录 ① 贴 sk- API key      → 立刻可用（模型 + 反代）
登录 ② 贴控制台令牌          → 自动复用/新建 sk- key，并解锁额度 / Crew 领奖 / key 管理
```

---

## 装

```bash
# GitHub
magpie plugin add github:nircikt/magpie-crowllm

# 本地开发
magpie plugin add "D:\path\to\magpie-crowllm"
```

装完如果 provider 是关的：`magpie provider on crowllm`。

## 登录

**只想聊天的话，贴一把 `sk-` key 就够了**（方式一）；额度也会自动读
（`/v1/dashboard/billing/subscription` 实测存在，只认 sk- key）。只有 **Crew 每日奖励 / 转盘** 必须再登录一次方式二。

| 能力 | 只要 sk- key | 需要控制台令牌 |
|---|---|---|
| 聊天、模型反代、模型目录、免费货架 | ✅ | — |
| 额度窗口（钱包 / 已用） | ✅ 走 `/v1` 账单端点 | 更细（赠金 / 订阅） |
| Crew 每日奖励、转盘、转帖 | ❌ | ✅ |

### 方式一：sk- API key（30 秒，够用）

1. [crowllm.com](https://crowllm.com) → 控制台 → 令牌（`/keys`）→ 新建
2. 复制 `sk-…` 整串（**别把说明文字一起选中**；含中文会被插件判为无效 key，见「常见报错」）
3. magpie → 设置 → 模型 → CrowLLM → 登录 → 选 **CrowLLM API key** → 粘贴

### 方式三：刷新 Cookie（长期，自动续期，推荐）

控制台令牌只有 15 分钟（实测 JWT `exp - iat = 900`）。想让它一直有效，就存**更持久的刷新 Cookie**：
`new_api_refresh`（HttpOnly，`Path=/api/user/auth`）。插件会在需要时用它调 `POST /api/user/auth/refresh`
换出 15 分钟的 access_token，提前 2 分钟换新，并吃下站点 `Set-Cookie` 的轮换值。

拿法（登录一次即可）：

1. 浏览器登录 crowllm.com
2. `F12` → **Application** → Cookies → `https://crowllm.com` → 找 `new_api_refresh` → 复制它的 **Value**
3. magpie 里选 **CrowLLM 刷新 Cookie（长期，自动续期）** → 粘贴 → 完成

> 站点会轮换刷新 Cookie，旧的短时间内仍可用（实测同一枚连刷两次都是 200）。万一哪天报 401，
> 重新贴一次即可；聊天始终不受影响（用的是换出来的 sk- key）。

### 方式二：控制台令牌（一个字段，自动换出 sk- key）

控制台令牌是浏览器会话里的 `access_token`（`Authorization: Bearer <它>`）。它**不是** API key，
但用它可以自动建一条 sk- key，并且解锁「额度 / Crew 领奖 / key 管理」三件只有登录态才做得的事。

**不用 DevTools 的一键拿法**：给浏览器加一个书签，在 crowllm.com 页面上点一下，令牌自己弹出来。
完整步骤、书签代码与回执表见 **[docs/console-token.md](docs/console-token.md)**。

手抄路线（DevTools）：

1. 浏览器登录 crowllm.com
2. F12 → Network → 任取一条 `/api/` 请求 → Request Headers → 复制 `Authorization: Bearer` 后面那一整串
3. magpie 里选 **CrowLLM 控制台令牌** → 粘贴 → 完成

之后插件在第一次真正发请求时自己换 key：复用名为 `magpie` 的 key（没有就新建一条 `unlimited_quota` 的）
→ 取明文 → 进程内缓存 → `/v1/*` 用这条 sk- key。所以 magpie 里这个账号的「key」显示的是令牌本身，
而实际调用上游的永远是 sk- key；用 `key` 工具可以随时把 sk- key 取出来（默认打码）。

> 令牌有有效期（站点侧 `access_expires_at`）。过期后额度卡片会提示「控制台令牌已过期」，重新贴一次即可；
> 想彻底不受影响就用方式一（sk- key）。

## 反代做了什么

| 层 | 处理 |
|---|---|
| 上游 | `https://crowllm.com/v1`，OpenAI 兼容（`@ai-sdk/openai-compatible`） |
| 路径 | 全部 `/v1/*` 透传（chat/completions、embeddings、models、rerank…） |
| 流式 | 看门狗：30s 等首字节、120s 空闲才掐；SSE 按**响应** content-type 判定后透传（不猜） |
| 二进制 | `image/*`、`audio/*`、`octet-stream` 直通不读 body |
| 业务码 | 200 也可能是错误信封 → 嗅探 `code`/`error`，非成功码归一成错误响应，不把错误当正文喂给模型 |
| 401 | 只有「key 无效 / 会话失效」这种精确认证失败才 401（整号 failover） |
| 模型级 | `model_not_found`、`not available for this group` → 404，只搁置该模型 |
| 429 | 透传 `retry-after`（CrowLLM 常给 60s，即使 key 无效也可能回 429，插件按文案区分） |
| 重试 | 只对 GET 的连接层失败重试一次；POST 绝不重发（会双倍计费） |

## 自动领奖（CrowLLM 的「签到」）

**站点没有传统签到了**：`/api/status` 返回 `checkin_enabled: false`，前端 bundle 里也不调用
`/api/user/checkin`。真正每天白拿的东西全在 Crew 活动里，所以插件的 `auth.checkin` 跑的是 Crew：

| # | 动作 | 端点 | 条件 |
|---|---|---|---|
| 1 | 读活动状态 | `GET /api/crew/status` | 匿名可读；`active:false` 时如实返回 `inactive`，不做任何动作 |
| 2 | 读奖池 | `GET /api/crew/wheel` | 拿 `bank.small.{earned,spent}`、`bank.daily.{available,resets_at}` |
| 3 | 每日免费那一转 | `POST /api/crew/wheel/daily` | `daily.available === true` |
| 4 | 里程碑换转数 | `POST /api/crew/wheel/collect` | 点击数到阈值且未结算 |
| 5 | 转帖任务 | `POST /api/crew/task/repost` | `repost_url` 非空且任务未完成 |
| 6 | 把已入账次数转掉 | `POST /api/crew/wheel/spin {wheel:"small"}` | 一次运行最多 10 次，可配 |
| 7 | 关注任务 | 不自动做 | 必须真人停留 `dwell_seconds ≈ 120s`，插件只在结果里列出剩下几个 |

- 重置点是 **UTC 零点**（`bank.daily.resets_at`），magpie 每个账号每个北京时间日问一次。
- 返回的 `credit` 是这一轮实际赢到的赠金（quota），没赢就是 0。
- 失败不谎报：没有控制台令牌 → `ineligible`；令牌过期 → `failed` + `signIn: "kept"`；活动关停 → `inactive`。

卡片动作（额度卡片上的按钮，点了才跑）：**领今日奖励** / **转一次小转盘** / **打开 Crew 页面**。

## 工具（agent 可直接调）

| 工具 | 干什么 |
|---|---|
| `status` | 登录方式、打码的 key、是否有控制台令牌、分组、钱包/赠金、模型数与定价版本 |
| `free_models` | 免费货架（20 个）+ 上下文/工具调用；`include_paid` 附付费前 40 条 |
| `crew_status` | 活动是否开放、奖池、今日是否可领、已入账/已用次数、待真人停留的关注任务、重置时间 |
| `crew_daily` | 跑一遍今日全部零成本动作，返回每步结果与赢到的赠金（= magpie 自动签到） |
| `quota` | 钱包、赠金、订阅剩余、最近 N 条消耗（`/api/log/self`） |
| `key` | 复用名为 `magpie` 的 key 或新建一条；默认打码，`reveal: true` 给明文 |

## 模型目录

- 静态表 **96 条**，只含站点 `/api/pricing` 里「有渠道、能卖」的模型（打包时由 `node scripts/gen-models.mjs` 生成）
- `/v1/models` 匿名会多给 48 个**没有定价行**的 id，真 key 实测一律
  `503 No provider is serving <id> for your plan right now` —— 这些不并入目录（会骗人）
- 运行时再用账号分组过滤：`enable_groups` 里没有你的分组就不下发。本站 free 账号看到 **24** 个
  （20 个免费 + 4 个可用赠金付费），pro 账号看到 96 个；10 分钟缓存，失败回退上次结果 / 静态表
- 每条带：真实 context/output 长度、reasoning、tool_call、输入模态（text/image/audio/video/pdf）、
  美元单价（`model_ratio × 2 = $/1M` 输入，`× completion_ratio` 输出）、24h 成功率/延迟
- 免费标记只给「定价 0 且在 free 分组（或 `:free` 后缀）」的 20 个模型 —— 不把"没定价行"的
  `*_thinking` 变体谎报成免费

### 常见报错

| 现象 | 原因 | 处理 |
|---|---|---|
| `没有响应：Header 'authorization' has invalid value` | 0.1.0 的事故：登录框里粘贴的值含中文/空格/换行，被存成了 key（0.1.1 起登录时就会拦住） | 升级到 0.1.1，`magpie plugin logout crowllm` 后重新登录，只复制 key 本身 |
| `401 · This API key is not valid.` | key 失效或被停用 | 到站点重新生成 key，或用控制台令牌方式登录 |
| `控制台会话已过期` | 控制台会话到期（sk- key 仍有效，聊天不受影响） | 重新用「刷新 Cookie」方式登录一次即可长期续期 |
| `上游 30s 内没有响应（504）` | 上游排队/挂住；POST 不会自动重发（避免双倍计费） | 稍后重试，或换模型 |
| `连不上 CrowLLM（503）` | 网络/DNS/代理问题；账号没被标成退出登录（`X-Magpie-Sign-In: kept`） | 检查代理后重试 |
| `额度或余额不足…请充值` | 站点真实欠费/额度耗尽 | 充值或用赠金内的免费模型 |
## 实测记录（2026-12-11，真机、真上游）

| 项 | 命令 | 结果 |
|---|---|---|
| 模型目录 | `magpie plugin list --json` | provider `crowllm`、95 个模型、免费标记正确、两种登录方式都在 |
| 反代打通 | `magpie provider test crowllm`（故意用无效 key） | `✗ chat 401 · This API key is not valid. (request id: 202612110916173183611928268d9d63H5nxF1g)` —— 请求真的到了 CrowLLM，401 被正确归一（站点对无效 key 有时回 429，插件按文案改判成 401，避免宿主当限流反复重试） |
| 控制台令牌自动换 key | 令牌 → `/api/user/self` → `/api/token/` | 无效令牌得到 `控制台令牌已过期：重新登录一次（或用 sk- API key 登录）`，不会误杀账号 |
| Crew 状态 | `crew_status` 工具 | `active: false`，奖池 `{limit: 50000000000, remaining: 45746000000}` —— 站点当前把活动关着，插件如实返回 `inactive` |
| 额度卡片 | `magpie quota crowllm` | 三个动作（领今日 Crew 奖励 / 转一次小转盘 / 打开 Crew 页面）+ 只有 key 时给出「需要控制台令牌」的说明 |
| 单元测试 | `node --test tests/runtime.test.mjs` | 19 passed |
| 自检 | `node scripts/check.mjs` | 14 checks passed |

> 没有账号密码可用（站点 `password_register_enabled: false` + Turnstile），所以「真 key 的完整对话」这一条
> 只能等你自己登录后跑：`magpie plugin login crowllm` → 贴 key → `magpie provider test crowllm`。
### SSE 逐帧实测（网关 → 插件 relay → 上游）

用一个只换上游地址的临时探针插件（provider `crowllmsse`，上游指向本机 mock，每 150ms 吐一帧，共 6 帧 + `[DONE]`）
把同一份 `src/relay.mjs` 接到真实网关上跑通，客户端逐帧打时间戳：

```
status 200 · content-type text/event-stream; charset=utf-8 · headers +206ms
+ 206ms  frame#1
+ 206ms  frame#2
+ 354ms  frame#3
+ 505ms  frame#4
+ 659ms  frame#5
+ 814ms  frame#6
+ 814ms  frame#7  data: [DONE]
done: 7 frames in 817ms
```

间隔 ≈150ms 与 mock 的写入节奏一致 → relay **没有把流缓冲成一整块**，`text/event-stream`、
`[DONE]` 都原样透传；`magpie provider test crowllmsse` 同时 `✓ chat 12 ms`。
探针与 mock 用完即删（插件 `rm`、账号记录清除、临时目录删除），不留痕。

> CrowLLM 自己的**带 key 的流式**仍需你的账号：站点 `password_register_enabled = false`（只剩 GitHub/Google/Discord
> OAuth + Turnstile），我没有可用凭据，所以这一段留给你的 key 去跑（命令见上）。其余链路已实测到位。
## 开发

```bash
node scripts/check.mjs        # 14 项自检：manifest / 图标 / 契约 / 无本机路径 / 无真 token
node --test tests/runtime.test.mjs   # 19 个行为测试（真实源码 + 假 fetch）
```

目录：

```
index.mjs              插件入口（config / auth / provider / tool）
src/provider.mjs       provider 常量与模型条目构造
src/models.generated.mjs  144 条模型元数据（生成物）
src/catalog.mjs        动态目录（/api/pricing + 缓存）
src/console.mjs        控制台 API 客户端（账号 / key / crew）
src/auth.mjs           凭据形状与打码
src/usage.mjs          额度窗口与卡片动作
src/checkin.mjs        Crew 流程 + checkin hook
src/tools.mjs          7 个工具（status/free_models/crew_status/crew_daily/quota/model_health/key）
src/relay.mjs          反代（看门狗 / SSE / 业务码归一）
src/errors.mjs         错误分类（唯一的错误映射层）
docs/crowllm-api.md    站点接口与鉴权逆向记录
```

## 已知边界

- 关注/转发类"要真人"的任务不自动做（插件不做假停留，也不伪造 `dwell_seconds`）。
- 旧的 `/api/user/checkin` 路由还在，但站点关掉了开关；插件只在文档里记录，不调用。
- 控制台令牌与 sk- key 是两套凭据：令牌过期不影响模型调用。
- 站点模型以 `,free`/`_thinking` 等后缀区分档位，选择器里按上游原名显示。
- **协议**：全部可售模型默认 `POST /v1/chat/completions`（真 key 验证）；claude 模型走原生
  Anthropic Messages（`@ai-sdk/anthropic`）、gemini 模型走原生 `/v1beta`（`@ai-sdk/google`）——
  这两族模型 pro-only，路由与鉴权已实测、端到端成功调用需 pro 账号。`/v1/responses`
  已真 key 验证（非流式 + SSE 全事件链），relay 原样透传。图像/语音/搜索等其余端点见
  [docs/protocol-coverage.md](docs/protocol-coverage.md)。
- **价格口径**：付费模型的 `cost` 是 `model_ratio × 2` 的标定推算（条目标 `costEstimated: true`），
  不是厂商价目表；免费模型的 0 是站点声明。真实扣费以 `quota` 工具的消耗记录为准。
- 一个账号同时只能有「一条活的刷新 Cookie 链」：插件刷新后浏览器那枚就失效。想让网页也登着，
  就用「控制台令牌」方式（15 分钟一次）。

## License

MIT
