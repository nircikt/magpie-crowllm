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
const MODEL_ONLY = /model_not_found|model_not_support|unsupported_model|no available channel|模型不存在|模型不支持|model is not available|not available for (?:this|your) (?:group|plan)|无可用渠道/i
// 真正的账号级认证失败 —— 必须精确，且通常来自鉴权检查
const AUTH_FAIL = /api key is not valid|invalid[_ ]?api[_ ]?key|invalid_token|invalid_grant|AUTH_UNAUTHORIZED|token已失效|登录已过期|sign in again/i
// 欠费/额度 —— 转 429 让宿主换号（文案命中 credit 类词）
const CREDIT = /insufficient_(?:balance|credit|quota|funds)|quota_exceeded|balance_(?:exhausted|depleted|low|insufficient)|model_requires_credits|积分不足|欠费|余额不足|额度不足/i

// 先模型级、后账号级、再额度、最后服务端错误
export function asApiError(status, payload) {
  const code = String(payload?.code ?? payload?.error?.code ?? payload?.error_code ?? "")
  const msg = String(payload?.message ?? payload?.error?.message ?? payload?.error_msg ?? "")

  if (MODEL_ONLY.test(code) || MODEL_ONLY.test(msg))
    return new ApiError(404, CODES.modelUnavailable, msg || "模型不可用")

  // 认证失败：CrowLLM 对无效 key 有时回 401、有时回 **429**（实测 /v1/chat/completions 回
  // 429 + "This API key is not valid."），文案比状态码可靠，所以先按文案判、只在这几个码上认。
  const authSaid = AUTH_FAIL.test(code) || AUTH_FAIL.test(msg)
  if (authSaid && (status === 401 || status === 429 || status === 403))
    return new ApiError(401, CODES.sessionExpired, msg || "API key 无效或已停用")
  if (status === 401 && code === "")
    return new ApiError(401, CODES.sessionExpired, msg || "API key 无效或已停用")

  if (status === 402 || CREDIT.test(code) || CREDIT.test(msg))
    return new ApiError(429, CODES.rateLimited, msg || "余额或额度不足", { retryAfter: 1 })
  if (status === 429)
    return new ApiError(429, CODES.rateLimited, msg || "限流", { retryAfter: 1 })

  if (status >= 500) return new ApiError(status, CODES.upstream, msg || "上游错误")
  return new ApiError(status || 502, code || CODES.invalidRequest, msg || "请求失败")
}

// 把 ApiError 转成 Response（429 自动带 retry-after）
export function errorResponseOf(error) {
  const headers = error.retryAfter ? { "retry-after": String(error.retryAfter) } : {}
  return errorResponse(error.status, error.code, error.message, headers)
}

// 控制台 API（/api/*）错误对象：AUTH_UNAUTHORIZED → 401，其余按状态码
export class ConsoleError extends Error {
  constructor(status, message, { code = "", body } = {}) {
    super(message)
    this.status = status
    this.code = code
    this.body = body
  }
  get unauthorized() {
    return this.status === 401 || this.code === "AUTH_UNAUTHORIZED"
  }
}
