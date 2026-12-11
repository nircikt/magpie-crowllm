// 请求转发 —— TTFB 看门狗 + 流式透传 + 业务码归一 + 保守重试
//
// 铁律（dsh-plugin-dev §4 + battle-tested A 类）：
//   · loader.fetch 必须**永远返回 Response**，绝不抛异常（抛了宿主只看到「空响应」）
//   · 错误绝不吞成 200 正文；200 也可能承载业务错误信封，必须解 body 归一
//   · 宿主 fetchImpl 会吞 AbortSignal，所以自己加超时并真正 abort 底层请求
//   · POST 绝不重试（重发 = 双倍计费）；只对 GET 的连接层失败重试一次
//   · 请求 `stream:true` 而上游回 `200 application/json` 是合法现实 → 必须补成单帧 SSE，
//     否则宿主按 SSE 解析会报 "did not stream"
//
// CrowLLM 实测（2026-12-11）：/v1/* 要 sk- key；错误体是 OpenAI 形状；429 带 retry-after: 60。
import { headerSafe } from "./auth.mjs"
import { ApiError, CODES, asApiError, errorResponse, errorResponseOf } from "./errors.mjs"

const TTFB_TIMEOUT_MS = 30_000            // 等 headers 的上限
const IDLE_TIMEOUT_MS = 120_000           // body 两帧真实 data: 之间的最大空闲
const BODY_TIMEOUT_MS = 120_000           // 非流式 body 的整体上限
const RETRY_DELAY_MS = 300
const IDLE_POLL_MS = 2_000

// 网关成功信封的可能取值（含字符串形态）
const SUCCESS_CODES = new Set(["0", "200", "ok", "success", "okay"])
// 二进制 content-type 绝不读 body
const BINARY_CT = /(image|audio|video|octet-stream)/i
const HOP_HEADERS = ["content-length", "content-encoding", "transfer-encoding"]

function bodyToText(body) {
  if (body == null) return ""
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (ArrayBuffer.isView(body)) return new TextDecoder().decode(new Uint8Array(body.buffer, body.byteOffset, body.byteLength))
  return ""
}

function cleanHeaders(src) {
  const headers = new Headers(src)
  for (const h of HOP_HEADERS) headers.delete(h)
  return headers
}

// 读一次 text：JSON 且带错误码/业务失败 → ApiError；否则重包 Response（去掉 hop-by-hop 头）
async function sniffBusinessError(res) {
  let text = ""
  try {
    text = await res.text()
  } catch (error) {
    throw asApiError(502, { message: `上游响应读取失败：${error?.message ?? error}` })
  }
  const repack = () => new Response(text, { status: res.status, statusText: res.statusText, headers: cleanHeaders(res.headers) })
  try {
    let payload = JSON.parse(text)
    // Gemini 错误信封是数组：[{"error":{code,message,status}}]
    if (Array.isArray(payload) && payload[0]?.error) payload = payload[0]
    const code = payload?.code ?? payload?.error_code ?? payload?.error?.code
    const codeIsBad = code !== undefined && code !== null && !SUCCESS_CODES.has(String(code).toLowerCase())
    const errObjIsBad = payload?.error && typeof payload.error === "object" && !!(payload.error.message || payload.error.code)
    const envelopeIsBad = payload?.success === false
    if (codeIsBad || errObjIsBad || envelopeIsBad) return asApiError(res.status, payload)
  } catch (error) {
    if (error?.status) throw error
    // 不是 JSON：原样透传文本
  }
  return repack()
}

// 上游回了裸 JSON 而客户端要的是流：补成合法的单帧 SSE + [DONE]
function sseFromPayload(text, res) {
  const encoder = new TextEncoder()
  const frames = []
  const trimmed = text.trim()
  if (trimmed) frames.push(`data: ${trimmed}\n\n`)
  frames.push("data: [DONE]\n\n")
  const body = new ReadableStream({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame))
      controller.close()
    },
  })
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache", "x-crowllm-normalized": "json-to-sse" },
  })
}

