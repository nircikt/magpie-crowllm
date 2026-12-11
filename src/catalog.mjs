// 动态模型目录 —— 以匿名可读的 /api/pricing 为主源（含官方 facts），失败回退静态表
//
// 为什么用 /api/pricing 而不是 /v1/models：
//   · /v1/models 实测要 key（401），而 /api/pricing 匿名可读且带 context/output/reasoning/tool_call/modalities
//   · /api/pricing 的 model_ratio/completion_ratio 能算出真实美元单价（model_ratio × 2 = $/1M）
// 缓存：成功 10 分钟、失败 30 秒、inflight 去重、条目上限回收（目录是全局数据，不按账号隔离）。
import { MODEL_ROWS, modelEntry } from "./provider.mjs"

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

export function createCatalog({ fetchImpl = globalThis.fetch, base = "https://crowllm.com", log = () => {}, userAgent = "magpie-crowllm/0.1.0" } = {}) {
  let last = 0
  let failedAt = 0
  let models = null
  let inflight = null
  let meta = { pricingVersion: "", fetchedAt: "" }

  async function load() {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(new Error("catalog timeout")), TIMEOUT_MS)
    try {
      const res = await fetchImpl(`${base}/api/pricing`, {
        headers: { "user-agent": userAgent, accept: "application/json" },
        signal: ctrl.signal,
      })
      if (!res.ok) throw new Error(`pricing ${res.status}`)
      const payload = await res.json()
      const rows = Array.isArray(payload?.data) ? payload.data : []
      if (rows.length === 0) throw new Error("pricing empty")
      const out = {}
      for (const entry of rows) {
        const row = rowFromPricing(entry)
        out[row.id] = modelEntry({ ...row, context: row.context ?? 0 }, { dynamic: true })
      }
      // 静态表里存在但定价表没有的模型（例如刚下线/未定价）不并入，避免出现假模型
      return { models: out, version: String(payload?.pricing_version ?? "") }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async read() {
      const now = Date.now()
      if (models && now - last < OK_TTL) return models
      if (!models && failedAt && now - failedAt < FAIL_TTL) return null
      if (inflight) return inflight
      inflight = (async () => {
        try {
          const got = await load()
          models = got.models
          last = Date.now()
          meta = { pricingVersion: got.version, fetchedAt: new Date().toISOString() }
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
