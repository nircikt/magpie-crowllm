// 契约与运行时行为（直接 import 真实源码，不重写逻辑）
import test from "node:test"
import assert from "node:assert/strict"
import { CrowLLMPlugin } from "../index.mjs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { accountRecord } from "../src/auth.mjs"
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

const authKey = () => accountRecord({ key: "sk-test-0123456789abcdef0123456789abcdef", user: { id: 7, username: "tester", group: "free" } })
const authConsole = () =>
  accountRecord({ key: "sk-test-0123456789abcdef0123456789abcdef", consoleToken: "console-token-abcdefghijklmnop", user: { id: 7, username: "tester" } })

test("config: 未登录也给全静态模型，免费货架 ≥10 且带真实 context", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}) })
  const cfg = { provider: {} }
  await plugin.config(cfg)
  const models = cfg.provider.crowllm.models
  const ids = Object.keys(models)
  assert.equal(ids.length, MODEL_ROWS.length)
  assert.ok(ids.length >= 100, `only ${ids.length}`)
  const free = ids.filter((id) => models[id].free)
  assert.ok(free.length >= 10, `free ${free.length}`)
  // 静态形态用 tool_call（不是 toolcall），capabilities 内恒为 toolcall
  for (const id of ids.slice(0, 20)) {
    assert.equal(models[id].tool_call, models[id].capabilities.toolcall)
    assert.equal(typeof models[id].capabilities.input.image, "boolean")
    assert.ok(["text", "image", "audio", "video", "pdf"].every((k) => k in models[id].capabilities.input))
  }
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

test("relay：429 保留 retry-after", async () => {
  const fetchImpl = async () =>
    json({ error: { message: "rate limited", code: "rate_limit" } }, 429, { "retry-after": "60" })
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const opts = await plugin.auth.loader(async () => authKey())
  const res = await opts.fetch("https://crowllm.com/v1/chat/completions", { method: "POST", body: "{}" })
  assert.equal(res.status, 429)
  assert.equal(res.headers.get("retry-after"), "60")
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
    assert.match(String(init?.headers?.authorization ?? ""), /^Bearer console-token/)
    if (u.endsWith("/api/user/self")) return json({ success: true, data: { quota: 2_500_000, earned_quota: 500_000, group: "free" } })
    if (u.endsWith("/api/subscription/self")) {
      return json({
        success: true,
        data: { subscriptions: [{ subscription: { status: "active", amount_total: 12_500_000, amount_used: 2_500_000, end_time: 1_900_000_000 } }] },
      })
    }
    return json({}, 404)
  }
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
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
})

test("usage：控制台令牌 401 → signIn kept（sk- key 不该被杀）", async () => {
  const fetchImpl = async () => json({ code: "AUTH_UNAUTHORIZED", message: "Your session is no longer valid.", success: false }, 401)
  const plugin = await CrowLLMPlugin({}, { fetch: fetchImpl })
  const u = await plugin.auth.usage(async () => authConsole(), {}, {})
  assert.equal(u.signIn, "kept")
  assert.match(u.error, /控制台令牌已过期/)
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

test("tools：六个工具都在，crew_daily 无会话时给出提示而不是假装成功", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}), storePath: join(tmpdir(), "magpie-crowllm-none.json") })
  const names = Object.keys(plugin.tool).sort()
  assert.deepEqual(names, ["crew_daily", "crew_status", "free_models", "key", "quota", "status"])
  const out = JSON.parse(await plugin.tool.crew_daily.execute({}, {}))
  assert.equal(out.ok, false)
  assert.match(out.error, /CrowLLM 未登录/)
})

test("tools：free_models 只列免费货架，不带 used=0 的假窗口", async () => {
  const plugin = await CrowLLMPlugin({}, { fetch: async () => json({}, 500), storePath: join(tmpdir(), "magpie-crowllm-none.json") })
  const out = JSON.parse(await plugin.tool.free_models.execute({}, {}))
  assert.ok(out.count >= 10)
  assert.ok(out.free.every((m) => typeof m.id === "string"))
  const paid = JSON.parse(await plugin.tool.free_models.execute({ include_paid: true }, {}))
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
