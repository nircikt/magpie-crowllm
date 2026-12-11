// 额度读取 —— 控制台会话优先（钱包/赠金/订阅），只有 sk- key 时退回 /v1 账单兼容端点
//
// 额度铁律：厂商报了 used 就原样给；厂商没报就省略 used（绝不填 0），改用 balance/display。
// 单位：/api/status 的 quota_per_unit=500000（1 美元 = 500000 quota，实测）
import { apiKeyOf, consoleOf, keyOf, whoOf } from "./auth.mjs"
import { QUOTA_PER_UNIT, API_BASE, USER_AGENT } from "./provider.mjs"

const TIMEOUT_MS = 15_000
// 额度读取缓存（§P4.1/§P4.3）：成功 60s、失败 5s。宿主会频繁拉卡片，别每次都真打两个上游接口
const OK_TTL = 60_000
const FAIL_TTL = 5_000

export const usd = (quota) => (Number(quota) || 0) / QUOTA_PER_UNIT
export const money = (v) => {
  const n = Number(v) || 0
  const digits = Math.abs(n) >= 1 ? 2 : 4
  return `$${n.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "") || "0"}`
}

const ACTIONS = [
  { id: "crew_daily", label: "领取今日 Crew 奖励", labels: { zh: "领取今日 Crew 奖励" }, confirm: "现在跑一遍今日零成本活动（每日转盘 + 里程碑 + 转帖）？", confirms: { zh: "现在跑一遍今日零成本活动（每日转盘 + 里程碑 + 转帖）？" } },
  { id: "spin", label: "转一次小转盘", labels: { zh: "转一次小转盘" }, confirm: "用一次已入账的转盘次数？", confirms: { zh: "用一次已入账的转盘次数？" } },
  { id: "open_crew", label: "打开 Crew 页面", labels: { zh: "打开 Crew 页面" } },
]

