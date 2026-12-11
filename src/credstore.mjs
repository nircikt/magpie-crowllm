// 轮换后的刷新 Cookie 存放处
//
// 站点每次 `POST /api/user/auth/refresh` 都会 `Set-Cookie: new_api_refresh=…` 换一枚新的，
// 旧值只在一小段时间内还能用（实测：几十秒内可复用，之后 401）。也就是说这条链只能有一个「主人」：
// 谁最后刷新，谁手里那枚才是活的。
//
// 所以插件必须自己记住最新那枚，否则 magpie 一重启就用回账号里的旧值 → 直接 401。
// 这里存的就是「最新一枚」，按账号凭据的指纹分组（同一个账号换了新 Cookie 也不会互相覆盖）。
//
// 文件权限 0600，内容只有 Cookie 值和时间戳。
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const DEFAULT_CRED_PATH = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "magpie",
  "crowllm-session.json",
)

const MAX_ENTRIES = 8
const MAX_AGE_MS = 45 * 24 * 3600_000

export function fingerprint(credential) {
  return createHash("sha256").update(String(credential ?? "").trim()).digest("hex").slice(0, 16)
}

export function readCredentials(path = DEFAULT_CRED_PATH) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"))
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    return {}
  }
}

// latest(path, credential) → 这枚凭据对应的最新刷新 Cookie（没有就返回 ""）
export function latestRefresh(credential, path = DEFAULT_CRED_PATH) {
  const entry = readCredentials(path)[fingerprint(credential)]
  return typeof entry?.refresh === "string" ? entry.refresh : ""
}

// 换出来的 sk- key 也留一份：控制台会话过期时聊天不该跟着挂（本次自检踩到）
export function latestDerivedKey(credential, path = DEFAULT_CRED_PATH) {
  const entry = readCredentials(path)[fingerprint(credential)]
  return typeof entry?.derivedKey === "string" ? entry.derivedKey : ""
}

export function saveDerivedKey(credential, key, path = DEFAULT_CRED_PATH) {
  const value = String(key ?? "").trim()
  if (!/^sk-/i.test(value)) return
  return writeEntry(credential, { derivedKey: value }, path)
}

export function saveRefresh(credential, refresh, path = DEFAULT_CRED_PATH) {
  const value = String(refresh ?? "").trim()
  if (!value) return
  return writeEntry(credential, { refresh: value }, path)
}

function writeEntry(credential, patch, path = DEFAULT_CRED_PATH) {
  const store = readCredentials(path)
  const now = Date.now()
  const id = fingerprint(credential)
  store[id] = { ...(store[id] ?? {}), ...patch, updatedAt: new Date(now).toISOString() }
  // 只留最近的几条，顺手丢过期条目
  const fresh = Object.entries(store)
    .filter(([, v]) => now - Date.parse(v?.updatedAt ?? 0) < MAX_AGE_MS)
    .sort((a, b) => Date.parse(b[1]?.updatedAt ?? 0) - Date.parse(a[1]?.updatedAt ?? 0))
    .slice(0, MAX_ENTRIES)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, `${JSON.stringify(Object.fromEntries(fresh), null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
    renameSync(tmp, path)
    try { chmodSync(path, 0o600) } catch { /* Windows 上忽略 */ }
  } catch {
    // 存不下来不影响这次会话（内存里已经是最新那枚）
  }
}
