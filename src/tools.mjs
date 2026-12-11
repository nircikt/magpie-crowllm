// 工具集 —— 让任何 agent 在对话里查账号、领今日奖励、看额度、拿 key
//
// 凭据来源：magpie 的 plugin-auth.json（与插件自己请求用同一份记录）。
// 只读记录，不写；写凭据永远由登录/续期负责。
// 契约（dsh-plugin-dev §6）：execute 返回**可 JSON 序列化的普通对象**，不是字符串；
// ctx.abort（宿主 55s AbortSignal）必须透传到每一个网络调用。
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { PROVIDER, consoleOf, keyOf, maskKey, whoOf } from "./auth.mjs"
import { MODEL_ROWS } from "./models.generated.mjs"
import { money, usd } from "./usage.mjs"
import { QUOTA_PER_UNIT } from "./provider.mjs"

const DEFAULT_STORE = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "magpie", "plugin-auth.json")

export function readStore(path = DEFAULT_STORE) {
  try {
    return JSON.parse(readFileSync(path, "utf8")) ?? {}
  } catch {
    return {}
  }
}

export function recordsOf(store) {
  const keys = Object.keys(store).filter((k) => k === PROVIDER || k.startsWith(`${PROVIDER}#`))
  return keys.map((k) => ({ key: k, auth: store[k] })).filter((r) => r.auth && typeof r.auth === "object")
}

export function currentAccount(store) {
  const all = recordsOf(store)
  if (all.length === 0) return null
  return all.sort((a, b) => String(b.auth?.metadata?.savedAt ?? "").localeCompare(String(a.auth?.metadata?.savedAt ?? "")))[0]
}

// 多账号：want 为空取「最近保存」；否则按账号名（crowllm#x 的 x / 完整存储键 / who）精确匹配。
// 匹配不到时把可用账号列出来，绝不静默落到别的账号上。
export function pickAccount(store, want = "") {
  const all = recordsOf(store)
  const w = String(want ?? "").trim()
  if (!w) return { rec: currentAccount(store), accounts: all.map((r) => r.key) }
  const rec = all.find((r) => r.key === w || r.key === `${PROVIDER}#${w}` || String(whoOf(r.auth)) === w) ?? null
  return { rec, accounts: all.map((r) => r.key) }
}

const ACCOUNT_ARG = {
  type: "string",
  description: "多账号时选哪个（账号名，即 crowllm# 后面那段；缺省用最近保存的账号）",
}

const NO_CONSOLE =
  "这个账号只有 sk- key：读额度、领 Crew 奖励、管理 key 都需要控制台令牌。到 crowllm.com 登录 → DevTools → Network 里任取一条 /api/* 请求 → 复制 Authorization 的 Bearer 值 → 在 magpie 里用「控制台令牌」方式再登录一次"

// 静态表按分组数一数：给「升级能解锁多少模型」的提���（free 24 / pro 96 …）
function groupCounts() {
  const out = {}
  for (const row of MODEL_ROWS) {
    for (const g of row.groups ?? []) out[g] = (out[g] ?? 0) + 1
  }
  return out
}

const PROTOCOL_OF = { "@ai-sdk/anthropic": "anthropic", "@ai-sdk/google": "gemini" }

