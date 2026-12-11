// Crew 活动（CrowLLM 的「签到」真身）—— 每日零成本动作一键跑完
//
// 站点没有传统签到（/api/status 的 checkin_enabled:false，bundle 里也不调用 /api/user/checkin），
// 每日可白拿的东西全在 crew：
//   1) POST /api/crew/wheel/daily      每日 1 次免费小转盘（UTC 日界重置）
//   2) POST /api/crew/wheel/spin       把已入账的次数转掉（不扣额度，只扣 spent）
//   3) POST /api/crew/wheel/collect    点击里程碑换转数
//   4) POST /api/crew/task/repost      转帖任务（repost_url 非空且任务未完成时）
//   5) POST /api/crew/visit + redeem   关注任务：必须真人停留 visit_dwell_seconds（≈120s），不自动做
//
// 所有动作都要控制台会话（access_token）；只有 sk- key 的账号如实返回 ineligible。
import { consoleOf, keyOf, whoOf } from "./auth.mjs"

const MAX_SPINS = 10
const MAX_COLLECTS = 3
const DEFAULT_CREDIT = 500_000   // 一次小转盘最低奖（$1）

const quotaToUsd = (q) => (Number(q) || 0) / 500_000
const usdText = (q) => {
  const v = quotaToUsd(q)
  return `$${v >= 1 ? v.toFixed(2) : v.toFixed(4)}`.replace(/0+$/, "").replace(/\.$/, "")
}

// 一句话总结（检查结果给用户看，≤300 字）
export function summarize(result, who = "CrowLLM") {
  if (!result?.active) return result?.message ?? "Crew 活动未开放"
  const won = result.credit > 0 ? `，赢到 ${usdText(result.credit)} 赠金` : ""
  const left = result.left > 0 ? `，还剩 ${result.left} 次可转` : ""
  const visits = result.pendingVisits?.length
    ? `；还有 ${result.pendingVisits.length} 个关注任务要真人停留（${result.pendingVisits.slice(0, 4).join("/")}${result.pendingVisits.length > 4 ? "…" : ""}）`
    : ""
  const head = result.claimed > 0 ? `${who}：今日领到 ${result.claimed} 份奖励${won}` : `${who}：今天没有新的可领项`
  return `${head}${left}${visits}`
}

