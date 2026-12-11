// 统一错误层 —— 所有错误映射只在这里做
// ⚠ 铁律：模型级错误用 403/404（只搁置该模型）；401 只给精确认证失败（key 无效/会话失效 + HTTP 401）
//   401 默认标记整账号并 failover，错误分类错了就是灾难。
// CrowLLM 实测（2026-12-11）：
//   401 {"error":{"code":"","message":"This API key is not valid. (request id: …)","type":"api_error"}}
//   401 {"code":"AUTH_UNAUTHORIZED","message":"Your session is no longer valid…","success":false}  ← 控制台 API
//   429 无 key 时也会返回，且带 retry-after: 60

export const CODES = {
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  rateLimited: "rate_limited",
  modelUnavailable: "model_unavailable",
  upstream: "upstream_error",
  invalidRequest: "invalid_request",
  consoleRequired: "console_required",
}

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message || code)
    this.status = status
    this.code = code
    Object.assign(this, extra)
  }
}

// OpenAI 形状错误体（供 loader.fetch 在失败时返回）；status 必须是 4xx/5xx
export function errorResponse(status, code, message, headers = {}) {
  const safe = status >= 400 && status < 600 ? status : 502
  return new Response(
    JSON.stringify({ error: { message: message || code, type: "api_error", code, status: safe } }),
    { status: safe, headers: { "content-type": "application/json", ...headers } },
  )
}

// 厂商「模型级」错误 —— 命中即 404，只搁置该模型，绝不动账号
// 注意：容量/排队类文案（no available channel / overloaded / 繁忙）**不是**模型下线，
// 它们是可重试的上游过载，归 CAPACITY → 503（A8）
// 实测（2026-12-11 真 key）：pro-only 模型回 `503 No provider is serving <id> for your plan right now. Try again later.`
// 文案带 Try again later → 归「容量不足」（CAPACITY，503 + kept，可重试），不搁置模型、也不动账号。
// 「这个账号能不能用这个模型」由目录按 enable_groups 过滤决定，不靠这条错误猜。
const MODEL_ONLY = /model_not_found|model_not_support|unsupported_model|模型不存在|模型不支持|model is not available|no such model/i
// 上游过载/容量不足：可重试，不搁置模型、不动账号
// 「too many requests」是限流（每人/每分钟窗口），不是容量不足：它走 429 + 短 retry-after，
// 让宿主快速重试，而不是把它当 503 去搁置 provider。
// 注意：裸词 capacity 会误伤「request exceeds the capacity of the context window」（400，
// 重试必败）——只认服务端容量语境的词组。
const CAPACITY = /no available channel|无可用渠道|overloaded|system busy|lane is busy|at capacity|over capacity|server capacity|capacity limit|繁忙|排队|service unavailable|no provider is serving .* right now/i
// 计划/分组不够（403 "not available for your plan"）：账号级问题，换号可能就好，
// 不该按 404 搁置模型（多账号时别的账号能用）。
const PLAN_GATE = /not available for (?:this|your) (?:group|plan)|requires (?:a )?(?:pro|premium|paid) (?:plan|group|subscription)|upgrade your plan/i
// 真正的账号级认证失败 —— 必须精确，且通常来自鉴权检查
const AUTH_FAIL = /api key (?:is )?not valid|invalid[_ ]?api[_ ]?key|invalid_token|invalid_grant|AUTH_UNAUTHORIZED|API_KEY_INVALID|UNAUTHENTICATED|token已失效|登录已过期|sign in again/i
// 欠费/额度 —— 转 429 让宿主换号（文案命中 credit 类词）
const CREDIT = /insufficient_(?:balance|credit|quota|funds)|quota_exceeded|quota is exhausted|exceeded your current quota|billing_hard_limit|balance_(?:exhausted|depleted|low|insufficient)|model_requires_credits|arrearage|积分不足|欠费|余额不足|额度不足/i

