// 凭据读取与规范化 —— 形状跟着登录方式走，字段放顶层（BUG #3）
//
// magpie 的账号记录：
//   { type: "api", key: "sk-…", metadata: { consoleToken?, user?, savedAt? } }
// key 永远是 sk- API key（反代用它），consoleToken 是可选的「控制台会话令牌」，
// 用来读额度 / 跑 crew 活动 / 管理 key。没有 consoleToken 时这些能力降级，不假装成功。

export const PROVIDER = "crowllm"

// 顶层 key 优先，老记录可能有 access
export function keyOf(auth) {
  const k = auth?.key ?? auth?.access
  return typeof k === "string" && k.trim() ? k.trim() : ""
}

// 控制台令牌：metadata 里显式放的那份优先；没有就把「不是 sk- 的账号 key」当成令牌用
// （magpie 的 api 登录方式必须填一个 key，所以「控制台令牌」这种登录方式把令牌存成 key，
//  再由 loader 换出真正的 sk- key —— 见 resolveApiKey）
export function consoleOf(auth) {
  const t = auth?.metadata?.consoleToken
  if (typeof t === "string" && t.trim()) {
    // 遗留/手工导入记录可能带 Bearer 前缀或塞了 sk-：与 key 分支同口径净化 + 校验
    const clean = t.trim().replace(/^\s*bearer\s+/i, "")
    if (isConsoleToken(clean)) return clean
  }
  // 登录校验剥 Bearer 后放行，存储却可能原样带前缀：这里不剥就 consoleOf=""→ loader 401 死循环
  const k = keyOf(auth).replace(/^\s*bearer\s+/i, "")
  return isConsoleToken(k) ? k : ""
}

// 下限与 session.isRefreshCookieValue 统一为 16：否则 16–23 位的合法刷新 Cookie
// 能过登录校验却被 consoleOf 拒收 → loader 401「先登录」的静默失效（0.3.2 修）。
export function isConsoleToken(v) {
  const s = String(v ?? "").trim()
  if (!s || /^sk-/i.test(s)) return false
  if (s.length < 16) return false
  return !HAS_UNSAFE.test(s)   // 含中文/空白/换行的不是令牌，是粘错了
}

export function whoOf(auth) {
  const u = auth?.metadata?.user
  if (u && typeof u === "object") {
    const name = u.username ?? u.email ?? u.display_name
    if (typeof name === "string" && name) return name
    if (Number.isInteger(u.id)) return `#${u.id}`
  }
  if (typeof auth?.metadata?.who === "string") return auth.metadata.who
  const k = keyOf(auth)
  return k ? maskKey(k) : "CrowLLM"
}

export function maskKey(key) {
  const k = String(key ?? "")
  if (!k) return ""
  if (k.length <= 12) return `${k.slice(0, 4)}…`
  return `${k.slice(0, 9)}…${k.slice(-4)}`
}

// 登录成功的记录：type 最后写（防宿主 recordOf 覆盖）
export function accountRecord({ key, consoleToken, user, savedAt = new Date().toISOString() }) {
  const metadata = { savedAt }
  if (consoleToken) metadata.consoleToken = consoleToken
  if (user && typeof user === "object") {
    metadata.user = { id: user.id, username: user.username, email: user.email, group: user.group, role: user.role }
  }
  return { type: "api", key, metadata }
}

export function successOf(record) {
  // type 最后写：record 里若带 type:"api" 不能盖掉 success（BUG#3）
  return { ...record, type: "success" }
}

export function failedOf(error) {
  return { type: "failed", error: String(error?.message ?? error ?? "登录失败").slice(0, 500) }
}

// sk- key 的基本形状校验（CrowLLM 的 key 形如 sk-<48 位>）
export function looksLikeKey(v) {
  const s = String(v ?? "").trim()
  return /^sk-[A-Za-z0-9_-]{16,}$/.test(s) || /^[A-Za-z0-9_-]{40,}$/.test(s)
}

// 控制台令牌（JWT 或 opaque）—— 宽松：≥ 24 字符且不含空白
export function looksLikeConsoleToken(v) {
  const s = String(v ?? "").trim()
  return s.length >= 24 && !/\s/.test(s)
}

// ---- header 安全 -------------------------------------------------------------
// HTTP header 值只能是 latin1：中文、换行、零宽字符都会让 fetch 在发出前就抛
//   TypeError: Header 'authorization' has invalid value
// 实测事故（2026-12-11 GUI）：登录框里粘进了一句中文，32 个字符通过了「长度 ≥ 12」的
// 宽松校验，存成账号 key，于是所有模型都报上面那句错。凡要进 header 的 key 一律先过这里。
const HAS_UNSAFE = /[^\x21-\x7e]/   // 绝不带 g：.test 的 lastIndex 抖动会让坏 key 交替漏判（实测）

// 粘带的首尾空格/换行、网页里常见的零宽字符，都可以安全去掉；
// 但**正文里出现中文/其它非 latin1 字符，就说明这不是 key，整条判定为无效**（返回空串），
// 不做「剥掉中文接着用」——那样会把 "继续全面自检 有bug 的 32 个字符" 变成 "bug32" 发到上游。
export function headerSafe(v) {
  const s = String(v ?? "")
    .replace(/^\s*bearer\s+/i, "")
    .replace(/[\u200b-\u200f\ufeff]/g, "")   // 零宽/BOM
    .replace(/\s+/g, "")                     // key 里不会有空白
  if (!s) return ""
  return HAS_UNSAFE.test(s) ? "" : s
}

// 反代真正用的 key：去掉 Bearer 前缀与一切不可能进 header 的字符
export function apiKeyOf(auth) {
  return headerSafe(keyOf(auth))
}

// 粘错了（中文/换行/零宽字符/空格）——登录时就要挡住的形态
export function hasUnsafeChars(v) {
  return HAS_UNSAFE.test(String(v ?? "")) && !/^\s*$/.test(String(v ?? ""))
}