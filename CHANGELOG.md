# CHANGELOG

## 0.2.2 — 2026-12-11

### 429 等待时间砍到 10 秒（实测证据）

`usage.jsonl` 最近 45 条 crowllm 记录里 **5 条 429**：上游免费通道是「每分钟」窗口，突发几次就限流。
原先把上游 `retry-after: 60` 原样透传，宿主就真的睡 60 秒 —— 基准测试里那两个 62.7 s / 73.2 s 的
尖峰就是它，不是插件开销。

- 限流 429 → `retry-after: 10` + `x-magpie-sign-in: kept`
- 欠费 429 → **不带** `retry-after`（充值才会好，排队重试只会白等）+ kept
- `Too many requests` 从 CAPACITY(503) 改判 429：它是每人每分钟窗口，不是容量不足，
  当 503 会被宿主拿去搁置 provider
- `No provider is serving … right now（Try again later）` 归 503 + kept 可重试；
  「这个账号能不能用这个模型」改由目录按 `enable_groups` 判定，不再靠错误文案猜
## 0.2.1 — 2026-12-11

真 key 实测出来的两个「列表骗人」问题，连带把目录口径定死。

### 实测（真 key，2026-12-11 19:36）

```
glm-4.7-flash:free   200 ok  964 ms
deepseek-v4.1-flash-1017  503 No provider is serving deepseek-v4.1-flash-1017 for your plan right now.
glm-4.7-flash             503 No provider is serving glm-4.7-flash for your plan right now.
qwen3.8-max-thinking      503 No provider is serving qwen3.8-max-thinking for your plan right now.
```

- `/v1/models` 匿名给 **144** 个 id，但其中 **48 个没有定价行，任何分组都调不动**
- `/api/pricing` 给 **96** 条可售模型（含 4 个 `crow/auto` 路由），`enable_groups` 才是「这个账号能调什么」的判据
- 本站 free 账号：96 条里只有 **24** 条属于 `free` 分组（20 个免费 + 4 个可用赠金付费），
  连 9.96 USD 赠金也买不动 `pro` 分组的模型

### 改法

- `src/models.generated.mjs` 改为「按定价表生成」，新增 `PRICED_IDS` / `DROPPED_IDS`；
  `scripts/gen-models.mjs` 也从工作区挪进仓库（`node scripts/gen-models.mjs` 可复现）
- `provider.mjs` 只暴露 `PRICED_IDS` 里的模型（静态 96，不再是 144）
- `catalog.mjs` 按账号分组过滤：知道 `group` 后只下发 `enable_groups` 含该组的模型
  （日志会打 `catalog: 72 models are outside group "free" and were hidden`），分组一变自动作废缓存
- `errors.mjs`：`No provider is serving … for your plan` → **404 model_unavailable**（搁置该模型，
  不再 60s 重试，也不动账号）—— 这正是之前网关侧偶发 60s 卡顿的来源

### 测试

- 42 条（新增：分组过滤 + 无定价行 id 不进目录）；`scripts/check.mjs` 17 项全过（静态 96 / 免费 20 / 63 带 context）

## 0.2.0 — 2026-12-11

按 dsh-plugin-dev 交付自检做的全面体检，修掉 6 个能真打死用户的问题（每条都有回归用例）。

### 修掉的 bug

- **控制台一断，聊天跟着挂**：换 sk- key 失败时 `loader` 一律回 401，宿主把账号标成「已退出登录」。
  现在只有真 401 才报登录失效，网络/5xx/超时回 503 + `X-Magpie-Sign-In: kept`；同时 `src/credstore.mjs`
  会把换出来的 sk- key 也留一份，控制台不可达时直接用它（聊天不再需要控制台在线）
- **一次「野刷新」能把整条 Cookie 链顶掉**：自检时用临时脚本刷了一次没落盘，账号立刻 401。
  现在 `createConsoleSession` 默认自己落盘（不管调用方是谁），刷新 401 时还会回退到账号原件再试一次
- **上游连不上时 `fetch` 抛异常**：宿主只看到「空响应」。现在任何传输层失败都返回 Response（超时 504、
  连接层 503，均带 kept），POST 仍然绝不重发（双倍计费）