// 先模型级、后账号级、再额度、最后服务端错误
export function asApiError(status, payload) {
  // trim-pick：?? 不跳空串，顶层 message:"" 会遮蔽嵌套 error.message（O4–O6 明文规则）
  const pick = (...vals) => {
    for (const v of vals) {
      const s = String(v ?? "").trim()
      if (s) return s
    }
    return ""
  }
  // Gemini 原生线错误体可能是数组 [{error:{…}}]（Google 形状）：解首元素，否则 code/msg 全空被吞成裸状态码
  const root = Array.isArray(payload) ? (payload[0] ?? {}) : payload
  // error.type 也是业务码（OpenAI 的 insufficient_quota 就放在 type 里）
  const code = pick(root?.code, root?.error?.code, root?.error_code, root?.error?.type)
  const msg = pick(root?.message, root?.error?.message, root?.error_msg, typeof root?.error === "string" ? root.error : "")
  // HTTP 2xx 但信封带数字 4xx/5xx 码（Gemini 错误帧 / new-api 200 信封）：
  // 用信封码当状态提示，否则限流/认证语义被吞成 502（宿主当普通抖动重试）
  const numeric = Number(code)
  const st = status >= 200 && status < 300 && Number.isInteger(numeric) && numeric >= 400 && numeric < 600 ? numeric : status

  if (PLAN_GATE.test(msg))
    return new ApiError(403, CODES.modelUnavailable, msg, { kept: true })
  // 认证失败最先判（仅次于 plan-gate）：后果最重（标账号/触发重新登录），不能被容量文案盖掉。
  // CrowLLM 对无效 key 有时回 401、有时回 429（实测），文案比状态码可靠；站点会用 200 信封 / 429
  // 说「key 无效 / AUTH_UNAUTHORIZED」。混合文案（"key is not valid. Service unavailable."）必须归 401。
  const authSaid = AUTH_FAIL.test(code) || AUTH_FAIL.test(msg)
  if (authSaid) {
    // 站点限流（并行突发/每分钟窗口耗尽）会回 429+retry-after 却伪装成 "This API key is not valid"
    // （实测有效 key 并行×8 全中）。HTTP 429 时保留账号（kept），别把有效账号标成退出登录；
    // 真无效 key 更稳定回 401/无 retry-after 的 429，仍按认证失败处理。maxConcurrency:3 已缓解触发。
    const rateMask = st === 429
    return new ApiError(401, CODES.sessionExpired, msg || "API key 无效或已停用", rateMask ? { kept: true } : {})
  }
  // 容量/计划文案必须先于 model_not_found 码：站点 plan-gate 信封带 code:"model_not_found"
  // （实测 503 "No provider is serving … for your plan right now"），先判码会 404 错误搁置模型。
  // plan-gate 文案不含认证词，放在 AUTH_FAIL 之后不影响它归 503。
  if (CAPACITY.test(code) || CAPACITY.test(msg))
    return new ApiError(503, CODES.upstream, msg || "上游繁忙，请稍后重试", { kept: true })

  if (MODEL_ONLY.test(code) || MODEL_ONLY.test(msg))
    return new ApiError(404, CODES.modelUnavailable, msg || "模型不可用")
  // 欠费/额度：充值才会好，重试无意义 —— 不带 retry-after，宿主立即失败并把文案给用户。
  // 必须先于 st===401 兜底：401+欠费文案（无认证词）是欠费不是会话失效（F4），
  // 归 429 noRetry 让宿主把「请充值」文案给用户，而不是当登录过期反复重登。
  if (st === 402 || CREDIT.test(code) || CREDIT.test(msg))
    return new ApiError(429, CODES.rateLimited, `额度或余额不足，无法继续调用，请充值后再试（上游原文：${msg || status}）`, { kept: true, noRetry: true })
  // 401 但没有认证信号（Cloudflare/代理 HTML、网关抖动）：保留账号。
  // 真认证失败的文案一定命中 AUTH_FAIL（站点实测两种形状都命中），不靠「有没有文案」猜。
  if (st === 401)
    return new ApiError(401, CODES.sessionExpired, msg || "API key 无效或已停用", { kept: true })

  // 限流：上游免费通道是「每分钟」窗口（实测 5 次突发就连着 429）。retry-after 原样透传 60 秒
  // 会让用户在聊天里干等一分钟，所以砍到 10 秒：更大概率赶上新窗口，赶不上就快速报错。
  if (st === 429) {
    return new ApiError(429, CODES.rateLimited, msg || "上游限流，请稍后重试", { retryAfter: 10, kept: true })
  }

  if (st >= 500) return new ApiError(st, CODES.upstream, msg || "上游错误")
  // 错误信封绝不带 2xx 出去（200 + {error:"…"} 的字符串形态也要归一成真实错误）
  return new ApiError(st >= 400 ? st : 502, code || CODES.invalidRequest, msg || "请求失败")
}

// 把 ApiError 转成 Response（429 自动带 retry-after）
export function errorResponseOf(error) {
  const headers = {}
  if (error.retryAfter) headers["retry-after"] = String(error.retryAfter)
  // kept = 「别把这个账号标成退出登录」（A5）；宿主的兼容写法是响应头
  if (error.kept) headers["x-magpie-sign-in"] = "kept"
  return errorResponse(error.status, error.code, error.message, headers)
}

// 控制台 API（/api/*）认证失败码判定：大小写不敏感，三处共用（session/console/getter）
export const isAuthCode = (code) => /^AUTH_UNAUTHORIZED$/i.test(String(code ?? ""))

// 控制台 API（/api/*）错误对象：AUTH_UNAUTHORIZED → 401，其余按状态码
export class ConsoleError extends Error {
  constructor(status, message, { code = "", body } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.body = body
  }
  get unauthorized() {
    return this.status === 401 || isAuthCode(this.code)
  }
}
