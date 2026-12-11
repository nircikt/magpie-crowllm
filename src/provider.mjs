// provider 事实与模型工厂 —— 不放协议细节
// 模型元数据真源：src/models.generated.mjs（由 scripts/gen-models.mjs 从
// https://crowllm.com/api/pricing + /v1/models 生成，含官方 facts：context/output/modalities）
import { createRequire } from "node:module"
import { MODEL_ROWS, PRICED_IDS } from "./models.generated.mjs"

export const PROVIDER = "crowllm"
export const PROVIDER_NAME = "CrowLLM"      // JS 常量，非 magpie 契约；与 package.json magpie.name 同步
export const PROVIDER_WEBSITE = "https://crowllm.com"
export const BASE = "https://crowllm.com"            // 站点根（控制台 API）
export const API_BASE = "https://crowllm.com/v1"     // OpenAI 形状入口
export const SDK = "@ai-sdk/openai-compatible"
const PKG = createRequire(import.meta.url)("../package.json")
export const ICON = PKG.magpie.icon
// UA 只在这里生成一次（§P3.4）：模块各自写死会出现 0.1.0 / 0.1.5 / 0.1.6 三处漂移
export const VERSION = PKG.version
export const USER_AGENT = `magpie-crowllm/${VERSION}`

// capabilities.input/output 五类布尔；只写 {text:true} 不算厂商表态
export const TEXT_ONLY = { text: true, image: false, audio: false, video: false, pdf: false }

// quota 单位：/api/status 的 quota_per_unit=500000（1 美元 = 500000 quota）
export const QUOTA_PER_UNIT = 500_000
// 站点倍率 → 美元/百万 token：model_ratio × 2（glm-5.4 ratio 0.495 ↔ 官方 llms.txt $0.99/M 实测标定）
export const RATIO_TO_USD = 2

const VISION_HINT = /(^|[-_.])(vl|vision|omni|4v)([-_.:]|$)/i

function inputsOf(row) {
  if (row.input?.length) return row.input.filter((x) => typeof x === "string")
  return VISION_HINT.test(row.id) ? ["text", "image"] : ["text"]
}

function costOf(row) {
  if (row.free) return { input: 0, output: 0 }
  if (!(row.ratio > 0)) return undefined
  const input = Math.round(row.ratio * RATIO_TO_USD * 1000) / 1000
  // completionRatio=0 是合法值（输出免费）：|| 1 会吞 0 把输出价算成与输入相同
  const cr = Number.isFinite(row.completionRatio) && row.completionRatio >= 0 ? row.completionRatio : 1
  const output = Math.round(row.ratio * RATIO_TO_USD * cr * 1000) / 1000
  return { input, output }
}

// 统一产模型条目：静态(config)与动态(provider.models)共用，避免两处字段漂移。
// 上游 id 用 api.id 表达（0.1.5560 契约，旧字段 apiId 不被识别）。
// 顶层工具字段：静态 tool_call / 动态 toolcall；capabilities 内恒为 toolcall。
// 协议翻译由 api.npm 决定（contract §4）：claude 走 Anthropic Messages（/v1/messages），
// gemini 走原生 /v1beta/models/{id}:streamGenerateContent?alt=sse，其余走 chat completions。
// 两条原生线的路由与鉴权已真 key 实测存在（2026-12-11：Bearer/x-api-key/x-goog-api-key 都过
// 鉴权闸门，模型本身 pro-only，free 账号 503 plan gate —— pro 账号开箱即用）。
export function sdkFor(row) {
  const eps = row.endpoints ?? []
  if (eps.includes("anthropic")) return { npm: "@ai-sdk/anthropic", url: API_BASE }
  if (eps.includes("gemini")) return { npm: "@ai-sdk/google", url: `${BASE}/v1beta` }
  return { npm: SDK, url: API_BASE }
}

export function modelEntry(row, { dynamic = false } = {}) {
  const topToolKey = dynamic ? "toolcall" : "tool_call"
  const input = inputsOf(row)
  const attachment = input.some((m) => m !== "text")
  const limit = {}
  if (Number.isFinite(row.context) && row.context > 0) limit.context = row.context
  if (Number.isFinite(row.output) && row.output > 0) limit.output = row.output
  const cost = costOf(row)
  const sdk = sdkFor(row)
  return {
    id: row.id,
    name: row.id,
    api: { id: row.id, url: sdk.url, npm: sdk.npm },
    // cost 来自 model_ratio × 2 的标定推算（非厂商价目表）；宿主不认这个字段也不影响，
    // 工具输出与 README 都如实标注。免费模型的 0 是站点声明，不是推算。
    ...(cost && !row.free ? { costEstimated: true } : {}),
    status: "active",
    ...(Object.keys(limit).length ? { limit } : {}),
    [topToolKey]: row.toolcall !== false,
    attachment,
    free: row.free === true,          // 免费货架：按量/按次都为 0 且属 free 组
    ...(cost ? { cost } : {}),
    // 站点倍率（magpie 额外字段 rate）：画倍率条用
    ...(row.ratio > 0 ? { rate: row.ratio } : {}),
    // 按次计费（quota_type=1）：ratio=0 但 price>0，$/次；cost 的 $/1M 形状表达不了
    ...(row.price > 0 && !(row.ratio > 0) && !row.free ? { costPerCallUsd: row.price } : {}),
    ...(row.structured ? { structuredOutput: true } : {}),
    // 24h 健康度（定价表实测统计）：有请求量就报 —— 0% 成功率恰恰是最该警告的模型，
    // 不能用 successRate>0 把它藏掉；无流量（requests24h=0）才省略
    ...(row.requests24h > 0 ? { health: { successRate24h: row.successRate, latencyMs24h: row.latencyMs, requests24h: row.requests24h } } : {}),
    capabilities: {
      reasoning: row.reasoning === true,
      attachment,
      toolcall: row.toolcall !== false,   // capabilities 内恒为 toolcall
      input: { ...TEXT_ONLY, ...Object.fromEntries(input.map((m) => [m, true])) },
      output: { ...TEXT_ONLY },
    },
    modalities: { input, output: ["text"] },
  }
}

// 只把「可售」的模型交给宿主：/v1/models 里那些没有定价行的 id 真调用会 503（实测）
const PRICED = new Set(PRICED_IDS ?? [])
export const MODEL_DEFS = PRICED.size ? MODEL_ROWS.filter((r) => PRICED.has(r.id)) : MODEL_ROWS
export { MODEL_ROWS }

export const modelsForConfig = () => Object.fromEntries(MODEL_DEFS.map((d) => [d.id, modelEntry(d)]))
export const modelsForProvider = () => Object.fromEntries(MODEL_DEFS.map((d) => [d.id, modelEntry(d, { dynamic: true })]))