- **`stream:true` 但上游回裸 JSON**：宿主按 SSE 解析报 `did not stream`。现在补成单帧 SSE + `[DONE]`
- **非流式重包丢不掉的 hop-by-hop 头**：`content-encoding: gzip` / `content-length` 会跟着重包后的正文走，
  下游解压即失败。现在统一剔除（SSE 分支早就是这么做的）
- **`200 {"success":false}` 被当成功正文透传**：站点用这个形状报业务错误。现在也归一成真实状态码
- **容量类文案被误判成模型下线**：`no available channel` 曾映射 404（搁置模型），实际是上游过载 →
  现在 503 可重试 + kept；欠费/限流统一直说「额度或余额不足…请充值」并带 `retry-after: 60`

### 变强的地方

- **模型目录自更新**：`/v1/models` 实测匿名可读（200，144 条），`/api/pricing` 匿名给价格（95 条，含 4 个
  `crow/auto` 路由模型）。目录原来是「打包时抓一次」，现在两者取并集 —— **148 个模型**，上游新上模型
  不必等插件发版
- **目录失败节流**：有旧目录时，站点抖动不再每次读目录都白等 12s
- **额度卡片缓存**：成功 60s / 失败 5s；网络失败时保留上次窗口并标 kept，不再把卡片清空成一句 error
- **UA 单一真源**：`provider.mjs` 生成一次（原来 catalog/console/usage/session 各写一份，0.1.0 / 0.1.5 / 0.1.6 漂移）
- **`accept` 不再被硬写成 `application/json`**：流式客户端自己的 accept 优先
- **`/api/status` 配额单位自检**：站点 `quota_per_unit` 与硬编码 500000 不一致时日志告警（美元换算不会静默错）
- **`isRefreshCookieValue` 收紧**：只收 `[A-Za-z0-9._~-]{16,}`，带 `;` `,` `=` 的值会被拼成多条 Cookie
- **账单端点用净化后的 key**：`keyOf` → `apiKeyOf`，原文含中文时不再抛 TypeError

### 测试

- 41 条（新增 7 条 relay 硬约束：传输失败返 Response、TTFB 超时 504 且 POST 不重试、GET 重试一次、
  `success:false` 信封、裸 JSON → SSE、hop-by-hop 头剔除、容量类文案 503）+
  2 条凭据（Cookie 与 sk- key 并存、控制台 401 时回退存档 key）
- `scripts/check.mjs` 14 项全过

## 0.1.6 — 2026-12-11

刷新 Cookie 会轮换，且只有一枚是活的 —— 真机撞上后补的持久化。

- 实测：`Set-Cookie` 每次刷新都换新值；旧值几十秒内还能用，之后 `401`（实测第二次 200，两分钟后 401）
- 新增 `src/credstore.mjs`：把轮换后的最新 Cookie 记到 `~/.config/magpie/crowllm-session.json`
  （0600，按凭据 sha256 指纹分组、最多 8 条、45 天过期、原子写），下次启动优先用它
- `src/session.mjs` 增加 `persist` 回调；`index.mjs` 的 tokenProvider 先读「最新 Cookie」再开会话，
  轮换后立即落盘（内存里那枚也同步，避免同一进程内用旧值）
- 测试 31 条（新增：落盘/分组/读回、轮换即持久化）

> 一条链只能有一个主人：插件刷新后，浏览器那枚就死了。想要网页还登着，就用「控制台令牌」方式
> 临时补一次；想让签到一直跑，就用刷新 Cookie 方式。

## 0.1.5 — 2026-12-11

登录方式③：**刷新 Cookie（长期，自动续期）**，控制台功能不再 15 分钟就要重登一次。

- 新增 `src/session.mjs`：`createConsoleSession({credential})` 统一三种凭据 ——
  `sk-…`（不走这里）、JWT 访问令牌（原样用，过期即报 401）、刷新 Cookie（`new_api_refresh` 的值，
  按需 `POST /api/user/auth/refresh` 换 access_token，提前 2 分钟换新，吃下并复用 Set-Cookie 的轮换）
- `src/console.mjs` 增加 `tokenProvider`：调用方给了控制台凭据才走会话，401 时强制刷新后重试一次；
  公开端点（`/api/crew/status`）没有凭据时仍是匿名请求
