// magpie-CrowLLM —— 一个插件做完这些事
//
//   · 登录：① 贴 sk- API key  ② 贴控制台令牌（自动复用/新建 sk- key，顺带拿到额度与活动权限）
//   · 反代：/v1/chat/completions 等全部 /v1/* 原样透传（SSE 看门狗、二进制直通、业务码归一）
//   · 目录：96 个可售模型的真实元数据，按账号分组过滤（free 账号 24 个）
//   · 额度：钱包 + 赠金 + 订阅（控制台令牌），只有 key 时退回 /v1 账单兼容端点
//   · 签到：Crew 每日免费转盘 + 里程碑 + 转帖（站点已关闭传统签到，活动才是真身）
//   · 卡片动作：领今日奖励 / 转一次 / 打开 Crew
//   · 工具：status / free_models / crew_status / crew_daily / quota / model_health / key

import { API_BASE, BASE, ICON, PROVIDER, PROVIDER_NAME, QUOTA_PER_UNIT, SDK, USER_AGENT, VERSION, modelsForConfig, modelsForProvider } from "./src/provider.mjs"
import { apiKeyOf, consoleOf, hasUnsafeChars, isConsoleToken, keyOf, looksLikeKey, whoOf } from "./src/auth.mjs"
import { createCatalog } from "./src/catalog.mjs"
import { createConsole } from "./src/console.mjs"
import { createConsoleSession, isRefreshCookieValue, looksLikeJwt } from "./src/session.mjs"
import { fingerprint, latestDerivedKey, saveDerivedKey } from "./src/credstore.mjs"
import { createCrewRunner, createCheckinHook, summarize } from "./src/checkin.mjs"
import { errorResponse } from "./src/errors.mjs"
import { createRelay } from "./src/relay.mjs"
import { createTools } from "./src/tools.mjs"
import { createUsageReader } from "./src/usage.mjs"

const KEY_NAME = "magpie"

