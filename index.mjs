// magpie-CrowLLM —— 一个插件做完这些事
//
//   · 登录：① 贴 sk- API key  ② 贴控制台令牌（自动复用/新建 sk- key，顺带拿到额度与活动权限）
//   · 反代：/v1/chat/completions 等全部 /v1/* 原样透传（SSE 看门狗、二进制直通、业务码归一）
//   · 目录：144 个模型的真实元数据（context/output/reasoning/toolcall/模态/美元单价/免费标记）
//   · 额度：钱包 + 赠金 + 订阅（控制台令牌），只有 key 时退回 /v1 账单兼容端点
//   · 签到：Crew 每日免费转盘 + 里程碑 + 转帖（站点已关闭传统签到，活动才是真身）
//   · 卡片动作：领今日奖励 / 转一次 / 打开 Crew
//   · 工具：status / free_models / crew_status / crew_daily / quota / key
import { createRequire } from "node:module"

import { API_BASE, BASE, ICON, PROVIDER, PROVIDER_NAME, SDK, modelsForConfig, modelsForProvider } from "./src/provider.mjs"
import { apiKeyOf, consoleOf, hasUnsafeChars, isConsoleToken, keyOf, looksLikeKey, whoOf } from "./src/auth.mjs"
import { createCatalog } from "./src/catalog.mjs"
import { createConsole } from "./src/console.mjs"
import { createConsoleSession, isRefreshCookieValue, looksLikeJwt } from "./src/session.mjs"
import { latestRefresh, saveRefresh } from "./src/credstore.mjs"
import { createCrewRunner, createCheckinHook, summarize } from "./src/checkin.mjs"
import { errorResponse } from "./src/errors.mjs"
import { createRelay } from "./src/relay.mjs"
import { createTools } from "./src/tools.mjs"
import { createUsageReader } from "./src/usage.mjs"

const VERSION = createRequire(import.meta.url)("./package.json").version
const USER_AGENT = `magpie-crowllm/${VERSION}`
const KEY_NAME = "magpie"

export const CrowLLMPlugin = async (input = {}, options = {}) => {
  const fetchImpl = typeof options?.fetch === "function" ? options.fetch : globalThis.fetch
  const logger = (message, level = "info") => {
    try {
      input?.client?.app?.log?.({ service: "crowllm", level, message })
    } catch {
      // 没有日志通道就算了
    }
  }

  // 控制台会话：账号里存的可能是 sk- key、15 分钟的 access_token（JWT）、
  // 或长期刷新 Cookie。后两者统一交给 session 换成还活着的 access_token 再打 /api/*。
  let sessionRef = null
  let sessionCred = ""
  async function consoleTokenProvider({ credential, force = false } = {}) {
    const cred = String(credential ?? "").trim()
    if (!cred) throw new Error("这个账号没有控制台凭据（只有 sk- key）")
    // 站点每次刷新都轮换 Cookie 且旧值很快失效：优先用本机记下的最新那枚
    const effective = isRefreshCookieValue(cred) ? latestRefresh(cred) || cred : cred
    if (!sessionRef || sessionCred !== effective) {
      sessionRef = createConsoleSession({
        credential: effective,
        fetchImpl,
        base: BASE,
        log: logger,
        persist: isRefreshCookieValue(cred) ? (rotated) => saveRefresh(cred, rotated) : null,
      })
      sessionCred = effective
      logger(`console session mode: ${sessionRef.mode}${effective !== cred ? " (rotated from store)" : ""}`, "debug")
    }
    const token = await sessionRef.accessToken({ force })
    // 内存里的那枚可能已经轮换过：下次换会话时用它
    if (isRefreshCookieValue(cred) && sessionRef.refreshValue && sessionRef.refreshValue !== effective) {
      sessionCred = sessionRef.refreshValue
    }
    return token
  }

  const consoleClient = createConsole({ fetchImpl, base: BASE, tokenProvider: consoleTokenProvider })
  const catalog = createCatalog({ fetchImpl, base: BASE, log: (m) => logger(m, "debug"), userAgent: USER_AGENT })
  const runner = createCrewRunner({ consoleClient, log: logger })
  const usageReader = createUsageReader({ fetchImpl, consoleClient, log: logger })
  const tools = createTools({ consoleClient, catalog, runner, log: logger, storePath: options?.storePath })
  const relay = createRelay({
    fetchImpl,
    getAuth: async () => authOrNull(),
    tokenOf: keyOf,
    getHeaders: () => ({ "user-agent": USER_AGENT, accept: "application/json" }),
  })

  // 「控制台令牌」登录方式把令牌存成账号 key，真正的 sk- key 第一次用到时才换（同进程内缓存）
  const derivedKeys = new Map()
  async function resolveApiKey(auth) {
    const raw = apiKeyOf(auth)   // 已剔除 Bearer 前缀与不能进 header 的字符
    if (raw && /^sk-/i.test(raw)) return raw
    const token = consoleOf(auth)
    if (!token) return ""
    if (derivedKeys.has(token)) return derivedKeys.get(token)
    const made = await consoleClient.ensureKey({ token, name: KEY_NAME })
    derivedKeys.set(token, made.key)
    logger(`swapped a console token for ${made.created ? "a new" : "an existing"} sk- key`, "debug")
    return made.key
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
      cfg.provider[PROVIDER] ??= {
        name: PROVIDER_NAME,
        npm: SDK,
        api: API_BASE,
        models: modelsForConfig(),
        searches: false,
      }
    },

    auth: {
      provider: PROVIDER,
      icon: ICON,
      maxConcurrency: 2,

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
        const auth = await getAuth()
        let key = ""
        try {
          key = await resolveApiKey(auth)
        } catch (error) {
          const why = error?.status === 401
            ? "CrowLLM 控制台令牌已过期：重新登录一次（或用 sk- API key 登录）"
            : `CrowLLM 换 key 失败：${error?.message ?? error}`
          return { ...base, apiKey: "sign-in-required", fetch: () => errorResponse(401, "sign_in_required", why) }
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
        return usageReader.read(getAuth, provider, opts)
      },

      checkin: createCheckinHook({ consoleClient, runner, log: logger }),

      // 卡片动作：只在用户点的时候跑，绝不自动
      async action(getAuth, _provider, { id, signal } = {}) {
        const auth = await getAuth()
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
              const won = spin.kind === "pass" ? `${spin.tier} 通行证` : `$${(Number(spin.quota ?? 0) / 500_000).toFixed(2)}`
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
        const live = await catalog.read()
        if (live && Object.keys(live).length > 0) return live
        // 目录拉不到时用生成表（含真实 context/模态，不是占位）
        return modelsForProvider()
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
