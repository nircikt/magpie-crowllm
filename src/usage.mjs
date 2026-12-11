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

export function createUsageReader({ fetchImpl = globalThis.fetch, consoleClient, log = () => {}, actionsEnabled = true } = {}) {
  // 订阅极少变：单独 10 分钟缓存，把控制台路径的 2 次/60s 降到 1 次/60s
  let subsCache = { at: 0, by: "", value: null, has: false }   // has：查过但无订阅（data:null）也要命中，否则免费账号每 60s 白打一次（0.3.10）
  // sk-only 账单路径也缓存（此前每次卡片刷新打 2 个端点）
  let billingCache = { at: 0, by: "", value: null, failedAt: 0 }
  async function viaConsole(auth, options) {
    const token = consoleOf(auth)
    const signal = options?.signal
    const who = whoOf(auth)
    const now = Date.now()
    // 订阅缓存按账号隔离：失败回退绝不返回【别的账号】的订阅（串卡会误判 broke）
    let subsOk = false
    const subsP = subsCache.has && subsCache.by === who && now - subsCache.at < 600_000
      ? Promise.resolve(subsCache.value).then((v) => { subsOk = !!(v && typeof v === "object"); return v })
      : consoleClient.subscriptionSelf({ token, signal })
        .then((v) => { subsOk = !!(v && typeof v === "object"); subsCache = { at: Date.now(), by: who, value: v, has: true }; return v })   // data:null ≠ 有订阅
        .catch(() => { subsOk = subsCache.has && subsCache.by === who && subsCache.value != null; return subsOk ? subsCache.value : null })
    const [self, subs] = await Promise.all([
      consoleClient.self({ token, signal }).catch((e) => ({ __error: e })),
      subsP,
    ])
    if (self?.__error) throw self.__error
    // success:true 但 data:null / 缺 quota 字段（data:{} 或 {group:"free"}）是异常空数据：
    // 按失败走（回退旧值/报错），绝不判「钱包 0 = 耗尽」（未知 ≠ 0，误报 used:100 会把账号排到队尾）
    if (!self || typeof self !== "object" || self.quota == null || !Number.isFinite(Number(self.quota)))
      throw new Error("CrowLLM 控制台返回了空的 self 数据（缺 quota，额度按未知处理）")

    const windows = []
    const wallet = usd(self?.quota)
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
    // 厂商明确报「钱包 0 + 赠金 0 + 无有效订阅」= 耗尽：给 used:100 让路由排后。
    // 订阅没拿到（5xx/超时）≠ 没有订阅 —— 纯订阅账号会被误判耗尽排到队尾（未知 ≠ 0）。
    const broke = subsOk && wallet === 0 && gift === 0 && !active
    windows.push({
      name: "钱包",
      ...(broke ? { used: 100 } : {}),
      balance: Math.round(wallet * 1000) / 1000,
      unit: "USD",
      display: money(wallet),
      balanceText: `${money(wallet)} 余额`,
    })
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

  async function viaBillingApi(auth, signal = null) {
    const key = apiKeyOf(auth)   // 已剔除 Bearer 前缀与不能进 header 的字符
    if (!key) return null
    const ctrl = new AbortController()
    // 调用方 signal 联动（B7）：此前 billing 端点挂死时 abort 被无视，read 白等满 TIMEOUT_MS。
    // 先接线再查 .aborted，覆盖「调用方已取消」的竞态窗口。
    const onOuterAbort = () => ctrl.abort(signal?.reason)
    if (signal?.aborted) ctrl.abort(signal.reason)
    else if (signal) signal.addEventListener("abort", onOuterAbort, { once: true })
    // 宿主 fetchImpl 可能吞 AbortSignal：race 兜底，别让账单读取永久挂死。
    // guard 要同时对 timer 超时与 ctrl 被 abort（外层 signal 联动/先检）落定——
    // 只靠 timer 的话，外层 abort 只 abort 了 signal，fetchImpl 吞信号时 race 仍等满超时。
    let timerReject
    const guard = new Promise((_, reject) => { timerReject = reject })
    const onCtrlAbort = () => timerReject(Object.assign(new Error("billing aborted"), { __aborted: true }))
    // 不在这里同步调 onCtrlAbort()：signal 已 abort 时 guard 会先于 Promise.race 挂 handler 前
    // reject → unhandledRejection。已 abort 由下方 `if (ctrl.signal.aborted) throw` 兜底。
    ctrl.signal.addEventListener("abort", onCtrlAbort, { once: true })
    const timer = setTimeout(() => { ctrl.abort(new Error("billing timeout")); timerReject(new Error("billing timeout")) }, TIMEOUT_MS)
    try {
      if (ctrl.signal.aborted) throw new Error("billing aborted")
      const res = await Promise.race([
        fetchImpl(`${API_BASE}/dashboard/billing/subscription`, {
          headers: { authorization: `Bearer ${key}`, "user-agent": USER_AGENT, accept: "application/json" },
          signal: ctrl.signal,
        }),
        guard,
      ])
      if (!res.ok) return null
      const sub = await Promise.race([res.json(), guard]).catch(() => null)
      const hard = Number(sub?.hard_limit_usd ?? sub?.system_hard_limit_usd ?? NaN)
      if (!Number.isFinite(hard)) return null
      return {
        plan: "",
        user: whoOf(auth),
        windows: [{
          name: "sk-key 账单",
          balance: Math.round(hard * 100) / 100,
          unit: "USD",
          display: `≈${money(hard)}`,
          balanceText: `≈${money(hard)}（new-api 账单端点口径含糊，精确额度用控制台登录）`,
          aside: true,   // 不参与路由排序：语义未证实的数绝不驱动 used
        }],
        actions: ACTIONS,
      }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      ctrl.signal.removeEventListener("abort", onCtrlAbort)
      if (signal) signal.removeEventListener("abort", onOuterAbort)
    }
  }

  let cachedAt = 0
  let cachedBy = ""
  let cachedValue = null
  let failedAt = 0
  let failedBy = ""
  // 并发卡片刷新去重（catalog/group/key 都有 inflight，usage 此前没有：3 并发 = 3 次上游）
  const consoleInflight = new Map()
  const billingPromises = new Map()   // billing 路径同款按 who 去重（0.3.10，补 0.3.4 只做了 console 半边的欠账）

  async function readInner(getAuth, _provider, options = {}) {
      const auth = await getAuth()
      if (consoleOf(auth)) {
        const who = whoOf(auth)
        const now = Date.now()
        if (cachedValue && cachedBy === who && now - cachedAt < OK_TTL) return cachedValue
        // 刚失败过：别再打站点（但 401 必须立刻反映）。冷启动无旧值也要节流，
        // 否则站点不可达期间每次卡片刷新都真打两个上游接口（FAIL_TTL 形同虚设）。
        if (failedBy === who && failedAt && now - failedAt < FAIL_TTL) {
          if (cachedValue && cachedBy === who) return cachedValue
          return { plan: "", user: who, windows: [], error: "CrowLLM 控制台暂时不可达（刚才失败过，5 秒内不重试）", signIn: "kept", actions: ACTIONS }
        }
        if (consoleInflight.has(who)) return consoleInflight.get(who)
        const p = (async () => {
        try {
          // 共享 inflight 不带调用方 signal（session.accessToken 同款）：一个卡片卸载取消，
          // 不该让并发的另一个调用方拿到 aborted，更不该把 aborted 记成失败节流 5s
          const value = await viaConsole(auth, { ...options, signal: undefined })
          cachedValue = value
          cachedAt = Date.now()
          cachedBy = who
          failedAt = 0
          return value
        } catch (error) {
          if (error?.status !== 401 && !/abort|cancel/i.test(String(error?.message ?? ""))) { failedAt = Date.now(); failedBy = who }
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
          // 网络/5xx：保留上次窗口，别把卡片清空，也别判账号掉线。
          // 跨账号隔离：缓存可能是【别的账号】的，B 的卡片绝不显示 A 的余额
          const stale = cachedBy === who ? cachedValue : null
          const why = String(error?.message ?? error)
          return {
            plan: stale?.plan ?? "",
            user: whoOf(auth),
            windows: stale?.windows ?? [],
            error: `CrowLLM 控制台暂时不可达（${why}）：下面可能是上次的数据`,
            signIn: "kept",
            actions: ACTIONS,
          }
        } finally { consoleInflight.delete(who) }
        })()
        consoleInflight.set(who, p)
        return p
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
      const who = whoOf(auth)
      const now = Date.now()
      if (billingCache.value && billingCache.by === who && now - billingCache.at < OK_TTL) return billingCache.value
      // 冷启动失败也节流（此前守卫要求必须有旧值，首次失败后每次刷新都真打站点）
      if (billingCache.by === who && billingCache.failedAt && now - billingCache.failedAt < FAIL_TTL) {
        return billingCache.value ?? {
          plan: "", user: who, windows: [],
          error: "CrowLLM 账单端点暂时不可达（刚才失败过，5 秒内不重试）：聊天不受影响（sk- key 与控制台独立）",
          actions: ACTIONS,
        }
      }
      const billingInflight = billingPromises.get(who)
      if (billingInflight) {
        // 搭车方：自己的 signal 取消只摘自己的 listener（B7 响应取消），
        // 绝不写 failedAt —— 发起方的成败由它自己的 promise 记账��一个卡片卸载不该毒化全员（0.3.10）
        const s = options?.signal
        if (!s) return billingInflight
        let off
        try {
          return await Promise.race([billingInflight, new Promise((_, rej) => {
            off = () => rej(Object.assign(new Error("billing aborted"), { __aborted: true }))
            if (s.aborted) off(); else s.addEventListener("abort", off, { once: true })
          })])
        } catch {
          return { plan: "", user: whoOf(auth), windows: [], error: "CrowLLM 额度读取已取消", actions: ACTIONS }
        } finally { if (off) s.removeEventListener("abort", off) }
      }
      // 发起方：带自己的 signal（B7 契约：abort 立刻落定，不白等满 15s）；
      // 记账全部在发起方 promise 内完成 → 搭车方取消结构上不可能污染节流（0.3.10 取代 0.3.9 的事后 cancelled 检查）
      let settle
      const p = new Promise((r) => { settle = r })
      billingPromises.set(who, p)
      try {
        const billing = await viaBillingApi(auth, options?.signal ?? null)
        // 缓存锚点取【完成时刻】：viaBillingApi 最坏可挂 15s，用请求起点的 now 会让 5s 的
        // FAIL_TTL 在等待期间就过期、60s 的 OK_TTL 实际只剩 45s（实测两次慢失败连打 2 次上游）
        const doneAt = Date.now()
        if (billing) {
          billingCache = { at: doneAt, by: who, value: billing, failedAt: 0 }
          settle(billing)
          return billing
        }
        const aborted = !!options?.signal?.aborted
        if (!aborted) {
          // 失败时只保留【本账号】的旧值；把 A 的 value 挂到 B 名下 = 两条路径串账号
          billingCache = billingCache.by === who
            ? { ...billingCache, failedAt: doneAt }
            : { at: 0, by: who, value: null, failedAt: doneAt }
        }
        const stale = billingCache.by === who ? billingCache.value : null
        const out = {
          plan: stale?.plan ?? "",
          user: whoOf(auth),
          windows: stale?.windows ?? [],
          error: aborted ? "CrowLLM 额度读取已取消" : "这个账号只登录了 sk- key（聊天可用）：Crew 领奖与控制台额度需要控制台令牌。一键拿法见插件 docs/console-token.md（书签点一下就出令牌），或在 DevTools 里抄 /api/user/* 请求的 Bearer",
          actions: ACTIONS,
        }
        settle(out)
        return out
      } catch (error) {
        // 绝不 reject 无人 await 的共享 promise（unhandledRejection 会崩宿主进程）：
        // viaBillingApi 本身从不抛，这里只兜底未来改动；发起方与搭车方都拿错误卡
        const errCard = { plan: "", user: whoOf(auth), windows: [], error: `CrowLLM 账单读取失败：${String(error?.message ?? error)}`, signIn: "kept", actions: ACTIONS }
        settle(errCard)
        return errCard
      } finally {
        billingPromises.delete(who)
      }
  }

  return {
    async read(getAuth, provider, options = {}) {
      const out = await readInner(getAuth, provider, options)
      // 契约：magpie.cardActions===true 才声明按钮（老宿主不认就是死按钮）
      if (!actionsEnabled && out && typeof out === "object") delete out.actions
      return out
    },
  }
}
