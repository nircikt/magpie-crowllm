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
import { latestEntry, saveRefresh } from "./credstore.mjs"

const BASE = "https://crowllm.com"
const REFRESH_PATH = "/api/user/auth/refresh"
const REFRESH_COOKIE = "new_api_refresh"
import { USER_AGENT as UA } from "./provider.mjs"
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
  // Cookie 值：站点实测是 URL-safe 串。分号/逗号/等号会拼出多条 Cookie，一律不收
  return s.length >= 16 && /^[A-Za-z0-9._~-]+$/.test(s)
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
  credPath = undefined,
  timeoutMs = TIMEOUT_MS,
} = {}) {
  let raw = String(credential ?? "").trim()
  // 站点会把还没轮换的旧值作废：只要本机记过更新的一枚，就用它
  const initialEntry = isRefreshCookieValue(raw) ? latestEntry(raw, credPath) : null
  let refresh = isRefreshCookieValue(raw)
    ? (typeof initialEntry?.refresh === "string" && initialEntry.refresh ? initialEntry.refresh : raw)
    : ""
  // 内存 refresh 有多新：盘上值只有比它新才采纳 —— 落盘失败后盘上是旧死值，
  // 无条件采纳会毁掉内存活链 → 假 401（0.3.4 实测回归）
  let refreshMintedAt = Number(initialEntry?.mintedAt ?? 0) || 0
  let access = looksLikeJwt(raw) ? raw : ""
  let expiresAt = access ? jwtExpiryMs(access) : 0
  let lastMintAt = 0
  let inflight = null

  // 有刷新链才提前 2 分钟换新；纯 JWT（没救）按硬过期判，别提前最多 2 分钟谎报过期
  const expired = (at = expiresAt) => {
    if (at > 0) return at - (refresh ? LEAD_MS : 0) <= now()
    // 过期时间未知 + 有刷新链：铸后保守信任 60s，别每次调用都重铸（轮换风暴）
    if (refresh && lastMintAt) return now() - lastMintAt >= 60_000
    return true
  }

  // 一次刷新 = 一次轮换：一定要落盘，不管调用方是谁
  const persistRotated = async (value, mintedAt) => {
    try {
      if (persist) await persist(value)
      else saveRefresh(raw, value, credPath, mintedAt)
    } catch (error) {
      log(`could not persist the rotated cookie: ${error?.message ?? error}`, "debug")
    }
  }

  async function mintOnce(cookieValue, { signal } = {}) {
    const ctrl = new AbortController()
    const onAbort = () => ctrl.abort(signal?.reason)
    if (signal?.aborted) ctrl.abort(signal.reason)
    else if (signal) signal.addEventListener("abort", onAbort, { once: true })
    // 宿主 fetchImpl 可能吞 AbortSignal：超时必须 Promise.race 兜底，不能只靠 abort
    let timerReject
    const guard = new Promise((_, reject) => { timerReject = reject })
    const timer = setTimeout(() => { ctrl.abort(new Error("refresh timeout")); timerReject(new Error("refresh timeout")) }, timeoutMs)
    if (signal?.aborted) { clearTimeout(timer); throw new ConsoleError(0, "CrowLLM 刷新会话已取消") }
    let res
    let text = ""
    try {
      res = await Promise.race([fetchImpl(`${base}${REFRESH_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "user-agent": UA,
          origin: base,
          referer: `${base}/`,
          cookie: REFRESH_COOKIE + "=" + cookieValue,
        },
        body: "{}",
        signal: ctrl.signal,
      }), guard])
      // body 也在同一个超时里：headers 到了 body 挂死不能无限等（P1 实测）
      text = await Promise.race([res.text(), guard])   // 不吞错：abort/断流要传播到 catch 归一成 ConsoleError
    } catch (error) {
      throw new ConsoleError(0, `CrowLLM 刷新会话不可达：${error?.message ?? error}`)
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener("abort", onAbort)
    }
    let payload = null
    try { payload = text ? JSON.parse(text) : null } catch { payload = null }
    if (!res.ok) {
      const message = payload?.message || payload?.error?.message || `CrowLLM 刷新会话 ${res.status}`
      throw new ConsoleError(res.status, message, { code: String(payload?.code ?? ""), body: payload })
    }
    const data = payload?.data ?? payload ?? {}
    const token = String(data.access_token ?? data.accessToken ?? "")
    if (!token) throw new ConsoleError(0, "CrowLLM 刷新会话没有返回 access_token")
    // stamp 取「轮换完成时刻」而非请求起点（B3 残余）：跨进程两枚 mint，先发的那枚
    // 网络慢/站点排队后处理——它才是活链，但起点 stamp 更小，saveRefresh 的「旧铸拒写」
    // 守卫会把它拒之门外，盘上留死链。完成时刻与服务端轮换顺序一致，先完成先 stamp。
    const mintedAt = Date.now()
    // 站点会轮换刷新 Cookie：轮换后必须用新的，否则下一次刷新 401
    const rotated = cookieOf(res.headers?.getSetCookie?.() ?? res.headers?.get?.("set-cookie") ?? "")
    if (rotated && rotated !== cookieValue) {
      refresh = rotated
      refreshMintedAt = mintedAt   // 内存是权威：落盘失败也不许被盘上旧值盖掉
      // 旧值很快失效��必须把最新那枚留给下一次（跨重启、跨进程）
      await persistRotated(rotated, mintedAt)
      log("refreshed the console session cookie (rotated)", "debug")
    } else {
      // 刚证明可用的 cookie 要 stamp 当前时刻：归 0 会让盘上旧死值（stamp>0）下次重读时
      // 重新排到活值前面（0.3.4 mintedAt 守卫的回归）。无条件推进：cookieValue===refresh
      // 时也须更新，否则另一进程慢写的死值（stamp 更大）会覆盖本会话活链。
      refreshMintedAt = mintedAt
      refresh = cookieValue
    }
    access = token
    expiresAt = Number(data.access_expires_at ?? 0) * 1000 || jwtExpiryMs(token)
    lastMintAt = now()
    log(`minted a console access token (valid ${Math.max(0, Math.round((expiresAt - now()) / 1000))}s)`, "debug")
    return access
  }

  // 先试最新的（可能来自 credstore），401 再试账号原件（可能还在宽限期）
  async function mint({ signal } = {}) {
    // 跨进程轮换：别的进程可能已经换了新 Cookie 落盘。本会话内存值不重读就永远是旧的，
    // 两枚候选全被站点作废 → 假 401（credstore 里明明有活链）。每次 mint 前重读一次盘。
    if (isRefreshCookieValue(raw)) {
      const entry = latestEntry(raw, credPath)
      const stored = typeof entry?.refresh === "string" ? entry.refresh : ""
      const storedAt = Number(entry?.mintedAt ?? 0) || 0
      // >= 而非 >：同毫秒内另一进程新写的 cookie 与本会话 stamp 相等，严格 > 会拒采纳
      // （cookieV2 确实比首次 mint 落盘的 cookieV1 新，只是时间戳撞在同一毫秒）
      if (stored && stored !== refresh && storedAt >= refreshMintedAt) {
        refresh = stored
        refreshMintedAt = storedAt
      }
    }
    const candidates = [refresh, raw].filter((v, i, arr) => v && arr.indexOf(v) === i)
    let last
    for (const candidate of candidates) {
      try {
        return await mintOnce(candidate, { signal })
      } catch (error) {
        last = error
        if (error?.status !== 401) throw error
        // 401 回退前再查一次盘：并发进程可能刚好在这几秒里轮换出了新值
        if (isRefreshCookieValue(raw)) {
          const entry = latestEntry(raw, credPath)
          const stored = typeof entry?.refresh === "string" ? entry.refresh : ""
          const storedAt = Number(entry?.mintedAt ?? 0) || 0
          if (stored && stored !== refresh && storedAt >= refreshMintedAt && !candidates.includes(stored)) {
            refresh = stored
            refreshMintedAt = storedAt
            candidates.splice(candidates.indexOf(candidate) + 1, 0, stored)
          }
        }
        if (candidate !== candidates.at(-1)) log("stored refresh cookie was rejected; falling back to the account's own value", "debug")
      }
    }
    throw last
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
      // 不带调用方 signal：A 取消不能连坐同时等这枚令牌的 B（额度卡片/签到）；
      // 刷新自身有 20s 超时兜底。
      inflight = mint({}).finally(() => { inflight = null })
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