// 只有真实 "data:" 行续期；keepalive 注释帧不续期。跨 chunk 缓冲半行，兼容 CRLF。
function streamWithWatchdog(res, signal) {
  const body = res.body
  if (!body) return res
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let settled = false
  let controllerRef
  let onAbort
  let lastDataAt = Date.now()
  let carry = ""
  let idleReject
  const idlePromise = new Promise((_, reject) => { idleReject = reject })
  const watchdog = setInterval(() => {
    if (Date.now() - lastDataAt > IDLE_TIMEOUT_MS) idleReject(new Error("upstream idle timeout"))
  }, IDLE_POLL_MS)
  const headers = cleanHeaders(res.headers)
  headers.set("content-type", res.headers.get("content-type") ?? "text/event-stream")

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
        // 只有完整行才判定：把上一轮没结尾的部分拼回来
        carry += decoder.decode(value, { stream: true })
        if (carry.includes("\n")) {
          const lines = carry.split(/\r?\n/)
          carry = lines.pop() ?? ""
          for (const line of lines) if (line.startsWith("data:")) lastDataAt = Date.now()
        }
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

// 非流式 body 也要有上限：宿主取消/上游挂死都不能把请求永远吊着
async function withBodyTimeout(res, signal, timeoutMs = BODY_TIMEOUT_MS) {
  if (!res.body) return res
  const reader = res.body.getReader()
  const chunks = []
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort(signal?.reason)
  if (signal?.aborted) ctrl.abort(signal.reason)
  else signal?.addEventListener("abort", onAbort, { once: true })
  const timer = setTimeout(() => ctrl.abort(new Error("upstream body timeout")), timeoutMs)
  try {
    while (true) {
      const { value, done } = await Promise.race([
        reader.read(),
        new Promise((_, reject) => ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true })),
      ])
      if (done) break
      chunks.push(value)
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
  }
  const total = chunks.reduce((n, c) => n + c.byteLength, 0)
  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { merged.set(chunk, offset); offset += chunk.byteLength }
  return new Response(merged, { status: res.status, statusText: res.statusText, headers: cleanHeaders(res.headers) })
}

// 客户端要的是流（请求体 stream:true）——用于判断「裸 JSON 要补成 SSE」
function wantsStream(init) {
  const text = bodyToText(init?.body)
  if (!text) return false
  try { return JSON.parse(text)?.stream === true } catch { return false }
}

function transportError(error) {
  const message = String(error?.message ?? error)
  const timeout = /timeout|timed out/i.test(message)
  const why = timeout
    ? `上游 ${Math.round(TTFB_TIMEOUT_MS / 1000)}s 内没有响应（继续等待可能已经计费，未自动重试）`
    : `连不上 CrowLLM：${message}`
  // kept：这是网络/上游问题，不是账号失效——别让宿主把账号标成退出登录（A5）
  return new ApiError(timeout ? 504 : 503, CODES.upstream, why, { kept: true })
}

