// 动态模型目录 —— 以匿名可读的 /api/pricing 为主源（含官方 facts），失败回退静态表
//
// 为什么用 /api/pricing 而不是 /v1/models：
//   · /api/pricing 匿名可读且带价格/分组；official_pricing[id].facts 带 context/output/模态等官方事实
//   · /v1/models 会多列几十个「没有定价行、任何分组都调不动」的 id（实测真调用 503）
// 缓存：按账号分组隔离（多账号不串目录）、成功 10 分钟、失败 30 秒、inflight 去重。
// 空目录（分组过滤后为 0）视同失败：走短 TTL + 旧值/静态兜底，不当成功缓存 10 分钟。
import { MODEL_ROWS, USER_AGENT, modelEntry } from "./provider.mjs"

const OK_TTL = 10 * 60_000
const FAIL_TTL = 30_000
const TIMEOUT_MS = 12_000
// /v1/models 只贡献 liveIds 元数据：独立短预算，绝不把主源 pricing 一起拖到超时
const MODELS_TIMEOUT_MS = 4_000

const byId = new Map(MODEL_ROWS.map((r) => [r.id, r]))

// facts（站点官方事实）优先于静态缓存：新上线模型不必等插件发版就有 context/模态
function rowFromPricing(entry, facts) {
  const base = byId.get(entry.model_name) ?? { id: entry.model_name, vendor: entry.vendor_name ?? "" }
  const groups = entry.enable_groups ?? []
  const ratio = Number(entry.model_ratio ?? 0) || 0
  const price = Number(entry.model_price ?? 0) || 0
  // completion_ratio=0 是合法值（输出免费）：|| 1 会把 0 吞成 1 算错输出价（与 max_spins ||10 同类）
  const cr = Number(entry.completion_ratio)
  const free = ratio === 0 && price === 0 && (groups.includes("free") || String(entry.model_name).endsWith(":free"))
  const f = facts && typeof facts === "object" ? facts : {}
  const input = Array.isArray(f.input_modalities) && f.input_modalities.length
    ? f.input_modalities.filter((x) => typeof x === "string")
    : base.input
  return {
    ...base,
    id: entry.model_name,
    vendor: entry.vendor_name ?? base.vendor ?? "",
    free,
    ratio,
    completionRatio: Number.isFinite(cr) && cr >= 0 ? cr : 1,
    price,
    groups,
    // 协议跟着站点 live 数据走：静态表漂移/新模型不该恒落 openai 默认（claude/gemini 原生线丢失）
    endpoints: Array.isArray(entry.supported_endpoint_types) && entry.supported_endpoint_types.length
      ? entry.supported_endpoint_types
      : base.endpoints ?? ["openai"],
    context: Number(f.context ?? base.context ?? 0) || 0,
    output: Number(f.output ?? base.output ?? 0) || 0,
    reasoning: typeof f.reasoning === "boolean" ? f.reasoning : base.reasoning === true,
    toolcall: typeof f.tool_call === "boolean" ? f.tool_call : base.toolcall !== false,
    structured: typeof f.structured_output === "boolean" ? f.structured_output : base.structured === true,
    input,
    knowledge: typeof f.knowledge === "string" ? f.knowledge : base.knowledge ?? "",
    successRate: Number(entry.success_rate_24h ?? base.successRate ?? 0) || 0,
    latencyMs: Number(entry.avg_latency_ms_24h ?? base.latencyMs ?? 0) || 0,
    requests24h: Number(entry.request_count_24h ?? base.requests24h ?? 0) || 0,
  }
}

