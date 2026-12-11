// CrowLLM 控制台 API（/api/*）客户端 —— 用浏览器会话的 access_token（Bearer）
//
// 站点鉴权的真身（re/crowllm/notes/auth.md）：
//   · 持久凭据是 HttpOnly Cookie `new_api_refresh`（Path=/api/user/auth），access_token 只在页面内存里
//   · 所以插件能拿到的「控制台会话」只有用户从 DevTools 复制出来的 access_token（有效期见 access_expires_at）
//   · 所有 /api/* 都需要 `Authorization: Bearer <access_token>`；响应信封 {success, message, data}
//
// 这个客户端只做三件事：读账号/额度、管理 sk- API key、跑 crew 活动（转盘/领取）。
import { ConsoleError } from "./errors.mjs"

const TIMEOUT_MS = 20_000
import { USER_AGENT } from "./provider.mjs"

export function createConsole({ fetchImpl = globalThis.fetch, base = "https://crowllm.com", tokenProvider = null, timeoutMs = TIMEOUT_MS } = {}) {
  async function attempt(method, path, { token, body, signal, timeoutMs: perCall = timeoutMs } = {}) {
    // 预先 abort：立刻落定，别等超时（监听器挂在已 abort 的 signal 上永不触发）
    if (signal?.aborted) throw new ConsoleError(0, `CrowLLM 控制台调用已取消：${signal.reason?.message ?? "aborted"}`)
    const headers = { "content-type": "application/json", "user-agent": USER_AGENT, "cache-control": "no-store" }
    if (token) headers.authorization = `Bearer ${token}`
    const ctrl = new AbortController()
    const onAbort = () => ctrl.abort(signal?.reason)
    if (signal) signal.addEventListener("abort", onAbort, { once: true })
    // ��主 fetchImpl 可能吞 AbortSignal（relay 同款防御）：超时不能只靠 abort 生效，
    // 必须 Promise.race 兜底，否则上游挂死时这里永久不落地，吊死目录/额度/签到。
    let timerReject
    const guard = new Promise((_, reject) => { timerReject = reject })
    const timer = setTimeout(() => {
      ctrl.abort(new Error("console timeout"))
      timerReject(new Error("console timeout"))
    }, perCall)
    let res
    let text = ""
    try {
      res = await Promise.race([
        fetchImpl(base + path, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: ctrl.signal,
        }),
        guard,
      ])
      // body 读取也在同一超时里：headers 到了 body 挂死不能无限等（P1 实测复现）
      text = await Promise.race([res.text(), guard])   // 不吞错：abort/断流要传播到 catch
    } catch (error) {
      throw new ConsoleError(0, `CrowLLM 控制台不可达：${error?.message ?? error}`)
    } finally {
      clearTimeout(timer)
      if (signal) signal.removeEventListener("abort", onAbort)
    }
    let payload = null
    try { payload = text ? JSON.parse(text) : null } catch { payload = null }
    if (!res.ok) {
      const message = payload?.message || payload?.error?.message || `CrowLLM ${res.status}`
      throw new ConsoleError(res.status, message, { code: String(payload?.code ?? ""), body: payload })
    }
    // /api/* 信封：{success, message, data}；success:false 也是失败
    if (payload && typeof payload.success === "boolean") {
      if (!payload.success) {
        const code = String(payload.code ?? "")
        // 站点会用 200 信封说认证失败：归一 401，call() 的刷新重试与上层「重新登录」提示才生效
        throw new ConsoleError(code === "AUTH_UNAUTHORIZED" ? 401 : res.status, payload.message || payload.code || "CrowLLM 拒绝了这次请求", {
          code,
          body: payload,
        })
      }
      return payload.data
    }
    return payload
  }

  // call：调用方给了 token（= 声明要用控制台会话）时，先换成还活着的 access_token；
  // 401 说明令牌刚过期，强制刷新一次再重试。401 = 请求在鉴权层被拒、服务端零副作用，
  // 所以写端点重试也安全（与「chat POST 绝不重试」不矛盾：那是怕 200/超时的计费歧义）。
  async function call(method, path, opts = {}) {
    const flow = (async () => {
      if (!tokenProvider || !opts.token) return attempt(method, path, opts)
      const token = await tokenProvider({ credential: opts.token })
      try {
        return await attempt(method, path, { ...opts, token })
      } catch (error) {
        if (error?.status !== 401) throw error
        let fresh
        try { fresh = await tokenProvider({ credential: opts.token, force: true }) }
        catch { throw error }   // 刷新网络错不能掩盖原始 401（上层要的是「重新登录」提示）
        if (!fresh || fresh === token) throw error
        return attempt(method, path, { ...opts, token: fresh })
      }
    })()
    // 显式 timeoutMs（hook/checkin 每跳预算）必须包住【整段】：mint≤20s + attempt + force mint + 重试
    // 此前只包 attempt，hook「10s」实际最坏 60s。默认调用（无显式预算）仍按每 attempt 20s。
    const budget = opts.timeoutMs
    if (!budget) return flow
    let rej
    const guard = new Promise((_, r) => { rej = r })
    const t = setTimeout(() => rej(new ConsoleError(0, `CrowLLM 控制台调用超预算（${budget}ms）`)), budget)
    try { return await Promise.race([flow, guard]) } finally { clearTimeout(t) }
  }

  return {
    call,

    // ---- 账号与额度 -------------------------------------------------------
    self: (opts) => call("GET", "/api/user/self", opts),
    groups: (opts) => call("GET", "/api/user/self/groups", opts),
    subscriptionSelf: (opts) => call("GET", "/api/subscription/self", opts),
    status: (opts) => call("GET", "/api/status", opts),
    aff: (opts) => call("GET", "/api/user/aff", opts),
    logs: (opts) => call("GET", "/api/log/self?p=1&page_size=20&type=2", opts),
    logStat: (opts) => call("GET", "/api/log/self/stat", opts),
    // 站点运行指标（匿名可读，必须带 model）：24h 成功率/延迟/请求数
    perfMetrics: (model, opts) => call("GET", `/api/perf-metrics?model=${encodeURIComponent(model)}`, opts),
    // 订阅套餐（匿名可读）：升级解锁其��分组用
    subscriptionPlans: (opts) => call("GET", "/api/subscription/plans", opts),

    // ---- API key（sk-…）管理 ----------------------------------------------
    async listTokens({ token, signal, size = 50 } = {}) {
      const data = await call("GET", `/api/token/?p=1&size=${size}`, { token, signal })
      return Array.isArray(data?.items) ? data.items : Array.isArray(data) ? data : []
    },
    createToken(name, { token, signal } = {}) {
      return call("POST", "/api/token/", {
        token,
        signal,
        body: {
          name,
          remain_quota: 0,
          expired_time: -1,
          unlimited_quota: true,
          model_limits_enabled: false,
          model_limits: "",
          allow_ips: "",
          group: "",
          auto_groups: [],
          cross_group_retry: false,
        },
      })
    },
    tokenKey(id, { token, signal } = {}) {
      return call("POST", `/api/token/${id}/key`, { token, signal })
    },

    // 复用同名/最新有效 key，没有就建一条并取明文。返回 { key, id, name, created }
    async ensureKey({ token, signal, name = "magpie" } = {}) {
      // 选 key 需要真能调：限定模型的 key 会 403，remain_quota=0 的非无限 key 会额度不足
      const usable = (t) => t && t.status === 1
        && !(t.expired_time > 0 && t.expired_time * 1000 < Date.now())
        && (t.unlimited_quota === true || Number(t.remain_quota ?? 0) > 0)
        && !t.model_limits_enabled
      const tokens = await this.listTokens({ token, signal })
      const named = tokens.filter((t) => usable(t) && t.name === name)
      const pick = (named.length ? named : tokens.filter(usable))
        .sort((a, b) => Number(b.created_time ?? 0) - Number(a.created_time ?? 0))[0]
      let id = pick?.id
      let created = false
      if (!id) {
        const made = await this.createToken(name, { token, signal })
        id = made?.id
        created = true
        if (!id) {
          const again = await this.listTokens({ token, signal })
          const fresh = again.filter((t) => t.name === name).sort((a, b) => Number(b.created_time ?? 0) - Number(a.created_time ?? 0))[0]
          id = fresh?.id
        }
      }
      if (!id) throw new ConsoleError(0, "CrowLLM 没有返回新建的 key id")
      const got = await this.tokenKey(id, { token, signal })
      const raw = String(got?.key ?? "")
      if (!raw) throw new ConsoleError(0, "CrowLLM 没有返回 key 明文（可能要求人机验证）")
      return { key: raw.startsWith("sk-") ? raw : `sk-${raw}`, id, name: pick?.name ?? name, created }
    },

    // ---- Crew 活动（签到/转盘/领取）--------------------------------------
    // 这些都会在缺控制台会话时抛 ConsoleError(401)
    crewStatus: (opts) => call("GET", "/api/crew/status", opts),     // 匿名也可读
    crewLink: (opts) => call("GET", "/api/crew/link", opts),
    crewWheel: (opts) => call("GET", "/api/crew/wheel", opts),
    crewDaily: (opts) => call("POST", "/api/crew/wheel/daily", opts),
    crewSpin: (wheel, opts) => call("POST", "/api/crew/wheel/spin", { ...opts, body: { wheel } }),
    crewCollect: (opts) => call("POST", "/api/crew/wheel/collect", opts),
    crewRepost: (opts) => call("POST", "/api/crew/task/repost", opts),
    crewVisit: (platform, opts) => call("POST", "/api/crew/visit", { ...opts, body: { platform } }),
    crewRedeem: (visitToken, opts) => call("POST", "/api/crew/visit/redeem", { ...opts, body: { token: visitToken } }),
    crewWins: (opts) => call("GET", "/api/crew/wins", opts),

    // 传统签到（站点 checkin_enabled:false，路由仍在）—— 留着做兼容探测
    async legacyCheckin({ token, signal } = {}) {
      try {
        return await call("POST", "/api/user/checkin", { token, signal })
      } catch (error) {
        return { error: error?.message ?? String(error), status: error?.status ?? 0 }
      }
    },
  }
}
