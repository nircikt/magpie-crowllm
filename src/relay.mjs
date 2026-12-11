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
const ERROR_BODY_MS = 15_000              // 错误体/裸 JSON 的读取上限（headers 已到但 body 挂死）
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
    const errObjIsBad = payload?.error && (typeof payload.error === "object" ? !!(payload.error.message || payload.error.code) : typeof payload.error === "string" && !!payload.error.trim())
    const envelopeIsBad = payload?.success === false
    if (codeIsBad || errObjIsBad || envelopeIsBad) return asApiError(res.status, payload)
  } catch (error) {
    if (error?.status) throw error
    // 不是 JSON：原样透传文本
  }
  return repack()
}

// 上游回了裸 JSON 而客户端要的是流：补成合法 SSE。
// chat.completion 整对象必须转成 chunk 序列（message→delta），否则 openai-compatible
// 解析器取不到 delta → 宿主收到「空回复」。Gemini 体逐元素成帧，且不发 [DONE]（它不认）。
function sseFromPayload(text, res) {
  const encoder = new TextEncoder()
  const frames = []
  const trimmed = text.trim()
  let payload = null
  try { payload = trimmed ? JSON.parse(trimmed) : null } catch { payload = null }
  let gemini = false
  if (payload && !Array.isArray(payload) && Array.isArray(payload.choices) && payload.choices[0]?.message) {
    const base = { id: payload.id ?? "chatcmpl-normalized", object: "chat.completion.chunk", created: payload.created ?? Math.floor(Date.now() / 1000), model: payload.model ?? "" }
    for (const ch of payload.choices) {
      const msg = ch.message ?? {}
      const delta = {}
      if (msg.role) delta.role = msg.role
      if (msg.content) delta.content = msg.content
      if (msg.reasoning_content) delta.reasoning_content = msg.reasoning_content
      // 流式 delta.tool_calls 必须带 index：非流式 message.tool_calls 没有 index，
      // 缺了它宿主把并行多 tool call 全解成 0 号 → 折叠成一个（args 拼坏 JSON）
      if (msg.tool_calls) delta.tool_calls = msg.tool_calls.map((tc, i) => ({ ...tc, index: tc?.index ?? i }))
      frames.push(`data: ${JSON.stringify({ ...base, choices: [{ index: ch.index ?? 0, delta, finish_reason: null }] })}\n\n`)
      frames.push(`data: ${JSON.stringify({ ...base, choices: [{ index: ch.index ?? 0, delta: {}, finish_reason: ch.finish_reason ?? "stop" }] })}\n\n`)
    }
    if (payload.usage) frames.push(`data: ${JSON.stringify({ ...base, choices: [], usage: payload.usage })}\n\n`)
  } else if (Array.isArray(payload) && payload[0]?.candidates) {
    gemini = true
    for (const el of payload) frames.push(`data: ${JSON.stringify(el)}\n\n`)
  } else if (payload && !Array.isArray(payload) && payload.candidates) {
    gemini = true
    frames.push(`data: ${trimmed}\n\n`)
  } else if (trimmed) {
    frames.push(`data: ${trimmed}\n\n`)
  }
  if (!gemini) frames.push("data: [DONE]\n\n")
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

// SSE 握手（A1/A9）：200 + text/event-stream 不���接透传 —— 先读首个真实 data: 帧，
// 是错误信封（new-api 常态）就在返回 Response 前按真实码归一，绝不把错误吞成 200 正文。
// 首帧可以合法地慢（思考/排队），所以用与看门狗相同的空闲上限，不另设短超时。
async function sseHandshake(res, signal) {
  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  const chunks = []
  let carry = ""
  const ctrl = new AbortController()
  const onAbort = () => ctrl.abort(signal?.reason)
  if (signal?.aborted) ctrl.abort(signal.reason)
  else if (signal) signal.addEventListener("abort", onAbort, { once: true })
  const timer = setTimeout(() => ctrl.abort(new Error("upstream idle timeout")), IDLE_TIMEOUT_MS)
  const abortPromise = new Promise((_, reject) => ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true }))
  // 预先 abort：监听器挂在已 abort 的 signal 上永不触发 —— 直接落定，别等空闲上限
  if (ctrl.signal.aborted) {
    clearTimeout(timer)
    if (signal) signal.removeEventListener("abort", onAbort)
    reader.cancel().catch(() => {})
    throw transportError(ctrl.signal.reason ?? new Error("aborted"))
  }
  // 判定一帧 data 内容：null=继续等；{error}=错误信封；{ok:true}=首个正常帧
  const judgeData = (raw) => {
    const text = String(raw ?? "").trim()
    if (!text || text === "[DONE]") return null
    let payload
    try { payload = JSON.parse(text) } catch { return null }
    if (Array.isArray(payload) && payload[0]?.error) payload = payload[0]
    const errObj = payload?.error && (typeof payload.error === "object" ? !!(payload.error.message || payload.error.code) : typeof payload.error === "string" && !!payload.error.trim())
    const codeBad = payload?.code != null && !SUCCESS_CODES.has(String(payload.code).toLowerCase())
    const envelopeBad = payload?.success === false
    // 正常帧的形状：OpenAI choices / Gemini candidates / Responses type / delta
    const hasContent = payload?.choices || payload?.candidates || payload?.delta || (typeof payload?.type === "string" && payload.type !== "error")
    if ((errObj || codeBad || envelopeBad) && !hasContent) {
      const e = asApiError(200, payload)
      if (!(e.status >= 400)) e.status = 502
      return { error: e }
    }
    return { ok: true }
  }
  const settle = (verdict) => {
    if (!verdict) return null
    if (verdict.error) { reader.cancel().catch(() => {}); return { reader, chunks, carry, error: verdict.error, decoder } }
    return { reader, chunks, carry, decoder }   // 首个真实数据帧正常 → 承诺 200 透传
  }
  try {
    while (true) {
      const { value, done } = await Promise.race([reader.read(), abortPromise])
      if (done) return { reader, chunks, carry, closed: true, decoder }
      chunks.push(value)
      carry += decoder.decode(value, { stream: true })
      if (!carry.includes("\n")) continue
      // SSE 事件以空行分界，一个事件可含多条 data: 行，规范要求拼接后再解析。
      // 逐行独立 parse 会把被拆行的错误信封当正文透传成 200（F3 实测：
      // `data: {"error":{"code":401,` + `data: "message":"..."}}` 被吞成 200）。
      const events = carry.split(/\r?\n\r?\n/)
      carry = events.pop() ?? ""
      for (const ev of events) {
        const data = ev.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).replace(/^ /, "")).join("\n")
        if (!data) continue
        const out = settle(judgeData(data))
        if (out) return out
      }
      // 尾块还没有事件边界：兼容「只发 data: 行、不发空行」的上游，保留单行快路径
      for (const line of carry.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue
        const out = settle(judgeData(line.slice(5).replace(/^ /, "")))
        if (out) return out
      }
      // 上游一直不补事件边界 → 视为坏流，别让 carry 无限膨胀
      if (carry.length > 1 << 20) throw transportError(new Error("upstream SSE never terminated an event"))
    }
  } catch (error) {
    reader.cancel().catch(() => {})
    throw error?.status ? error : transportError(error)
  } finally {
    clearTimeout(timer)
    if (signal) signal.removeEventListener("abort", onAbort)
  }
}

