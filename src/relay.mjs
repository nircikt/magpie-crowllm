// 请求转发 —— TTFB 看门狗 + 流式透传 + 业务码归一 + 保守重试
// ⚠ 宿主 fetchImpl 会吞 AbortSignal，所以不能只靠 signal，必须自己加超时并真正 abort 底层请求。
// CrowLLM 实测行为（2026-12-11）：
//   · 所有 /v1/* 需要 sk- key；错误体是 OpenAI 形状 {"error":{"code","message","type"}}
//   · 200 也可能承载错误信封（网关中间件）；stream:true 请求回 JSON 错误是常态 → 必须按响应分路
//   · 429 会带 retry-after（实测 60）
import { headerSafe } from "./auth.mjs"
import { asApiError, errorResponseOf } from "./errors.mjs"

const TTFB_TIMEOUT_MS = 30_000            // 等 headers 的上限
const IDLE_TIMEOUT_MS = 120_000           // body 两帧真实 data: 之间的最大空闲
const RETRY_DELAY_MS = 300
const IDLE_POLL_MS = 5_000

// 网关成功信封的可能取值（含字符串形态）
const SUCCESS_CODES = new Set(["0", "200", "ok", "success", "okay"])
// 二进制 content-type 绝不读 body
const BINARY_CT = /(image|audio|video|octet-stream)/i

function bodyToText(body) {
  if (body == null) return ""
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))
  return ""
}

// 读一次 text：JSON 且带错误码 → ApiError；否则重包 Response（内容与头都不丢）
async function sniffBusinessError(res) {
  const text = await res.text().catch(() => "")
  const repack = () => new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers })
  try {
    const payload = JSON.parse(text)
    const code = payload?.code ?? payload?.error_code ?? payload?.error?.code
    const codeIsBad = code !== undefined && code !== null && !SUCCESS_CODES.has(String(code).toLowerCase())
    const errObjIsBad = payload?.error && typeof payload.error === "object" && !!(payload.error.message || payload.error.code)
    if (codeIsBad || errObjIsBad) return asApiError(res.status, payload)
  } catch { /* 不是 JSON：原样透传文本 */ }
  return repack()
}

// 单个 interval 检查 lastDataAt；只有真实 "data:" chunk 续期，keepalive 注释帧不续期
function streamWithWatchdog(res, signal) {
  const body = res.body
  if (!body) return res
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let settled = false
  let controllerRef
  let onAbort
  let lastDataAt = Date.now()
  let idleReject
  const idlePromise = new Promise((_, reject) => { idleReject = reject })
  const watchdog = setInterval(() => {
    if (Date.now() - lastDataAt > IDLE_TIMEOUT_MS) idleReject(new Error("upstream idle timeout"))
  }, IDLE_POLL_MS)
  const headers = new Headers(res.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")

  const cleanup = () => {
    clearInterval(watchdog)
    if (onAbort) signal?.removeEventListener("abort", onAbort)
  }
  onAbort = () => {
    if (settled) return
    settled = true
    cleanup()
    reader.cancel().catch(() => {})
    controllerRef?.error(new Error("aborted"))
  }

  const pump = async () => {
    try {
      while (true) {
        const { value, done } = await Promise.race([reader.read(), idlePromise])
        if (done) { settled = true; cleanup(); controllerRef.close(); return }
        try {
          if (decoder.decode(value, { stream: true }).includes("data:")) lastDataAt = Date.now()
        } catch { lastDataAt = Date.now() }   // 二进制 chunk 按"有数据"续期
        controllerRef.enqueue(value)
      }
    } catch (error) {
      if (!settled) { settled = true; cleanup(); reader.cancel().catch(() => {}); controllerRef.error(error) }
    }
  }

  const stream = new ReadableStream({
    start(controller) {
      controllerRef = controller
      signal?.addEventListener("abort", onAbort, { once: true })
      pump()
    },
    cancel(reason) { settled = true; cleanup(); return reader.cancel(reason) },
  })
  return new Response(stream, { status: res.status, statusText: res.statusText, headers })
}

export function createRelay({ fetchImpl, getAuth, tokenOf, getHeaders = () => ({}) }) {
  async function rawFetch(url, init, token) {
    const headers = new Headers(init?.headers ?? {})
    for (const [k, v] of Object.entries(getHeaders())) headers.set(k, v)
    if (token) headers.set("authorization", `Bearer ${token}`)
    const outer = init?.signal
    const ctrl = new AbortController()
    const onOuterAbort = () => ctrl.abort(outer.reason)
    if (outer?.aborted) ctrl.abort(outer.reason)
    else if (outer) outer.addEventListener("abort", onOuterAbort, { once: true })
    let timer
    const abortPromise = new Promise((_, reject) => {
      ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true })
      timer = setTimeout(() => ctrl.abort(new Error("upstream TTFB timeout")), TTFB_TIMEOUT_MS)
    })
    try {
      return await Promise.race([
        fetchImpl(url, { ...init, headers, signal: ctrl.signal }),
        abortPromise,
      ])
    } finally {
      clearTimeout(timer)
      if (outer) outer.removeEventListener("abort", onOuterAbort)
    }
  }

  return async function relay(input, init, tokenOverride) {
    const raw = tokenOverride ?? (await tokenOf(await getAuth()))
    // 中文/换行/零宽字符进 header 会让 fetch 在发出前抛 TypeError（"Header 'authorization'
    // has invalid value"），连上游都碰不到，用户只看到「没有响应」。这里先净化，再判断。
    const token = headerSafe(raw)
    const url = new URL(input)
    const path = url.pathname

    if (!token) {
      const why = raw
        ? "账号里的 key 不是一个合法的 API key（含中文/空白/换行？），重新登录一次"
        : "先登录 CrowLLM（API key 或控制台令牌）"
      return new Response(
        JSON.stringify({ error: { message: why, type: "api_error", code: "sign_in_required", status: 401 } }),
        { status: 401, headers: { "content-type": "application/json" } },
      )
    }

    let res
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await rawFetch(url, init, token)
        break
      } catch (error) {
        // 只对 GET 的连接层失败重试一次；POST 重发 = 双倍计费
        const isGet = String(init?.method ?? "GET").toUpperCase() === "GET"
        const aborted = init?.signal?.aborted || /timeout|abort/i.test(String(error?.message ?? ""))
        if (attempt === 1 || !isGet || aborted) throw error
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
      }
    }
    if (!res) return errorResponseOf(asApiError(502, {}))

    if (path.endsWith("/models")) {
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        let payload
        try { payload = JSON.parse(text) } catch { payload = { message: text } }
        return errorResponseOf(asApiError(res.status, payload))
      }
      return res
    }

    if (res.status !== 200) {
      const text = await res.text().catch(() => "")
      let payload
      try { payload = JSON.parse(text) } catch { payload = { message: text } }
      const err = asApiError(res.status, payload)
      const ra = Number(res.headers.get("retry-after") ?? 0)
      if (ra > 0) err.retryAfter = ra
      return errorResponseOf(err)
    }

    // 200 按【响应】content-type 分路：SSE → 流式透传；二进制 → 原样；其余 → sniff 业务码
    const ct = (res.headers.get("content-type") ?? "").toLowerCase()
    if (ct.includes("text/event-stream")) return streamWithWatchdog(res, init?.signal)
    if (BINARY_CT.test(ct)) return res
    const out = await sniffBusinessError(res)
    return out instanceof Response ? out : errorResponseOf(out)
  }
}
