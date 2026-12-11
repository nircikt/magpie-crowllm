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
import { QUOTA_PER_UNIT } from "./provider.mjs"

const MAX_SPINS = 10
const MAX_COLLECTS = 3
const quotaToUsd = (q) => (Number(q) || 0) / QUOTA_PER_UNIT
const usdText = (q) => {
  const v = quotaToUsd(q)
  return `$${v >= 1 ? v.toFixed(2) : v.toFixed(4)}`.replace(/0+$/, "").replace(/\.$/, "")
}

// 一句话总结（检查结果给用户看，≤300 字）
export function summarize(result, who = "CrowLLM") {
  if (!result?.active) return result?.message ?? "Crew 活动未开放"
  // 取消 ≠ 完成：绝不能说「今天没有新的可领项」（模型会据此当天不再重试，daily 静默丢失）
  if (result.outcome === "cancelled") return result.message ?? "已取消：再调一次 crew_daily 继续剩下的"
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
  // deadlineMs：宿主工具 55s 硬限；每跳 console 20s，10 转最坏 200s+。
  // 内部 40s 截止：到点返回 timed_out + 已完成部分，调用方再调一次继续（两段式）。
  async function run({ token, signal, maxSpins = MAX_SPINS, status: preStatus = null, deadlineMs = 40_000 } = {}) {
    // 内部钳制：tools 已钳 1-10，但 _internal.runner 直调（测试/未来调用方）传 100 会转 100 次
    // 0 是合法值（不转），不能被 || 吞成 MAX_SPINS；NaN/负数才回落
    const spinsN = Number(maxSpins)
    maxSpins = Math.floor(Math.min(MAX_SPINS, Math.max(0, Number.isFinite(spinsN) ? spinsN : MAX_SPINS)))
    const stopAt = Date.now() + deadlineMs
    const detail = []
    let credit = 0
    let claimed = 0
    let spins = 0
    let wheel0 = null
    let bank = {}
    const timeUp = () => Date.now() > stopAt
    // 截止信号 + 每跳预算：单跳 console 默认 20s、401 重试最坏 60s，会超宿主 55s 硬限。
    // 到点 abort 所有在途调用，并让任何 await 立刻落定 → 返回 partial（已完成部分已入账）。
    const deadlineCtrl = new AbortController()
    let deadlineReject
    const deadlineRace = new Promise((_, reject) => { deadlineReject = reject })
    const deadlineTimer = setTimeout(() => {
      deadlineCtrl.abort(new Error("crew deadline"))
      deadlineReject(Object.assign(new Error("crew deadline"), { __deadline: true }))
    }, Math.max(0, stopAt - Date.now()))
    const onOuterAbort = () => deadlineCtrl.abort(signal?.reason)
    if (signal?.aborted) deadlineCtrl.abort(signal.reason)
    else if (signal) signal.addEventListener("abort", onOuterAbort, { once: true })
    const callOpts = () => ({ token, signal: deadlineCtrl.signal, timeoutMs: Math.max(1000, stopAt - Date.now()) })
    const bounded = (promise) => Promise.race([promise, deadlineRace])
    const partial = () => ({
      active: true, outcome: "partial", timed_out: true, claimed, credit, creditUsd: quotaToUsd(credit), spins,
      left: Math.max(0, Number(bank?.small?.earned ?? 0) - Number(bank?.small?.spent ?? 0)),
      bank: { small: bank?.small ?? null, daily: bank?.daily ?? null },
      pendingVisits: [], detail,
      message: "时间到：已完成部分动作（结果已入账），再调一次 crew_daily 继续剩下的",
    })
    // detail 不带 bank：10 转 = 10 份完整 bank 副本（数 KB 冗余）；最终结果附一份紧凑 bank
    const brief = (out) => {
      if (!out || typeof out !== "object") return {}
      const { bank: _bank, ...rest } = out
      return rest
    }
    const step = async (name, fn) => {
      try {
        const out = await bounded(fn())
        detail.push({ step: name, ok: true, ...brief(out) })
        return out
      } catch (error) {
        detail.push({ step: name, ok: false, error: String(error?.message ?? error), status: error?.status ?? 0 })
        throw error
      }
    }
    // 非致命步：失败记录后继续下一步（转帖挂了不能把已领的转数漏转）；401、deadline、外层取消是例外。
    // deadline 必须重抛：吞成 null 会让消费点 break 走到最终 return（done/claimed 无 timed_out），
    // 宿主当天不重试 → 剩余转数/未领 daily 静默丢失（外层 catch 把 __deadline 转 partial）。
    // 外层取消同理：soft 吞掉 abort 会让 run 返回 done/claimed，宿主认为今天已查过「无可领项」，
    // 当天不再重试 → 每日奖励静默丢失（0.3.10 修复）。
    const soft = async (name, fn) => {
      try { return await step(name, fn) }
      catch (error) { if (error?.status === 401 || error?.__deadline || signal?.aborted) throw error; return null }
    }

    try {
    const status = preStatus ?? await bounded(consoleClient.crewStatus(callOpts()))
    if (status?.active !== true) {
      return {
        active: false,
        outcome: "inactive",
        message: "CrowLLM 的 Crew 活动当前未开放（active:false），今天没有可领取的每日奖励",
        detail,
        credit: 0,
      }
    }

    if (timeUp()) return partial()
    wheel0 = await bounded(consoleClient.crewWheel(callOpts()))
    bank = wheel0?.bank ?? {}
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
      if (timeUp()) return partial()
      const r = await soft("daily", () => consoleClient.crewDaily(callOpts()))
      if (r?.granted === true) claimed++
      if (r?.bank) bank = r.bank
    } else {
      detail.push({ step: "daily", ok: true, skipped: "今天已领过" })
    }

    // 2) 里程碑换转数。站点 collect 只回 granted:int（bundle 实证，无 bank）：
    // 前端靠 onBankChanged 重拉 wheel；这里必须本地把 earned 加上，否则第 4 步用旧 bank
    // 算 left=0，刚领到的转数全被漏转（0.3.2 之前的真 bug）。collected 也要本地累计。
    let collected = Number(wheel0?.collected ?? 0)
    for (let i = 0; i < MAX_COLLECTS; i++) {
      const clicks = Number(wheel0?.clicks ?? bank?.clicks ?? 0)
      const thresholds = Array.isArray(wheel0?.thresholds) ? wheel0.thresholds : []
      const due = thresholds.filter((t) => Number(t) <= clicks).length - collected
      if (!(due > 0)) break
      if (timeUp()) return partial()
      const r = await soft("collect", () => consoleClient.crewCollect(callOpts()))
      if (!r) break
      const got = Number(r?.granted ?? 0)
      if (!(got > 0)) break
      claimed += got
      collected += got
      if (r?.bank) bank = r.bank
      else bank = { ...bank, small: { ...(bank?.small ?? {}), earned: Number(bank?.small?.earned ?? 0) + got } }
    }

    // 3) 转帖任务（granted:true → 小盘 +1，同样只回 granted，本地补 earned）
    if (status?.repost_url && !tasks.has("repost")) {
      if (timeUp()) return partial()
      const r = await soft("repost", () => consoleClient.crewRepost(callOpts()))
      if (r?.granted === true) {
        claimed++
        if (r?.bank) bank = r.bank
        else bank = { ...bank, small: { ...(bank?.small ?? {}), earned: Number(bank?.small?.earned ?? 0) + 1 } }
      }
    }

    // 4) 把已入账的次数转掉
    let spinAttempted = false
    for (let i = 0; i < maxSpins; i++) {
      const left = Number(bank?.small?.earned ?? 0) - Number(bank?.small?.spent ?? 0)
      if (!(left > 0)) break
      if (timeUp()) return partial()
      spinAttempted = true
      const r = await soft("spin", () => consoleClient.crewSpin("small", callOpts()))
      if (!r) break
      const spin = r?.spin
      if (!spin?.id) break
      spins++
      claimed++
      if (spin.kind === "credit") credit += Number(spin.quota ?? 0)
      if (r?.bank) bank = r.bank
    }
    // 只在【从未尝试】spin 时报「没有次数」：尝试过但失败的已有 ok:false 记录，别再补一条矛盾的 skipped
    if (spins === 0 && !spinAttempted) detail.push({ step: "spin", ok: true, skipped: "没有可用的转盘次数" })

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
      creditUsd: quotaToUsd(credit),
      spins,
      left: finalLeft,
      bank: { small: bank?.small ?? null, daily: bank?.daily ?? null },
      pendingVisits,
      resetsAt: Number(bank?.daily?.resets_at ?? wheel0?.bank?.daily?.resets_at ?? 0) || 0,
      detail,
    }
    } catch (error) {
      if (error?.__deadline) return partial()
      // 外层取消（宿主 55s / 用户主动）：返回 cancelled partial，绝不给 done/claimed 终态
      if (signal?.aborted) return {
        active: true, outcome: "cancelled", timed_out: null, claimed, credit, creditUsd: quotaToUsd(credit), spins,
        left: Math.max(0, Number(bank?.small?.earned ?? 0) - Number(bank?.small?.spent ?? 0)),
        bank: { small: bank?.small ?? null, daily: bank?.daily ?? null },
        pendingVisits: [], detail,
        message: "已取消：已完成部分动作（结果已入账），再调一次 crew_daily 继续剩下的",
      }
      throw error
    } finally {
      clearTimeout(deadlineTimer)
      if (signal) signal.removeEventListener("abort", onOuterAbort)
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
      return { outcome: "failed", message: `读取 CrowLLM 登录态失败：${error?.message ?? error}`, signIn: "kept" }
    }
    const who = whoOf(auth)
    if (!keyOf(auth) && !consoleOf(auth)) {
      return { outcome: "failed", message: "CrowLLM 未登录：先贴 sk- API key 或控制台令牌" }
    }
    const token = consoleOf(auth)
    let status
    try {
      status = await consoleClient.crewStatus({ token, timeoutMs: 10_000 })   // hook 总预算：状态 10s + run 35s < 宿主 55s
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
      result = await runner.run({ token, status, deadlineMs: 35_000 })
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
    // 宿主 checkinOutcomes 不含 "partial"：直传会被强转 failed + credit 清零（已入账奖励报成没领到）。
    // 映射成宿主认的 claimed/done，timedOut 与文案保留，credit 如实报。
    const outcome = result.timed_out ? (result.claimed > 0 ? "claimed" : "done") : result.outcome
    return {
      outcome,
      credit: result.creditUsd ?? quotaToUsd(result.credit),
      ...(result.timed_out ? { timedOut: true } : {}),
      ...(result.resetsAt > 0 ? { until: result.resetsAt * 1000 } : {}),
      message: result.timed_out ? result.message : summarize(result, who),
    }
  }
}
