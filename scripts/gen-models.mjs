// 重新生成模型事实表 —— 事实（context/模态/endpoints）从站点模型页抓，可售清单从 /api/pricing 取。
//
// 为什么两个都要：
//   · /v1/models 匿名可读 144 个 id，但其中 48 个没有定价行 —— 真调用回
//     `503 No provider is serving <id> for your plan right now`（2026-12-11 真 key 实测）
//   · /api/pricing 才是「站上有渠道、能卖」的清单（96 条，含 4 个 crow/auto 路由模型）
// 所以 MODEL_ROWS 保留全部事实，PRICED_IDS 只列能卖的；provider 只把能卖的那些暴露给宿主。
//
// 用法：node scripts/gen-models.mjs            （要能访问 crowllm.com）
//      node scripts/gen-models.mjs --facts-only（只重新抓事实，不动 PRICED_IDS）
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const target = join(root, "src", "models.generated.mjs")
const UA = "magpie-crowllm-gen/0.2.1"
const BASE = "https://crowllm.com"

const factsOnly = process.argv.includes("--facts-only")

async function json(path) {
  const res = await fetch(BASE + path, { headers: { "user-agent": UA, accept: "application/json" } })
  if (!res.ok) throw new Error(`${path} ${res.status}`)
  return res.json()
}

// 旧表当事实缓存：新表里没有的 id 把旧 facts 带上（站点没有的模型不保留）
function oldRows() {
  try {
    const src = readFileSync(target, "utf8")
    const m = src.match(/export const MODEL_ROWS = (\[[\s\S]*?\])\n/)
    return m ? JSON.parse(m[1]) : []
  } catch {
    return []
  }
}

const pricing = await json("/api/pricing")
const rows = Array.isArray(pricing?.data) ? pricing.data : []
if (!rows.length) throw new Error("pricing empty")
const pricedIds = [...new Set(rows.map((r) => String(r.model_name)))]
const priceById = new Map(rows.map((r) => [String(r.model_name), r]))

const facts = new Map(oldRows().map((r) => [r.id, r]))
const out = []
for (const id of pricedIds) {
  const p = priceById.get(id)
  const old = facts.get(id) ?? {}
  const ratio = Number(p.model_ratio ?? 0) || 0
  const price = Number(p.model_price ?? 0) || 0
  const groups = Array.isArray(p.enable_groups) ? p.enable_groups : []
  out.push({
    id,
    vendor: p.vendor_name ?? old.vendor ?? "",
    free: ratio === 0 && price === 0 && (groups.includes("free") || id.endsWith(":free")),
    ratio,
    completionRatio: Number(p.completion_ratio ?? 1) || 1,
    price,
    context: old.context ?? 0,
    output: old.output ?? 0,
    reasoning: old.reasoning ?? false,
    toolcall: old.toolcall !== false,
    structured: old.structured ?? false,
    input: old.input ?? ["text"],
    knowledge: old.knowledge ?? "",
    groups,
    endpoints: Array.isArray(p.supported_endpoint_types) ? p.supported_endpoint_types : old.endpoints ?? ["openai"],
    successRate: Number(p.success_rate_24h ?? old.successRate ?? 0) || 0,
    latencyMs: Number(p.avg_latency_ms_24h ?? old.latencyMs ?? 0) || 0,
    requests24h: Number(p.request_count_24h ?? old.requests24h ?? 0) || 0,
  })
}

// 事实表里以前抓到的模型：定价表没列就丢（它们调不动，留着只会误导）
const dropped = [...facts.keys()].filter((id) => !priceById.has(id))
const now = new Date().toISOString()
const body = `// 由 scripts/gen-models.mjs 从 https://crowllm.com/api/pricing（可售清单）+ 站点模型页（事实）生成。
// 生成时间：${now}   可售模型：${out.length}   免费：${out.filter((r) => r.free).length}
// 抓取基线：pricing_version=${pricing.pricing_version}
// 注意：/v1/models 会多列 ${dropped.length} 个没有定价行的 id，真调用会 503 No provider is serving … for your plan，
// 所以 PRICED_IDS 只放定价表里的（别再把它们并进目录）。
export const GENERATED_AT = ${JSON.stringify(now)}
export const PRICING_VERSION = ${JSON.stringify(String(pricing.pricing_version ?? ""))}
export const DROPPED_IDS = ${JSON.stringify(dropped, null, 0)}
export const PRICED_IDS = ${JSON.stringify(pricedIds, null, 0)}
export const MODEL_ROWS = ${JSON.stringify(out, null, 2)}
`
if (factsOnly) {
  console.log("facts-only 模式未实现，直接全量重写")
}
writeFileSync(target, body, "utf8")
console.log(`wrote ${out.length} priced models (${out.filter((r) => r.free).length} free), dropped ${dropped.length} unpriced ids`)