// 二进制直通：pull 驱动（消费端要一帧才读一帧，几十 MB 的音频/视频不全量堆内存）
// + 空闲看门狗（body 中途停住、宿主又没 abort 时不能永久挂死锁住并发槽）+ 宿主取消。
function binaryWithAbort(res, signal) {
  if (!res.body) return res
  const reader = res.body.getReader()
  let idleTimer = null
  let onAbort = null
  let abortReject = null
  // abortPromise 常驻进 pull 的 race：否则首块之后（abort 监听被 cleanup 顺手摘掉）
  // 宿主 abort 只能等满 120s idle 才落定，且报的是 idle timeout 不是取消（F2）。
  // 预挂 catch：无 pull 在等时 abort 触发的 rejection 不至于变成 unhandledRejection。
  const abortPromise = new Promise((_, reject) => { abortReject = reject })
  abortPromise.catch(() => {})
  // 每次 pull 只清 idle 计时器；abort 监听的摘除只发生在 settle/cancel/error/abort，
  // 它要活满整条流的生命周期（对照 streamWithWatchdog 的 onAbort 同款纪律）。
  const clearIdle = () => { if (idleTimer) { clearTimeout(idleTimer); idleTimer = null } }
  const detach = () => { if (signal && onAbort) signal.removeEventListener("abort", onAbort) }
  const stream = new ReadableStream({
    start(c) {
      onAbort = () => { clearIdle(); detach(); reader.cancel().catch(() => {}); c.error(new Error("aborted")); abortReject(new Error("aborted")) }
      if (signal?.aborted) return onAbort()
      if (signal) signal.addEventListener("abort", onAbort, { once: true })
    },
    async pull(c) {
      let timerReject
      const idle = new Promise((_, reject) => { timerReject = reject })
      idleTimer = setTimeout(() => timerReject(new Error("binary idle timeout")), IDLE_TIMEOUT_MS)
      try {
        const { value, done } = await Promise.race([reader.read(), idle, abortPromise])
        clearIdle()
        if (done) { detach(); c.close(); return }
        c.enqueue(value)
      } catch (error) {
        clearIdle(); detach()
        reader.cancel().catch(() => {})
        c.error(error)
      }
    },
    cancel(reason) { clearIdle(); detach(); return reader.cancel(reason) },
  })
  return new Response(stream, { status: res.status, statusText: res.statusText, headers: cleanHeaders(res.headers) })
}

