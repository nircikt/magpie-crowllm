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
  const output = Math.round(row.ratio * RATIO_TO_USD * (row.completionRatio || 1) * 1000) / 1000
  return { input, output }
}

// 统一产模型条目：静态(config)与动态(provider.models)共用，避免两处字段漂移。
// 上游 id 用 api.id 表达（0.1.5560 契约，旧字段 apiId 不被识别）。
// 顶层工具字段：静态 tool_call / 动态 toolcall；capabilities 内恒为 toolcall。
export function modelEntry(row, { dynamic = false } = {}) {
  const topToolKey = dynamic ? "toolcall" : "tool_call"
  const input = inputsOf(row)
  const attachment = input.some((m) => m !== "text")
  const limit = {}
  if (Number.isFinite(row.context) && row.context > 0) limit.context = row.context
  if (Number.isFinite(row.output) && row.output > 0) limit.output = row.output
  const cost = costOf(row)
  return {
    id: row.id,
    name: row.id,
    api: { id: row.id, url: API_BASE, npm: SDK },
    status: "active",
    ...(Object.keys(limit).length ? { limit } : {}),
    [topToolKey]: row.toolcall !== false,
    attachment,
    free: row.free === true,          // 免费货架：按量/按次都为 0 且属 free 组
    ...(cost ? { cost } : {}),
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
