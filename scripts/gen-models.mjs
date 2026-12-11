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
import { readFileSync, writeFileSync, renameSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

async function timedFetch(url, init = {}) {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error("gen timeout")), 20_000)
  try { return await fetch(url, { ...init, signal: ctrl.signal }) } finally { clearTimeout(timer) }
}


const root = dirname(dirname(fileURLToPath(import.meta.url)))
const target = join(root, "src", "models.generated.mjs")
const PKG = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))
const UA = `magpie-crowllm/${PKG.version}`   // UA 与插件同源同形状（provider.mjs），别写死
const BASE = "https://crowllm.com"

const factsOnly = process.argv.includes("--facts-only")

async function json(path) {
  const res = await timedFetch(BASE + path, { headers: { "user-agent": UA, accept: "application/json" } })
  if (!res.ok) throw new Error(`${path} ${res.status}`)
  // body 也纳入 20s 预算：headers 到了 body 挂死不能把脚本永久吊住
  let rejectTimer
  const guard = new Promise((_, rej) => { rejectTimer = rej })
  const t = setTimeout(() => rejectTimer(new Error(`${path} body timeout`)), 20_000)
  try { return await Promise.race([res.json(), guard]) } finally { clearTimeout(t) }
}

// 旧表当事实缓存：新表里没有的 id 把旧 facts 带上（站点没有的模型不保留）
function oldRows() {
  try {
    const src = readFileSync(target, "utf8")
    const m = src.match(/export const MODEL_ROWS = (\[[\s\S]*\])\s*$/)   // 贪婪到文件尾：行形状变化不丢 facts
    return m ? JSON.parse(m[1]) : []
  } catch {
    return []
  }
}

const pricing = await json("/api/pricing")
const rows = Array.isArray(pricing?.data) ? pricing.data : []
if (!rows.length) throw new Error("pricing empty")
// 站点官方事实（context/output/reasoning/tool_call/structured_output/模态/knowledge）：
// 新模型不必等插件发版就有事实；旧表只作兜底缓存
const official = pricing?.official_pricing && typeof pricing.official_pricing === "object" ? pricing.official_pricing : {}
let pricedIds = [...new Set(rows.map((r) => String(r.model_name)))]
if (factsOnly) {
  try {
    const src = readFileSync(target, "utf8")
    const m = src.match(/export const PRICED_IDS = (\[[^\]]*\])/)
    if (m) pricedIds = JSON.parse(m[1]).filter((id) => rows.some((r) => r.model_name === id))
  } catch { /* 读不到旧清单就全量 */ }
}
const priceById = new Map(rows.map((r) => [String(r.model_name), r]))

const facts = new Map(oldRows().map((r) => [r.id, r]))
const out = []
for (const id of pricedIds) {
  const p = priceById.get(id)
  const old = facts.get(id) ?? {}
  const f = official[id]?.facts ?? {}
  const ratio = Number(p.model_ratio ?? 0) || 0
  const price = Number(p.model_price ?? 0) || 0
  const cr = Number(p.completion_ratio)   // 0 是合法值（输出免费），|| 1 会吞 0 算错价
  const groups = Array.isArray(p.enable_groups) ? p.enable_groups : []
  out.push({
    id,
    vendor: p.vendor_name ?? old.vendor ?? "",
    free: ratio === 0 && price === 0 && (groups.includes("free") || id.endsWith(":free")),
    ratio,
    completionRatio: Number.isFinite(cr) && cr >= 0 ? cr : 1,
    price,
    context: Number(f.context ?? old.context ?? 0) || 0,
    output: Number(f.output ?? old.output ?? 0) || 0,
    reasoning: typeof f.reasoning === "boolean" ? f.reasoning : old.reasoning ?? false,
    toolcall: typeof f.tool_call === "boolean" ? f.tool_call : old.toolcall !== false,
    structured: typeof f.structured_output === "boolean" ? f.structured_output : old.structured ?? false,
    input: Array.isArray(f.input_modalities) && f.input_modalities.length ? f.input_modalities : old.input ?? ["text"],
    knowledge: typeof f.knowledge === "string" ? f.knowledge : old.knowledge ?? "",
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
// 上代事实表有、本次定价表消失的 id：${dropped.length} 个（调不动，已丢弃，见 DROPPED_IDS）。
// /v1/models 另会多列几十个没有定价行的 id（真调用 503 No provider is serving … for your plan），
// 所以 PRICED_IDS 只放定价表里的（别再把它们并进目录）。
export const GENERATED_AT = ${JSON.stringify(now)}
export const PRICING_VERSION = ${JSON.stringify(String(pricing.pricing_version ?? ""))}
export const DROPPED_IDS = ${JSON.stringify(dropped, null, 0)}
export const PRICED_IDS = ${JSON.stringify(pricedIds, null, 0)}
export const MODEL_ROWS = ${JSON.stringify(out, null, 2)}
`
// 原子写：半截文件会毁掉 models.generated.mjs，插件直接加载失败
const tmp = target + ".tmp-" + process.pid
writeFileSync(tmp, body, "utf8")
renameSync(tmp, target)
console.log(`wrote ${out.length} priced models (${out.filter((r) => r.free).length} free), dropped ${dropped.length} unpriced ids`)