// 只有真实 "data:" 行续期；keepalive 注释帧不续期。跨 chunk 缓冲半行，兼容 CRLF。
// prelude = sseHandshake 已读的首批 chunk（含半行 carry），原样补发后再继续 pump。
function streamWithWatchdog(res, signal, prelude = null) {
  const body = res.body
  if (!body && !prelude) return res
  const reader = prelude?.reader ?? body.getReader()
  const decoder = prelude?.decoder ?? new TextDecoder()   // 续用握手 decoder：跨 chunk 多字节不丢
  let settled = false
  let controllerRef
  let onAbort
  let lastDataAt = Date.now()
  let carry = prelude?.carry ?? ""
  let idleReject
  let pullResolve = null
  let waitingPull = false
  const idlePromise = new Promise((_, reject) => { idleReject = reject })
  const watchdog = setInterval(() => {
    // 等消费端 pull 期间不算上游空闲（字节还在 socket 里，宿主慢不该被掐）
    if (!waitingPull && Date.now() - lastDataAt > IDLE_TIMEOUT_MS) idleReject(new Error("upstream idle timeout"))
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
    const r = pullResolve; pullResolve = null; waitingPull = false; r?.()   // 唤醒等 pull 的 pump
  }

  const pump = async () => {
    try {
      for (const chunk of prelude?.chunks ?? []) controllerRef.enqueue(chunk)
      if (prelude?.closed) { settled = true; cleanup(); controllerRef.close(); return }
      while (true) {
        if (settled) return
        // 背压：队列满了就等消费端 pull，不再无界 enqueue（停滞的 SSE 不全量堆内存）
        if (controllerRef.desiredSize !== null && controllerRef.desiredSize <= 0) {
          await Promise.race([new Promise((r) => { pullResolve = r; waitingPull = true }), idlePromise])
          waitingPull = false
          if (settled) return
        }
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
      if (signal?.aborted) return onAbort()   // 预先 abort：立刻 cancel 上游，不再 pull
      signal?.addEventListener("abort", onAbort, { once: true })
      pump()
    },
    pull() { const r = pullResolve; pullResolve = null; waitingPull = false; r?.() },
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
  const abortPromise = new Promise((_, reject) => ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true }))
  // 预先 abort：监听器挂在已 abort 的 signal 上永不触发（P0：曾永久挂死并锁死并发槽）
  if (ctrl.signal.aborted) {
    clearTimeout(timer)
    signal?.removeEventListener("abort", onAbort)
    reader.cancel().catch(() => {})
    throw ctrl.signal.reason ?? new Error("aborted")
  }
  try {
    while (true) {
      const { value, done } = await Promise.race([reader.read(), abortPromise])
      if (done) break
      chunks.push(value)
    }
  } catch (error) {
    reader.cancel().catch(() => {})   // 超时/取消必须释放上游连接
    throw error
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
  // 快路径：1MB 请求体全量 JSON.parse 要 ~0.94ms，正则 ~0.001ms（实测 4258×）。
  // 正则不命中直接否；命中再 parse 确认（避免字符串值里的假阳性）。
  if (!/"stream"\s*:\s*true/.test(text)) return false
  try { return JSON.parse(text)?.stream === true } catch { return true }
}

function transportError(error) {
  const message = String(error?.message ?? error)
  const timeout = /timeout|timed out/i.test(message)
  const why = timeout
    ? `上游超时（${message}；继续等待可能已经计费，未自动重试）`
    : `连不上 CrowLLM：${message}`
  // kept：这是网络/上游问题，不是账号失效——别让宿主把账号标成退出登录（A5）
  return new ApiError(timeout ? 504 : 503, CODES.upstream, why, { kept: true })
}

export function createRelay({ fetchImpl, getAuth, tokenOf, getHeaders = () => ({}), ttfbMs = TTFB_TIMEOUT_MS }) {
  async function rawFetch(url, init, token) {
    let headers
    try {
      headers = new Headers(init?.headers ?? {})
      for (const [k, v] of Object.entries(getHeaders())) headers.set(k, v)
      if (token) headers.set("authorization", `Bearer ${token}`)
      // 流式请求不要被我们的默认 accept 顶掉宿主的取值
      if (!headers.has("accept")) headers.set("accept", "application/json")
    } catch (error) {
      // 入站头含非法值：归一成错误 Response，绝不把 TypeError 抛给宿主（铁律）
      throw new ApiError(502, CODES.invalidRequest, `请求头不合法：${error?.message ?? error}`)
    }
    const outer = init?.signal
    const ctrl = new AbortController()
    const onOuterAbort = () => ctrl.abort(outer.reason)
    if (outer?.aborted) ctrl.abort(outer.reason)
    else if (outer) outer.addEventListener("abort", onOuterAbort, { once: true })
    let timer
    const abortPromise = new Promise((_, reject) => {
      ctrl.signal.addEventListener("abort", () => reject(ctrl.signal.reason ?? new Error("aborted")), { once: true })
      timer = setTimeout(() => ctrl.abort(new Error("upstream TTFB timeout")), ttfbMs)
    })
    // 预先 abort：ctrl.abort 发生在监听器挂上之前，abortPromise 永不 reject —— 立刻落定
    if (ctrl.signal.aborted) {
      clearTimeout(timer)
      if (outer) outer.removeEventListener("abort", onOuterAbort)
      throw ctrl.signal.reason ?? new Error("aborted")
    }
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
    // Request 对象输入：method/headers/body/signal 全在 Request 上。init 缺省时不取出来，
    // POST 会被当 GET 发出去（连接失败还按 GET 重试 = 双倍计费），body 里的 stream:true
    // 也看不见（include_usage 注入失效 → 流式没有 usage 帧）。��里统一归一成 (url, init)。
    if (typeof input !== "string" && input && typeof input.url === "string" && typeof input.method === "string") {
      try {
        const req = input
        const bytes = req.body != null ? await req.arrayBuffer() : null
        const explicit = Object.fromEntries(Object.entries(init ?? {}).filter(([, v]) => v !== undefined))
        init = {
          method: req.method,
          headers: new Headers(req.headers ?? {}),
          ...(bytes ? { body: bytes } : {}),
          ...(req.signal ? { signal: req.signal } : {}),
          ...explicit,
        }
        input = req.url
      } catch {
        return errorResponse(502, CODES.invalidRequest, "loader.fetch 无法读取 Request 输入")
      }
    }
    const raw = tokenOverride ?? (await tokenOf(await getAuth()))
    // 中文/换行/零宽字符进 header 会让 fetch 在发出前抛 TypeError（"Header 'authorization'
    // has invalid value"），连上游都碰不到，用户只看到「没有响应」。这里先净化，再判断。
    const token = headerSafe(raw)
    let url
    try {
      // Request 对象取 .url；相对路径按站点基址解析 —— 任何输入都不许抛（铁律）
      const rawUrl = typeof input === "string" ? input : input?.url ?? String(input)
      url = new URL(rawUrl, "https://crowllm.com")
    } catch {
      return errorResponse(502, CODES.invalidRequest, "loader.fetch 收到了无法解析的请求地址")
    }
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

    // 流式 chat 补 stream_options.include_usage：宿主不注入时流式就没有 usage 帧，
    // usage.jsonl 缺 token、路由学习/对账失真（O13：流式才是计费真值）。new-api 认这个字段。
    let effectiveInit = init
    const reqBodyText = bodyToText(init?.body)
    if (String(init?.method ?? "").toUpperCase() === "POST" && path.endsWith("/chat/completions") && reqBodyText) {
      try {
        const parsed = JSON.parse(reqBodyText)
        if (parsed?.stream === true && parsed?.stream_options?.include_usage !== true) {
          const headers = new Headers(init.headers ?? {})
          headers.delete("content-length")
          effectiveInit = { ...init, headers, body: JSON.stringify({ ...parsed, stream_options: { ...(parsed.stream_options ?? {}), include_usage: true } }) }
        }
      } catch { /* body 不是 JSON 就原样发 */ }
    }

    let res
    let lastError
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        res = await rawFetch(url, effectiveInit, token)
        break
      } catch (error) {
        lastError = error
        // 非法请求形状（GET 带 body / 坏 URL）：调用方错误，重试无意义，也不是上游网络故障
        if (error?.name === "TypeError" && /cannot have body|invalid header|invalid url|failed to parse/i.test(String(error?.message ?? ""))) {
          lastError = new ApiError(400, CODES.invalidRequest, `请求不合法：${error.message}`)
          break
        }
        // 只对 GET 的连接层失败重试一次；POST 重发 = 双倍计费；超时也不重试（可能已在计费）
        if (error?.status) break   // 已归一的业务/请求错误：重试无意义
        const isGet = String(init?.method ?? "GET").toUpperCase() === "GET"
        const msg = String(error?.message ?? "")
        const aborted = init?.signal?.aborted || /abort/i.test(msg)
        const timedOut = /timeout|timed out/i.test(msg)
        if (attempt === 1 || !isGet || aborted || timedOut) break
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
      }
    }
    // 连不上 / 超时：永远是 Response，交给宿主按状态码处置（503/504 都是 temporary）
    if (!res) return errorResponseOf(lastError?.status ? lastError : transportError(lastError))

    if (path.endsWith("/models")) {
      if (!res.ok) {
        const boundedModels = await withBodyTimeout(res, init?.signal, ERROR_BODY_MS).catch(() => null)
        const text = boundedModels ? await boundedModels.text().catch(() => "") : ""
        let payload
        try { payload = JSON.parse(text) } catch { payload = {} }
        if (Array.isArray(payload) && payload[0]?.error) payload = payload[0]
        return errorResponseOf(asApiError(res.status, payload))
      }
      // 成功体也要有上限 + sniff：/models 回 200+success:false 信封时不能当成功透传（静默空目录）
      try {
        const boundedModelsOk = await withBodyTimeout(res, init?.signal)
        const out = await sniffBusinessError(boundedModelsOk)
        return out instanceof Response ? out : errorResponseOf(out)
      } catch (error) {
        return errorResponseOf(error?.status ? error : transportError(error))
      }
    }

    if (!res.ok) {
      // headers 到了不等于 body 会来：错误体挂死也要在 15s 内落定（实测复现过无限挂）
      const boundedErr = await withBodyTimeout(res, init?.signal, ERROR_BODY_MS).catch(() => null)
      const text = boundedErr ? await boundedErr.text().catch(() => "") : ""
      let payload
      try { payload = JSON.parse(text) } catch { payload = { message: text.slice(0, 300) } }
      if (Array.isArray(payload) && payload[0]?.error) payload = payload[0]
      const err = asApiError(res.status, payload)
      // 上游写 60 也不透传：免费通道是每分钟窗口，睡满 60 秒纯浪费（实测 usage.jsonl
      // 5/45 次 429 造成 60s 空等）。封顶 10 秒，赶上新窗口概率更高，赶不上快速报错。
      const ra = Number(res.headers.get("retry-after") ?? 0)
      // 欠费类 429（noRetry）不带 retry-after：充值才会好，让宿主立即失败把文案给用户
      if (err.status === 429 && !err.noRetry) err.retryAfter = Math.min(ra > 0 ? ra : 10, 10)
      return errorResponseOf(err)
    }

    // 200 按【响应】content-type 分路：SSE → 流式透传；二进制 → 原样；其余 → sniff 业务码
    const ct = (res.headers.get("content-type") ?? "").toLowerCase()

    if (ct.includes("text/event-stream")) {
      let prelude
      try { prelude = await sseHandshake(res, init?.signal) }
      catch (error) { return errorResponseOf(error?.status ? error : transportError(error)) }
      if (prelude.error) return errorResponseOf(prelude.error)
      return streamWithWatchdog(res, init?.signal, prelude)
    }

    if (BINARY_CT.test(ct)) return binaryWithAbort(res, init?.signal)

    if (wantsSse) {
      // 客户端要流、上游给了裸 JSON：可能是正常结果，也可能是业务错误；同样防 body 挂死
      // 可能是慢思考模型的合法完整结果：给与非流式同等的 120s 预算，别把已计费的答案掐成 504
      const boundedJson = await withBodyTimeout(res, init?.signal, BODY_TIMEOUT_MS).catch(() => null)
      if (!boundedJson) return errorResponseOf(transportError(new Error("upstream body timeout")))
      const text = await boundedJson.text().catch(() => "")
      try {
        let payload = JSON.parse(text)
        // Gemini 错误信封是数组 [{"error":{code,message,status}}]：与 sniffBusinessError(:55)/
        // sseHandshake(:152) 同口径先解首元素。漏了它，流式路由（:streamGenerateContent/?alt=sse）
        // 上游回 200+JSON 数组错误时被当正文补帧透传成 200 SSE，认证/限流语义全丢（F1）。
        if (Array.isArray(payload) && payload[0]?.error) payload = payload[0]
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
