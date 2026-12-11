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
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync, unlinkSync, statSync } from "node:fs"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const DEFAULT_CRED_PATH = join(
  process.env.XDG_CONFIG_HOME || join(homedir(), ".config"),
  "magpie",
  "crowllm-session.json",
)

const MAX_ENTRIES = 32   // 8 会挤掉活跃账号的轮换链（实测装 10 剩 8，重启即 401）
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

// 文件存在但解析失败 ≠ 空库：直接当 {} 全量重写会抹掉其他账号的活链（P0 实测）。
function readForWrite(path) {
  let raw
  try { raw = readFileSync(path, "utf8") } catch (error) {
    if (error?.code === "ENOENT") return {}   // 不存在 → 新库
    return null   // EACCES/EBUSY 等：读不到 ≠ 空库，中止本次写入（全量重写会抹掉别的账号活链）
  }
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === "object" ? parsed : {}
  } catch {
    // 损坏：改名保全（账本可据此恢复），新库只写当前条目
    try { renameSync(path, `${path}.corrupt-${Date.now()}`) } catch { /* 保全失败也不挡写入 */ }
    return {}
  }
}

// 跨进程互斥：O_EXCL 锁文件 + pid/时间戳/随机令牌，>10s 或 pid 已死视为陈旧可抢。
// 拿不到锁必须等（有界），不能裸跑临界区 —— read-modify-write 全量覆盖会丢别的账号的活链。
// 释放时只删【自己写的】锁：抢锁后原持有者的 finally 若无条件 unlink，会删掉新持有者的锁。
const LOCK_WAIT_MS = 5_000
const LOCK_POLL_MS = 40
const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) }
function withLock(path, fn) {
  const lock = `${path}.lock`
  // 目录必须先建：建不了（父路径是文件/EACCES/EROFS）直接放弃 —— 否则锁 wx 永远 ENOENT，
  // 同步 Atomics.wait 白旋 5s 冻住宿主整个事件循环（实测 5009ms 零落盘）
  try { mkdirSync(dirname(path), { recursive: true }) } catch { return undefined }
  const token = `${process.pid} ${Date.now()} ${Math.random().toString(36).slice(2)}`
  const tryAcquire = () => {
    try { writeFileSync(lock, token, { flag: "wx" }); return true }
    catch { return false }
  }
  // 返回「判定为陈旧时的原始锁内容」，非陈旧/读不到返回 null：陈旧锁用 rename 原子搬走
  // （两个并发抢者恰有一个成功），绝不 compare-then-unlink（TOCTOU 会删掉对手刚建的新锁 → 双持锁）
  const staleRaw = () => {
    try {
      const raw = readFileSync(lock, "utf8")
      const [pid, ts] = raw.trim().split(/\s+/).map(Number)
      let alive = false
      // ESRCH = 进程不存在；EPERM/其它 = 存在但无权发信号（Windows 上对活进程常见）→ 仍算活着，
      // 否则会把别的进程正在持有的锁判死抢走，两边同时写同一个账本。
      try { process.kill(pid, 0); alive = true }
      catch (error) { alive = Number.isFinite(pid) && error?.code !== "ESRCH" }
      return Date.now() - (ts || 0) > 10_000 || !alive ? raw : null
    } catch { return null }
  }
  let acquired = tryAcquire()
  if (!acquired) {
    const deadline = Date.now() + LOCK_WAIT_MS
    while (Date.now() < deadline) {
      const raw = staleRaw()
      // 原子抢占陈旧锁：rename 是单 syscall，两个并发抢者恰有一个成功搬走同一份陈旧锁，
      // 败者 ENOENT 后重读只会看到胜者的新鲜锁 → 正常等待。取代旧式 compare-then-unlink
      // （比对与 unlink 两次 syscall 之间，对手完成 比对+unlink+wx，我方 unlink 删掉对手新锁 → 双持锁，探针实证）。
      // 搬走后必须校验内容仍是判陈旧那一份：若窗口里对手已换上新锁，搬走的就是活锁 → 原样放回，绝不吞掉。
      if (raw !== null) {
        const moved = `${lock}.stale-${token}`
        try {
          renameSync(lock, moved)
          let movedRaw = null
          try { movedRaw = readFileSync(moved, "utf8") } catch { /* 读不到按非陈旧处理 */ }
          if (movedRaw === raw) { try { unlinkSync(moved) } catch { /* 孤儿清理失败无碍 */ } }
          else {
            // 误搬了别人的新锁：路径空着就放回；已被更新者占位则清掉搬走的副本（其主人释放时按 token 比对自会跳过）
            try { statSync(lock); try { unlinkSync(moved) } catch { } }
            catch { try { renameSync(moved, lock) } catch { try { unlinkSync(moved) } catch { } } }
          }
        } catch { /* 已被别的进程搬走/删掉 */ }
      }
      if (tryAcquire()) { acquired = true; break }
      sleepSync(LOCK_POLL_MS)
    }
  }
  // 5s 还拿不到：放弃这次落盘（内存里已是最新值，下次写入会带上），绝不裸跑临界区
  if (!acquired) return undefined
  try { return fn() } finally {
    try { if (readFileSync(lock, "utf8") === token) unlinkSync(lock) } catch { /* 锁已是别人的/没了 */ }
  }
}