export function createTools({ consoleClient, catalog, runner, storePath = DEFAULT_STORE, log = () => {} } = {}) {
  function account(want = "") {
    const store = readStore(storePath)
    const { rec, accounts } = pickAccount(store, want)
    if (!rec) return { acc: null, accounts }
    return {
      acc: { auth: rec.auth, accountKey: rec.key, key: keyOf(rec.auth), consoleToken: consoleOf(rec.auth) },
      accounts,
    }
  }
  const noAccount = (want, accounts) => ({
    ok: false,
    error: want
      ? `没有叫 "${want}" 的 CrowLLM 账号（可用：${accounts.join(", ") || "无"}）`
      : "CrowLLM 未登录",
    accounts,
  })

  // 订阅套餐（匿名可读）：10 分钟缓存，失败不挡主输出
  let plansCache = { at: 0, value: null }
  async function plans(signal) {
    const now = Date.now()
    if (plansCache.value && now - plansCache.at < 600_000) return plansCache.value
    try {
      const data = await consoleClient.subscriptionPlans({ signal })
      const rows = (Array.isArray(data) ? data : []).map((x) => x?.plan).filter((p) => p && p.enabled !== false)
      const value = rows.map((p) => ({
        title: p.title,
        priceUsd: Number(p.price_amount ?? 0),
        per: `${p.duration_value ?? 1} ${p.duration_unit ?? "month"}`,
      }))
      plansCache = { at: now, value }
      return value
    } catch {
      return plansCache.value
    }
  }

  return {
    status: {
      description: "查看 CrowLLM 账号：登录方式、sk- key（打码）、分组、钱包余额、模型数量；附站点分组模型数与订阅套餐（升级能解锁多少模型）。",
      args: { type: "object", properties: { account: ACCOUNT_ARG }, additionalProperties: false },
      async execute(args, ctx = {}) {
        const { acc, accounts } = account(args?.account)
        if (!acc) {
          return { signedIn: false, site: "https://crowllm.com", hint: "在 magpie 里登录 CrowLLM：贴 sk- key，或用「刷新 Cookie」方式长期登录", accounts }
        }
        const meta = catalog.meta(acc.auth?.metadata?.user?.group ?? "")   // 未知组传 ""：如实报静态口径，不吃共享 lastGroup（别组的目录）
        const out = {
          signedIn: true,
          site: "https://crowllm.com",
          account: acc.accountKey,
          who: whoOf(acc.auth),
          apiKey: /^sk-/.test(acc.key ?? "") ? maskKey(acc.key) : null,   // 控制台令牌账号的 key 是 JWT/Cookie，不是 sk-，别误导
          hasConsoleToken: Boolean(acc.consoleToken),
          group: acc.auth?.metadata?.user?.group ?? "",
          models: meta.count,
          pricingVersion: meta.pricingVersion || "",
          modelsByGroup: groupCounts(),
        }
        if (acc.consoleToken) {
          try {
            const self = await consoleClient.self({ token: acc.consoleToken, signal: ctx.abort })
            // 缺 quota（data:null/{}）按未知：不造 0（与 usage「未知≠耗尽」同口径）
            if (self?.quota == null || !Number.isFinite(Number(self.quota))) {
              out.consoleError = "CrowLLM 控制台返回了空的额度数据（缺 quota），余额按未知处理"
            } else {
              out.walletUsd = Math.round(usd(self.quota) * 100) / 100
              out.giftUsd = Math.round(usd(self?.earned_quota) * 100) / 100
              out.group = self?.group ?? out.group
            }
          } catch (error) {
            out.consoleError = String(error?.message ?? error)
          }
        }
        const p = await plans(ctx.abort)
        if (p?.length) out.plans = p
        if (out.group && out.modelsByGroup[out.group] != null) {
          const bigger = Object.entries(out.modelsByGroup).filter(([g, n]) => g !== out.group && n > out.modelsByGroup[out.group])
          if (bigger.length) out.upgradeHint = `当前 ${out.group} 分组可用 ${out.modelsByGroup[out.group]} 个模型；${bigger.map(([g, n]) => `${g} 有 ${n} 个`).join("、")}（赠金买不动其他分组的模型，实测）`
        }
        return out
      },
    },

    free_models: {
      description: "列出 CrowLLM 的免费货架（model_ratio=0 且 model_price=0 且在 free 分组），含上下文长度、协议与是否支持工具调用；include_paid=true 时附上前 N 个付费模型。注意：个别带 :free 后缀的模型站点按次收费（model_price>0，如 glm-4.7-flash:free 实测 $0.02/次），不算免费、不在此列。",
      args: {
        type: "object",
        properties: {
          include_paid: { type: "boolean", description: "同时列出付费模型（最多 40 条）" },
        },
        additionalProperties: false,
      },
      async execute(args) {
        const live = await catalog.read("free")   // 免费货架就是 free 组，与当前账号分组无关
        const rows = catalog.entries(live)
        const brief = (m) => ({
          id: m.id,
          context: m.limit?.context ?? null,
          output: m.limit?.output ?? null,
          toolcall: m.capabilities?.toolcall ?? true,
          input: m.modalities?.input ?? ["text"],
          protocol: PROTOCOL_OF[m.api?.npm] ?? "openai",
          ...(m.structuredOutput ? { structuredOutput: true } : {}),
          ...(m.health ? { health: m.health } : {}),
          ...(m.costPerCallUsd ? { costPerCallUsd: m.costPerCallUsd } : {}),
        })
        const free = rows.filter((m) => m.free).map(brief)
        const out = { count: free.length, free, source: catalog.meta("free") }
        if (args?.include_paid === true) {
          out.paid = rows.filter((m) => !m.free).slice(0, 40).map((m) => ({ id: m.id, cost: m.cost ?? null, costEstimated: m.costEstimated === true }))
        }
        return out
      },
    },

    crew_status: {
      description: "CrowLLM Crew 活动状态：是否开放、奖池、今日免费转盘是否可领、已入账/已用转数、已完成任务、还要真人停留的关注任务、下次重置时间（UTC 日界）。",
      args: { type: "object", properties: { account: ACCOUNT_ARG }, additionalProperties: false },
      async execute(args, ctx = {}) {
        const { acc, accounts } = account(args?.account)
        let status
        try {
          status = await consoleClient.crewStatus({ token: acc?.consoleToken, signal: ctx.abort })
        } catch (error) {
          return { ok: false, error: String(error?.message ?? error) }
        }
        const out = {
          ok: true,
          active: status?.active === true,
          pool: status?.pool ?? null,
          freeModels: status?.free_models?.length ?? 0,
          resetsAt: null,
          bank: null,
          tasks: [],
          pendingVisits: [],
        }
        if (!acc?.consoleToken) {
          out.hint = acc ? NO_CONSOLE : "CrowLLM 未登录（活动状态本身匿名可读）"
          out.accounts = accounts
          return out
        }
        try {
          const wheel = await consoleClient.crewWheel({ token: acc.consoleToken, signal: ctx.abort })
          const bank = wheel?.bank ?? {}
          out.bank = {
            small: { earned: bank?.small?.earned ?? 0, spent: bank?.small?.spent ?? 0 },
            big: { earned: bank?.big?.earned ?? 0, spent: bank?.big?.spent ?? 0 },
            dailyAvailable: bank?.daily?.available === true,
            resetsAt: bank?.daily?.resets_at ?? null,
          }
          out.tasks = (bank?.tasks ?? []).map((t) => t?.key ?? t)
          out.resetsAt = out.bank.resetsAt   // 顶层 resetsAt 此前恒 null（死字段）：从 bank 同步
          out.clicks = wheel?.clicks ?? 0
          out.collected = wheel?.collected ?? 0
          out.thresholds = wheel?.thresholds ?? []
          out.pendingVisits = (status?.platforms ?? []).filter((p) => p?.url && !out.tasks.includes(`follow:${p.name}`)).map((p) => p.name)
        } catch (error) {
          out.wheelError = String(error?.message ?? error)
        }
        return out
      },
    },

    crew_daily: {
      description: "跑一遍 CrowLLM 今日的零成本 Crew 动作（每日免费转盘 → 里程碑转数 → 转帖任务 → 把已入账次数转掉），返回每一步的结果与赢到的赠金。等价于 magpie 的自动签到。",
      args: {
        type: "object",
        properties: {
          max_spins: { type: "integer", description: "本次最多转几次小转盘（1-10，默认 10）", minimum: 1, maximum: 10 },
          account: ACCOUNT_ARG,
        },
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const { acc, accounts } = account(args?.account)
        if (!acc) return noAccount(args?.account, accounts)
        if (!acc.consoleToken) return { ok: false, error: NO_CONSOLE }
        // || 10 会把 0 吞成 10；NaN 才回落默认，小数 floor（schema minimum:1，宿主不强制时也钳住）
        const n = Number(args?.max_spins)
        const maxSpins = Math.floor(Math.min(10, Math.max(1, Number.isFinite(n) ? n : 10)))
        try {
          const result = await runner.run({ token: acc.consoleToken, signal: ctx.abort, maxSpins })
          return { ok: true, ...result, summary: runner.summarize(result, whoOf(acc.auth)) }
        } catch (error) {
          return { ok: false, error: String(error?.message ?? error), status: error?.status ?? 0 }
        }
      },
    },

    quota: {
      description: "CrowLLM 额度：钱包余额、赠金、订阅剩余、最近 5 条消耗记录（需要控制台令牌）。",
      args: {
        type: "object",
        properties: {
          logs: { type: "integer", description: "附带最近几条消耗记录（0-20，默认 5）", minimum: 0, maximum: 20 },
          account: ACCOUNT_ARG,
        },
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const { acc, accounts } = account(args?.account)
        if (!acc) return noAccount(args?.account, accounts)
        if (!acc.consoleToken) return { ok: false, error: NO_CONSOLE }
        const out = { ok: true, quotaPerUsd: QUOTA_PER_UNIT }
        try {
          const [self, subs] = await Promise.all([
            consoleClient.self({ token: acc.consoleToken, signal: ctx.abort }),
            consoleClient.subscriptionSelf({ token: acc.consoleToken, signal: ctx.abort }).catch(() => null),
          ])
          // 缺 quota（data:null/{}）按失败：不谎报 ok:true walletUsd:0（与 usage「未知≠耗尽」同口径）
          if (self?.quota == null || !Number.isFinite(Number(self.quota))) {
            out.ok = false
            out.error = "CrowLLM 控制台返回了空的额度数据（缺 quota），余额按未知处理"
            return out
          }
          out.walletUsd = Math.round(usd(self.quota) * 100) / 100
          out.giftUsd = Math.round(usd(self?.earned_quota) * 100) / 100
          out.group = self?.group ?? ""
          out.subscriptions = (Array.isArray(subs?.subscriptions) ? subs.subscriptions : [])
            .map((x) => x?.subscription)
            .filter(Boolean)
            .map((s) => ({
              plan: s.plan_id,
              status: s.status,
              remainingUsd: Math.round(usd(Math.max(0, Number(s.amount_total ?? 0) - Number(s.amount_used ?? 0))) * 100) / 100,
              endsAt: s.end_time ? new Date(Number(s.end_time) * 1000).toISOString() : null,
            }))
        } catch (error) {
          out.ok = false
          out.error = String(error?.message ?? error)
          return out
        }
        const want = Math.min(20, Math.max(0, Number(args?.logs ?? 5) || 0))
        if (want > 0) {
          try {
            const logs = await consoleClient.logs({ token: acc.consoleToken, signal: ctx.abort })
            const items = Array.isArray(logs?.items) ? logs.items : Array.isArray(logs) ? logs : []
            out.recent = items.slice(0, want).map((l) => ({
              model: l.model_name,
              at: l.created_at ? new Date(Number(l.created_at) * 1000).toISOString() : null,
              tokens: { in: l.prompt_tokens ?? 0, out: l.completion_tokens ?? 0 },
              costUsd: Math.round(usd(l.quota) * 100000) / 100000,
            }))
          } catch (error) {
            out.logsError = String(error?.message ?? error)
          }
        }
        return out
      },
    },

    model_health: {
      description: "CrowLLM 模型健康度：24h 成功率/平均延迟/请求数（定价表），加分组 TTFT/TPS/成功率时序（/api/perf-metrics，匿名可读）。选免费模型前先看这个。",
      args: {
        type: "object",
        properties: { model: { type: "string", description: "模型 id，如 glm-4.7-flash:free" } },
        required: ["model"],
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const model = String(args?.model ?? "").trim()
        if (!model) return { ok: false, error: "要给 model 参数（模型 id）" }
        const live = await catalog.read("")   // 不过滤分组：查任意模型的在架状态都要准
        const entry = catalog.entries(live).find((m) => m.id === model)
        const out = { ok: true, model, inCatalog: Boolean(entry), pricing24h: entry?.health ?? null }
        try {
          const perf = await consoleClient.perfMetrics(model, { signal: ctx.abort })
          // 时序可能很长：每组只留最近 12 个点
          if (perf && typeof perf === "object") {
            // 时序只留最近 12 桶（每桶 1h）：24 桶全量 ~6KB 纯浪费 token，趋势看尾部就够
            out.perf = Object.fromEntries(Object.entries(perf).map(([k, v]) => [
              k,
              k === "groups" && Array.isArray(v)
                ? v.map((g) => (g && Array.isArray(g.series) ? { ...g, series: g.series.slice(-12) } : g))
                : Array.isArray(v) ? v.slice(-12) : v,
            ]))
          } else out.perf = perf ?? null
        } catch (error) {
          out.perfError = String(error?.message ?? error)
        }
        return out
      },
    },

    key: {
      description: "取 CrowLLM 的 sk- API key：优先复用名为 magpie 的有效 key；没有同名时复用其它可用 key，都没有才新建一条（unlimited_quota）。默认打码显示，reveal=true 才给明文。需要控制台令牌。",
      args: {
        type: "object",
        properties: {
          name: { type: "string", description: "要复用/新建的 key 名（默认 magpie，≤50 字符）" },
          reveal: { type: "boolean", description: "true 时返回明文 key（会进入对话上下文，慎用）" },
          account: ACCOUNT_ARG,
        },
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const { acc, accounts } = account(args?.account)
        if (!acc) return noAccount(args?.account, accounts)
        if (!acc.consoleToken) return { ok: false, error: NO_CONSOLE }
        const name = [...String(args?.name ?? "magpie").trim()].slice(0, 50).join("") || "magpie"   // 码点切（不是 UTF-16 码元，避免孤立代理项）；空名会建出无名 key
        try {
          const got = await consoleClient.ensureKey({ token: acc.consoleToken, signal: ctx.abort, name })
          return {
            ok: true,
            name: got.name,
            id: got.id,
            created: got.created,
            key: args?.reveal === true ? got.key : maskKey(got.key),
            note: got.created ? "新建了一条 key" : "复用了已有 key",
          }
        } catch (error) {
          return { ok: false, error: String(error?.message ?? error), status: error?.status ?? 0 }
        }
      },
    },
  }
}

export { money }
