// 控制台会话：把「长期刷新 Cookie」换成 15 分钟的 access_token
//
// 站点实测（re/crowllm/notes/auth.md + 2026-12-11 真机）：
//   · 持久凭据是 HttpOnly Cookie `new_api_refresh`（Path=/api/user/auth，生命周期远长于访问令牌）
//   · `POST /api/user/auth/refresh` 带这个 Cookie 就能换出 `{data:{access_token, access_expires_at}}`
//   · access_token 是 JWT，`exp - iat = 900` 秒；`/api/*` 只认 `Authorization: Bearer <access_token>`
//   · 刷新端点要求 `Origin: https://crowllm.com`（否则 403 AUTH_ORIGIN_FORBIDDEN）
//
// 所以账号里存的东西有三种可能，这里统一成「要一个能用的 access_token」：
//   sk-…            → 不走这里（调用方用 API key）
//   <JWT>           → 直接当 access_token 用，过期就没救（用户手动贴的那种）
//   <其它串>        → 当作刷新 Cookie，按需换新 access_token，付 Set-Cookie 轮换
import { ConsoleError } from "./errors.mjs"

const BASE = "https://crowllm.com"
const REFRESH_PATH = "/api/user/auth/refresh"
const REFRESH_COOKIE = "new_api_refresh"
const UA = "magpie-crowllm/0.1.5"
// 提前 2 分钟换新，避免请求正好跨过过期点
const LEAD_MS = 120_000
const TIMEOUT_MS = 20_000

export function looksLikeJwt(v) {
  return /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+$/.test(String(v ?? "").trim())
}

// JWT 的 exp（毫秒）；解不出来返回 0（表示「不知道，别当它有效」）
export function jwtExpiryMs(token) {
  try {
    const payload = String(token).split(".")[1]
    const json = JSON.parse(Buffer.from(payload.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"))
    const exp = Number(json?.exp)
    return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
  } catch {
    return 0
  }
}

export function isRefreshCookieValue(v) {
  const s = String(v ?? "").trim()
  if (!s || /^sk-/i.test(s) || looksLikeJwt(s)) return false
  // Cookie 值：可打印 ASCII、无空格；站点实测形如 32~64 位 URL-safe 串
  return s.length >= 16 && /^[\x21-\x7e]+$/.test(s)
}

function cookieOf(setCookie, name = REFRESH_COOKIE) {
  const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : []
  for (const line of list) {
    const m = new RegExp(`(?:^|[,\\s])${name}=([^;,\\s]+)`).exec(String(line))
    if (m) return m[1]
  }
  return ""
}

export function createConsoleSession({
  credential,
  fetchImpl = globalThis.fetch,
  base = BASE,
  now = () => Date.now(),
  log = () => {},
  persist = null,
} = {}) {
  let raw = String(credential ?? "").trim()
  let refresh = isRefreshCookieValue(raw) ? raw : ""
  let access = looksLikeJwt(raw) ? raw : ""
  let expiresAt = access ? jwtExpiryMs(access) : 0
  let inflight = null

  const expired = (at = expiresAt) => (at > 0 ? at - LEAD_MS <= now() : true)

  async function mint({ signal } = {}) {
    const ctrl = new AbortController()
    const onAbort = () => ctrl.abort(signal?.reason)
    if (signal?.aborted) ctrl.abort(signal.reason)
    else if (signal) signal.addEventListener("abort", onAbort, { once: true })
    const timer = setTimeout(() => ctrl.abort(new Error("refresh timeout")), TIMEOUT_MS)
    let res
    try {
      res = await fetchImpl(`${base}${REFRESH_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": UA,
          origin: base,
          referer: `${base}/`,
          cookie: REFRESH_COOKIE + "=" + refresh,
        },
        body: "{}",
        signal: ctrl.signal,
      })
    } catch (error) {
      throw new ConsoleError(0, `CrowLLM 刷新会话不可达：${error?.message ?? error}`)
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener("abort", onAbort)
    }
    const text = await res.text().catch(() => "")
    let payload = null
    try { payload = text ? JSON.parse(text) : null } catch { payload = null }
    if (!res.ok) {
      const message = payload?.message || payload?.error?.message || `CrowLLM 刷新会话 ${res.status}`
      throw new ConsoleError(res.status, message, { code: String(payload?.code ?? ""), body: payload })
    }
    const data = payload?.data ?? payload ?? {}
    const token = String(data.access_token ?? data.accessToken ?? "")
    if (!token) throw new ConsoleError(0, "CrowLLM 刷新会话没有返回 access_token")
    // 站点会轮换刷新 Cookie：轮换后必须用新的，否则下一次刷新 401
    const rotated = cookieOf(res.headers?.getSetCookie?.() ?? res.headers?.get?.("set-cookie") ?? "")
    if (rotated && rotated !== refresh) {
      refresh = rotated
      // 旧值很快失效，必须把最新那枚留给下一次（跨重启）
      try { await persist?.(rotated) } catch (error) { log(`could not persist the rotated cookie: ${error?.message ?? error}`, "debug") }
      log("refreshed the console session cookie (rotated)", "debug")
    }
    access = token
    expiresAt = Number(data.access_expires_at ?? 0) * 1000 || jwtExpiryMs(token)
    log(`minted a console access token (valid ${Math.max(0, Math.round((expiresAt - now()) / 1000))}s)`, "debug")
    return access
  }

  // accessToken：拿一个还活着的 access_token；force 用于 401 后重试一次
  async function accessToken({ force = false, signal } = {}) {
    if (!force && access && !expired()) return access
    if (!refresh) {
      // 只有「不知道过期时间」的 JWT 才盲试一次；已知过期就直接说清楚
      if (access && (force || expiresAt === 0)) return access
      throw new ConsoleError(401, "控制台会话已过期：这个账号存的是 15 分钟的访问令牌，过期后要重新登录（换成刷新 Cookie 就永久自动续期）")
    }
    if (!inflight) {
      inflight = mint({ signal }).finally(() => { inflight = null })
    }
    return inflight
  }

  return {
    accessToken,
    get mode() { return refresh ? "refresh" : access ? "access" : "none" },
    get refreshValue() { return refresh },
    get expiresAt() { return expiresAt },
  }
}