// latest(path, credential) → 这枚凭据对应的最新刷新 Cookie（没有就返回 ""）
export function latestRefresh(credential, path = DEFAULT_CRED_PATH) {
  const entry = readCredentials(path)[fingerprint(credential)]
  return typeof entry?.refresh === "string" ? entry.refresh : ""
}

// 完整条目（refresh + mintedAt）：session 据此判断「盘上是否比内存新」，
// 落盘失败后盘上是旧死值，无条件采纳会毁掉内存活链（0.3.4 实测回归）
export function latestEntry(credential, path = DEFAULT_CRED_PATH) {
  const entry = readCredentials(path)[fingerprint(credential)]
  return entry && typeof entry === "object" ? entry : null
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

// mintedAt：这枚 Cookie 的铸造时刻，只作候选环内的排序提示。
// 【不做「谁更新」的拒绝判断】—— 站点刷新链是单次有效的：每换一次，旧值立刻作废，
// 活链是【服务端最后处理】的那一枚。而客户端只能看到响应到达顺序，先发后完成的请求
// 完全可能才是活链（实测倒挂），任何本地时间戳判断都会在某一方向上留下死链 → 假 401。
// 因此保存最近 N 枚候选，由 401 自然淘汰死值（0.3.8 候选环）。
const MAX_CANDIDATES = 4

export function saveRefresh(credential, refresh, path = DEFAULT_CRED_PATH, mintedAt = Date.now()) {
  const value = String(refresh ?? "").trim()
  if (!value) return
  return writeEntry(credential, { refresh: value, mintedAt }, path, (old) => {
    const prev = Array.isArray(old?.candidates) ? old.candidates : []
    const ring = [{ refresh: value, mintedAt }, ...prev.filter((c) => c && typeof c.refresh === "string" && c.refresh !== value)]
    return {
      ...(old ?? {}),
      refresh: value,
      mintedAt,
      candidates: ring.slice(0, MAX_CANDIDATES),
      updatedAt: new Date(Date.now()).toISOString(),
    }
  })
}

function writeEntry(credential, patch, path = DEFAULT_CRED_PATH, guard = null) {
  return withLock(path, () => writeEntryLocked(credential, patch, path, guard))
}

function writeEntryLocked(credential, patch, path, guard) {
  const store = readForWrite(path)
  if (!store) return   // 读失败（非 ENOENT）：绝不覆盖
  const now = Date.now()
  const id = fingerprint(credential)
  const old = store[id]
  if (guard) {
    const replacement = guard(old)
    if (replacement) { store[id] = replacement }
    else store[id] = { ...(old ?? {}), ...patch, updatedAt: new Date(now).toISOString() }
  } else {
    store[id] = { ...(old ?? {}), ...patch, updatedAt: new Date(now).toISOString() }
  }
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
