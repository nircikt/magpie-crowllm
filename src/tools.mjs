// 工具集 —— 让任何 agent 在对话里查账号、领今日奖励、看额度、拿 key
//
// 凭据来源：magpie 的 plugin-auth.json（与插件自己请求用同一份记录）。
// 只读记录，不写；写凭据永远由登录/续期负责。
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

import { PROVIDER, consoleOf, keyOf, maskKey, whoOf } from "./auth.mjs"
import { money, usd } from "./usage.mjs"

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

const NO_CONSOLE =
  "这个账号只有 sk- key：读额度、领 Crew 奖励、管理 key 都需要控制台令牌。到 crowllm.com 登录 → DevTools → Network 里任取一条 /api/* 请求 → 复制 Authorization 的 Bearer 值 → 在 magpie 里用「控制台令牌」方式再登录一次"

export function createTools({ consoleClient, catalog, runner, storePath = DEFAULT_STORE, log = () => {} } = {}) {
  function account() {
    const store = readStore(storePath)
    const rec = currentAccount(store)
    return rec ? { auth: rec.auth, accountKey: rec.key, key: keyOf(rec.auth), consoleToken: consoleOf(rec.auth) } : null
  }

  return {
    status: {
      description: "查看当前 CrowLLM 账号：登录方式、sk- key（打码）、是否有控制台令牌、分组、钱包余额、模型数量、定价版本。",
      args: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        const acc = account()
        if (!acc) return JSON.stringify({ signedIn: false, site: "https://crowllm.com", hint: "在 magpie 里登录 CrowLLM：贴 sk- key，或用「控制台令牌」方式一次性自动建 key" })
        const meta = catalog.meta()
        const out = {
          signedIn: true,
          site: "https://crowllm.com",
          account: `crowllm#${whoOf(acc.auth)}`,
          who: whoOf(acc.auth),
          apiKey: maskKey(acc.key),
          hasConsoleToken: Boolean(acc.consoleToken),
          group: acc.auth?.metadata?.user?.group ?? "",
          models: meta.count,
          pricingVersion: meta.pricingVersion || "",
        }
        if (acc.consoleToken) {
          try {
            const self = await consoleClient.self({ token: acc.consoleToken })
            out.walletUsd = Math.round(usd(self?.quota) * 100) / 100
            out.giftUsd = Math.round(usd(self?.earned_quota) * 100) / 100
            out.group = self?.group ?? out.group
          } catch (error) {
            out.consoleError = String(error?.message ?? error)
          }
        }
        return JSON.stringify(out)
      },
    },

    free_models: {
      description: "列出 CrowLLM 的免费货架（价格 0 且在 free 分组），含上下文长度与是否支持工具调用；include_paid=true 时附上前 N 个付费模型。",
      args: {
        type: "object",
        properties: {
          include_paid: { type: "boolean", description: "同时列出付费模型（最多 40 条）" },
        },
        additionalProperties: false,
      },
      async execute(args) {
        const live = await catalog.read()
        const rows = catalog.entries(live)
        const free = rows.filter((m) => m.free).map((m) => ({
          id: m.id,
          context: m.limit?.context ?? null,
          output: m.limit?.output ?? null,
          toolcall: m.capabilities?.toolcall ?? true,
          input: m.modalities?.input ?? ["text"],
        }))
        const out = { count: free.length, free, source: catalog.meta() }
        if (args?.include_paid === true) {
          out.paid = rows.filter((m) => !m.free).slice(0, 40).map((m) => ({ id: m.id, cost: m.cost ?? null }))
        }
        return JSON.stringify(out)
      },
    },

    crew_status: {
      description: "CrowLLM Crew 活动状态：是否开放、奖池、今日免费转盘是否可领、已入账/已用转数、已完成任务、还要真人停留的关注任务、下次重置时间（UTC 日界）。",
      args: { type: "object", properties: {}, additionalProperties: false },
      async execute() {
        const acc = account()
        let status
        try {
          status = await consoleClient.crewStatus({ token: acc?.consoleToken })
        } catch (error) {
          return JSON.stringify({ ok: false, error: String(error?.message ?? error) })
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
          out.hint = NO_CONSOLE
          return JSON.stringify(out, null, 2)
        }
        try {
          const wheel = await consoleClient.crewWheel({ token: acc.consoleToken })
          const bank = wheel?.bank ?? {}
          out.bank = {
            small: { earned: bank?.small?.earned ?? 0, spent: bank?.small?.spent ?? 0 },
            big: { earned: bank?.big?.earned ?? 0, spent: bank?.big?.spent ?? 0 },
            dailyAvailable: bank?.daily?.available === true,
            resetsAt: bank?.daily?.resets_at ?? null,
          }
          out.tasks = (bank?.tasks ?? []).map((t) => t?.key ?? t)
          out.clicks = wheel?.clicks ?? 0
          out.collected = wheel?.collected ?? 0
          out.thresholds = wheel?.thresholds ?? []
          out.pendingVisits = (status?.platforms ?? []).filter((p) => p?.url && !out.tasks.includes(`follow:${p.name}`)).map((p) => p.name)
        } catch (error) {
          out.wheelError = String(error?.message ?? error)
        }
        return JSON.stringify(out, null, 2)
      },
    },

    crew_daily: {
      description: "跑一遍 CrowLLM 今日的零成本 Crew 动作（每日免费转盘 → 里程碑转数 → 转帖任务 → 把已入账次数转掉），返回每一步的结果与赢到的赠金。等价于 magpie 的自动签到。",
      args: {
        type: "object",
        properties: {
          max_spins: { type: "integer", description: "本次最多转几次小转盘（1-10，默认 10）", minimum: 1, maximum: 10 },
        },
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const acc = account()
        if (!acc) return JSON.stringify({ ok: false, error: "CrowLLM 未登录" })
        if (!acc.consoleToken) return JSON.stringify({ ok: false, error: NO_CONSOLE })
        const maxSpins = Math.min(10, Math.max(1, Number(args?.max_spins ?? 10) || 10))
        try {
          const result = await runner.run({ token: acc.consoleToken, signal: ctx.abort, maxSpins })
          return JSON.stringify({ ok: true, ...result, summary: runner.summarize(result, whoOf(acc.auth)) }, null, 2)
        } catch (error) {
          return JSON.stringify({ ok: false, error: String(error?.message ?? error), status: error?.status ?? 0 })
        }
      },
    },

    quota: {
      description: "CrowLLM 额度：钱包余额、赠金、订阅剩余、最近 5 条消耗记录（需要控制台令牌）。",
      args: {
        type: "object",
        properties: {
          logs: { type: "integer", description: "附带最近几条消耗记录（0-20，默认 5）", minimum: 0, maximum: 20 },
        },
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const acc = account()
        if (!acc) return JSON.stringify({ ok: false, error: "CrowLLM 未登录" })
        if (!acc.consoleToken) return JSON.stringify({ ok: false, error: NO_CONSOLE })
        const out = { ok: true, quotaPerUsd: 500_000 }
        try {
          const [self, subs] = await Promise.all([
            consoleClient.self({ token: acc.consoleToken, signal: ctx.abort }),
            consoleClient.subscriptionSelf({ token: acc.consoleToken, signal: ctx.abort }).catch(() => null),
          ])
          out.walletUsd = Math.round(usd(self?.quota) * 100) / 100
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
          return JSON.stringify(out)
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
        return JSON.stringify(out)
      },
    },

    key: {
      description: "取 CrowLLM 的 sk- API key：优先复用名为 magpie 的有效 key，没有就新建一条（unlimited_quota）。默认打码显示，reveal=true 才给明文。需要控制台令牌。",
      args: {
        type: "object",
        properties: {
          name: { type: "string", description: "要复用/新建的 key 名（默认 magpie，≤50 字符）" },
          reveal: { type: "boolean", description: "true 时返回明文 key（会进入对话上下文，慎用）" },
        },
        additionalProperties: false,
      },
      async execute(args, ctx = {}) {
        const acc = account()
        if (!acc) return JSON.stringify({ ok: false, error: "CrowLLM 未登录" })
        if (!acc.consoleToken) return JSON.stringify({ ok: false, error: NO_CONSOLE })
        const name = String(args?.name ?? "magpie").slice(0, 50)
        try {
          const got = await consoleClient.ensureKey({ token: acc.consoleToken, signal: ctx.abort, name })
          return JSON.stringify({
            ok: true,
            name: got.name,
            id: got.id,
            created: got.created,
            key: args?.reveal === true ? got.key : maskKey(got.key),
            note: got.created ? "新建了一条 key" : "复用了已有 key",
          })
        } catch (error) {
          return JSON.stringify({ ok: false, error: String(error?.message ?? error), status: error?.status ?? 0 })
        }
      },
    },
  }
}

export { money }