- `index.mjs` 新增登录方式③ `CrowLLM 刷新 Cookie（长期，自动续期，推荐）`，校验拒收 sk- key 与 15 分钟令牌
- 实测（真机）：刷新端点 200 + `Set-Cookie` 轮换 `new_api_refresh`；旧 Cookie 短时间内仍可复用（非一次性）；
  换出的 access_token 打 `/api/user/self` 为 200
- 测试 23 → 29 条（会话缓存、提前换新、Cookie 轮换、401 重试、JWT 过期语义、登录校验）

## 0.1.4 — 2026-12-11

真机走通控制台令牌后补的实测结论。

- `docs/console-token.md` 增加「令牌的寿命」：访问令牌实测 15 分钟（JWT `exp - iat = 900`），
  聊天用换出来的 sk- key 不受影响；过期后额度退回 `/v1` 账单端点、签到如实报过期
- 记录 `/api/user/token` 的坑：它给的 32 位串打 `/api/user/self` 是 401，不能当控制台令牌用
## 0.1.3 — 2026-12-11

只有 `sk-` key 也能用，并且拿到控制台令牌不再需要 DevTools。

- 新增 `docs/console-token.md`：一键书签（在 crowllm.com 页面上点一下，用同源 `POST /api/user/auth/refresh`
  换出 `access_token` 并弹窗给出），附 DevTools 备选路线与回执对照表
- README 登录章节改成「能力矩阵 + 两种方式」，明确：聊天/额度只要 sk- key（额度走 `/v1/dashboard/billing/*`，
  实测端点存在），Crew 领奖与控制台赠金才需要令牌
- 额度卡片的提示改为指向 `docs/console-token.md`，不再要求用户自己翻请求头
## 0.1.2 — 2026-12-11

0.1.1 的收尾：坏 key 不再被「剥掉中文接着用」。

- `headerSafe` 只在能安全修复时修复（首尾空白、零宽字符、`Bearer ` 前缀）；正文出现中文等非 latin1
  字符时整条判定为无效（返回空串），避免 `继续全面自检 有bug 的 32 个字符` 被削成 `bug32` 发到上游
- 额度卡片对坏 key 的判定同步收紧（`keyOf && !apiKeyOf`）
- 新增 1 条回归测试（共 23 条）
## 0.1.1 — 2026-12-11

修 GUI 里「所有模型都没有响应 · Header 'authorization' has invalid value」这个事故。

事故链（实测）：登录框里粘进一句中文（32 字符）→ 旧的「长度 ≥ 12」校验放行 → 存成账号 key →
宿主在 `loader` 没返回 `apiKey` 时拿原始 key 顶包 → AI-SDK 拼出 `Bearer 继续全面自检…` →
undici 在发出前抛 `TypeError: Header 'authorization' has invalid value` → 上游根本没被请求到。

- 登录校验收紧：两种方式都拒绝含中文/空格/换行/零宽字符的粘贴，并分别要求 `sk-` 形态或 ASCII 令牌形态
- `loader` 现在始终返回 header 安全的 `apiKey`（真 key 由 relay 自带），宿主的兜底注入不再生效
- `relay` 自己净化 token（去 `Bearer` 前缀与一切非 latin1 字符），净化后为空时直接给 401 可读文案，
  不再把非法 header 交给 fetch
- 额度卡片：坏 key 不再被说成「只有 sk- key」，改为「账号里的 key 不是合法的 API key：重新登录」
- 新增 3 条回归测试（共 22 条），覆盖中文 key 的登录校验、loader 输出与 relay 净化
## 0.1.0 — 2026-12-11

首个版本。

- provider `crowllm`：`https://crowllm.com/v1` 反代，SSE 看门狗 + 二进制直通 + 200 业务码归一
- 144 条模型元数据（真实 context/output/reasoning/toolcall/模态/美元单价/免费标记），运行时用匿名
  `/api/pricing` 刷新（10 分钟缓存，失败回退静态表）
- 登录两式：贴 sk- API key；贴控制台令牌自动复用/新建 sk- key 并解锁额度与活动
- `auth.checkin`：Crew 每日免费转盘 → 里程碑 → 转帖 → 转盘，UTC 日界重置；关停时如实返回 inactive
- 额度卡片：钱包 / 赠金 / 订阅 + 3 个动作（领今日奖励、转一次、打开 Crew）
- 6 个工具：status / free_models / crew_status / crew_daily / quota / key
