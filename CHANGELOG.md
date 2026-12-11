# CHANGELOG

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
