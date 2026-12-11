// 动态模型目录 —— 以匿名可读的 /api/pricing 为主源（含官方 facts），失败回退静态表
//
// 为什么用 /api/pricing 而不是 /v1/models：
//   · /v1/models 实测要 key（401），而 /api/pricing 匿名可读且带 context/output/reasoning/tool_call/modalities
//   · /api/pricing 的 model_ratio/completion_ratio 能算出真实美元单价（model_ratio × 2 = $/1M）
// 缓存：成功 10 分钟、失败 30 秒、inflight 去重、条目上限回收（目录是全局数据，不按账号隔离）。
import { MODEL_ROWS, USER_AGENT, modelEntry } from "./provider.mjs"

const OK_TTL = 10 * 60_000
const FAIL_TTL = 30_000
const TIMEOUT_MS = 12_000

const byId = new Map(MODEL_ROWS.map((r) => [r.id, r]))

function rowFromPricing(entry) {
  const base = byId.get(entry.model_name) ?? { id: entry.model_name, vendor: entry.vendor_name ?? "" }
  const groups = entry.enable_groups ?? []
  const ratio = Number(entry.model_ratio ?? 0) || 0
  const price = Number(entry.model_price ?? 0) || 0
  const free = ratio === 0 && price === 0 && (groups.includes("free") || String(entry.model_name).endsWith(":free"))
  return {
    ...base,
    id: entry.model_name,
    vendor: entry.vendor_name ?? base.vendor ?? "",
    free,
    ratio,
    completionRatio: Number(entry.completion_ratio ?? 1) || 1,
    price,
    groups,
    successRate: Number(entry.success_rate_24h ?? base.successRate ?? 0) || 0,
    latencyMs: Number(entry.avg_latency_ms_24h ?? base.latencyMs ?? 0) || 0,
    requests24h: Number(entry.request_count_24h ?? base.requests24h ?? 0) || 0,
  }
}

export function createCatalog({ fetchImpl = globalThis.fetch, base = "https://crowllm.com", log = () => {}, userAgent = USER_AGENT, groupProvider = null } = {}) {
  let last = 0
  let failedAt = 0
  let models = null
  let inflight = null
  let meta = { pricingVersion: "", fetchedAt: "" }
  let loadedGroup = null

  // /v1/models 实测**匿名可读**（200，144 条），是「上游现有 id」的权威列表；
  // /api/pricing 给价格与事实但只覆盖 95 条（含 4 个 crow/auto 路由模型）。
  // 两者并集 = 最全且不会自己编模型：新上线的模型不必等插件发版就能用。
  async function load() {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(new Error("catalog timeout")), TIMEOUT_MS)
    const headers = { "user-agent": userAgent, accept: "application/json" }
    try {
      const [pricingRes, modelsRes] = await Promise.all([
        fetchImpl(`${base}/api/pricing`, { headers, signal: ctrl.signal }),
        fetchImpl(`${base}/v1/models`, { headers, signal: ctrl.signal }).catch(() => null),
      ])
      if (!pricingRes.ok) throw new Error(`pricing ${pricingRes.status}`)
      const payload = await pricingRes.json()
      const rows = Array.isArray(payload?.data) ? payload.data : []
      if (rows.length === 0) throw new Error("pricing empty")
      // `/v1/models` 会列出「没有定价行、任何分组都调不动」的变体（实测 144 条里有 120 多条
      // 真调用返回 503 No provider is serving … for your plan），所以目录以定价表为准；
      // 知道账号分组时再按 enable_groups 过滤，列表里只留真能调的。
      const group = loadedGroup ?? ""
      const out = {}
      let skipped = 0
      for (const entry of rows) {
        const groups = entry.enable_groups ?? []
        if (group && groups.length && !groups.includes(group)) { skipped += 1; continue }
        const row = rowFromPricing(entry)
        out[row.id] = modelEntry({ ...row, context: row.context ?? 0 }, { dynamic: true })
      }
      if (skipped) log(`catalog: ${skipped} models are outside group "${group}" and were hidden`)
      // /v1/models 只用来记录「上游还认哪些 id」，不再并入目录（那些无定价行的 id 调不动）
      let liveIds = 0
      if (modelsRes?.ok) {
        const list = await modelsRes.json().catch(() => null)
        liveIds = (Array.isArray(list?.data) ? list.data : []).filter((x) => x?.id).length
      }
      return { models: out, version: String(payload?.pricing_version ?? ""), liveIds }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async read() {
      const now = Date.now()
      // 账号分组可能在第一次读目录之后才知道（config 早于登录）：分组一变就作废旧目录
      const group = groupProvider ? await groupProvider().catch(() => "") : ""
      if (group !== loadedGroup) {
        loadedGroup = group
        last = 0
        failedAt = 0
        if (group) log(`catalog: account group is "${group}"`, "debug")
      }
      if (models && now - last < OK_TTL) return models
      // 失败节流对「有旧值」同样生效：否则站点一抖动，每次读目录都白等 12s（不只是打站点）
      if (failedAt && now - failedAt < FAIL_TTL) return models
      if (inflight) return inflight
      inflight = (async () => {
        try {
          const got = await load()
          models = got.models
          last = Date.now()
          meta = { pricingVersion: got.version, fetchedAt: new Date().toISOString(), liveIds: got.liveIds ?? 0 }
          return models
        } catch (error) {
          failedAt = Date.now()
          log(`catalog failed: ${error?.message ?? error}`)
          return models   // 有旧值就给旧值（比静态兜底新）
        } finally {
          inflight = null
        }
      })()
      return inflight
    },

    // 目录条目：活目录优先，拉不到时用生成表（含真实 context/模态）
    entries(live) {
      const src = live ?? models
      return src ? Object.values(src) : MODEL_ROWS.map((r) => modelEntry(r, { dynamic: true }))
    },

    // 免费货架（价格 0 且在 free 组）
    async freeModels() {
      const live = await this.read()
      return this.entries(live).filter((m) => m.free === true).map((m) => m.id)
    },

    meta: () => ({ ...meta, count: models ? Object.keys(models).length : MODEL_ROWS.length }),
  }
}