export function createCrewRunner({ consoleClient, log = () => {} } = {}) {
  // 跑一遍今日动作；返回结构化结果（checkin hook 与 tools 共用）
  async function run({ token, signal, maxSpins = MAX_SPINS } = {}) {
    const detail = []
    let credit = 0
    let claimed = 0
    const step = async (name, fn) => {
      try {
        const out = await fn()
        detail.push({ step: name, ok: true, ...(out ?? {}) })
        return out
      } catch (error) {
        detail.push({ step: name, ok: false, error: String(error?.message ?? error), status: error?.status ?? 0 })
        throw error
      }
    }

    const status = await consoleClient.crewStatus({ token, signal })
    if (status?.active !== true) {
      return {
        active: false,
        outcome: "inactive",
        message: "CrowLLM 的 Crew 活动当前未开放（active:false），今天没有可领取的每日奖励",
        detail,
        credit: 0,
      }
    }

    const wheel0 = await consoleClient.crewWheel({ token, signal })
    let bank = wheel0?.bank ?? {}
    const tasks = new Set((bank?.tasks ?? wheel0?.wheel?.bank?.tasks ?? []).map((t) => t?.key ?? t))
    detail.push({
      step: "wheel",
      ok: true,
      small: { earned: bank?.small?.earned ?? 0, spent: bank?.small?.spent ?? 0 },
      daily: bank?.daily ?? null,
      tasks: [...tasks],
    })

    // 1) 每日免费
    if (bank?.daily?.available === true) {
      const r = await step("daily", () => consoleClient.crewDaily({ token, signal }))
      if (r?.granted === true) claimed++
      if (r?.bank) bank = r.bank
    } else {
      detail.push({ step: "daily", ok: true, skipped: "今天已领过" })
    }

    // 2) 里程碑换转数
    for (let i = 0; i < MAX_COLLECTS; i++) {
      const clicks = Number(wheel0?.clicks ?? bank?.clicks ?? 0)
      const collected = Number(wheel0?.collected ?? 0)
      const thresholds = Array.isArray(wheel0?.thresholds) ? wheel0.thresholds : []
      const due = thresholds.filter((t) => Number(t) <= clicks).length - collected
      if (!(due > 0)) break
      const r = await step("collect", () => consoleClient.crewCollect({ token, signal }))
      const got = Number(r?.granted ?? 0)
      if (!(got > 0)) break
      claimed += got
    }

    // 3) 转帖任务
    if (status?.repost_url && !tasks.has("repost")) {
      const r = await step("repost", () => consoleClient.crewRepost({ token, signal }))
      if (r?.granted === true) claimed++
    }

    // 4) 把已入账的次数转掉
    let spins = 0
    for (let i = 0; i < maxSpins; i++) {
      const left = Number(bank?.small?.earned ?? 0) - Number(bank?.small?.spent ?? 0)
      if (!(left > 0)) break
      const r = await step("spin", () => consoleClient.crewSpin("small", { token, signal }))
      const spin = r?.spin
      if (!spin?.id) break
      spins++
      claimed++
      if (spin.kind === "credit") credit += Number(spin.quota ?? 0)
      if (r?.bank) bank = r.bank
    }
    if (spins === 0) detail.push({ step: "spin", ok: true, skipped: "没有可用的转盘次数" })

    // 5) 关注任务（只能真人做）
    const pendingVisits = (status?.platforms ?? [])
      .filter((p) => p && p.url && !tasks.has(`follow:${p.name}`))
      .map((p) => p.name)

    const finalLeft = Math.max(0, Number(bank?.small?.earned ?? 0) - Number(bank?.small?.spent ?? 0))
    return {
      active: true,
      outcome: claimed > 0 || credit > 0 ? "claimed" : "done",
      claimed,
      credit,
      spins,
      left: finalLeft,
      pendingVisits,
      resetsAt: Number(bank?.daily?.resets_at ?? wheel0?.bank?.daily?.resets_at ?? 0) || 0,
      detail,
    }
  }

  return { run, summarize, usdText }
}

export function createCheckinHook({ consoleClient, runner, log = () => {} } = {}) {
  return async function checkin(getAuth) {
    let auth
    try {
      auth = await getAuth()
    } catch (error) {
      return { outcome: "failed", message: `读取 CrowLLM 登录态失败：${error?.message ?? error}`, signIn: "expired" }
    }
    const who = whoOf(auth)
    if (!keyOf(auth) && !consoleOf(auth)) {
      return { outcome: "failed", message: "CrowLLM 未登录：先贴 sk- API key 或控制台令牌" }
    }
    const token = consoleOf(auth)
    let status
    try {
      status = await consoleClient.crewStatus({ token })
    } catch (error) {
      return { outcome: "failed", message: `读 Crew 状态失败：${error?.message ?? error}` }
    }
    if (status?.active !== true) {
      return {
        outcome: "inactive",
        message: `${who}：CrowLLM 的 Crew 活动当前未开放（active:false），今天没有可领取的每日奖励`,
      }
    }
    if (!token) {
      return {
        outcome: "ineligible",
        message: `${who}：只有 sk- key，无法参加 Crew 活动。到 crowllm.com 登录后复制控制台令牌，用「控制台令牌」方式再登录一次即可自动签到`,
      }
    }
    let result
    try {
      result = await runner.run({ token })
    } catch (error) {
      if (error?.status === 401) {
        return {
          outcome: "failed",
          message: "控制台令牌已过期（sk- key 仍可用）：在 magpie 里用「控制台令牌」方式重新登录一次",
          signIn: "kept",
        }
      }
      log(`crew run failed: ${error?.message ?? error}`)
      return { outcome: "failed", message: `Crew 动作失败：${error?.message ?? error}` }
    }
    return {
      outcome: result.outcome,
      credit: result.credit,
      ...(result.resetsAt > 0 ? { until: result.resetsAt * 1000 } : {}),
      message: summarize(result, who),
    }
  }
}
