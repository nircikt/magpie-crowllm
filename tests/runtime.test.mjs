// 契约与运行时行为（直接 import 真实源码，不重写逻辑）
import test from "node:test"
import assert from "node:assert/strict"
import { CrowLLMPlugin } from "../index.mjs"
import { createRelay } from "../src/relay.mjs"
import { tmpdir } from "node:os"
import { basename, dirname, join } from "node:path"
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs"

import { accountRecord } from "../src/auth.mjs"
import { createConsoleSession, isRefreshCookieValue } from "../src/session.mjs"
import { createConsole } from "../src/console.mjs"
import { latestDerivedKey, latestRefresh, saveDerivedKey, saveRefresh } from "../src/credstore.mjs"
import { MODEL_ROWS } from "../src/models.generated.mjs"

const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })
const sse = (chunks) => {
  const body = new ReadableStream({
    start(c) {
      for (const ch of chunks) c.enqueue(new TextEncoder().encode(ch))
      c.close()
    },
  })
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
}

const jwtOf = (expSeconds, extra = {}) => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url")
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc({ token_use: "access", exp: expSeconds, ...extra })}.sig${expSeconds}`
}
const liveToken = () => jwtOf(Math.floor(Date.now() / 1000) + 3600)

const authKey = () => accountRecord({ key: "sk-test-0123456789abcdef0123456789abcdef", user: { id: 7, username: "tester", group: "free" } })
const authConsole = () =>
  accountRecord({ key: "sk-test-0123456789abcdef0123456789abcdef", consoleToken: liveToken(), user: { id: 7, username: "tester" } })

test("config: 未登录也给全静态模型，免费货架 ≥10 且带真实 context", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const cfg = { provider: {} }
  await plugin.config(cfg)
  const models = cfg.provider.crowllm.models
  const ids = Object.keys(models)
  assert.equal(ids.length, MODEL_ROWS.length)
  assert.ok(ids.length >= 90, `only ${ids.length}`)
  const free = ids.filter((id) => models[id].free)
  assert.ok(free.length >= 10, `free ${free.length}`)
  // 静态形态用 tool_call（不是 toolcall），capabilities 内恒为 toolcall
  for (const id of ids.slice(0, 20)) {
    assert.equal(models[id].tool_call, models[id].capabilities.toolcall)
    assert.equal(typeof models[id].capabilities.input.image, "boolean")
    assert.ok(["text", "image", "audio", "video", "pdf"].every((k) => k in models[id].capabilities.input))
  }
  assert.ok(free.some((id) => models[id].tool_call === true), "免费模型须有 tool-capable（真值，不只结构相等）")
  const ctx = ids.filter((id) => models[id].limit?.context > 0)
  assert.ok(ctx.length >= 50, `context ${ctx.length}`)
})

test("provider.models：动态形态用 toolcall，且 api.id 是上游 id", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/api/pricing")) {
      return json({
        success: true,
        pricing_version: "v-test",
        data: [
          { model_name: "glm-5.4", model_ratio: 0.495, completion_ratio: 3.020202020202, model_price: 0, enable_groups: ["pro"] },
          { model_name: "glm-4.7-flash:free", model_ratio: 0, completion_ratio: 1, model_price: 0, enable_groups: ["free", "pro"] },
        ],
      })
    }
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const models = await plugin.provider.models({}, { auth: authKey() })
  assert.deepEqual(Object.keys(models).sort(), ["glm-4.7-flash:free", "glm-5.4"])
  assert.equal(models["glm-5.4"].toolcall, true)
  assert.equal(models["glm-5.4"].api.id, "glm-5.4")
  assert.equal(models["glm-5.4"].free, false)
  assert.equal(models["glm-4.7-flash:free"].free, true)
  // 0.495 倍率 → $0.99/M 输入（站点 llms.txt 实测标定）
  assert.ok(Math.abs(models["glm-5.4"].cost.input - 0.99) < 0.01, JSON.stringify(models["glm-5.4"].cost))
})

test("loader：无 key 时返回 401 OpenAI 形状错误", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const opts = await plugin.auth.loader(async () => ({ type: "api", key: "" }))
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", { method: "POST" })
  assert.equal(res.status, 401)
  const body = await res.json()
  assert.equal(body.error.code, "sign_in_required")
})

test("relay：上游 401 invalid key → 401 session_expired（不是 502，也不吞成 200）", async () => {
  const fetchImpl = async () =>
    json({ error: { code: "", message: "This API key is not valid. (request id: abc)", type: "api_error" } }, 401)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const opts = await plugin.auth.loader(async () => authKey())
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "x", messages: [] }),
  })
  assert.equal(res.status, 401)
  const body = await res.json()
  assert.equal(body.error.code, "session_expired")
  assert.match(body.error.message, /not valid/)
})

test("relay：200 + JSON 错误信封 → 归一为错误（不被当正文吞）", async () => {
  const fetchImpl = async () => json({ error: { message: "model deepseek-x is not available", code: "model_not_found" } }, 200)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const opts = await plugin.auth.loader(async () => authKey())
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "deepseek-x", messages: [], stream: true }),
  })
  assert.equal(res.status, 404)
  assert.equal((await res.json()).error.code, "model_unavailable")
})

test("relay：SSE 按响应 content-type 透传，正文逐块到达", async () => {
  const fetchImpl = async () => sse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', "data: [DONE]\n\n"])
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const opts = await plugin.auth.loader(async () => authKey())
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", {
    method: "POST",
    body: JSON.stringify({ model: "x", messages: [], stream: true }),
  })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /event-stream/)
  const text = await res.text()
  assert.match(text, /"content":"hi"/)
  assert.match(text, /\[DONE\]/)
})

test("relay：429 的 retry-after 封顶 10 秒（0.2.2 起：上游写 60 也不让用户干等）", async () => {
  const fetchImpl = async () =>
    json({ error: { message: "rate limited", code: "rate_limit" } }, 429, { "retry-after": "60" })
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const opts = await plugin.auth.loader(async () => authKey())
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("retry-after"), "10")
})

test("relay：站点用 429 说 key 无效（实测行为）→ 归一成 401，别让宿主当限流反复重试", async () => {
  const fetchImpl = async () =>
    json(
      { error: { code: "", message: "This API key is not valid. (request id: 202612110915378439305088268d9d6PYBh9gH5)", type: "api_error" } },
      429,
      { "retry-after": "60" },
    )
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const opts = await plugin.auth.loader(async () => authKey())
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 401)
  assert.equal((await res.json()).error.code, "session_expired")
})

test("usage：控制台会话给钱包/赠金/订阅，余额走 balance 而不是 used=0", async () => {
  const fetchImpl = async (url, init) => {
    const u = String(url)
    assert.match(String(init?.headers?.authorization ?? ""), /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/)
    if (u.endsWith("/api/user/self")) return json({ success: true, data: { quota: 2_500_000, earned_quota: 500_000, group: "free" } })
    if (u.endsWith("/api/subscription/self")) {
      return json({
        success: true,
        data: { subscriptions: [{ subscription: { status: "active", amount_total: 12_500_000, amount_used: 2_500_000, end_time: 1_900_000_000 } }] },
      })
    }
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({ magpie: { cardActions: true } }, { fetch: fetchImpl })
  const u = await plugin.auth.usage(async () => authConsole(), {}, {})
  assert.equal(u.plan, "free")
  const wallet = u.windows.find((w) => w.name === "钱包")
  assert.equal(wallet.balance, 5)
  assert.equal(wallet.used, undefined, "钱包窗口不该有 used")
  const gift = u.windows.find((w) => w.name === "赠金")
  assert.equal(gift.balance, 1)
  const sub = u.windows.find((w) => w.name === "订阅额度")
  assert.equal(sub.used, 20)
  assert.ok(u.actions.some((a) => a.id === "crew_daily"))
  // 契约：宿主没开 cardActions 就不声明按钮（老宿主不认就是死按钮）
  const plugin2 = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const u2 = await plugin2.auth.usage(async () => authConsole(), {}, {})
  assert.equal(u2.actions, undefined)
})

test("usage：控制台令牌 401 → signIn kept（sk- key 不该被杀）", async () => {
  const fetchImpl = async () => json({ code: "AUTH_UNAUTHORIZED", message: "Your session is no longer valid.", success: false }, 401)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const u = await plugin.auth.usage(async () => authConsole(), {}, {})
  assert.equal(u.signIn, "kept")
  assert.match(u.error, /控制台会话已过期/)
})

test("usage：只有 sk- key 且账单端点不可用 → 明确提示需要控制台令牌", async () => {
  const fetchImpl = async () => json({ error: { message: "This API key is not valid." } }, 401)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const u = await plugin.auth.usage(async () => authKey(), {}, {})
  assert.deepEqual(u.windows, [])
  assert.match(u.error, /控制台令牌/)
})

test("checkin：活动关闭 → inactive，且不谎报到账", async () => {
  const fetchImpl = async (url) =>
    String(url).endsWith("/api/crew/status") ? json({ success: true, data: { active: false } }) : json({}, 404)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const r = await plugin.auth.checkin(async () => authConsole(), {})
  assert.equal(r.outcome, "inactive")
  assert.match(r.message, /未开放/)
})

test("checkin：只有 sk- key → ineligible 并说明怎么开", async () => {
  const fetchImpl = async (url) =>
    String(url).endsWith("/api/crew/status") ? json({ success: true, data: { active: true, platforms: [] } }) : json({}, 404)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const r = await plugin.auth.checkin(async () => authKey(), {})
  assert.equal(r.outcome, "ineligible")
  assert.match(r.message, /控制台令牌/)
})

test("checkin：每日免费 + 转盘 + 里程碑 → claimed，credit 汇总，until 取 UTC 重置", async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    const u = String(url)
    calls.push(`${init?.method ?? "GET"} ${u.replace("https://crowllm.com", "")}`)
    if (u.endsWith("/api/crew/status")) {
      return json({
        success: true,
        data: { active: true, platforms: [{ name: "x", url: "https://x.com/crowllmapi", remaining: -1 }], repost_url: "" },
      })
    }
    if (u.endsWith("/api/crew/wheel") && (init?.method ?? "GET") === "GET") {
      return json({
        success: true,
        data: { bank: { small: { earned: 0, spent: 0 }, big: { earned: 0, spent: 0 }, daily: { available: true, resets_at: 1_800_000_000 }, tasks: [] }, clicks: 2, collected: 0, thresholds: [1, 2] },
      })
    }
    if (u.endsWith("/api/crew/wheel/daily")) {
      return json({ success: true, data: { granted: true, bank: { small: { earned: 1, spent: 0 }, daily: { available: false, resets_at: 1_800_000_000 } } } })
    }
    if (u.endsWith("/api/crew/wheel/collect")) {
      return json({ success: true, data: { granted: 1, bank: { small: { earned: 2, spent: 0 } } } })
    }
    if (u.endsWith("/api/crew/wheel/spin")) {
      const body = JSON.parse(init.body)
      assert.equal(body.wheel, "small")
      return json({ success: true, data: { spin: { id: 11, kind: "credit", quota: 500_000 }, bank: { small: { earned: 2, spent: 1 } } } })
    }
    return json({ success: false, message: `unexpected ${u}` }, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const r = await plugin.auth.checkin(async () => authConsole(), {})
  assert.equal(r.outcome, "claimed")
  assert.ok(r.credit > 0)
  // 宿主接受 epoch ms 或 RFC3339；这里给 ms，宿主自己转 ISO
  assert.equal(r.until, 1_800_000_000_000)
  assert.match(r.message, /领到/)
  // 至少跑过 daily/collect/spin，且不碰 visit（要真人停留）
  assert.ok(calls.some((c) => c.includes("/api/crew/wheel/daily")))
  assert.ok(calls.some((c) => c.includes("/api/crew/wheel/collect")))
  assert.ok(calls.some((c) => c.includes("/api/crew/wheel/spin")))
  assert.ok(!calls.some((c) => c.includes("/api/crew/visit")))
})

test("checkin：控制台令牌过期 → failed + signIn kept", async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith("/api/crew/status")) return json({ success: true, data: { active: true } })
    return json({ code: "AUTH_UNAUTHORIZED", message: "Your session is no longer valid.", success: false }, 401)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const r = await plugin.auth.checkin(async () => authConsole(), {})
  assert.equal(r.outcome, "failed")
  assert.equal(r.signIn, "kept")
})

test("action：open_crew 给 https 链接；未知 id 不崩", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const open = await plugin.auth.action(async () => authConsole(), {}, { id: "open_crew" })
  assert.equal(open.url, "https://crowllm.com/crew")
  const unknown = await plugin.auth.action(async () => authConsole(), {}, { id: "nope" })
  assert.match(unknown.message, /未知动作/)
})

test("action：只有 sk- key 时转盘按钮给出明确原因", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const r = await plugin.auth.action(async () => authKey(), {}, { id: "spin" })
  assert.match(r.message, /控制台令牌/)
})

test("tools：七个工具都在，crew_daily 无会话时给出提示而不是假装成功", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}), storePath: join(tmpdir(), "magpie-crowllm-none.json") })
  const names = Object.keys(plugin.tool).sort()
  assert.deepEqual(names, ["crew_daily", "crew_status", "free_models", "key", "model_health", "quota", "status"])
  const out = await plugin.tool.crew_daily.execute({}, {})
  assert.equal(out.ok, false)
  assert.match(out.error, /CrowLLM 未登录/)
})

test("tools：free_models 只列免费货架，不带 used=0 的假窗口", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}, 500), storePath: join(tmpdir(), "magpie-crowllm-none.json") })
  const out = await plugin.tool.free_models.execute({}, {})
  assert.ok(out.count >= 10)
  assert.ok(out.free.every((m) => typeof m.id === "string"))
  const paid = await plugin.tool.free_models.execute({ include_paid: true }, {})
  assert.ok(Array.isArray(paid.paid))
})

// ---- 2026-12-11 实测事故回归：登录框里粘进中文 → 所有模型「没有响应」 --------------
// 事故链：中文句子 32 字符过了「长度 ≥ 12」的校验 → 存成账号 key → 宿主在 loader 没给
// apiKey 时用原始 key 顶包 → AI-SDK 拼 `Bearer 继续全面自检…` → undici 抛
// TypeError: Header 'authorization' has invalid value → 用户看到「通过 OpenAI 协议没有响应」。

test("回归：中文 key 不许过登录校验（两种方式都挡）", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const junk = "继续全面自检  有bug 的 32 个字符"
  const [m1, m2] = plugin.auth.methods
  assert.match(String(m1.validate(junk)), /中文|空格|换行/)
  assert.match(String(m2.validate(junk)), /中文|空格|换行/)
  assert.equal(m1.validate("sk-test-0123456789abcdef0123456789abcdef"), undefined)
})

test("回归：坏 key 存进来后，loader 给的 apiKey 必须是 header 安全的，且报错可读", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const junk = accountRecord({ key: "继续全面自检  有bug 的 32 个字符" })
  const opts = await plugin.auth.loader(async () => junk)
  assert.match(opts.apiKey, /^[\x21-\x7e]+$/, "apiKey 不能含中文，否则宿主拼 header 就炸")
  assert.equal("fetch" in opts, true)
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 401)
  assert.match((await res.json()).error.message, /合法的 API key/)
})

test("回归：relay 拿到带中文的 token 时自己净化，绝不把非法 header 交给 fetch", async () => {
  let seen = null
  const plugin = await CrowLLMPlugin({}, {
    fetch: async (url, init) => {
      seen = { auth: new Headers(init?.headers ?? {}).get("authorization") }
      // 真 undici 遇到非 latin1 header 会在发出前抛这个
      if (/[^\x21-\x7e]/.test(seen.auth ?? "")) throw new TypeError("Header 'authorization' has invalid value")
      return json({ choices: [] })
    },
  })
  const opts = await plugin.auth.loader(async () => accountRecord({ key: "中文 key 中文 key 中文 key 中文 key" }))
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 401)
  assert.equal(seen, null, "带中文的 key 不该走到 fetch")
})

test("回归：中英混排的坏 key 不许被「剥掉中文接着用」（它会退化成 bug32 发到上游）", async () => {
  const { apiKeyOf, headerSafe } = await import("../src/auth.mjs")
  assert.equal(headerSafe("  继续全面自检  有bug 的 32 个字符  "), "")
  assert.equal(apiKeyOf(accountRecord({ key: "继续全面自检  有bug 的 32 个字符" })), "")
  // 正常的粘贴噪声要能自动修好
  assert.equal(headerSafe("  Bearer sk-abcdef1234567890  \n"), "sk-abcdef1234567890")
  assert.equal(headerSafe("sk-abc\u200bdef1234567890"), "sk-abcdef1234567890")
})


// ---- 控制台会话（刷新 Cookie ↔ 15 分钟 access_token）-------------------------


test("session：刷新 Cookie 换出 access_token，并缓存到快过期", async () => {
  const calls = []
  const exp = Math.floor(Date.now() / 1000) + 3600
  const credPath = join(tmpdir(), `crowllm-sess-${process.pid}-a.json`)
  const session = createConsoleSession({
    credential: "refreshvalue1234567890abcdef",
    credPath,
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: init.body })
      return json({ data: { access_token: jwtOf(exp), access_expires_at: exp } })
    },
  })
  assert.equal(session.mode, "refresh")
  const a = await session.accessToken()
  const b = await session.accessToken()
  assert.equal(a, b, "第二次必须命中缓存")
  assert.equal(calls.length, 1, "缓存期内不许重复刷新")
  assert.equal(calls[0].url, "https://crowllm.com/api/user/auth/refresh")
  assert.match(calls[0].headers.cookie, /^new_api_refresh=refreshvalue1234567890abcdef$/)
  assert.match(calls[0].headers.origin, /crowllm\.com/, "站点要求 Origin，否则 403 AUTH_ORIGIN_FORBIDDEN")
})

test("session：快过期时自动换新，且吃下轮换后的 Cookie", async () => {
  let clock = 1_700_000_000_000
  const sent = []
  let n = 0
  const session = createConsoleSession({
    credential: "firstrefreshvalue000001",
    credPath: join(tmpdir(), `crowllm-sess-${process.pid}-b.json`),
    now: () => clock,
    fetchImpl: async (url, init) => {
      sent.push(init.headers.cookie)
      n++
      const exp = Math.floor(clock / 1000) + 900
      return json({ data: { access_token: jwtOf(exp), access_expires_at: exp } }, 200, {
        "set-cookie": `new_api_refresh=rotatedvalue${n}0000000000; Path=/api/user/auth; HttpOnly; Secure`,
      })
    },
  })
  await session.accessToken()
  clock += 60_000
  await session.accessToken()
  assert.equal(sent.length, 1, "10 分钟内不该再刷新")
  clock += 800_000
  await session.accessToken()
  assert.equal(sent.length, 2, "临近过期要刷新")
  assert.match(sent[1], /rotatedvalue1/, "必须用 Set-Cookie 轮换后的新值")
})

test("session：JWT 凭据不刷新，过期后才报 401", async () => {
  let clock = 1_700_000_000_000
  const session = createConsoleSession({
    credential: jwtOf(Math.floor(clock / 1000) + 900),
    credPath: join(tmpdir(), `crowllm-sess-${process.pid}-d.json`),
    now: () => clock,
    fetchImpl: async () => { throw new Error("不该发刷新请求") },
  })
  assert.equal(session.mode, "access")
  const token = await session.accessToken()
  assert.equal(token, session.accessToken && (await session.accessToken()))
  assert.equal(token.split(".").length, 3)
  clock += 3_600_000
  await assert.rejects(() => session.accessToken(), /控制台会话已过期/)
})

test("session：isRefreshCookieValue 只收 Cookie 形态", () => {
  assert.equal(isRefreshCookieValue("refreshvalue1234567890"), true)
  assert.equal(isRefreshCookieValue("sk-test-0123456789abcdef0123456789abcdef"), false)
  assert.equal(isRefreshCookieValue(jwtOf(1800000000)), false)
  assert.equal(isRefreshCookieValue("中文值不应该进来aaaaaaaa"), false)
  assert.equal(isRefreshCookieValue("short"), false)
})

test("console：tokenProvider 先把 Cookie 换成 Bearer，401 时强制刷新后重试一次", async () => {
  const seen = []
  let minted = 0
  let selfCalls = 0
  const consoleClient = createConsole({
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.authorization })
      if (String(url).endsWith("/api/user/self")) {
        selfCalls++
        if (selfCalls === 1) return json({ success: false, code: "AUTH_UNAUTHORIZED", message: "expired" }, 401)
        return json({ success: true, data: { id: 7 } })
      }
      return json({}, 404)
    },
    tokenProvider: async ({ credential, force = false } = {}) => {
      assert.equal(credential, "refreshvalue1234567890", "provider 必须拿到调用方的凭据")
      minted++
      return `tok-${minted}${force ? "-forced" : ""}`
    },
  })
  const data = await consoleClient.self({ token: "refreshvalue1234567890" })
  assert.equal(data.id, 7)
  assert.equal(selfCalls, 2, "401 后必须重试一次")
  assert.match(seen.at(-1).auth, /^Bearer tok-2-forced$/, "重试必须用强制刷新出来的新令牌")
})

test("登录校验：刷新 Cookie 方式拒收 sk- key / 15 分钟令牌，收下合法 Cookie 值", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const m3 = plugin.auth.methods[2]
  assert.match(String(m3.validate("sk-test-0123456789abcdef0123456789abcdef")), /API key/)
  assert.match(String(m3.validate(jwtOf(1800000000))), /15 分钟/)
  assert.equal(m3.validate("refreshvalue1234567890abcdef"), undefined)
})

test("credstore：最新轮换 Cookie 落盘、按凭据指纹分组、旧值可读回", () => {
  const file = join(tmpdir(), `crowllm-cred-${process.pid}-${Date.now()}.json`)
  assert.equal(latestRefresh("refreshvalue1234567890", file), "", "没存过就是空")
  saveRefresh("refreshvalue1234567890", "first-value-0000000000", file)
  saveRefresh("refreshvalue1234567890", "second-value-111111111", file)
  assert.equal(latestRefresh("refreshvalue1234567890", file), "second-value-111111111", "同一凭据只留最新")
  saveRefresh("refreshvalue1234567890abcdef", "other-account-22222222", file)
  assert.equal(latestRefresh("refreshvalue1234567890abcdef", file), "other-account-22222222")
  assert.equal(latestRefresh("refreshvalue1234567890", file), "second-value-111111111", "不同凭据互不覆盖")
})

test("session：轮换后的 Cookie 立刻交给 persist（否则重启就掉线）", async () => {
  const persisted = []
  const session = createConsoleSession({
    credential: "firstrefreshvalue000001",
    credPath: join(tmpdir(), `crowllm-sess-${process.pid}-c.json`),
    fetchImpl: async () => {
      const exp = Math.floor(Date.now() / 1000) + 900
      return json({ data: { access_token: jwtOf(exp), access_expires_at: exp } }, 200, {
        "set-cookie": "new_api_refresh=rotated-abcdef123456; Path=/api/user/auth; HttpOnly",
      })
    },
    persist: async (v) => { persisted.push(v) },
  })
  await session.accessToken()
  assert.deepEqual(persisted, ["rotated-abcdef123456"])
})

test("session：credstore 里那枚被别的进程用旧（401）时，回退账号原件再试一次", async () => {
  const credPath = join(tmpdir(), `crowllm-sess-${process.pid}-f.json`)
  const original = "original-cookie-0123456789"
  const stored = "stale-stored-cookie-98765"
  saveRefresh(original, stored, credPath)
  const tried = []
  const exp = Math.floor(Date.now() / 1000) + 900
  const session = createConsoleSession({
    credential: original,
    credPath,
    fetchImpl: async (url, init) => {
      const used = String(init.headers.cookie).replace("new_api_refresh=", "")
      tried.push(used)
      if (used === stored) return json({ code: "AUTH_UNAUTHORIZED", message: "Unauthorized", success: false }, 401)
      return json({ data: { access_token: jwtOf(exp), access_expires_at: exp } }, 200, {
        "set-cookie": "new_api_refresh=fresh-after-fallback-123; Path=/api/user/auth",
      })
    },
  })
  const token = await session.accessToken()
  assert.ok(token)
  assert.deepEqual(tried, [stored, original], "必须先试 store 里的，再回退原件")
  assert.equal(latestRefresh(original, credPath), "fresh-after-fallback-123", "回退成功后要把新 Cookie 落盘")
})

test("credstore：同一账号里刷新 Cookie 与换出的 sk- key 并存互不覆盖", () => {
  const file = join(tmpdir(), `crowllm-cred2-${process.pid}-${Date.now()}.json`)
  saveRefresh("refreshvalue1234567890", "cookie-aaa-111111111", file)
  saveDerivedKey("refreshvalue1234567890", "sk-derived-key-123456", file)
  assert.equal(latestRefresh("refreshvalue1234567890", file), "cookie-aaa-111111111")
  assert.equal(latestDerivedKey("refreshvalue1234567890", file), "sk-derived-key-123456")
  saveRefresh("refreshvalue1234567890", "cookie-bbb-222222222", file)
  assert.equal(latestDerivedKey("refreshvalue1234567890", file), "sk-derived-key-123456", "轮换 Cookie 不能把 key 冲掉")
  assert.equal(saveDerivedKey("refreshvalue1234567890", "not-a-key", file), undefined)
  assert.equal(latestDerivedKey("refreshvalue1234567890", file), "sk-derived-key-123456", "非 sk- 形态不收")
})

test("loader：控制台 401 但存档有 sk- key → 聊天仍然可用（不等控制台）", async () => {
  const credPath = join(tmpdir(), `crowllm-cred3-${process.pid}-${Date.now()}.json`)
  saveDerivedKey("console-token-abcdefghijklmnop", "sk-saved-0123456789", credPath)
  const fetchImpl = async (url) => {
    if (String(url).includes("/api/")) return json({ code: "AUTH_UNAUTHORIZED", message: "Your session is no longer valid.", success: false }, 401)
    return json({ ok: true })
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, credPath })
  const opts = await plugin.auth.loader(async () => accountRecord({ key: "console-token-abcdefghijklmnop" }))
  assert.equal(opts.apiKey, "sk-saved-0123456789", "必须退回到存档的 sk- key，而不是 401")
})

// ---------------------------------------------------------------- relay 硬约束

const relayWith = (fetchImpl, extra = {}) =>
  createRelay({ fetchImpl, getAuth: async () => ({ key: "sk-test-0123456789" }), tokenOf: (a) => a.key, ...extra })

test("relay：上游连不上必须返回 Response（503 + kept），绝不抛异常", async () => {
  const relay = relayWith(async () => { throw new TypeError("fetch failed") })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 503)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
  assert.match((await res.json()).error.message, /连不上/)
})

test("relay：TTFB 超时 → 504，且 POST 不重试（注入 30ms 时钟，不等 30s）", async () => {
  let calls = 0
  const relay = relayWith((url, init) => {
    calls += 1
    return new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true }))
  }, { ttfbMs: 30 })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(calls, 1, "POST 只发一次（重发=双倍计费）")
  assert.equal(res.status, 504, `超时必须 504，实际 ${res.status}`)
})

test("relay：GET 连接层失败重试一次，第二次成功就正常返回", async () => {
  let calls = 0
  const relay = relayWith(async () => {
    calls += 1
    if (calls === 1) throw new TypeError("ECONNRESET")
    return json({ data: [{ id: "glm-5.4" }] })
  })
  const res = await relay("https://crowllm.com/v1/models", { method: "GET" })
  assert.equal(calls, 2)
  assert.equal(res.status, 200)
})

test("relay：200 + {success:false} 业务信封必须归一成真实错误，不能当正文给宿主", async () => {
  const relay = relayWith(async () => json({ success: false, message: "额度不足，请充值" }))
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 429)
  const body = await res.json()
  assert.match(body.error.message, /额度|余额/)
})

test("relay：stream:true 但上游回裸 JSON → 补成合法 SSE（否则宿主报 did not stream）", async () => {
  const relay = relayWith(async () => json({ id: "x", choices: [{ message: { role: "assistant", content: "你好" } }] }))
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: JSON.stringify({ stream: true, messages: [] }) })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /text\/event-stream/)
  const text = await res.text()
  const frames = text.split("\n\n").filter(Boolean)
  assert.equal(frames.length, 3, "delta 帧 + finish 帧 + [DONE]")
  const first = JSON.parse(frames[0].slice(6))
  assert.equal(first.object, "chat.completion.chunk")
  assert.equal(first.choices[0].delta.content, "你好", "message 必须转成 delta，否则宿主空回复")
  const fin = JSON.parse(frames[1].slice(6))
  assert.equal(fin.choices[0].finish_reason, "stop")
  assert.equal(frames[2].trim(), "data: [DONE]")
})

test("relay：非流式重包后必须去掉 content-encoding / content-length（否则解压失败）", async () => {
  const relay = relayWith(async () => new Response(JSON.stringify({ id: "x", choices: [] }), {
    status: 200,
    headers: { "content-type": "application/json", "content-encoding": "gzip", "content-length": "999" },
  }))
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.headers.get("content-encoding"), null)
  assert.equal(res.headers.get("content-length"), null)
  assert.equal((await res.json()).id, "x")
})

test("relay：容量类文案（无可用渠道）→ 503 可重试，不搁置模型也不动账号", async () => {
  const relay = relayWith(async () => json({ error: { code: "no available channel", message: "无可用渠道" } }, 429, { "retry-after": "60" }))
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 503)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept")
})

test("catalog：只列账号分组真能调的模型（计划外的不下发）", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  let group = ""
  const catalog = createCatalog({
    groupProvider: async () => group,
    fetchImpl: async (url) => {
      const u = String(url)
      if (u.includes("/api/pricing")) {
        return json({
          pricing_version: "test",
          data: [
            { model_name: "a:free", model_ratio: 0, model_price: 0, enable_groups: ["free", "pro"] },
            { model_name: "b-pro-only", model_ratio: 1, model_price: 0, enable_groups: ["pro"] },
            { model_name: "c-free", model_ratio: 0.2, model_price: 0, enable_groups: ["free"] },
          ],
        })
      }
      return json({ data: [{ id: "a:free" }, { id: "b-pro-only" }, { id: "zzz-unpriced" }] })
    },
  })
  const all = await catalog.read()
  assert.equal(Object.keys(all).length, 3, "分组未知时按定价表全给")
  assert.equal(all["zzz-unpriced"], undefined, "没有定价行的 id 不进目录（调不动）")
  group = "free"
  const free = await catalog.read()
  assert.deepEqual(Object.keys(free).sort(), ["a:free", "c-free"], "free 账号看不到 pro-only 模型")
})

test("errors：限流最多让用户等 10 秒；欠费不排队重试，账号不被标退出", async () => {
  const { errorResponseOf, asApiError } = await import("../src/errors.mjs")
  const throttled = errorResponseOf(asApiError(429, { error: { message: "Too many requests, retry later", code: "rate_limit" } }))
  assert.equal(throttled.status, 429)
  assert.equal(throttled.headers.get("retry-after"), "10", "上游写 60 秒也不干等，砍到 10")
  assert.equal(throttled.headers.get("x-magpie-sign-in"), "kept")

  const broke = errorResponseOf(asApiError(429, { error: { message: "insufficient_quota: balance is not enough" } }))
  assert.equal(broke.status, 429)
  assert.equal(broke.headers.get("retry-after"), null, "欠费重试没用，不给 retry-after")
  assert.match(await broke.text(), /额度或余额不足/)
})

// ---- 0.3.0：协议线 / retry-after 封顶 / 工具对象契约 / 多账号 ----------------------

test("provider：claude 走 anthropic、gemini 走 google(/v1beta)，其余走 openai-compatible", async () => {
  const { sdkFor, modelEntry } = await import("../src/provider.mjs")
  assert.equal(sdkFor({ id: "claude-sonnet-5", endpoints: ["openai", "anthropic"] }).npm, "@ai-sdk/anthropic")
  const g = sdkFor({ id: "gemini-3.8-flash", endpoints: ["openai", "gemini"] })
  assert.equal(g.npm, "@ai-sdk/google")
  assert.equal(g.url, "https://crowllm.com/v1beta")
  assert.equal(sdkFor({ id: "glm-4.7-flash:free", endpoints: ["openai", "openai-response"] }).npm, "@ai-sdk/openai-compatible")
  const paid = modelEntry({ id: "x", ratio: 0.5, completionRatio: 2, free: false, endpoints: ["openai"] })
  assert.equal(paid.costEstimated, true, "推算价必须标注来源")
  const free = modelEntry({ id: "y:free", ratio: 0, free: true, endpoints: ["openai"] })
  assert.ok(!free.costEstimated, "免费的 0 是站点声明，不是推算")
})

test("relay：上游 retry-after: 60 也封顶 10 秒（0.2.2 只封了默认值，这条是漏网）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: "slow down" } }), {
      status: 429, headers: { "content-type": "application/json", "retry-after": "60" },
    }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("retry-after"), "10")
})

test("relay：gemini 流路径纠正到 /v1beta，裸 JSON 也按 SSE 补帧", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  let seen = ""
  const relay = createRelay({
    fetchImpl: async (url) => { seen = String(url); return json({ candidates: [{ content: { parts: [{ text: "hi" }] } }] }) },
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/models/gemini-3.8-flash:streamGenerateContent?alt=sse", { method: "POST", body: "{}" })
  assert.match(seen, /\/v1beta\/models\/gemini-3\.8-flash:streamGenerateContent/)
  assert.match(res.headers.get("content-type"), /text\/event-stream/)
  const text = await res.text()
  assert.match(text, /data: \{/)
  assert.match(text, /candidates/)
  assert.ok(!text.includes("[DONE]"), "Gemini 线不发 [DONE]（Google SDK 不认，会解析报错）")
})

test("relay：gemini 数组错误信封 [{error}] 不吞成 200", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => json([{ error: { code: 400, message: "API key not valid", status: "INVALID_ARGUMENT" } }]),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1beta/models/g:generateContent", { method: "POST", body: "{}" })
  assert.ok(res.status >= 400, `错误被吞成 ${res.status}`)
})

test("errors：lane is busy 归 503 容量（实测 responses 免费车道文案）", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const e = asApiError(429, { error: { message: "The lane is busy right now, please retry shortly.", type: "rate_limit_exceeded" } })
  assert.equal(e.status, 503)
  assert.equal(e.kept, true)
})

test("tools：返回普通对象（不是 JSON 字符串）；account 参数选不到就报错并列出可用账号", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs")
  const dir = mkdtempSync(join(tmpdir(), "crowllm-tools-"))
  const store = join(dir, "auth.json")
  writeFileSync(store, JSON.stringify({
    "crowllm#alice": { type: "api", key: "sk-alice", metadata: { savedAt: "2026-12-11T10:00:00Z" } },
    "crowllm#bob": { type: "api", key: "sk-bob", metadata: { savedAt: "2026-12-11T12:00:00Z" } },
  }))
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}, 500), storePath: store })
  const st = await plugin.tool.status.execute({}, {})
  assert.equal(typeof st, "object")
  assert.equal(st.account, "crowllm#bob", "缺省取最近保存")
  const alice = await plugin.tool.status.execute({ account: "alice" }, {})
  assert.equal(alice.account, "crowllm#alice")
  const miss = await plugin.tool.quota.execute({ account: "carol" }, {})
  assert.equal(miss.ok, false)
  assert.match(miss.error, /carol/)
  assert.deepEqual(miss.accounts, ["crowllm#alice", "crowllm#bob"])
  assert.ok(st.modelsByGroup.free >= 20 && st.modelsByGroup.pro >= 90, "分组模型数来自静态表")
})

test("relay：非流式 body 挂死 + 宿主取消 → 返回 5xx Response 而不是抛异常（铁律「绝不抛」覆盖 body 阶段）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => new Response(new ReadableStream({ start() { /* 永不产出 */ } }), {
      status: 200, headers: { "content-type": "application/json" },
    }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const ctrl = new AbortController()
  const pending = relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}", signal: ctrl.signal })
  setTimeout(() => ctrl.abort(new Error("host cancelled")), 30)
  const res = await pending   // 0.3.0 之前这里直接 reject
  assert.ok(res instanceof Response)
  assert.ok(res.status >= 500)
  assert.equal(res.headers.get("x-magpie-sign-in"), "kept", "取消/断流不能连坐账号")
})

test("relay：非流式 body 中途断流 → 返回 5xx Response 而不是抛异常", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => new Response(new ReadableStream({
      start(c) { c.enqueue(new TextEncoder().encode("{\"par")); c.error(new Error("upstream reset")) },
    }), { status: 200, headers: { "content-type": "application/json" } }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.ok(res instanceof Response)
  assert.ok(res.status >= 500)
})

// ---- 0.3.2：错误体挂死 / 里程碑漏转 / getAuth 误标 / 分组竞态 ----------------------

test("relay：429 错误体读失败仍归一（429 + retry-after 封顶 10s，不挂不抛）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  // body 立刻 error 模拟「错误体读不完」：必须返回 429 Response 而不是挂/抛
  const relay = createRelay({
    fetchImpl: async () => new Response(new ReadableStream({
      start(c) { c.error(new Error("reset")) },
    }), { status: 429, headers: { "content-type": "application/json", "retry-after": "60" } }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("retry-after"), "10")
})

test("relay：stream:true 裸 JSON body 断流 → 5xx Response（不挂不抛）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => new Response(new ReadableStream({
      start(c) { c.error(new Error("reset")) },
    }), { status: 200, headers: { "content-type": "application/json" } }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: JSON.stringify({ stream: true }) })
  assert.ok(res instanceof Response)
  assert.ok(res.status >= 500)
})

test("checkin：collect/repost 只回 granted 时本地补 earned —— 刚领的转数必须被转掉（0.3.2 前漏转）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  const calls = []
  const consoleClient = {
    crewStatus: async () => ({ active: true, repost_url: "https://x/post", platforms: [] }),
    crewWheel: async () => ({ bank: { small: { earned: 0, spent: 0 }, daily: { available: false }, tasks: [] }, clicks: 10, collected: 0, thresholds: [5, 10] }),
    crewCollect: async () => { calls.push("collect"); return { granted: 2 } },   // 站点实证：只回 granted:int
    crewRepost: async () => { calls.push("repost"); return { granted: true } },  // 只回 granted:true
    crewSpin: async () => { calls.push("spin"); return { spin: { id: calls.length, kind: "credit", quota: 500_000 }, bank: { small: { earned: 3, spent: calls.filter((c) => c === "spin").length } } } },
    crewDaily: async () => ({ granted: false }),
  }
  const runner = createCrewRunner({ consoleClient })
  const r = await runner.run({ token: "t" })
  assert.equal(r.spins, 3, "collect 2 + repost 1 = 3 次必须全转掉")
  assert.equal(r.credit, 1_500_000)
  assert.equal(r.left, 0)
})

test("checkin：getAuth 抛错不标 expired（宿主抖动不能连坐账号）", async () => {
  const { createCheckinHook } = await import("../src/checkin.mjs")
  const hook = createCheckinHook({ consoleClient: {}, runner: {} })
  const r = await hook(async () => { throw new Error("host hiccup") })
  assert.equal(r.outcome, "failed")
  assert.equal(r.signIn, "kept")
})

test("catalog：load 期间分组变化 → 不缓存旧分组目录（下次 read 重新拉）", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  let group = ""
  let fetches = 0
  const pricing = { data: [
    { model_name: "a:free", model_ratio: 0, model_price: 0, enable_groups: ["free", "pro"], supported_endpoint_types: ["openai"] },
    { model_name: "b-pro", model_ratio: 1, model_price: 0, enable_groups: ["pro"], supported_endpoint_types: ["openai"] },
  ], pricing_version: "v1" }
  const cat = createCatalog({
    fetchImpl: async (url) => {
      if (String(url).includes("/api/pricing")) {
        fetches++
        group = "free"   // 模拟：fetch 期间登录完成、分组落地
        return new Response(JSON.stringify(pricing), { status: 200, headers: { "content-type": "application/json" } })
      }
      return new Response("{}", { status: 404 })
    },
    groupProvider: async () => group,
  })
  await cat.read()
  const n1 = fetches
  await cat.read()   // 分组在 load 中途从 "" 变 "free"：这份目录不能当 10 分钟缓存
  assert.ok(fetches > n1, "旧分组目录被缓存了（竞态回归）")
})



// ---------------------------------------------------------------- 0.3.2 审计回归（实测复现 → 修复 → 回归）

test("relay：signal 预先 abort + 非流式 body 永不出 → 有界落定，绝不永挂（P0）", async () => {
  const ctrl = new AbortController()
  ctrl.abort(new Error("host stopped"))
  const relay = relayWith(async () => new Response(new ReadableStream({
    start() {}, pull() {}, cancel() {},
  }), { status: 200, headers: { "content-type": "application/json" } }))
  const started = Date.now()
  const res = await Promise.race([
    relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}", signal: ctrl.signal }),
    new Promise((_, reject) => setTimeout(() => reject(new Error("HUNG")), 1500)),
  ])
  assert.ok(Date.now() - started < 1500)
  assert.ok(res.status >= 500)
})

test("relay：signal 预先 abort → 根本不发请求，立刻错误 Response（P1）", async () => {
  const ctrl = new AbortController()
  ctrl.abort(new Error("host stopped"))
  let calls = 0
  const relay = relayWith(async () => { calls += 1; return json({ ok: true }) })
  const res = await relay("https://crowllm.com/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ stream: true }), signal: ctrl.signal,
  })
  assert.equal(calls, 0, "预先 abort 不许碰上游")
  assert.ok(res.status >= 500)
})

test("relay：SSE 中途 abort → cancel 上游并错误落定，不再 pull", async () => {
  const ctrl = new AbortController()
  let cancelled = false
  let pulls = 0
  const relay = relayWith(async () => new Response(new ReadableStream({
    pull(c) {
      pulls += 1
      if (pulls === 1) c.enqueue(new TextEncoder().encode("data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}\n\n"))
      // 第二帧起挂住，等 abort
    },
    cancel() { cancelled = true },
  }), { status: 200, headers: { "content-type": "text/event-stream" } }))
  const res = await relay("https://crowllm.com/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ stream: true }), signal: ctrl.signal,
  })
  assert.equal(res.status, 200)
  const reader = res.body.getReader()
  const first = await reader.read()
  assert.ok(!first.done)
  ctrl.abort(new Error("host stopped"))
  await assert.rejects(() => reader.read())
  assert.equal(cancelled, true, "abort 必须 cancel 上游 reader")
})

test("relay：input 为 Request 对象或相对路径 → 返回 Response 不抛（P1）", async () => {
  const relay = relayWith(async (url) => {
    assert.match(String(url), /^https:\/\/crowllm\.com\//)
    return json({ ok: true })
  })
  const viaRequest = await relay(new Request("https://crowllm.com/v1/models"))
  assert.equal(viaRequest.status, 200)
  const viaRelative = await relay("/v1/models")
  assert.equal(viaRelative.status, 200)
})

test("auth：headerSafe 交替坏值不漏判（g 正则 lastIndex 抖动）", async () => {
  const { headerSafe } = await import("../src/auth.mjs")
  assert.equal(headerSafe("a中"), "")
  assert.equal(headerSafe("中a"), "")
  assert.equal(headerSafe("中bc"), "")
  assert.equal(headerSafe("abc"), "abc")
})

test("errors：200 信封 / 字符串 error / capacity 上下文 / plan gate 错分修正", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  assert.equal(asApiError(200, { code: "AUTH_UNAUTHORIZED", success: false }).status, 401)
  assert.equal(asApiError(200, { error: "This API key is not valid." }).status, 401)
  assert.ok(asApiError(200, { error: "upstream exploded" }).status >= 400)
  assert.equal(asApiError(400, { message: "request exceeds the capacity of the context window" }).status, 400)
  const plan = asApiError(403, { message: "This model is not available for your plan" })
  assert.equal(plan.status, 403)
  assert.equal(plan.kept, true)
})

test("credstore：损坏文件保全不静默抹掉；候选环保留新旧两枚（0.3.8 取代 mintedAt 拒绝）", async () => {
  const { latestRefresh, saveRefresh, latestEntry } = await import("../src/credstore.mjs")
  const path = join(tmpdir(), "magpie-crowllm-cred-" + Date.now() + ".json")
  saveRefresh("sk-a", "aaaaaaaaaaaaaaaa", path, 1000)
  writeFileSync(path, "{ broken json")
  saveRefresh("sk-b", "bbbbbbbbbbbbbbbb", path, 1000)
  assert.equal(latestRefresh("sk-b", path), "bbbbbbbbbbbbbbbb")
  // 损坏现场必须改名保全（取证/人工恢复的依据），而不是被下一次写入静默覆盖
  const kept = readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)) && x.includes(".corrupt-"))
  assert.equal(kept.length, 1)
  assert.match(readFileSync(join(tmpdir(), kept[0]), "utf8"), /broken json/)
  // 服务端轮换顺序客户端不可知：旧值不丢弃，只作为候选留在环里由 401 淘汰
  saveRefresh("sk-a", "cccccccccccccccc", path, 2000)
  saveRefresh("sk-a", "dddddddddddddddd", path, 1000)
  const entry = latestEntry("sk-a", path)
  assert.equal(entry.refresh, "dddddddddddddddd", "最后落盘的那枚是主值")
  const ring = entry.candidates.map((c) => c.refresh)
  assert.ok(ring.includes("cccccccccccccccc") && ring.includes("dddddddddddddddd"), `两枚都必须在环里，实测 ${ring}`)
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)))) unlinkSync(join(tmpdir(), f))
})

test("session：并发刷新一个调用方 abort 不连坐另一个（P1）", async () => {
  const { createConsoleSession } = await import("../src/session.mjs")
  let calls = 0
  const sess = createConsoleSession({
    credential: "r".repeat(20),
    fetchImpl: async () => {
      calls += 1
      await new Promise((r) => setTimeout(r, 40))
      return json({ success: true, data: { access_token: "jwt", expires_in: 900 } })
    },
    credPath: join(tmpdir(), "magpie-crowllm-sess-" + Date.now() + ".json"),
    timeoutMs: 2000,
  })
  const a = new AbortController()
  const pa = sess.accessToken({ signal: a.signal }).catch((e) => "ERR:" + (e?.message ?? e))
  const pb = sess.accessToken().catch((e) => "ERR:" + (e?.message ?? e))
  setTimeout(() => a.abort(new Error("caller A cancelled")), 5)
  const [ra, rb] = await Promise.all([pa, pb])
  assert.equal(calls, 1)
  // 共享刷新不再绑定任何调用方 signal：A 取消既不连坐 B，也不打断共享刷新本身
  assert.match(String(rb), /^jwt$/, "无 signal 的 B 不该被 A 取消连坐")
  assert.match(String(ra), /^jwt$/, "共享刷新自身有超时兜底，不被单个调用方取消")
})

test("console：headers 到达但 body 挂死 → 超时内落定（P1）", async () => {
  const { createConsole } = await import("../src/console.mjs")
  const client = createConsole({
    fetchImpl: async (url, init) => new Response(new ReadableStream({
      start(c) { init.signal.addEventListener("abort", () => c.error(init.signal.reason), { once: true }) },
      pull() {},
    }), { status: 200 }),
    timeoutMs: 50,
  })
  const started = Date.now()
  await assert.rejects(() => client.self({ token: "x.y.z" }), /超时|不可达|timeout/i)
  assert.ok(Date.now() - started < 1500)
})

test("catalog：官方 facts 被消费 + 分组过滤后为空视同失败（P1）", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const pricing = {
    data: [
      { model_name: "new:free", vendor_name: "v", enable_groups: ["free"], model_ratio: 0, model_price: 0 },
      { model_name: "pro-only", vendor_name: "v", enable_groups: ["pro"], model_ratio: 1, model_price: 0 },
    ],
    official_pricing: { "new:free": { facts: { context: 999999, output: 12345, tool_call: true, input_modalities: ["text", "image"] } } },
  }
  const cat = createCatalog({
    fetchImpl: async (url) => String(url).includes("/api/pricing") ? json(pricing) : json({ data: [] }),
    groupProvider: async () => "free",
  })
  const models = await cat.read()
  assert.equal(models["new:free"].limit.context, 999999)
  assert.equal(models["new:free"].limit.output, 12345)
  assert.equal(models["new:free"].capabilities.toolcall, true)
  assert.deepEqual(models["new:free"].modalities.input, ["text", "image"])
  assert.equal(models["pro-only"], undefined)

  const emptyPricing = { data: [{ model_name: "pro-only", enable_groups: ["pro"], model_ratio: 1, model_price: 0 }] }
  const emptyCat = createCatalog({
    fetchImpl: async (url) => String(url).includes("/api/pricing") ? json(emptyPricing) : json({ data: [] }),
    groupProvider: async () => "free",
  })
  const empty = await emptyCat.read()
  assert.ok(!empty || Object.keys(empty).length === 0)
  assert.ok(emptyCat.meta().count > 0, "空过滤不许覆盖旧/静态目录")
})

test("index：accountGroup 并发去重 + 切号后不串分组（P1）", async () => {
  let selfCalls = 0
  let groupNow = "pro"
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.includes("/api/user/self")) { selfCalls += 1; return json({ success: true, data: { group: groupNow } }) }
    if (u.includes("/api/pricing")) return json({ data: [
      { model_name: "a:free", enable_groups: ["free"], model_ratio: 0, model_price: 0 },
      { model_name: "b-pro", enable_groups: ["pro"], model_ratio: 1, model_price: 0 },
    ] })
    if (u.includes("/v1/models")) return json({ data: [] })
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, storePath: join(tmpdir(), "magpie-crowllm-group-" + Date.now() + ".json") })
  const authPro = authConsole()
  await plugin.auth.loader(async () => authPro)   // 接线 getAuthRef（accountGroup 用插件级 auth）
  await Promise.all([
    plugin.provider.models({}, { auth: authPro }),
    plugin.provider.models({}, { auth: authPro }),
    plugin.provider.models({}, { auth: authPro }),
  ])
  assert.equal(selfCalls, 1, "3 个并发只读 1 次 /api/user/self")
  const pro = await plugin.provider.models({}, { auth: authPro })
  assert.ok(pro["b-pro"])
  groupNow = "free"
  const authFree = accountRecord({ key: "z".repeat(40), consoleToken: jwtOf(Math.floor(Date.now() / 1000) + 3600, { sub: "free-user" }), user: { id: 8, username: "free-tester" } })
  await plugin.auth.loader(async () => authFree)
  const free = await plugin.provider.models({}, { auth: authFree })
  assert.equal(free["b-pro"], undefined, "切号后不能串 pro 分组")
  assert.ok(free["a:free"])
})

test("index：静态目录回退打 magpie.fellBack 标记", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}, 503), storePath: join(tmpdir(), "magpie-crowllm-fb-" + Date.now() + ".json") })
  const models = await plugin.provider.models({}, { auth: authKey() })
  assert.equal(models[Symbol.for("magpie.fellBack")], true)
})

test("tools：model_health 返回定价健康度与 /api/perf-metrics 时序", async () => {
  const pricing = { data: [{ model_name: "m:free", enable_groups: ["free"], model_ratio: 0, model_price: 0, success_rate_24h: 87.5, avg_latency_ms_24h: 900, request_count_24h: 42 }] }
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.includes("/api/pricing")) return json(pricing)
    if (u.includes("/v1/models")) return json({ data: [] })
    if (u.includes("/api/perf-metrics")) return json({ success: true, data: { ttft: Array.from({ length: 20 }, (_, i) => [i, i]) } })
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, storePath: join(tmpdir(), "magpie-crowllm-health-" + Date.now() + ".json") })
  const out = await plugin.tool.model_health.execute({ model: "m:free" }, {})
  assert.equal(out.ok, true)
  assert.equal(out.pricing24h.successRate24h, 87.5)
  assert.equal(out.perf.ttft.length, 12)
})

test("usage：sk-only 路径缓存，两次读只打一次账单端点", async () => {
  let calls = 0
  const fetchImpl = async (url) => {
    calls += 1
    const u = String(url)
    if (u.includes("/billing/subscription")) return json({ hard_limit_usd: 1.5 })
    if (u.includes("/billing/usage")) return json({ total_usage: 50 })
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, storePath: join(tmpdir(), "magpie-crowllm-usage-" + Date.now() + ".json") })
  await plugin.auth.usage(async () => authKey(), {}, {})
  await plugin.auth.usage(async () => authKey(), {}, {})
  assert.equal(calls, 2, "sk-only 两次读只打一次账单端点（2 个端点各 1 次）")
})

test("checkin：deadline 到点返回 partial（含 wheel 前到点，不 TDZ 崩溃）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  const runner = createCrewRunner({ consoleClient: {} })
  const out = await runner.run({ token: "x", status: { active: true }, deadlineMs: -1 })
  assert.equal(out.timed_out, true)
  assert.equal(out.outcome, "partial")
  assert.match(out.message, /再调一次/)
})

test("checkin：hook 复用已取的 crew/status，一次签到只打一次状态端点", async () => {
  let statusCalls = 0
  const consoleClient = {
    crewStatus: async () => { statusCalls += 1; return { active: false } },
  }
  const { createCheckinHook, createCrewRunner } = await import("../src/checkin.mjs")
  const hook = createCheckinHook({ consoleClient, runner: createCrewRunner({ consoleClient }) })
  const out = await hook(async () => accountRecord({ key: "sk-x", consoleToken: liveToken(), user: { id: 7, username: "t" } }))
  assert.equal(out.outcome, "inactive")
  assert.equal(statusCalls, 1)
})

test("index：冷启动先 models 后 loader —— 用调用方 auth 兜底，free 账号不见 pro 模型", async () => {
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.includes("/api/user/self")) return json({ success: true, data: { group: "free" } })
    if (u.includes("/api/pricing")) return json({ data: [
      { model_name: "a:free", enable_groups: ["free"], model_ratio: 0, model_price: 0 },
      { model_name: "b-pro", enable_groups: ["pro"], model_ratio: 1, model_price: 0 },
    ] })
    if (u.includes("/v1/models")) return json({ data: [] })
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, storePath: join(tmpdir(), "magpie-crowllm-cold-" + Date.now() + ".json") })
  // 不调 loader，直接 models（宿主冷启动顺序）
  const models = await plugin.provider.models({}, { auth: authConsole() })
  assert.ok(models["a:free"])
  assert.equal(models["b-pro"], undefined)
})

test("relay：Request 对象输入（init 缺省）—— POST 不当 GET、不重试、include_usage 照注", async () => {
  const calls = []
  const failRelay = createRelay({
    fetchImpl: async (url, init) => { calls.push(init?.method); throw new Error("connection reset") },
    getAuth: async () => ({ key: "sk-x" }), tokenOf: (a) => a.key,
  })
  const req = new Request("https://crowllm.com/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "m", stream: true }),
    headers: { "content-type": "application/json" },
  })
  const res = await failRelay(req)
  assert.ok(res.status >= 500)
  assert.equal(calls.length, 1, "POST 连接失败绝不重试（双倍计费）")
  assert.equal(calls[0], "POST")

  let seen = null
  const okRelay = createRelay({
    fetchImpl: async (url, init) => { seen = init; return json({ choices: [{ message: { content: "hi" } }] }) },
    getAuth: async () => ({ key: "sk-x" }), tokenOf: (a) => a.key,
  })
  const req2 = new Request("https://crowllm.com/v1/chat/completions", {
    method: "POST", body: JSON.stringify({ model: "m", stream: true }),
    headers: { "content-type": "application/json" },
  })
  const res2 = await okRelay(req2)
  assert.equal(res2.status, 200)
  assert.equal(seen.method, "POST")
  const sent = JSON.parse(typeof seen.body === "string" ? seen.body : new TextDecoder().decode(seen.body))
  assert.equal(sent.stream_options.include_usage, true, "Request 体也要注入 include_usage")
})

test("relay：GET Request 连接失败仍重试一次；Request.signal 预先 abort 立刻落定", async () => {
  let n = 0
  const relay = createRelay({
    fetchImpl: async () => { n += 1; throw new Error("connection reset") },
    getAuth: async () => ({ key: "sk-x" }), tokenOf: (a) => a.key,
  })
  const res = await relay(new Request("https://crowllm.com/v1/models"))
  assert.ok(res.status >= 500)
  assert.equal(n, 2, "GET 重试一次")

  const ctrl = new AbortController(); ctrl.abort(new Error("stop"))
  const relay2 = createRelay({
    fetchImpl: async () => { throw new Error("不该走到这里") },
    getAuth: async () => ({ key: "sk-x" }), tokenOf: (a) => a.key,
  })
  const res2 = await relay2(new Request("https://crowllm.com/v1/models", { signal: ctrl.signal }))
  assert.ok(res2.status >= 500)
})

test("credstore：陈旧锁（死 pid）可抢，写完只删自己的锁；拒绝覆盖不给死链续命", async () => {
  const { saveRefresh, latestRefresh } = await import("../src/credstore.mjs")
  const path = join(tmpdir(), "magpie-crowllm-lock-" + Date.now() + ".json")
  // 死 pid + 超龄锁 → 必须能抢下来完成写入
  writeFileSync(path + ".lock", "999999999 " + (Date.now() - 60_000))
  saveRefresh("sk-lock", "eeeeeeeeeeeeeeee", path, 5000)
  assert.equal(latestRefresh("sk-lock", path), "eeeeeeeeeeeeeeee")
  assert.ok(!readdirSync(tmpdir()).includes(basename(path) + ".lock"), "锁必须释放")
  // 候选环：不按时间戳拒绝，旧值留在环里由 401 淘汰，主值取最后落盘的那枚
  const before = JSON.parse(readFileSync(path, "utf8"))
  const fp = Object.keys(before)[0]
  await new Promise((r) => setTimeout(r, 10))
  saveRefresh("sk-lock", "ffffffffffffffff", path, 1000)
  const after = JSON.parse(readFileSync(path, "utf8"))
  assert.equal(after[fp].refresh, "ffffffffffffffff")
  const ring = after[fp].candidates.map((c) => c.refresh)
  assert.ok(ring.includes("eeeeeeeeeeeeeeee") && ring.includes("ffffffffffffffff"), `两枚都保留，实测 ${ring}`)
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)))) unlinkSync(join(tmpdir(), f))
})

test("provider：0% 成功率但有流量的模型必须带 health 警告，不能被藏掉", async () => {
  const { modelEntry } = await import("../src/provider.mjs")
  const e = modelEntry({ id: "bad:free", free: true, toolcall: true, successRate: 0, latencyMs: 9000, requests24h: 500 })
  assert.ok(e.health, "有流量就要报健康度")
  assert.equal(e.health.successRate24h, 0)
  const none = modelEntry({ id: "cold:free", free: true, toolcall: true, successRate: 0, latencyMs: 0, requests24h: 0 })
  assert.equal(none.health, undefined)
})

test("credstore：新鲜活锁竞争 → 等待后放弃落盘，绝不裸跑临界区、绝不删别人的锁", async () => {
  const path = join(tmpdir(), "crowllm-lock2-" + Date.now() + ".json")
  writeFileSync(path + ".lock", process.pid + " " + Date.now() + " foreign-token")
  const t0 = Date.now()
  saveRefresh("sk-contend", "eeeeeeeeeeeeeeee", path, 5000)
  assert.ok(Date.now() - t0 >= 4500, "拿不到锁必须等（有界），不能直接写")
  assert.ok(!latestRefresh("sk-contend", path), "没拿到锁就不许落盘")
  assert.equal(readFileSync(path + ".lock", "utf8").includes("foreign-token"), true, "不许删别人的锁")
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)))) unlinkSync(join(tmpdir(), f))
})

test("session：内存值已死时，别的进程轮换出的新 Cookie 必须被尝试（跨进程假 401）", async () => {
  const path = join(tmpdir(), "crowllm-sess-" + Date.now() + ".json")
  const cred = "refreshcookieAAAA1234"
  saveRefresh(cred, "cookieV1aaaaaaaaaaaa", path, 1000)
  const seen = []
  const session = createConsoleSession({
    credential: cred, credPath: path,
    fetchImpl: async (url, init) => {
      const c = String(init.headers.cookie).replace("new_api_refresh=", "")
      seen.push(c)
      // 只有 V2 活着（模拟另一进程已轮换、V1 被站点作废）
      if (c !== "cookieV2bbbbbbbbbbbb") return json({ message: "refresh token expired" }, 401)
      return json({ data: { access_token: jwtOf(Math.floor(Date.now() / 1000) + 900), access_expires_at: Math.floor(Date.now() / 1000) + 900 } })
    },
  })
  saveRefresh(cred, "cookieV2bbbbbbbbbbbb", path, Date.now())   // 另一进程轮换落盘
  await session.accessToken()
  assert.ok(seen.includes("cookieV2bbbbbbbbbbbb"), `盘上活链必须被尝试，实测 ${seen}`)
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)))) unlinkSync(join(tmpdir(), f))
})

test("usage：订阅拉取失败 ≠ 无订阅 —— 钱包 0 赠金 0 也不许判 used:100；失败回退不串别的账号", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  const future = Math.floor(Date.now() / 1000) + 86400
  let failSubs = true
  const consoleClient = {
    self: async () => ({ quota: 0, earned_quota: 0, group: "free" }),
    subscriptionSelf: async () => {
      if (failSubs) throw Object.assign(new Error("subs 5xx"), { status: 500 })
      return { subscriptions: [{ subscription: { status: "active", end_time: future, amount_total: 1000000, amount_used: 0, title: "Pro" } }] }
    },
  }
  const reader = createUsageReader({ consoleClient, fetchImpl: async () => json({}) })
  const authA = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600, { sub: "acct-a" }), metadata: { who: "acct-a" } }
  const out = await reader.read(async () => authA, "crowllm")
  const wallet = out.windows.find((w) => w.name === "钱包")
  assert.equal(wallet.used, undefined, "订阅未知不许判耗尽")
  // A 拿到订阅后，B 的订阅失败：绝不回退成 A 的订阅
  failSubs = false
  await reader.read(async () => authA, "crowllm")
  failSubs = true
  const authB = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600, { sub: "acct-b" }), metadata: { who: "acct-b" } }
  const outB = await reader.read(async () => authB, "crowllm")
  assert.ok(!outB.windows.some((w) => w.name === "Pro"), "B 不许显示 A 的订阅")
})

test("usage：冷启动失败也节流 —— 5 秒内第二次读不再打站点", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let calls = 0
  const consoleClient = {
    self: async () => { calls += 1; throw Object.assign(new Error("net down"), { status: 500 }) },
    subscriptionSelf: async () => ({}),
  }
  const reader = createUsageReader({ consoleClient, fetchImpl: async () => json({}) })
  const auth = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600, { sub: "cold" }) }
  const a = await reader.read(async () => auth, "crowllm")
  assert.ok(a.error)
  const n = calls
  const b = await reader.read(async () => auth, "crowllm")
  assert.equal(calls, n, "FAIL_TTL 内不许再打上游")
  assert.ok(b.error)
})

test("relay：Anthropic 原生线 type:error 首帧 → 归一错误，不承诺 200 透传", async () => {
  const relay = relayWith(async () => sse(['data: {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}\n\n']))
  const res = await relay("https://crowllm.com/v1/messages", { method: "POST", body: JSON.stringify({ stream: true }) })
  assert.ok(res.status >= 400, "错误帧被当正常帧承诺 200：" + res.status)
})

test("relay：二进制直通是 pull 驱动 —— 消费端不读，上游不许全量泵进内存", async () => {
  let pulls = 0
  const upstream = new ReadableStream({
    pull(c) { pulls += 1; if (pulls <= 5) c.enqueue(new Uint8Array([pulls])); else c.close() },
  })
  const relay = relayWith(async () => new Response(upstream, { status: 200, headers: { "content-type": "image/png" } }))
  const res = await relay("https://crowllm.com/v1/images/generations", { method: "POST", body: "{}" })
  const reader = res.body.getReader()
  await reader.read()
  await new Promise((r) => setTimeout(r, 60))
  assert.ok(pulls <= 3, "pull 驱动：上游只该被读消费端要的帧数（实际 " + pulls + "）")
  await reader.cancel()
})

test("relay：入站 headers 含非法值 → 502 Response，绝不抛 TypeError", async () => {
  const relay = relayWith(async () => json({ ok: true }))
  const res = await relay("https://crowllm.com/v1/models", { headers: { "x-bad": "a\nb" } })
  assert.equal(res.status, 502)
})

test("console：ensureKey 不选受限/耗尽的 key —— 宁可新建", async () => {
  let created = false
  const client = createConsole({
    fetchImpl: async (url, init) => {
      const u = String(url)
      if (u.includes("/api/token/") && init?.method === "POST" && u.endsWith("/key")) return json({ success: true, data: { key: "abc123" } })
      if (u.includes("/api/token/") && init?.method === "POST") { created = true; return json({ success: true, data: { id: 2 } }) }
      if (u.includes("/api/token/")) return json({ success: true, data: { items: [
        { id: 1, name: "other", status: 1, unlimited_quota: false, remain_quota: 0, model_limits_enabled: false, created_time: 9 },
        { id: 3, name: "limited", status: 1, unlimited_quota: true, model_limits_enabled: true, created_time: 8 },
      ] } })
      return json({ success: true, data: {} })
    },
  })
  const got = await client.ensureKey({ token: "t", name: "magpie" })
  assert.equal(created, true, "耗尽/受限 key 不可用，必须新建")
  assert.equal(got.key, "sk-abc123")
})

test("checkin：单跳挂死也按 deadline 返回 partial —— 不超宿主硬限", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  const consoleClient = {
    crewStatus: async () => ({ active: true }),
    crewWheel: () => new Promise(() => {}),   // 永久挂住
  }
  const runner = createCrewRunner({ consoleClient })
  const t0 = Date.now()
  const r = await runner.run({ token: "x", deadlineMs: 300 })
  assert.equal(r.timed_out, true)
  assert.ok(Date.now() - t0 < 2000, "到点必须落定 partial")
})

test("relay：欠费类 429 不带 retry-after（充值才会好，宿主立即失败）；限流 429 封顶 10s", async () => {
  const credit = relayWith(async () => json({ error: { message: "insufficient_quota: 余额不足", type: "insufficient_quota" } }, 402))
  const r1 = await credit("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(r1.status, 429)
  assert.equal(r1.headers.get("retry-after"), null, "欠费不许给 retry-after 让宿主空转重试")
  const rate = relayWith(async () => json({ error: { message: "too many requests" } }, 429, { "retry-after": "60" }))
  const r2 = await rate("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(r2.status, 429)
  assert.equal(r2.headers.get("retry-after"), "10", "上游 60s 砍到 10s")
})

test("relay：/models 成功体也走 body 看门狗 —— 预先 abort 立刻错误 Response", async () => {
  const ctrl = new AbortController()
  ctrl.abort(new Error("stop"))
  const relay = relayWith(async () => new Response(new ReadableStream({ pull() {} }), { status: 200, headers: { "content-type": "application/json" } }))
  const res = await relay("https://crowllm.com/v1/models", { signal: ctrl.signal })
  assert.ok(res.status >= 500, "/models body 挂死/取消必须落定错误")
})

test("tools：key 空名回落 magpie；quota 单位与 provider 同源", async () => {
  const { createTools } = await import("../src/tools.mjs")
  const { QUOTA_PER_UNIT } = await import("../src/provider.mjs")
  let seenName = null
  const consoleClient = {
    ensureKey: async ({ name }) => { seenName = name; return { key: "sk-abc123", id: 1, name, created: false } },
    self: async () => ({ quota: 0, earned_quota: 0, group: "free" }),
    subscriptionSelf: async () => ({ subscriptions: [] }),
    logs: async () => ({ items: [] }),
  }
  const catalog = { read: async () => null, entries: () => [], meta: () => ({ count: 0 }) }
  const tools = createTools({ consoleClient, catalog, runner: {}, storePath: join(tmpdir(), "crowllm-nonstore-" + Date.now() + ".json") })
  // 未登录时 key 工具先报未登录 —— 用真实 store 形状注入一个账号
  const store = join(tmpdir(), "crowllm-keystore-" + Date.now() + ".json")
  writeFileSync(store, JSON.stringify({ "crowllm#t": { type: "api", key: liveToken(), metadata: { savedAt: "2026-12-11T00:00:00Z" } } }))
  const tools2 = createTools({ consoleClient, catalog, runner: {}, storePath: store })
  const out = await tools2.key.execute({ name: "   " })
  assert.equal(out.ok, true)
  assert.equal(seenName, "magpie", "空白名必须回落 magpie，不建无名 key")
  const q = await tools2.quota.execute({ logs: 0 })
  assert.equal(q.quotaPerUsd, QUOTA_PER_UNIT)
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith("crowllm-keystore-") || x.startsWith("crowllm-nonstore-"))) unlinkSync(join(tmpdir(), f))
})

test("session：落盘失败后内存活链不许被盘上旧死值覆盖（0.3.4 P1 回归）", async () => {
  const path = join(tmpdir(), "crowllm-sess-" + Date.now() + "-p1.json")
  const cred = "refreshcookieBBBB1234"
  saveRefresh(cred, "cookieV1aaaaaaaaaaaa", path, 1000)
  let seenCookie = ""
  let n = 0
  let dead = ""
  const session = createConsoleSession({
    credential: cred, credPath: path,
    persist: async () => { throw new Error("disk on fire") },   // 落盘必失败
    fetchImpl: async (url, init) => {
      seenCookie = init.headers.cookie
      n++
      if (dead && seenCookie.includes(dead)) return json({ message: "refresh token expired" }, 401)
      const headers = n === 1 ? { "set-cookie": "new_api_refresh=cookieV2bbbbbbbbbbbb; Path=/api/user/auth; HttpOnly" } : {}
      return new Response(JSON.stringify({ data: { access_token: jwtOf(Math.floor(Date.now() / 1000) + 900), access_expires_at: Math.floor(Date.now() / 1000) + 900 } }), { status: 200, headers })
    },
  })
  await session.accessToken()
  assert.ok(seenCookie.includes("cookieV1aaaaaaaaaaaa"))
  // 盘上仍是 V1@1000（落盘失败）；内存是 V2 —— 必须先用内存活链，不许退回盘上死值
  await session.accessToken({ force: true })
  assert.ok(seenCookie.includes("cookieV2bbbbbbbbbbbb"), "内存活链被盘上死值覆盖 = 假 401")
  // 内存值也失效时，盘上另一进程轮换出的值仍要能接上
  saveRefresh(cred, "cookieV3cccccccccccc", path, Date.now() + 1000)
  dead = "cookieV2bbbbbbbbbbbb"
  await session.accessToken({ force: true })
  assert.ok(seenCookie.includes("cookieV3cccccccccccc"), "内存值失效后，盘上活链仍须被尝试")
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)))) unlinkSync(join(tmpdir(), f))
})

test("session：过期时间未知 + 刷新链 → 铸后 60s 内复用，不每次重铸（轮换风暴）", async () => {
  let calls = 0
  const session = createConsoleSession({
    credential: "refreshcookieCCCC1234",
    credPath: join(tmpdir(), "crowllm-sess-" + Date.now() + "-ttl.json"),
    fetchImpl: async () => { calls++; return json({ data: { access_token: "opaque-access-token-1234567890" } }) },
  })
  await session.accessToken()
  await session.accessToken()
  await session.accessToken()
  assert.equal(calls, 1, "expiresAt=0 不该每次调用都重铸")
})

test("usage：控制台失败回退不串账号 —— B 的卡片绝不显示 A 的余额", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let failB = false
  const consoleClient = {
    self: async ({ token }) => {
      if (failB) throw Object.assign(new Error("self 5xx"), { status: 500 })
      return { quota: 500000, earned_quota: 0, group: "free" }
    },
    subscriptionSelf: async () => ({ subscriptions: [] }),
  }
  const reader = createUsageReader({ consoleClient, fetchImpl: async () => json({}) })
  const authA = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600, { sub: "a" }), metadata: { who: "a" } }
  const authB = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600, { sub: "b" }), metadata: { who: "b" } }
  const outA = await reader.read(async () => authA, "crowllm")
  assert.ok(outA.windows.some((w) => w.name === "钱包" && w.balance === 1))
  failB = true
  const outB = await reader.read(async () => authB, "crowllm")
  assert.ok(!outB.windows.some((w) => w.name === "钱包" && w.balance === 1), "B 不许显示 A 的余额")
})

test("usage：sk-only 账单失败不串账号 —— B 失败后 5s/60s 内都不许返回 A 的账单", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let serveB = false
  const reader = createUsageReader({
    consoleClient: {},
    fetchImpl: async () => serveB ? json({}, 500) : json({ hard_limit_usd: 5 }),
  })
  const authA = { key: "sk-" + "a".repeat(40) }
  const authB = { key: "sk-" + "b".repeat(40) }
  const outA = await reader.read(async () => authA, "crowllm")
  assert.ok(outA.windows.some((w) => w.balance === 5))
  serveB = true
  const outB = await reader.read(async () => authB, "crowllm")
  assert.ok(!outB.windows.some((w) => w.balance === 5), "B 失败不许挂 A 的账单")
  const outB2 = await reader.read(async () => authB, "crowllm")
  assert.ok(!outB2.windows.some((w) => w.balance === 5), "节流窗口内也不许串")
})

test("usage：self 为 null（success:true data:null）按未知处理，不判耗尽", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  const reader = createUsageReader({
    consoleClient: { self: async () => null, subscriptionSelf: async () => ({ subscriptions: [] }) },
    fetchImpl: async () => json({}),
  })
  const auth = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600) }
  const out = await reader.read(async () => auth, "crowllm")
  assert.ok(out.error, "空数据要报错而不是装成功")
  assert.ok(!out.windows.some((w) => w.used === 100), "未知 ≠ 耗尽")
})

test("usage：并发卡片刷新去重 —— 3 并发只打一次上游", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let calls = 0
  const reader = createUsageReader({
    consoleClient: {
      self: async () => { calls++; await new Promise((r) => setTimeout(r, 30)); return { quota: 0, earned_quota: 0, group: "free" } },
      subscriptionSelf: async () => ({ subscriptions: [] }),
    },
    fetchImpl: async () => json({}),
  })
  const auth = { key: jwtOf(Math.floor(Date.now() / 1000) + 3600) }
  await Promise.all([1, 2, 3].map(() => reader.read(async () => auth, "crowllm")))
  assert.equal(calls, 1, "并发读必须 inflight 去重")
})

test("catalog：/v1/models 挂死不拖垮 pricing —— 独立 4s 预算，目录照常成功", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const catalog = createCatalog({
    fetchImpl: async (url) => {
      if (String(url).includes("/api/pricing")) return json({ data: [{ model_name: "x:free", enable_groups: ["free"], model_ratio: 0, model_price: 0 }], pricing_version: "t", official_pricing: {} })
      return new Promise(() => {})   // models 永挂
    },
  })
  const t0 = Date.now()
  const live = await catalog.read("")
  const elapsed = Date.now() - t0
  assert.ok(live && Object.keys(live).length === 1, "pricing 成功目录就要成功")
  assert.ok(elapsed < 8000, "models 挂死最多拖 4s，不是 12s 全失败：" + elapsed)
})

test("catalog：__proto__ 定价行不许污染原型/吞掉正常模型", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const catalog = createCatalog({
    fetchImpl: async () => json({ data: [
      { model_name: "__proto__", enable_groups: ["free"], model_ratio: 0, model_price: 0 },
      { model_name: "ok:free", enable_groups: ["free"], model_ratio: 0, model_price: 0 },
    ], pricing_version: "t", official_pricing: {} }),
  })
  const live = await catalog.read("")
  assert.ok(live["ok:free"], "正常模型不许消失")
  assert.equal(Object.getPrototypeOf(live), null, "目录对象必须无原型")
  assert.equal({}.polluted, undefined)
})

test("credstore：目录缺失时落盘必须先建目录 —— 不许白旋 5s 后静默丢弃", async () => {
  const dir = join(tmpdir(), "crowllm-missing-" + Date.now(), "nested")
  const path = join(dir, "sess.json")
  const t0 = Date.now()
  saveRefresh("sk-mkdir", "gggggggggggggggg", path, 1000)
  assert.ok(Date.now() - t0 < 2000, "不该白旋 5s")
  assert.equal(latestRefresh("sk-mkdir", path), "gggggggggggggggg")
  rmSync(join(tmpdir(), basename(dirname(dir))), { recursive: true, force: true })
})

test("credstore：非 ENOENT 读错误（EISDIR）中止写入，绝不把读不到当空库", async () => {
  const dir = join(tmpdir(), "crowllm-eisdir-" + Date.now())
  mkdirSync(dir, { recursive: true })
  // credPath 指向一个目录：readFileSync 抛 EISDIR（非 ENOENT）→ 必须放弃写入而不是覆盖
  const out = saveRefresh("sk-eisdir", "hhhhhhhhhhhhhhhh", dir, 1000)
  assert.equal(out, undefined)
  assert.ok(statSync(dir).isDirectory(), "目录不许被当文件覆盖")
  rmSync(dir, { recursive: true, force: true })
})

test("console：200 信封 AUTH_UNAUTHORIZED 归一 401 → 触发刷新重试", async () => {
  const { createConsole } = await import("../src/console.mjs")
  let n = 0
  const seen = []
  const client = createConsole({
    tokenProvider: async ({ force }) => force ? "t2" : "t1",
    fetchImpl: async (url, init) => {
      n++
      seen.push(init.headers.authorization)
      if (n === 1) return json({ success: false, code: "AUTH_UNAUTHORIZED", message: "session expired" })
      return json({ success: true, data: { ok: 1 } })
    },
  })
  const out = await client.self({ token: "cred" })
  assert.deepEqual(out, { ok: 1 })
  assert.equal(n, 2, "200 信封认证失败必须触发重试")
  assert.deepEqual(seen, ["Bearer t1", "Bearer t2"])
})

test("console：force 刷新网络错不许掩盖原始 401", async () => {
  const { createConsole } = await import("../src/console.mjs")
  const client = createConsole({
    tokenProvider: async ({ force }) => { if (force) throw Object.assign(new Error("refresh network down"), { status: 0 }); return "t1" },
    fetchImpl: async () => json({ message: "invalid token" }, 401),
  })
  await assert.rejects(() => client.self({ token: "cred" }), (e) => e.status === 401, "上层要拿到 401 才能提示重新登录")
})

test("tools：max_spins=0 钳到 1，不许被 || 吞成 10", async () => {
  const { createTools } = await import("../src/tools.mjs")
  let seenSpins = null
  const store = join(tmpdir(), "crowllm-spins-" + Date.now() + ".json")
  writeFileSync(store, JSON.stringify({ "crowllm#s": { type: "api", key: liveToken(), metadata: { savedAt: "2026-12-11T00:00:00Z" } } }))
  const tools = createTools({
    consoleClient: {},
    catalog: { read: async () => null, entries: () => [], meta: () => ({ count: 0 }) },
    runner: { run: async ({ maxSpins }) => { seenSpins = maxSpins; return { active: true, outcome: "done", claimed: 0, credit: 0, spins: 0, left: 0, detail: [] } }, summarize: () => "ok" },
    storePath: store,
  })
  await tools.crew_daily.execute({ max_spins: 0 })
  assert.equal(seenSpins, 1)
  await tools.crew_daily.execute({ max_spins: 2.9 })
  assert.equal(seenSpins, 2)
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith("crowllm-spins-"))) unlinkSync(join(tmpdir(), f))
})

test("checkin：detail 不带 bank 副本（10 转 ≠ 10 份 bank），最终结果附一份紧凑 bank", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  let spent = 0
  const bigBank = { small: { earned: 3, spent: 0 }, daily: { available: false }, tasks: Array.from({ length: 30 }, (_, i) => ({ key: "t" + i, url: "https://x/" + i })) }
  const runner = createCrewRunner({
    consoleClient: {
      crewStatus: async () => ({ active: true, platforms: [] }),
      crewWheel: async () => ({ bank: bigBank, clicks: 0, collected: 0, thresholds: [] }),
      crewSpin: async () => { spent++; return { spin: { id: spent, kind: "credit", quota: 100 }, bank: { ...bigBank, small: { earned: 3, spent } } } },
    },
  })
  const r = await runner.run({ token: "t", maxSpins: 3 })
  assert.equal(r.spins, 3)
  assert.ok(r.detail.filter((d) => d.step === "spin").every((d) => !("bank" in d)), "spin detail 不许带 bank")
  assert.equal(r.bank.small.spent, 3, "最终结果要有一份紧凑 bank")
  assert.ok(!JSON.stringify(r.detail).includes("https://x/29"), "tasks 大数组不许进 detail")
})

test("errors：plan-gate 信封带 model_not_found 码 → 503 kept，绝不 404 搁置模型（真机实测形状）", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const e = asApiError(503, { error: { code: "model_not_found", message: "No provider is serving gemini-3.7-flash for your plan right now. Try again shortly or pick another model." } })
  assert.equal(e.status, 503)
  assert.equal(e.kept, true)
  // 真模型下线（无容量文案）仍 404
  const gone = asApiError(404, { error: { code: "model_not_found", message: "The model `x` does not exist" } })
  assert.equal(gone.status, 404)
})

test("errors：200 信封数字码不被吞成 502；空串 message 不遮蔽嵌套 error.message", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const rate = asApiError(200, { code: 429, message: "Too many requests" })
  assert.equal(rate.status, 429)
  assert.equal(rate.retryAfter, 10)
  const auth = asApiError(200, { error: { code: 401, message: "unauthorized" } })
  assert.equal(auth.status, 401)
  const shadow = asApiError(200, { message: "", error: { message: "This API key is not valid. (request id: x)" } })
  assert.equal(shadow.status, 401, "trim-pick：空串顶层 message 不许遮蔽嵌套认证文案")
})

test("errors：200 信封 code:429+认证文案 → rateMask 用 st 判为 429 → kept:true（B1 回归）", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const r = asApiError(200, { code: 429, message: "This API key is not valid" })
  assert.equal(r.status, 401, "应伪装成 401")
  assert.equal(r.kept, true, "rateMask 必须用 st=429 判，用原始 status=200 会漏判导致有效账号被标退出")
})

test("auth：控制台令牌带 Bearer 前缀也能用（登录死循环回归）", async () => {
  const { consoleOf } = await import("../src/auth.mjs")
  const jwt = liveToken()
  assert.equal(consoleOf({ key: "Bearer " + jwt }), jwt)
  assert.equal(consoleOf({ key: "bearer  " + jwt }), jwt)
  const stub = await CrowLLMPlugin({}, { fetch: async () => new Response("{}", { status: 500 }) })
  const m2 = stub.auth.methods[1]   // 控制台令牌方式
  assert.equal(m2.validate("Bearer " + jwt), undefined, "方式② validate 剥 Bearer 后放行")
  assert.equal(consoleOf({ metadata: { consoleToken: "Bearer " + jwt } }), jwt, "遗留 metadata 记录也剥 Bearer")
  assert.equal(consoleOf({ metadata: { consoleToken: "sk-abcdefghijklmnop" } }), "", "metadata 塞 sk- 不当控制台令牌")
})

test("relay：SSE 首帧数字码错误 → 按真实码归一（429 带 retry-after），不吞成 502", async () => {
  const relay = relayWith(async () => sse(['data: {"code":429,"message":"Too many requests"}\n\n']))
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: JSON.stringify({ stream: true }) })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("retry-after"), "10")
})

test("relay：裸 JSON 补帧的 tool_calls 必须带 index（并行多 call 不折叠）", async () => {
  const relay = relayWith(async () => json({
    id: "x", choices: [{ index: 0, message: { role: "assistant", tool_calls: [
      { id: "t1", type: "function", function: { name: "a", arguments: "{}" } },
      { id: "t2", type: "function", function: { name: "b", arguments: "{}" } },
    ] }, finish_reason: "tool_calls" }], usage: { total_tokens: 5 },
  }))
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: JSON.stringify({ stream: true }) })
  assert.equal(res.status, 200)
  const text = await res.text()
  const frames = text.split("\n\n").filter((f) => f.startsWith("data: ") && f !== "data: [DONE]").map((f) => JSON.parse(f.slice(6)))
  const tc = frames.find((f) => f.choices?.[0]?.delta?.tool_calls)
  assert.ok(tc, "要有 tool_calls 帧")
  assert.deepEqual(tc.choices[0].delta.tool_calls.map((x) => x.index), [0, 1])
})

test("relay：GET 带 body 的 TypeError → 400 单次，不重试也不误报 503", async () => {
  let calls = 0
  const relay = relayWith(async () => { calls++; throw new TypeError("Request with GET/HEAD method cannot have body") })
  const res = await relay("https://crowllm.com/v1/models", { method: "GET", body: "x" })
  assert.equal(res.status, 400)
  assert.equal(calls, 1)
  // 超时文案不再谎报固定 30s
  const slow = relayWith(async () => { throw new Error("upstream idle timeout") })
  const r2 = await slow("https://crowllm.com/v1/models", {})
  assert.equal(r2.status, 504)
  const body = await r2.json()
  assert.ok(!/30s/.test(body.error.message), "超时文案要带真实原因，不是固定 30s")
})

test("relay：/models 200+success:false 信封必须归一错误，不当成功透传", async () => {
  const relay = relayWith(async () => json({ success: false, code: "AUTH_UNAUTHORIZED", message: "session expired" }))
  const res = await relay("https://crowllm.com/v1/models", {})
  assert.ok(res.status >= 400, "200 信封认证失败不许当成功")
  assert.equal(res.status, 401)
})

test("catalog：动态目录 endpoints 跟站点 live 数据走（协议不漂移）", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const catalog = createCatalog({
    fetchImpl: async (url) => String(url).includes("/api/pricing")
      ? json({ data: [{ model_name: "claude-x", enable_groups: ["free"], model_ratio: 0, model_price: 0, supported_endpoint_types: ["anthropic"] }], pricing_version: "t", official_pricing: {} })
      : json({ data: [] }),
  })
  const live = await catalog.read("")
  assert.equal(live["claude-x"].api.npm, "@ai-sdk/anthropic", "live endpoints 必须驱动协议选择")
})

test("errors：认证+容量混合文案归 401（认证后果最重，不被容量盖掉）；plan-gate 仍 503", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const mixed = asApiError(401, { error: { message: "This API key is not valid. Service unavailable.", code: "invalid_api_key" } })
  assert.equal(mixed.status, 401, "无效 key 不许被容量文案误判 503")
  assert.equal(mixed.code, "session_expired")
  const gate = asApiError(503, { error: { code: "model_not_found", message: "No provider is serving x for your plan right now. Try again shortly" } })
  assert.equal(gate.status, 503)
  assert.equal(gate.kept, true)
})

test("checkin hook：partial 映射成宿主认的 claimed/done，credit 不清零（宿主不认 partial）", async () => {
  const { createCheckinHook } = await import("../src/checkin.mjs")
  const hook = createCheckinHook({
    consoleClient: { crewStatus: async () => ({ active: true }) },
    runner: { run: async () => ({ active: true, outcome: "partial", timed_out: true, claimed: 2, credit: 100000, creditUsd: 0.2, spins: 1, left: 0, pendingVisits: [], detail: [], message: "时间到" }) },
  })
  const out = await hook(async () => accountRecord({ key: liveToken(), user: { id: 1, username: "u" } }))
  assert.equal(out.outcome, "claimed", "partial 直传会被宿主强转 failed + credit 0")
  assert.equal(out.credit, 0.2)
  assert.equal(out.timedOut, true)
})

test("console：显式 timeoutMs 包住整段（mint+attempt+重试），mint 慢也在预算内落定", async () => {
  const { createConsole } = await import("../src/console.mjs")
  const client = createConsole({
    tokenProvider: async () => { await new Promise((r) => setTimeout(r, 200)); return "tok" },
    fetchImpl: async () => json({ success: true, data: { ok: 1 } }),
  })
  const t0 = Date.now()
  await assert.rejects(() => client.self({ token: "cred", timeoutMs: 40 }), /超预算/)
  assert.ok(Date.now() - t0 < 150, "此前只包 attempt，mint 200ms 会漏出预算")
})

test("session：回退原件成功（无轮换）后 stamp 当前时刻，盘上旧死值不许再排前面（0.3.4 回归）", async () => {
  const path = join(tmpdir(), "crowllm-sess-" + Date.now() + "-stamp.json")
  const R0 = "originalcookie0000000001"
  const R1 = "staledeadcookie000000001"
  saveRefresh(R0, R1, path, 1000)
  const seen = []
  let phase = 0
  const session = createConsoleSession({
    credential: R0, credPath: path,
    persist: async () => { throw new Error("disk fail") },
    fetchImpl: async (url, init) => {
      const used = String(init.headers.cookie).replace("new_api_refresh=", "")
      seen.push(used)
      const exp = Math.floor(Date.now() / 1000) + 900
      if (used === R1) {
        if (phase === 0) { phase = 1; return new Response(JSON.stringify({ data: { access_token: jwtOf(exp), access_expires_at: exp } }), { status: 200, headers: { "set-cookie": "new_api_refresh=rotatedR2cookie00000001; Path=/" } }) }
        return json({ code: "AUTH_UNAUTHORIZED", success: false, message: "dead" }, 401)
      }
      if (used === "rotatedR2cookie00000001") return json({ code: "AUTH_UNAUTHORIZED", success: false, message: "dead" }, 401)
      return json({ data: { access_token: jwtOf(exp), access_expires_at: exp } })
    },
  })
  await session.accessToken()
  await session.accessToken({ force: true })
  seen.length = 0
  await session.accessToken({ force: true })
  assert.equal(seen[0], R0, "盘上旧死值 R1 不许排到活值 R0 前面")
  for (const f of readdirSync(tmpdir()).filter((x) => x.startsWith(basename(path)))) unlinkSync(join(tmpdir(), f))
})

test("credstore：目录建不了（父路径是文件）直接放弃，不白旋 5s 冻事件循环", async () => {
  const path = join(process.cwd(), "package.json", "sub", "cred.json")
  const t0 = Date.now()
  const out = saveRefresh("sk-x", "vvvvvvvvvvvvvvvv", path, 1000)
  assert.equal(out, undefined)
  assert.ok(Date.now() - t0 < 1500, "不许白旋 5s")
})

test("usage：共享 inflight 不带调用方 signal —— 一个取消不毒死并发另一个", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  const reader = createUsageReader({
    consoleClient: {
      self: async ({ signal }) => { await new Promise((r) => setTimeout(r, 40)); if (signal?.aborted) throw Object.assign(new Error("aborted"), { status: 0 }); return { quota: 500000, earned_quota: 0, group: "free" } },
      subscriptionSelf: async () => ({ subscriptions: [] }),
    },
    fetchImpl: async () => json({}),
  })
  const auth = { key: liveToken(), metadata: { who: "x" } }
  const ctrl = new AbortController()
  const p1 = reader.read(async () => auth, "crowllm", { signal: ctrl.signal })
  const p2 = reader.read(async () => auth, "crowllm", {})
  ctrl.abort()
  const out2 = await p2
  await p1.catch(() => {})
  assert.ok(out2.windows.some((w) => w.name === "钱包" && w.balance === 1), "并发另一个须拿到真数据")
  assert.ok(!/aborted/.test(out2.error ?? ""), "不许被取消毒死")
})

test("catalog：meta 空组不吃共享 lastGroup —— 未知组如实报静态口径", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const catalog = createCatalog({ fetchImpl: async (url) => String(url).includes("/api/pricing") ? json({ data: [{ model_name: "p1", enable_groups: ["pro"], model_ratio: 1, model_price: 0 }, { model_name: "p2", enable_groups: ["pro"], model_ratio: 1, model_price: 0 }], pricing_version: "t", official_pricing: {} }) : json({ data: [] }) })
  await catalog.read("pro")
  assert.equal(catalog.meta("pro").count, 2)
  assert.equal(catalog.meta("").count, MODEL_ROWS.length, "未知组报静态全量，不是 pro 的 2")
})

test("usage：订阅 data:null ≠ 有订阅 —— 纯订阅账号不误判耗尽", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  const reader = createUsageReader({ consoleClient: { self: async () => ({ quota: 0, earned_quota: 0, group: "free" }), subscriptionSelf: async () => null }, fetchImpl: async () => json({}) })
  const out = await reader.read(async () => ({ key: liveToken() }), "crowllm")
  const w = out.windows.find((x) => x.name === "钱包")
  assert.equal(w.used, undefined, "订阅未知不许判耗尽")
})

test("relay：网络层 TypeError(fetch failed) 仍按连接失败重试→503，不误判 400", async () => {
  let calls = 0
  const relay = relayWith(async () => { calls++; throw new TypeError("fetch failed") })
  const res = await relay("https://crowllm.com/v1/models", {})
  assert.equal(calls, 2, "GET 连接失败重试一次")
  assert.equal(res.status, 503)
})

test("errors：429+认证文案保留账号（站点限流伪装 key 无效）；401+认证文案不保留", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const masked = asApiError(429, { error: { message: "This API key is not valid. (request id: x)" } })
  assert.equal(masked.status, 401)
  assert.equal(masked.kept, true, "429 限流伪装不许把有效账号标退出")
  const real = asApiError(401, { error: { message: "This API key is not valid." } })
  assert.equal(real.status, 401)
  assert.ok(!real.kept, "真 401 认证失败按账号失效处理")
})

test("cleanup：扫掉本运行遗留的 crowllm-* 临时夹具（防累积泄漏）", () => {
  let cleaned = 0, locked = 0
  for (const f of readdirSync(tmpdir())) {
    if (!f.startsWith("crowllm-")) continue
    try { rmSync(join(tmpdir(), f), { recursive: true, force: true }); cleaned++ } catch { locked++ }
  }
  // 被其他进程占用的目录（并发子代理/magpie 宿主）不算本测试的泄漏
  assert.ok(locked <= 2, `过多被占用夹具（${locked}），可能有测试未清理`)
})

test("errors：Gemini 数组信封解首元素 + Google 认证文案归 401（防御性，站点实证 OpenAI 形状）", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const arr = asApiError(400, [{ error: { code: 400, message: "API key not valid. Please pass a valid API key.", status: "INVALID_ARGUMENT" } }])
  assert.equal(arr.status, 401, "数组里的认证文案不许被吞成裸 400")
  assert.equal(arr.code, "session_expired")
  const unauth = asApiError(401, { error: { status: "UNAUTHENTICATED", message: "Request had invalid authentication credentials." } })
  assert.equal(unauth.status, 401)
  assert.equal(unauth.code, "session_expired")
})

test("checkin：deadline 落在 soft 步（spin）→ partial+timed_out（不许吞成 done 丢剩余转数）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  const runner = createCrewRunner({ consoleClient: {
    crewStatus: async () => ({ active: true }),
    crewWheel: async () => ({ bank: { small: { earned: 5, spent: 0 }, daily: { available: false } } }),
    crewSpin: () => new Promise(() => {}),
  } })
  const r = await runner.run({ token: "x", deadlineMs: 150, maxSpins: 10 })
  assert.equal(r.outcome, "partial")
  assert.equal(r.timed_out, true)
  assert.ok(r.left > 0, "剩余转数须保留供两段式继续")
})

test("checkin：deadline 落在 daily soft 步 → partial（未领 daily 不静默丢失）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  const runner = createCrewRunner({ consoleClient: {
    crewStatus: async () => ({ active: true }),
    crewWheel: async () => ({ bank: { small: { earned: 0, spent: 0 }, daily: { available: true } } }),
    crewDaily: () => new Promise(() => {}),
  } })
  const r = await runner.run({ token: "x", deadlineMs: 150 })
  assert.equal(r.timed_out, true)
  assert.equal(r.outcome, "partial")
})

test("checkin：runner.run maxSpins 内部钳制 ≤10（直调传 100 不转 100 次）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  let spent = 0
  const runner = createCrewRunner({ consoleClient: {
    crewStatus: async () => ({ active: true }),
    crewWheel: async () => ({ bank: { small: { earned: 50, spent: 0 }, daily: { available: false } } }),
    crewSpin: async () => { spent++; return { spin: { id: spent, kind: "pass" }, bank: { small: { earned: 50, spent } } } },
  } })
  const r = await runner.run({ token: "x", maxSpins: 100, deadlineMs: 5000 })
  assert.ok(r.spins <= 10, `转了 ${r.spins} 次，应 ≤10`)
})

test("usage：self 缺 quota（data:{}）按未知，绝不判钱包耗尽 used:100", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  const reader = createUsageReader({ consoleClient: { self: async () => ({}), subscriptionSelf: async () => ({ subscriptions: [] }) }, fetchImpl: async () => json({}) })
  const out = await reader.read(async () => ({ key: liveToken() }), "crowllm")
  const w = out.windows.find((x) => x.name === "钱包")
  assert.ok(!w || w.used !== 100, "缺 quota 不许判耗尽")
})

test("tools：self 缺 quota → quota ok:false / status consoleError，不谎报余额 0；apiKey 对 JWT 账号为 null", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crowllm-q-"))
  const store = join(dir, "auth.json")
  writeFileSync(store, JSON.stringify({ "crowllm#tester": accountRecord({ key: liveToken(), consoleToken: liveToken(), user: { id: 7, username: "tester" } }) }))
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.endsWith("/api/user/self")) return json({ success: true, data: {} })
    if (u.endsWith("/api/subscription/self")) return json({ success: true, data: { subscriptions: [] } })
    return json({ success: true, data: {} })
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, storePath: store })
  const q = await plugin.tool.quota.execute({}, {})
  assert.equal(q.ok, false, "缺 quota 不许 ok:true walletUsd:0")
  const st = await plugin.tool.status.execute({}, {})
  assert.ok(st.consoleError, "status 须报 consoleError 而非 walletUsd:0")
  assert.equal(st.walletUsd, undefined)
  assert.equal(st.apiKey, null, "JWT 账号 apiKey 须 null（不是 sk-）")
  assert.equal(st.hasConsoleToken, true)
  rmSync(dir, { recursive: true, force: true })
})

test("tools：crew_status 顶层 resetsAt 从 bank 同步（此前恒 null 死字段）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crowllm-cs-"))
  const store = join(dir, "auth.json")
  writeFileSync(store, JSON.stringify({ "crowllm#tester": accountRecord({ key: "sk-test", consoleToken: liveToken(), user: { id: 7, username: "tester" } }) }))
  const fetchImpl = async (url) => {
    const u = String(url)
    if (u.endsWith("/api/crew/status")) return json({ success: true, data: { active: true, platforms: [] } })
    if (u.endsWith("/api/crew/wheel")) return json({ success: true, data: { bank: { small: { earned: 0, spent: 0 }, daily: { available: true, resets_at: 1_800_000_000 }, tasks: [] } } })
    return json({ success: true, data: {} })
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl, storePath: store })
  const cs = await plugin.tool.crew_status.execute({}, {})
  assert.equal(cs.resetsAt, 1_800_000_000)
  rmSync(dir, { recursive: true, force: true })
})

test("tools：key 名按码点切（emoji 不产生孤立代理项）", async () => {
  const { createTools } = await import("../src/tools.mjs")
  const dir = mkdtempSync(join(tmpdir(), "crowllm-key-"))
  const store = join(dir, "auth.json")
  writeFileSync(store, JSON.stringify({ "crowllm#tester": accountRecord({ key: "sk-test", consoleToken: liveToken(), user: { id: 7, username: "tester" } }) }))
  let captured = null
  const tools = createTools({ consoleClient: { ensureKey: async ({ name }) => { captured = name; return { name, id: 1, created: true, key: "sk-x" } } }, catalog: { meta: () => ({ count: 0, pricingVersion: "" }) }, runner: {}, storePath: store })
  const emoji = "a".repeat(49) + "😀"
  await tools.key.execute({ name: emoji }, {})
  assert.equal(captured, emoji, "49 ASCII + 1 emoji = 50 码点，应完整保留")
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(captured), "不许孤立代理项")
  rmSync(dir, { recursive: true, force: true })
})

test("catalog/provider：completion_ratio=0 保留（输出免费），不被 ||1 吞成与输入同价", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const catalog = createCatalog({ fetchImpl: async (url) => String(url).includes("/api/pricing") ? json({ data: [{ model_name: "paid-m", model_ratio: 0.5, completion_ratio: 0, model_price: 1, enable_groups: ["pro"] }], pricing_version: "t", official_pricing: {} }) : json({ data: [] }) })
  const live = await catalog.read("pro")
  const m = catalog.entries(live).find((x) => x.id === "paid-m")
  assert.ok(m.cost, "应有 cost")
  assert.equal(m.cost.output, 0, "cr=0 输出免费，不许算成与输入同价")
  assert.ok(m.cost.input > 0)
})

test("catalog：enable_groups 空的行在指定分组时隐藏（无分组=任何组调不动）", async () => {
  const { createCatalog } = await import("../src/catalog.mjs")
  const catalog = createCatalog({ fetchImpl: async (url) => String(url).includes("/api/pricing") ? json({ data: [{ model_name: "no-groups", model_ratio: 0, model_price: 0, enable_groups: [] }, { model_name: "free-m", model_ratio: 0, model_price: 0, enable_groups: ["free"] }], pricing_version: "t", official_pricing: {} }) : json({ data: [] }) })
  const live = await catalog.read("free")
  const ids = catalog.entries(live).map((x) => x.id)
  assert.ok(!ids.includes("no-groups"), "空 groups 行不许出现在 free 目录")
  assert.ok(ids.includes("free-m"))
})

test("usage：sk- 账单读取联动调用方 signal —— abort 后立刻落定，不白等满 15s（B7 回归）", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  // fetchImpl 吞 AbortSignal（模拟宿主包装）：永不 resolve，只有 race 兜底能救
  const reader = createUsageReader({ consoleClient: {}, fetchImpl: () => new Promise(() => {}) })
  const auth = { key: "sk-test-0123456789abcdef0123456789abcdef" }
  const ac = new AbortController()
  setTimeout(() => ac.abort(), 50)
  const t0 = Date.now()
  const out = await reader.read(async () => auth, "crowllm", { signal: ac.signal })
  const ms = Date.now() - t0
  assert.ok(ms < 3000, `abort 后应快速落定，实测 ${ms}ms（此前要等满 TIMEOUT_MS）`)
  assert.ok(out.windows.length === 0 || out.error, "取消的读取不许编造余额")
})

test("usage：sk- 账单读取在已 abort 的 signal 下立即失败，不发请求（B7 预取消竞态）", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let calls = 0
  const reader = createUsageReader({ consoleClient: {}, fetchImpl: async () => { calls++; return json({ hard_limit_usd: 1 }) } })
  const auth = { key: "sk-test-0123456789abcdef0123456789abcdef" }
  const ac = new AbortController(); ac.abort()
  const out = await reader.read(async () => auth, "crowllm", { signal: ac.signal })
  assert.equal(calls, 0, "已取消的调用不该发出网络请求")
  assert.ok(out.error, "应返回错误提示而非假数据")
})

test("relay：流式路由 + 200 JSON Gemini 数组错误信封不吞成 200 SSE（F1 回归）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => json([{ error: { code: 401, message: "This API key is not valid", status: "UNAUTHENTICATED" } }]),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1beta/models/g:streamGenerateContent?alt=sse", { method: "POST", body: "{}" })
  assert.ok(res.status >= 400, `流式路由的数组错误被吞成 ${res.status}`)
  assert.equal(res.status, 401)
})

test("relay：流式路由 + 200 JSON 数组限流信封归 429（F1 回归·限流形态）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const relay = createRelay({
    fetchImpl: async () => json([{ error: { code: 429, message: "Resource has been exhausted", status: "RESOURCE_EXHAUSTED" } }]),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1beta/models/g:streamGenerateContent?alt=sse", { method: "POST", body: "{}" })
  assert.equal(res.status, 429)
})

test("relay：二进制直通首块后宿主 abort —— 上游 cancel + 快速落定，不等满 idle（F2 回归）", async () => {
  let cancelled = 0
  const upstream = new ReadableStream({
    pull(c) { c.enqueue(new Uint8Array([1])) },
    cancel() { cancelled = 1 },
  })
  const ac = new AbortController()
  const relay = relayWith(async () => new Response(upstream, { status: 200, headers: { "content-type": "image/png" } }))
  const res = await relay("https://crowllm.com/v1/images/generations", { method: "POST", body: "{}", signal: ac.signal })
  const reader = res.body.getReader()
  const first = await reader.read()
  assert.ok(first.value, "首块正常读到")
  ac.abort()
  const t0 = Date.now()
  let err = null
  try { await reader.read() } catch (e) { err = e }
  const ms = Date.now() - t0
  assert.ok(err, "abort 后再读应报错（stream error），不是永久挂起")
  assert.ok(ms < 3000, `应快速落定而非等满 idle 超时，实测 ${ms}ms`)
  assert.equal(cancelled, 1, "上游 reader 必须被 cancel，连接不许泄漏")
})

test("session：候选环 —— 响应完成顺序与服务端轮换顺序无关，两枚都保留，重启都能换到令牌", async () => {
  const { mkdtempSync } = await import("node:fs")
  const { latestEntry } = await import("../src/credstore.mjs")
  const dir = mkdtempSync(join(tmpdir(), "crowllm-ring-"))
  const credPath = join(dir, "session.json")
  const cred = "refreshB3ring000001"
  const mk = (cookie) => {
    const exp = Math.floor(Date.now() / 1000) + 900
    return json({ data: { access_token: jwtOf(exp), access_expires_at: exp } }, 200, {
      "set-cookie": `new_api_refresh=${cookie}; Path=/api/user/auth; HttpOnly`,
    })
  }
  // 客户端视角：A 慢完成(250ms)、B 快完成(20ms)。服务端轮换顺序客户端不可知 —— 两个方向都可能
  const a = createConsoleSession({ credential: cred, credPath, fetchImpl: () => new Promise((r) => setTimeout(() => r(mk("cookieSlow0000001")), 250)) })
  const b = createConsoleSession({ credential: cred, credPath, fetchImpl: () => new Promise((r) => setTimeout(() => r(mk("cookieFast0000002")), 20)) })
  const pa = a.accessToken()
  await new Promise((r) => setTimeout(r, 30))
  const pb = b.accessToken()
  await Promise.all([pa, pb])
  const ring = (latestEntry(cred, credPath)?.candidates ?? []).map((c) => c.refresh)
  assert.ok(ring.includes("cookieSlow0000001") && ring.includes("cookieFast0000002"), `两枚都必须在环里（时间戳猜不出服务端顺序），实测 ${ring}`)
  // 重启后：无论服务端最后处理的是哪一枚，都必须能换到令牌
  for (const alive of ["cookieSlow0000001", "cookieFast0000002"]) {
    const s = createConsoleSession({
      credential: cred, credPath,
      fetchImpl: (u, init) => {
        const c = String(init?.headers?.cookie ?? "")
        return Promise.resolve(c.includes(alive) ? mk("rotatedValue00000") : json({ message: "refresh token expired" }, 401))
      },
    })
    const tok = await s.accessToken()
    assert.ok(tok, `活链 ${alive} 必须能换到令牌`)
  }
})

test("session：无轮换回退后，盘上更早铸的活 cookie 仍必须被尝试（采纳守卫回归）", async () => {
  const { mkdtempSync } = await import("node:fs")
  const { saveRefresh } = await import("../src/credstore.mjs")
  const dir = mkdtempSync(join(tmpdir(), "crowllm-adopt-"))
  const credPath = join(dir, "session.json")
  const cred = "adoptCookie00000001"
  const exp = Math.floor(Date.now() / 1000) + 900
  const ok = () => json({ data: { access_token: jwtOf(exp), access_expires_at: exp } })
  saveRefresh(cred, "cookieDead0000001", credPath, Date.now() - 10_000)
  let phase = 1
  const seen = []
  const s = createConsoleSession({
    credential: cred, credPath,
    fetchImpl: (u, init) => {
      const c = String(init?.headers?.cookie ?? "").replace(/^new_api_refresh=/, "")
      seen.push(`${phase}:${c}`)
      if (phase === 1) return Promise.resolve(c === cred ? ok() : json({ message: "expired" }, 401))
      return Promise.resolve(c === "cookieLive0000001" ? ok() : json({ message: "expired" }, 401))
    },
  })
  await s.accessToken()
  saveRefresh(cred, "cookieLive0000001", credPath, Date.now() - 5_000)   // 另一进程更早完成
  phase = 2
  await s.accessToken({ force: true })
  assert.ok(seen.some((x) => x.endsWith("cookieLive0000001")), `活链必须被尝试，实测 ${seen}`)
})

test("credstore：候选环追加去重并封顶 4 枚；旧条目（无 candidates）仍可读", async () => {
  const { mkdtempSync, writeFileSync } = await import("node:fs")
  const { saveRefresh, latestEntry, fingerprint } = await import("../src/credstore.mjs")
  const dir = mkdtempSync(join(tmpdir(), "crowllm-ring2-"))
  const credPath = join(dir, "s.json")
  const cred = "ringCredential000001"
  for (const v of ["cookieA0000000001", "cookieB0000000002", "cookieC0000000003", "cookieD0000000004", "cookieE0000000005"]) saveRefresh(cred, v, credPath, Date.now())
  const e = latestEntry(cred, credPath)
  assert.equal(e.candidates.length, 4, "封顶 4 枚")
  assert.equal(e.candidates[0].refresh, "cookieE0000000005", "最新在最前")
  assert.ok(!e.candidates.some((c) => c.refresh === "cookieA0000000001"), "最旧的被挤出")
  saveRefresh(cred, "cookieE0000000005", credPath, Date.now())
  assert.equal(latestEntry(cred, credPath).candidates.filter((c) => c.refresh === "cookieE0000000005").length, 1, "重复值不重复入环")
  // 0.3.8 之前的旧形状：只有 refresh/mintedAt
  const legacy = join(dir, "legacy.json")
  writeFileSync(legacy, JSON.stringify({ [fingerprint(cred)]: { refresh: "legacyCookie00001", mintedAt: 1 } }))
  assert.equal(latestEntry(cred, legacy).refresh, "legacyCookie00001")
})

test("relay：多行 data: 错误事件按真实码归一，不许 200 透传（F3 回归）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const body = new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode('data: {"error":{"code":401,\n'))
    c.enqueue(new TextEncoder().encode('data: "message":"This API key is not valid"}}\n\n'))
    c.close()
  } })
  const relay = createRelay({
    fetchImpl: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: '{"stream":true}' })
  assert.equal(res.status, 401, `多行错误事件被吞成 ${res.status}`)
})

test("relay：多行 data: 的正常帧仍按 200 SSE 透传（F3 修复不误伤）", async () => {
  const { createRelay } = await import("../src/relay.mjs")
  const body = new ReadableStream({ start(c) {
    c.enqueue(new TextEncoder().encode('data: {"choices":[{"index":0,\n'))
    c.enqueue(new TextEncoder().encode('data: "delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n'))
    c.close()
  } })
  const relay = createRelay({
    fetchImpl: async () => new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } }),
    getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: '{"stream":true}' })
  assert.equal(res.status, 200)
  assert.match(res.headers.get("content-type"), /event-stream/)
  const text = await res.text()
  assert.match(text, /"content":"hi"/)
})

test("usage：账单慢失败后 5s 节流必须真的生效（FAIL_TTL 锚点取完成时刻）", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let calls = 0
  const reader = createUsageReader({
    consoleClient: {},
    fetchImpl: async () => { calls++; await new Promise((r) => setTimeout(r, 5200)); return json({ message: "boom" }, 500) },
  })
  const auth = { key: "sk-test-0123456789abcdef0123456789abcdef" }
  const t0 = Date.now()
  await reader.read(async () => auth, "crowllm", {})
  await reader.read(async () => auth, "crowllm", {})
  const ms = Date.now() - t0
  assert.equal(calls, 1, `慢失败后 5s 内不许重打上游，实测 ${calls} 次 / ${ms}ms`)
})

test("errors：401 + 欠费文案（无认证词）归 429 noRetry，不是会话失效（F4 回归）", async () => {
  const { asApiError } = await import("../src/errors.mjs")
  const e = asApiError(401, { message: "insufficient_balance: please recharge before continuing" })
  assert.equal(e.status, 429)
  assert.equal(e.noRetry, true, "欠费充值才会好，宿主不该重试/重登")
  assert.equal(e.kept, true)
  // 对照：401 无文案仍归会话失效 kept
  const plain = asApiError(401, {})
  assert.equal(plain.status, 401)
  assert.equal(plain.kept, true)
})

test("session：候选环淘汰 200 信封 AUTH_UNAUTHORIZED，不认 HTTP status（0.3.9）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crowllm-ringenv-"))
  const credPath = join(dir, "s.json")
  const cred = "refreshEnvCookie0001"
  const exp = Math.floor(Date.now() / 1000) + 900
  const ok = () => json({ data: { access_token: jwtOf(exp), access_expires_at: exp } }, 200,
    { "set-cookie": "new_api_refresh=rotatedEnv00000001; Path=/" })
  saveRefresh(cred, "deadEnvCookie0000001", credPath)
  const tried = []
  const s = createConsoleSession({ credential: cred, credPath, fetchImpl: (u, init) => {
    const c = String(init.headers.cookie).replace("new_api_refresh=", ""); tried.push(c)
    if (c === "deadEnvCookie0000001") return json({ success: false, code: "AUTH_UNAUTHORIZED", message: "expired" }, 200)
    return ok()
  } })
  const tok = await s.accessToken()
  assert.ok(tok)
  assert.ok(tried.includes(cred) || tried.includes("rotatedEnv00000001"),
    `200 信封 AUTH_UNAUTHORIZED 必须触发候选淘汰，实测 ${JSON.stringify(tried)}`)
  rmSync(dir, { recursive: true, force: true })
})

test("relay：错误信封带空 choices/delta/candidates 仍按真实码归一（0.3.9）", async () => {
  for (const payload of [
    '{"choices":[],"error":{"code":401,"message":"bad key"}}',
    '{"error":{"code":401,"message":"bad"},"delta":{}}',
    '{"error":{"code":401,"message":"bad"},"candidates":[]}',
  ]) {
    const relay = createRelay({
      fetchImpl: async () => sse([`data: ${payload}\n\n`]),
      getAuth: async () => ({}), tokenOf: () => "sk-test",
    })
    const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: '{"stream":true}' })
    assert.equal(res.status, 401, `${payload} 被吞成 ${res.status}`)
  }
})

test("relay：无换行的超长单行 SSE 不能让 carry 无限膨胀（0.3.9 护栏顺序）", async () => {
  let chunks = 0
  const body = new ReadableStream({
    async pull(c) { chunks++; c.enqueue(new TextEncoder().encode("x".repeat(256 * 1024))) },
  })
  const res0 = new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } })
  const relay = createRelay({
    fetchImpl: async () => res0, getAuth: async () => ({}), tokenOf: () => "sk-test",
  })
  const t0 = Date.now()
  const res = await relay("https://crowllm.com/v1/chat/completions", { method: "POST", body: '{"stream":true}' })
  assert.ok(res.status >= 500 && res.status < 600, `坏流应归一成 5xx，实测 ${res.status}`)
  assert.ok(chunks <= 8, `护栏应在前 8 块内落定，实测 ${chunks} 块 / ${Date.now() - t0}ms`)
})

test("usage：账单读取被取消后不许毒化 5s 失败节流（0.3.9）", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let calls = 0
  const reader = createUsageReader({ consoleClient: {},
    fetchImpl: async () => { calls++; return json({ hard_limit_usd: 5 }) } })
  const auth = { key: "sk-" + "b".repeat(40) }
  const ac = new AbortController(); ac.abort()
  await reader.read(async () => auth, "crowllm", { signal: ac.signal })
  const out = await reader.read(async () => auth, "crowllm", {})
  assert.ok(out.windows.some(w => w.balance === 5), `取消不该让下次读失败，实测 ${JSON.stringify(out)}`)
  assert.equal(calls, 1, "下次正常读必须真的打上游")
})

// ============ 0.3.10 回归（audit9：取消语义/去重/锁抢占/大小写/钳制/空订阅） ============

test("checkin：外层 signal 取消返回 cancelled，绝不伪装 done/claimed（P2-1 回归）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  let rejectDaily
  const runner = createCrewRunner({ consoleClient: {
    crewStatus: async () => ({ active: true, platforms: [] }),
    crewWheel: async () => ({ bank: { daily: { available: true }, small: { earned: 3, spent: 0 } } }),
    crewDaily: () => new Promise((_, r) => { rejectDaily = r }),
  } })
  const ac = new AbortController()
  const runP = runner.run({ token: "t", signal: ac.signal })
  await new Promise((r) => setTimeout(r, 30))
  ac.abort()
  // consoleClient 的假实现吞 signal：模拟宿主 fetchImpl 吞 AbortSignal 的场景，
  // 让 daily 以「不可达：user cancelled」落定（与真 console.mjs 的 abort 归一同款）
  rejectDaily(Object.assign(new Error("不可达：user cancelled"), { status: 0 }))
  const out = await runP
  assert.equal(out.outcome, "cancelled", `取消被伪装成 ${out.outcome}：宿主当天不重试，daily 静默丢失`)
})

test("checkin：maxSpins=0 是合法值（不转），不被 || 吞成 10（P3-5 回归）", async () => {
  const { createCrewRunner } = await import("../src/checkin.mjs")
  let spins = 0
  const runner = createCrewRunner({ consoleClient: {
    crewStatus: async () => ({ active: true, platforms: [] }),
    crewWheel: async () => ({ bank: { daily: { available: false }, small: { earned: 5, spent: 0 } } }),
    crewSpin: async () => { spins++; return { spin: { id: spins, kind: "credit", quota: 100 }, bank: { small: { earned: 5, spent: spins } } } },
  } })
  const out = await runner.run({ token: "t", maxSpins: 0 })
  assert.equal(spins, 0, "0 次就该 0 转")
  assert.equal(out.spins, 0)
  assert.equal(out.left, 5)
})

test("credstore：陈旧锁抢占后不留 .stale-* 孤儿，���入与释放照常（P3-2 行为回归）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "crowllm-stale-"))
  try {
    const credPath = join(dir, "creds.json")
    writeFileSync(credPath + ".lock", "999999 " + (Date.now() - 20_000))
    saveRefresh("sk-stale", "gggggggggggggggg", credPath, 1000)
    assert.equal(latestRefresh("sk-stale", credPath), "gggggggggggggggg", "陈旧锁必须能抢下来完成写入")
    const leftovers = readdirSync(dir).filter((f) => f.includes(".stale-") || f.endsWith(".lock"))
    assert.deepEqual(leftovers, [], `锁与搬移副本都必须清干净，实测 ${leftovers}`)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test("errors：AUTH_UNAUTHORIZED 大小写不敏感，三处共用 isAuthCode（P3-3 回归）", async () => {
  const { isAuthCode, ConsoleError } = await import("../src/errors.mjs")
  assert.ok(isAuthCode("AUTH_UNAUTHORIZED"))
  assert.ok(isAuthCode("auth_unauthorized"), "小写也必须命中（session 旧版 /i、console 旧版 ===，0.3.10 统一）")
  assert.ok(!isAuthCode("OTHER"))
  assert.ok(!isAuthCode(undefined))
  const e = new ConsoleError(200, "x", { code: "auth_unauthorized" })
  assert.ok(e.unauthorized, "getter 必须走同一个判定")
})

test("usage：billing 并发读去重 —— 3 并发同���号只打 1 次上游（P3-4 回归）", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let calls = 0
  let holdRelease
  const gate = new Promise((r) => { holdRelease = r })
  const reader = createUsageReader({
    consoleClient: {},
    fetchImpl: async () => { calls++; await gate; return json({ hard_limit_usd: 9 }) },
  })
  const auth = { key: "sk-" + "c".repeat(40) }
  const ps = [
    reader.read(async () => auth, "crowllm", {}),
    reader.read(async () => auth, "crowllm", {}),
    reader.read(async () => auth, "crowllm", {}),
  ]
  await new Promise((r) => setTimeout(r, 30))
  holdRelease()
  const outs = await Promise.all(ps)
  assert.equal(calls, 1, `3 并发必须去重成 1 次上游，实测 ${calls}`)
  for (const out of outs) assert.ok(out.windows.some((w) => w.balance === 9), `每个调用方都要拿到结果：${JSON.stringify(out)}`)
})

test("usage：订阅 data:null 也进缓存 —— 失败重试周期内不重复打订阅端点（P3-6 回归）", async () => {
  const { createUsageReader } = await import("../src/usage.mjs")
  let subsCalls = 0
  const consoleClient = {
    self: async () => ({}),   // 缺 quota → viaConsole 抛「空 self 数据」→ 外层无成功缓存，5s 后可重试
    subscriptionSelf: async () => { subsCalls++; return null },
  }
  const reader = createUsageReader({ consoleClient, fetchImpl: async () => json({}) })
  const auth = authConsole()   // consoleOf 读 metadata.consoleToken，手写对象走不进 console 路径
  await reader.read(async () => auth, "crowllm", {})
  await new Promise((r) => setTimeout(r, 5200))   // 越过 FAIL_TTL（与 2154 行同款等待）
  await reader.read(async () => auth, "crowllm", {})
  assert.equal(subsCalls, 1, `null 订阅也要命中 60s 缓存，第二次 viaConsole 不许重打订阅端点，实测 ${subsCalls} 次`)
})