export const CrowLLMPlugin = async (input = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  // 凭据/会话落盘位置（测试可注入，生产用默认 ~/.config/magpie/crowllm-session.json）
  const credPath = options?.credPath
  const logger = (message, level = "info") => {
    try {
      input?.client?.app?.log?.({ service: "crowllm", level, message })
    } catch {
      // 没有日志通道就算了
    }
  }

  // 控制台会话：账号里存的可能是 sk- key、15 分钟的 access_token（JWT）、
  // 或长期刷新 Cookie。后两者统一交给 session 换成还活着的 access_token 再打 /api/*。
  // 按凭据缓存会话（LRU 上限 8）：多账号交替调用不再每次重建、反复重铸轮换
  const sessions = new Map()
  async function consoleTokenProvider({ credential, force = false } = {}) {
    const cred = String(credential ?? "").trim()
    if (!cred) throw new Error("这个账号没有控制台凭据（只有 sk- key）")
    let session = sessions.get(cred)
    if (session) {
      sessions.delete(cred); sessions.set(cred, session)   // LRU touch
    } else {
      session = createConsoleSession({ credential: cred, fetchImpl, base: BASE, log: logger, credPath })
      sessions.set(cred, session)
      if (sessions.size > 8) sessions.delete(sessions.keys().next().value)
      logger(`console session mode: ${session.mode}`, "debug")
    }
    return session.accessToken({ force })
  }

  const consoleClient = createConsole({ fetchImpl, base: BASE, tokenProvider: consoleTokenProvider })
  // 账号分组（free / pro / …）：定价表的 enable_groups 才是「这个账号真能调」的判据。
  // 实测 free 账号对 pro-only 模型一律 503 No provider is serving … for your plan。
  // 分组缓存按凭据指纹隔离（切号不串分组）+ inflight 去重（并发 read 只打一次 /api/user/self）
  const groupCache = new Map()   // fp -> { at, value }
  const groupInflight = new Map()
  // 冷启动竞态：宿主可能先调 provider.models 再调 auth.loader（getAuthRef 还是 null）。
  // models() 把自己收到的 auth 留作兜底，否则首次目录按「无分组」加载并缓存 10 分钟，
  // free 账号会看到全部 pro-only 模型（实测 96 of 96 而不是 24）。
  let modelsAuthHint = null
  async function accountGroup(explicitAuth = null) {
    // 显式 auth 优先：provider.models 收到的 auth 才是本次目录的主人，
    // 全局 getAuthRef 最后写入者可能是【别的账号】（多账号竞态串组）
    const auth = explicitAuth ?? (await authOrNull()) ?? modelsAuthHint
    const token = auth ? consoleOf(auth) : ""
    if (!token) return ""
    const fp = fingerprint(token)
    const now = Date.now()
    const hit = groupCache.get(fp)
    if (hit?.value && now - hit.at < 600_000) return hit.value
    if (groupInflight.has(fp)) return groupInflight.get(fp)
    const p = (async () => {
      try {
        const self = await consoleClient.self({ token, timeoutMs: 8_000 })   // 整段预算：mint 链+attempt 封顶 8s，冷列表不恒回退
        const group = typeof self?.group === "string" ? self.group : ""
        if (group) groupCache.set(fp, { at: Date.now(), value: group })
        return group || hit?.value || ""
      } catch {
        return hit?.value || ""
      } finally {
        groupInflight.delete(fp)
      }
    })()
    groupInflight.set(fp, p)
    return p
  }

  const catalog = createCatalog({ fetchImpl, base: BASE, log: (m) => logger(m, "debug"), userAgent: USER_AGENT, groupProvider: () => accountGroup() })
  const runner = createCrewRunner({ consoleClient, log: logger })
  const usageReader = createUsageReader({ fetchImpl, consoleClient, log: logger, actionsEnabled: input?.magpie?.cardActions === true })
  const tools = createTools({ consoleClient, catalog, runner, log: logger, storePath: options?.storePath })
  const relay = createRelay({
    fetchImpl,
    getAuth: async () => authOrNull(),
    tokenOf: keyOf,
    getHeaders: () => ({ "user-agent": USER_AGENT }),
    ...(options?.ttfbMs ? { ttfbMs: options.ttfbMs } : {}),
  })

  // quota_per_unit 现在硬编码在 provider.mjs（站点 /api/status 是权威源且匿名可读）。
  // 站点一改单位，所有美元数字会静默错——所以启动后对一次，不一致就在日志里喊出来。
  let unitChecked = false
  async function verifyQuotaUnit() {
    if (unitChecked) return
    unitChecked = true
    const ctrl = new AbortController()
    let timerReject
    const guard = new Promise((_, reject) => { timerReject = reject })
    const timer = setTimeout(() => { ctrl.abort(new Error("status timeout")); timerReject(new Error("status timeout")) }, 10_000)
    try {
      const res = await Promise.race([fetchImpl(`${BASE}/api/status`, { headers: { "user-agent": USER_AGENT, accept: "application/json" }, signal: ctrl.signal }), guard])
      if (!res.ok) return
      const body = await Promise.race([res.json(), guard]).catch(() => null)
      const unit = Number(body?.data?.quota_per_unit ?? NaN)
      if (Number.isFinite(unit) && unit > 0 && unit !== QUOTA_PER_UNIT) {
        logger(`⚠ site quota_per_unit is ${unit}, plugin uses ${QUOTA_PER_UNIT}: 美元换算会偏 ${(QUOTA_PER_UNIT / unit).toFixed(3)}×，请更新 provider.mjs`, "warn")
      }
    } catch { /* 站点不可达时无所谓 */ } finally { clearTimeout(timer) }
  }

  // 「控制台令牌」登录方式把令牌存成账号 key，真正的 sk- key 第一次用到时才换（同进程内缓存）
  const derivedKeys = new Map()
  const keyInflight = new Map()   // 并发 loader 只换一次 key：ensureKey「��不到就新建」并发会建出重复 key
  async function resolveApiKey(auth) {
    const raw = apiKeyOf(auth)   // 已剔除 Bearer 前缀与不能进 header 的字符
    if (raw && /^sk-/i.test(raw)) return raw
    const token = consoleOf(auth)
    if (!token) return ""
    const hit = derivedKeys.get(token)
    if (hit && Date.now() - hit.at < 600_000) return hit.key   // TTL：吊销的 key 10 分钟内自愈
    if (keyInflight.has(token)) return keyInflight.get(token)
    // 盘上留着一份之前换出来的 sk- key：控制台过期时聊天不能跟着挂
    const saved = latestDerivedKey(token, credPath)
    const p = (async () => {
      try {
        const made = await consoleClient.ensureKey({ token, name: KEY_NAME })
        derivedKeys.set(token, { at: Date.now(), key: made.key })
        saveDerivedKey(token, made.key, credPath)
        logger(`swapped a console token for ${made.created ? "a new" : "an existing"} sk- key`, "debug")
        return made.key
      } catch (error) {
        if (error?.status === 401) derivedKeys.delete(token)
        if (saved) {
          derivedKeys.set(token, { at: Date.now(), key: saved })
          logger(`console unavailable (${error?.status ?? "?"}): falling back to the saved sk- key`, "debug")
          return saved
        }
        throw error
      } finally {
        keyInflight.delete(token)
      }
    })()
    keyInflight.set(token, p)
    return p
  }

  // loader 与工具共用：拿当前账号（宿主保证在账号作用域里）
  let getAuthRef = null
  async function authOrNull() {
    try {
      return getAuthRef ? await getAuthRef() : null
    } catch {
      return null
    }
  }

  return {
    config: async (cfg) => {
      cfg.provider ??= {}
      const cur = cfg.provider[PROVIDER]
      if (!cur) {
        cfg.provider[PROVIDER] = { name: PROVIDER_NAME, npm: SDK, api: API_BASE, models: modelsForConfig(), searches: false }
      } else if (cur.npm === SDK && cur.api === API_BASE) {
        // 插件自有形状：升级后刷新静态表；用户自定义过 npm/api 的条目不碰
        cur.models = modelsForConfig()
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 3,   // 实测（2026-12-11 真 key）：3 并发 200/200/200 · 5.7s；限流是每分钟窗口，与并发数无关

      methods: [
        {
          type: "api",
          label: "CrowLLM API key",
          placeholder: "sk-…",
          validate: (v) => {
            const s = String(v ?? "").trim()
            if (hasUnsafeChars(s)) return "key 里混进了中文/空格/换行：只复制 key 本身（形如 sk-xxxxxxxx），别把说明文字一起粘进来"
            return looksLikeKey(s) ? undefined : "这不像 CrowLLM 的 key：应当是 sk- 开头的英文数字串"
          },
          // 没有 authorize：宿主原样存 {type:"api", key}
        },
        {
          type: "api",
          label: "CrowLLM 控制台令牌（额度 + 签到，自动换 sk- key）",
          placeholder: "eyJ… 或 Bearer 后面那一整串",
          validate: (v) => {
            const s = String(v ?? "").trim().replace(/^Bearer\s+/i, "")
            if (/^sk-/i.test(s)) return "这是 API key，用上面那个「CrowLLM API key」方式登录"
            if (hasUnsafeChars(s)) return "令牌里混进了中文/空格/换行：只复制 Bearer 后面那一整串英文数字"
            return isConsoleToken(s) ? undefined : "令牌太短：要复制 Authorization: Bearer 后面的完整值"
          },
          // 令牌存成账号 key；第一次用到时由 resolveApiKey 换出 sk- key（见下）
        },
        {
          type: "api",
          label: "CrowLLM 刷新 Cookie（长期，自动续期，推荐）",
          placeholder: "new_api_refresh 的值",
          validate: (v) => {
            const s = String(v ?? "").trim()
            if (/^sk-/i.test(s)) return "这是 API key，用上面那个「CrowLLM API key」方式登录"
            if (looksLikeJwt(s)) return "这是 15 分钟的访问令牌，会过期：要么用上面那个「控制台令牌」，要么粘刷新 Cookie，才能长期自动续期"
            if (hasUnsafeChars(s)) return "Cookie 值里混进了中文/空格/换行：只复制 new_api_refresh 的值"
            return isRefreshCookieValue(s) ? undefined : "刷新 Cookie 太短：它应当是 16 位以上的英文数字串（DevTools → Application → Cookies → new_api_refresh）"
          },
          // 存成账号 key；consoleTokenProvider 用它按需换 15 分钟的 access_token
        },
      ],

      async loader(getAuth) {
        getAuthRef = getAuth
        // base 里必须带 apiKey：宿主在 loader 没给 apiKey 时会拿「账号里存的原始 key」顶上
        // （host.js: if (!opts.apiKey && stored?.type === "api") opts.apiKey = stored.key），
        // 于是 AI-SDK 会先拼一个 `Bearer <原文>` 的 header —— 原文里只要有一个中文，
        // undici 就在发出前抛 TypeError，上游压根没被碰到，用户只看到「没有响应」。
        // 这里永远给宿主一个 header 安全的字符串，真正的 key 由 relay 自己带。
        const base = { baseURL: API_BASE, headers: { "user-agent": USER_AGENT } }
        let auth
        try { auth = await getAuth() } catch (error) {
          // 宿主存储抖动：loader 必须返回可用 fetch（错误 Response），绝不抛
          return { ...base, apiKey: "console-unreachable", fetch: () => errorResponse(503, "upstream_error", `CrowLLM 账号读取失败：${error?.message ?? error}（稍后重试，账号不会被标成退出登录）`, { "x-magpie-sign-in": "kept" }) }
        }
        let key = ""
        try {
          key = await resolveApiKey(auth)
        } catch (error) {
          // 只有真 401 才是「账号需要重新登录」；网络断/5xx/超时不能连坐整个账号（A5）
          if (error?.status === 401) {
            return {
              ...base,
              apiKey: "sign-in-required",
              fetch: () => errorResponse(401, "sign_in_required", "CrowLLM 控制台会话已过期：重新登录一次（「刷新 Cookie」方式可长期自动续期），或用 sk- API key 登录"),
            }
          }
          const why = `CrowLLM 控制台暂时不可达：${error?.message ?? error}。sk- key 本身没坏，稍后重试即可（账号不会被标成退出登录）`
          return {
            ...base,
            apiKey: "console-unreachable",
            fetch: () => errorResponse(503, "upstream_error", why, { "x-magpie-sign-in": "kept" }),
          }
        }
        if (!key) {
          const stored = keyOf(auth)
          const why = stored
            ? "账号里的 key 不是一个合法的 API key（含中文/空格/换行？）：重新登录，只复制 key 本身"
            : "先登录 CrowLLM：贴 sk- API key，或贴控制台令牌"
          return { ...base, apiKey: "sign-in-required", fetch: () => errorResponse(401, "sign_in_required", why) }
        }
        return { ...base, apiKey: key, fetch: (input, init) => relay(input, init, key) }
      },
      async usage(getAuth, provider, opts = {}) {
        verifyQuotaUnit().catch(() => {})
        try {
          return await usageReader.read(getAuth, provider, opts)
        } catch (error) {
          return { plan: "", user: "", windows: [], error: `CrowLLM 额度读取失败：${error?.message ?? error}`, signIn: "kept" }
        }
      },

      checkin: createCheckinHook({ consoleClient, runner, log: logger }),

      // 卡片动作：只在用户点的时候跑，绝不自动
      async action(getAuth, _provider, { id, signal } = {}) {
        let auth
        try { auth = await getAuth() } catch (error) {
          return { message: `账号读取失败：${error?.message ?? error}` }
        }
        const token = consoleOf(auth)
        const open = (url) => ({ url })
        if (id === "open_crew") return open(`${BASE}/crew`)
        if (id === "crew_daily" || id === "spin") {
          if (!token) return { message: "这个账号只有 sk- key：领奖与转盘需要控制台令牌" }
          try {
            if (id === "spin") {
              const status = await consoleClient.crewStatus({ token, signal })
              if (status?.active !== true) return { message: "Crew 活动当前未开放（active:false）" }
              const wheel = await consoleClient.crewWheel({ token, signal })
              const left = Number(wheel?.bank?.small?.earned ?? 0) - Number(wheel?.bank?.small?.spent ?? 0)
              if (!(left > 0)) return { message: "没有可用的转盘次数：先领每日免费那一转" }
              const r = await consoleClient.crewSpin("small", { token, signal })
              const spin = r?.spin
              if (!spin?.id) return { message: "转盘没有返回中奖记录，稍后再试" }
              const won = spin.kind === "pass" ? `${spin.tier} 通行证` : `$${(Number(spin.quota ?? 0) / QUOTA_PER_UNIT).toFixed(2)}`
              return { message: `转到了 ${won}` }
            }
            const result = await runner.run({ token, signal })
            return { message: summarize(result, whoOf(auth)) }
          } catch (error) {
            if (error?.status === 401) return { message: "控制台令牌已过期：重新用「控制台令牌」方式登录一次" }
            return { message: `失败：${error?.message ?? error}` }
          }
        }
        return { message: `未知动作 ${id}` }
      },
    },

    provider: {
      id: PROVIDER,
      async models(_provider, { auth } = {}) {
        if (auth) modelsAuthHint = auth
        const group = await accountGroup(auth ?? null)
        const live = await catalog.read(group)
        if (live && Object.keys(live).length > 0) return live
        // 目录拉不到时用生成表（含真实 context/模态，不是占位）；标记 fellBack 让宿主短缓存
        const fallback = modelsForProvider()
        Object.defineProperty(fallback, Symbol.for("magpie.fellBack"), { value: true })
        return fallback
      },
    },

    tool: tools,

    _internal: {
      PROVIDER,
      BASE,
      API_BASE,
      VERSION,
      catalog,
      runner,
      consoleClient,
      toolsOf: () => Object.keys(tools),
      modelsForConfig,
      modelsForProvider,
      summarize,
    },
  }
}