export function createRelay({ fetchImpl, getAuth, tokenOf, getHeaders = () => ({}) }) {
  async function rawFetch(url, init, token) {
    const headers = new Headers(init?.headers ?? {})
    for (const [k, v] of Object.entries(getHeaders())) headers.set(k, v)
    if (token) headers.set("authorization", `Bearer ${token}`)
    // 流式请求不要被我们的默认 accept 顶掉宿主的取值
    if (!headers.has("accept")) headers.set("accept", "application/json")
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
    // Gemini 原生线必须落在 /v1beta：base 优先级是 loader.baseURL(/v1) > model.api.url，
    // 宿主会把 :generateContent 拼到 /v1 下 —— 这里改回 /v1beta（上游实测两条路由都存在）
    if (/:(stream)?[gG]enerateContent/.test(url.pathname) && url.pathname.startsWith("/v1/")) {
      url.pathname = url.pathname.replace(/^\/v1\//, "/v1beta/")
    }
    const path = url.pathname
    // Gemini 的流不靠 body.stream，而是路径 :streamGenerateContent / ?alt=sse
    const wantsSse = wantsStream(init) || /:streamGenerateContent/.test(path) || url.searchParams.get("alt") === "sse"

    if (!token) {
      const why = raw
        ? "账号里的 key 不是一个合法的 API key（含中文/空白/换行？），重新登录一次"
        : "先登录 CrowLLM（API key 或控制台令牌）"
      return errorResponse(401, "sign_in_required", why, { "x-magpie-sign-in": "kept" })
    }

    let res
    let lastError
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await rawFetch(url, init, token)
        break
      } catch (error) {
        lastError = error
        // 只对 GET 的连接层失败重试一次；POST 重发 = 双倍计费
        const isGet = String(init?.method ?? "GET").toUpperCase() === "GET"
        const aborted = init?.signal?.aborted || /abort/i.test(String(error?.message ?? ""))
        if (attempt === 1 || !isGet || aborted) break
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
      }
    }
    // 连不上 / 超时：永远是 Response，交给宿主按状态码处置（503/504 都是 temporary）
    if (!res) return errorResponseOf(transportError(lastError))

    if (path.endsWith("/models")) {
      if (!res.ok) {
        let payload
        try { payload = JSON.parse(await res.text()) } catch { payload = {} }
        return errorResponseOf(asApiError(res.status, payload))
      }
      return res
    }

    if (res.status !== 200) {
      const text = await res.text().catch(() => "")
      let payload
      try { payload = JSON.parse(text) } catch { payload = { message: text.slice(0, 300) } }
      const err = asApiError(res.status, payload)
      // 上游写 60 也不透传：免费通道是每分钟窗口，睡满 60 秒纯浪费（实测 usage.jsonl
      // 5/45 次 429 造成 60s 空等）。封顶 10 秒，赶上新窗口概率更高，赶不上快速报错。
      const ra = Number(res.headers.get("retry-after") ?? 0)
      if (err.status === 429) err.retryAfter = Math.min(ra > 0 ? ra : 10, 10)
      return errorResponseOf(err)
    }

    // 200 按【响应】content-type 分路：SSE → 流式透传；二进制 → 原样；其余 → sniff 业务码
    const ct = (res.headers.get("content-type") ?? "").toLowerCase()

    if (ct.includes("text/event-stream")) return streamWithWatchdog(res, init?.signal)

    if (BINARY_CT.test(ct)) return res

    if (wantsSse) {
      // 客户端要流、上游给了裸 JSON：可能是正常结果，也可能是业务错误
      const text = await res.text().catch(() => "")
      try {
        const payload = JSON.parse(text)
        const code = payload?.code ?? payload?.error?.code
        const badCode = code !== undefined && code !== null && !SUCCESS_CODES.has(String(code).toLowerCase())
        if (badCode || payload?.error || payload?.success === false) return errorResponseOf(asApiError(res.status, payload))
      } catch { /* 非 JSON 也照样包成 SSE，免得宿主空等 */ }
      return sseFromPayload(text, res)
    }

    // body 阶段的失败（超时/宿主取消/上游断流）也必须是 Response —— 铁律「绝不抛」
    // 覆盖整个 body 生命周期，不只是拿 headers 那一下。0.3.0 之前这里 rethrow，
    // 宿主只会看到「空响应」而不是可处置的 5xx。
    let bounded
    try {
      bounded = await withBodyTimeout(res, init?.signal)
      const out = await sniffBusinessError(bounded)
      return out instanceof Response ? out : errorResponseOf(out)
    } catch (error) {
      return errorResponseOf(error?.status ? error : transportError(error))
    }
  }
}