export function createUsageReader({ fetchImpl = globalThis.fetch, consoleClient, log = () => {} } = {}) {
  async function viaConsole(auth, options) {
    const token = consoleOf(auth)
    const signal = options?.signal
    const [self, subs] = await Promise.all([
      consoleClient.self({ token, signal }).catch((e) => ({ __error: e })),
      consoleClient.subscriptionSelf({ token, signal }).catch(() => null),
    ])
    if (self?.__error) throw self.__error

    const windows = []
    const wallet = usd(self?.quota)
    windows.push({
      name: "钱包",
      balance: Math.round(wallet * 1000) / 1000,
      unit: "USD",
      display: money(wallet),
      balanceText: `${money(wallet)} 余额`,
    })
    const gift = usd(self?.earned_quota)
    if (gift > 0) {
      windows.push({
        name: "赠金",
        balance: Math.round(gift * 1000) / 1000,
        unit: "USD",
        display: money(gift),
        balanceText: `${money(gift)} 赠金`,
        aside: true,
      })
    }

    const active = (Array.isArray(subs?.subscriptions) ? subs.subscriptions : [])
      .map((x) => x?.subscription)
      .filter((s) => s && s.status === "active" && (Number(s.end_time ?? 0) * 1000 > Date.now()))
      .sort((a, b) => Number(b.amount_total ?? 0) - Number(a.amount_total ?? 0))[0]
    if (active) {
      const limit = usd(active.amount_total)
      const usedAmount = usd(active.amount_used)
      const used = limit > 0 ? Math.min(100, Math.round((usedAmount / limit) * 1000) / 10) : undefined
      windows.push({
        name: active.title || "订阅额度",
        ...(used === undefined ? {} : { used }),
        amount: Math.round(usedAmount * 100) / 100,
        limit: Math.round(limit * 100) / 100,
        unit: "USD",
        resetsAt: Number(active.end_time ?? 0) * 1000 || undefined,
        display: `${money(usedAmount)} / ${money(limit)}`,
      })
    }

    const planName = typeof self?.group === "string" && self.group ? self.group : active?.title ?? ""
    return { plan: planName, user: whoOf(auth), windows, actions: ACTIONS }
  }

  async function viaBillingApi(auth) {
    const key = apiKeyOf(auth)   // 已剔除 Bearer 前缀与不能进 header 的字符
    if (!key) return null
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(new Error("billing timeout")), TIMEOUT_MS)
    try {
      const res = await fetchImpl(`${API_BASE}/dashboard/billing/subscription`, {
        headers: { authorization: `Bearer ${key}`, "user-agent": USER_AGENT, accept: "application/json" },
        signal: ctrl.signal,
      })
      if (!res.ok) return null
      const sub = await res.json().catch(() => null)
      const hard = Number(sub?.hard_limit_usd ?? sub?.system_hard_limit_usd ?? NaN)
      if (!Number.isFinite(hard)) return null
      let usedUsd = NaN
      try {
        const r2 = await fetchImpl(`${API_BASE}/dashboard/billing/usage`, {
          headers: { authorization: `Bearer ${key}`, "user-agent": USER_AGENT, accept: "application/json" },
          signal: ctrl.signal,
        })
        if (r2.ok) {
          const usageBody = await r2.json().catch(() => null)
          const cents = Number(usageBody?.total_usage ?? NaN)
          if (Number.isFinite(cents)) usedUsd = cents / 100
        }
      } catch { /* 用量读不到就只报总额度 */ }
      const remaining = Number.isFinite(usedUsd) ? Math.max(0, hard - usedUsd) : undefined
      return {
        plan: "",
        user: whoOf(auth),
        windows: [{
          name: "总额度",
          ...(Number.isFinite(remaining) && hard > 0 ? { used: Math.min(100, Math.round((1 - remaining / hard) * 1000) / 10) } : {}),
          ...(Number.isFinite(remaining) ? { balance: Math.round(remaining * 100) / 100, unit: "USD", display: money(remaining) } : { display: money(hard) }),
          ...(Number.isFinite(hard) ? { limit: Math.round(hard * 100) / 100 } : {}),
        }],
        actions: ACTIONS,
      }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  let cachedAt = 0
  let cachedBy = ""
  let cachedValue = null
  let failedAt = 0

  return {
    async read(getAuth, _provider, options = {}) {
      const auth = await getAuth()
      if (consoleOf(auth)) {
        const who = whoOf(auth)
        const now = Date.now()
        if (cachedValue && cachedBy === who && now - cachedAt < OK_TTL) return cachedValue
        // 刚失败过：别再打站点（但 401 必须立刻反映）
        if (cachedValue && cachedBy === who && failedAt && now - failedAt < FAIL_TTL) return cachedValue
        try {
          const value = await viaConsole(auth, options)
          cachedValue = value
          cachedAt = now
          cachedBy = who
          failedAt = 0
          return value
        } catch (error) {
          if (error?.status !== 401) failedAt = now
          if (error?.status === 401) {
            // 控制台令牌过期 ≠ sk- key 失效：保留账号，只提示重新贴令牌
            return {
              plan: "",
              user: whoOf(auth),
              windows: [],
              error: "控制台会话已过期：sk- key 仍可用（聊天不受影响）。在 magpie 里重新登录一次「刷新 Cookie」方式即可恢复额度与签到（15 分钟的令牌会反复过期，别用那个）",
              signIn: "kept",
              actions: ACTIONS,
            }
          }
          log(`usage console failed: ${error?.message ?? error}`)
          // 网络/5xx：保留上次窗口，别把卡片清空，也别判账号掉线
          const why = String(error?.message ?? error)
          return {
            plan: cachedValue?.plan ?? "",
            user: whoOf(auth),
            windows: cachedValue?.windows ?? [],
            error: `CrowLLM 控制台暂时不可达（${why}）：下面可能是上次的数据`,
            signIn: "kept",
            actions: ACTIONS,
          }
        }
      }
      // 账号里的 key 本身不成立（粘进中文/换行之类）时别把话说成「只有 sk- key」
      if (keyOf(auth) && !apiKeyOf(auth)) {
        return {
          plan: "",
          user: whoOf(auth),
          windows: [],
          error: "账号里的 key 不是一个合法的 API key（含中文/空格/换行？）：重新登录一次，只复制 key 本身（sk-…）或控制台令牌",
          actions: ACTIONS,
        }
      }
      const billing = await viaBillingApi(auth)
      if (billing) return billing
      return {
        plan: "",
        user: whoOf(auth),
        windows: [],
        error: "这个账号只登录了 sk- key（聊天可用）：Crew 领奖与控制台额度需要控制台令牌。一键拿法见插件 docs/console-token.md（书签点一下就出令牌），或在 DevTools 里抄 /api/user/* 请求的 Bearer",
        actions: ACTIONS,
      }
    },
  }
}