export function createCatalog({ fetchImpl = globalThis.fetch, base = "https://crowllm.com", log = () => {}, userAgent = USER_AGENT, groupProvider = null } = {}) {
  // 按分组隔离的缓存：free 账号与 pro 账号各拿各的目录，切号不串（N4）
  const caches = new Map()   // group -> { models, last, failedAt, meta }
  const inflight = new Map() // group -> Promise
  let lastGroup = ""

  const cacheOf = (group) => {
    let c = caches.get(group)
    if (!c) {
      c = { models: null, last: 0, failedAt: 0, meta: { pricingVersion: "", fetchedAt: "" } }
      caches.set(group, c)
    }
    return c
  }

  async function load(group) {
    const ctrl = new AbortController()
    // 宿主 fetchImpl 可能吞 AbortSignal：超时必须 Promise.race 兜底（relay/console 同款）
    let timerReject
    const guard = new Promise((_, reject) => { timerReject = reject })
    const timer = setTimeout(() => { ctrl.abort(new Error("catalog timeout")); timerReject(new Error("catalog timeout")) }, TIMEOUT_MS)
    const headers = { "user-agent": userAgent, accept: "application/json" }
    // models 独立 4s 预算 + 吞错：它挂死不能拖垮 pricing（此前 Promise.all 一起等 12s → 静态兜底循环）
    const modelsCtrl = new AbortController()
    let modelsReject
    const modelsGuard = new Promise((_, reject) => { modelsReject = reject })
    const modelsTimer = setTimeout(() => { modelsCtrl.abort(new Error("models timeout")); modelsReject(new Error("models timeout")) }, MODELS_TIMEOUT_MS)
    const modelsP = (async () => {
      try {
        const r = await Promise.race([fetchImpl(`${base}/v1/models`, { headers, signal: modelsCtrl.signal }), modelsGuard])
        if (!r?.ok) return null
        return await Promise.race([r.json(), modelsGuard])
      } catch { return null } finally { clearTimeout(modelsTimer) }
    })()
    try {
      const pricingRes = await Promise.race([
        fetchImpl(`${base}/api/pricing`, { headers, signal: ctrl.signal }),
        guard,
      ])
      if (!pricingRes.ok) throw new Error(`pricing ${pricingRes.status}`)
      const payload = await Promise.race([pricingRes.json(), guard])
      const rows = Array.isArray(payload?.data) ? payload.data : []
      if (rows.length === 0) throw new Error("pricing empty")
      const official = payload?.official_pricing && typeof payload.official_pricing === "object" ? payload.official_pricing : {}
      const out = Object.create(null)   // "__proto__" 定价行不许污染原型（条目静默消失）
      let skipped = 0
      for (const entry of rows) {
        const groups = entry.enable_groups ?? []
        // 指定分组时，enable_groups 不含该组（含空数组=任何组都调不动）的行一律隐藏，别让 free 账号看到 pro-only/无分组模型
        if (group && !groups.includes(group)) { skipped += 1; continue }
        const row = rowFromPricing(entry, official[entry.model_name]?.facts)
        out[row.id] = modelEntry(row, { dynamic: true })
      }
      // 过滤后为空 = 这个分组当前无货：视同失败（短 TTL + 兜底），绝不把 {} 当成功缓存
      if (Object.keys(out).length === 0) throw new Error(`pricing empty after group "${group}" filter`)
      if (skipped) log(`catalog: ${skipped} models are outside group "${group}" and were hidden`)
      const list = await modelsP   // ≤4s，独立预算；pricing 已成功，目录不受 models 挂死影响
      const liveIds = (Array.isArray(list?.data) ? list.data : []).filter((x) => x?.id).length
      return { models: out, version: String(payload?.pricing_version ?? ""), liveIds }
    } finally {
      clearTimeout(timer)
    }
  }

  async function read(explicitGroup = null) {
    const now = Date.now()
    // 调用方可显式传分组（provider.models 把本次 auth 的分组传进来，避免全局 auth 竞态串组）
    const group = explicitGroup ?? (groupProvider ? await groupProvider().catch(() => "") : "")
    lastGroup = group
    const c = cacheOf(group)
    if (c.models && now - c.last < OK_TTL) return c.models
    if (c.failedAt && now - c.failedAt < FAIL_TTL) return c.models
    // inflight 按分组去重：别的分组在拉不影响本分组；同分组并发只打一次站点
    if (inflight.has(group)) return inflight.get(group)
    const p = (async () => {
      try {
        const got = await load(group)
        c.models = got.models
        c.last = Date.now()
        c.failedAt = 0
        c.meta = { pricingVersion: got.version, fetchedAt: new Date().toISOString(), liveIds: got.liveIds ?? 0 }
        return c.models
      } catch (error) {
        c.failedAt = Date.now()
        log(`catalog failed: ${error?.message ?? error}`)
        return c.models   // 有旧值就给旧值（比静态兜底新）
      } finally {
        inflight.delete(group)
      }
    })()
    inflight.set(group, p)
    return p
  }

  return {
    read,

    // 目录条目：活目录优先，拉不到时用生成表（含真实 context/模态）。
    // 绝不拿共享 lastGroup 的缓存兜底：多账号并发时那是【别的分组】的目录（串卡）。
    // read() 失败已返回本分组旧值；live 为 null 说明本分组无缓存 → 静态表才是诚实兜底。
    entries(live) {
      return live ? Object.values(live) : MODEL_ROWS.map((r) => modelEntry(r, { dynamic: true }))
    },

    // 免费货架（价格 0 且在 free 组）。不依赖 this，解构调用也安全。
    async freeModels() {
      const live = await read()
      const rows = live ? Object.values(live) : MODEL_ROWS.map((r) => modelEntry(r, { dynamic: true }))
      return rows.filter((m) => m.free === true).map((m) => m.id)
    },

    // 显式传组：多账号并发时 lastGroup 可能是【别的账号】刚读的组（串卡）
    meta(group = lastGroup) {
      const c = caches.get(group)
      return { ...(c?.meta ?? { pricingVersion: "", fetchedAt: "" }), count: c?.models ? Object.keys(c.models).length : MODEL_ROWS.length }
    },
  }
}
