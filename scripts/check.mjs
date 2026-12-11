// 自检：manifest / 图标 / 契约形状 / 无本机路径 / 无真 token
// 用法：node scripts/check.mjs
import { execFileSync } from "node:child_process"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { join, dirname } from "node:path"
import { fileURLToPath } from "node:url"

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const fail = []
const ok = []
const check = (name, fn) => {
  try {
    const out = fn()
    ok.push(`${name}${out ? ` (${out})` : ""}`)
  } catch (error) {
    fail.push(`${name}: ${error?.message ?? error}`)
  }
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

check("package.name", () => {
  if (pkg.name !== "magpie-crowllm") throw new Error(`unexpected name ${pkg.name}`)
})
check("package.type=module", () => {
  if (pkg.type !== "module") throw new Error("type must be module")
})
check("package.main exists", () => {
  if (pkg.main !== "./index.mjs") throw new Error("main must be ./index.mjs")
})
check("magpie.icon is a data URI", () => {
  const icon = pkg.magpie?.icon ?? ""
  if (!icon.startsWith("data:image/svg+xml;base64,")) throw new Error("icon must be a base64 SVG data URI")
  const svg = Buffer.from(icon.split(",")[1], "base64").toString("utf8")
  if (!svg.trim().startsWith("<svg")) throw new Error("icon payload is not SVG")
  return `${svg.length} bytes svg`
})
check("magpie.providers.crowllm", () => {
  const p = pkg.magpie?.providers?.crowllm
  if (!p || p.id !== "crowllm") throw new Error("providers.crowllm.id must be crowllm")
  if (p.website !== "https://crowllm.com") throw new Error("providers.crowllm.website must be https://crowllm.com")
})
check("magpie.name", () => {
  if (pkg.magpie?.name !== "CrowLLM") throw new Error(`magpie.name is ${pkg.magpie?.name}`)
})

// 载入插件并跑契约断言（动态 import 真实源码）


const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (name === "node_modules" || name === ".git") return []
    return statSync(p).isDirectory() ? walk(p) : [p]
  })

const files = walk(root).filter((f) => /\.(mjs|js|json|md)$/.test(f) && !f.endsWith("check.mjs"))
check("no local absolute paths", () => {
  const bad = []
  for (const f of files) {
    const text = readFileSync(f, "utf8")
    if (/[A-Za-z]:\\\\DSH|D:\\DSH|C:\\Users\\/.test(text)) bad.push(f.replace(root, ""))
  }
  if (bad.length) throw new Error(`local paths in ${bad.join(", ")}`)
  return `${files.length} files scanned`
})
check("no real secrets", () => {
  const bad = []
  for (const f of files) {
    const text = readFileSync(f, "utf8")
    if (/sk-[A-Za-z0-9]{32,}/.test(text)) bad.push(f.replace(root, ""))
    if (/Bearer\s+ey[A-Za-z0-9_-]{20,}/.test(text)) bad.push(f.replace(root, ""))
  }
  if (bad.length) throw new Error(`possible secrets in ${bad.join(", ")}`)
})

const mod = await import(new URL("../index.mjs", import.meta.url).href)
const factory = Object.values(mod).filter((v) => typeof v === "function")
check("exactly one exported factory", () => {
  if (factory.length !== 1) throw new Error(`found ${factory.length} exported functions`)
})

const stub = await factory[0]({}, { fetch: async () => new Response("{}", { status: 500 }) })
check("hooks present", () => {
  for (const k of ["config", "auth", "provider", "tool"]) if (!stub[k]) throw new Error(`missing ${k}`)
  for (const k of ["provider", "methods", "loader", "usage", "checkin", "action"]) {
    if (!stub.auth[k]) throw new Error(`missing auth.${k}`)
  }
  return `tools: ${Object.keys(stub.tool).length}`
})
check("provider id", () => {
  if (stub.provider.id !== "crowllm") throw new Error("provider id must be crowllm")
  if (stub.auth.provider !== "crowllm") throw new Error("auth.provider must be crowllm")
})
check("api methods", () => {
  const types = stub.auth.methods.map((m) => m.type)
  if (types.filter((t) => t === "api").length < 2) throw new Error("expected two api sign-in methods")
})
check("model table", () => {
  const cfg = { provider: {} }
  stub.config(cfg)
  const models = Object.keys(cfg.provider.crowllm.models)
  if (models.length < 100) throw new Error(`only ${models.length} static models`)
  const free = models.filter((id) => cfg.provider.crowllm.models[id].free)
  if (free.length < 10) throw new Error(`only ${free.length} free models`)
  const withCtx = models.filter((id) => cfg.provider.crowllm.models[id].limit?.context > 0)
  return `${models.length} models, ${free.length} free, ${withCtx.length} with context`
})
check("tool names legal", () => {
  for (const name of Object.keys(stub.tool)) {
    if (!/^[A-Za-z0-9_-]{1,48}$/.test(name)) throw new Error(`bad tool name ${name}`)
    if (typeof stub.tool[name].execute !== "function") throw new Error(`${name} has no execute`)
  }
})

check("repo hygiene (no tmp-* leftovers)", () => {
  const junk = readdirSync(root).filter((f) => /^(tmp-|scratch\.|\.tmp)/.test(f) && !f.startsWith(".tmp-ok"))
  if (junk.length) throw new Error(`root has temp files: ${junk.join(", ")}`)
})
check("icon parses as SVG", () => {
  const svg = Buffer.from(String(pkg.magpie.icon).split(",")[1] ?? "", "base64").toString("utf8")
  if (!/^<svg[\s>]/.test(svg.trim())) throw new Error("icon is not <svg…>")
  if (!svg.trim().endsWith("</svg>")) throw new Error("icon svg is not closed")
  if (!/viewBox="0 0 64 64"/.test(svg)) throw new Error("icon lost its viewBox")
  return `${svg.length} bytes`
})
check("unit tests pass", () => {
  const out = execFileSync(process.execPath, ["--test", "tests/runtime.test.mjs"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  const pass = Number(/^ℹ pass (\d+)$/m.exec(out)?.[1] ?? 0)
  const failCount = Number(/^ℹ fail (\d+)$/m.exec(out)?.[1] ?? 0)
  if (!pass || failCount) throw new Error(`node --test: ${pass} pass / ${failCount} fail`)
  return `${pass} tests`
})

for (const line of ok) console.log(`  ok  ${line}`)
for (const line of fail) console.log(`  FAIL ${line}`)
console.log(fail.length ? `\n${fail.length} check(s) failed` : `\nall ${ok.length} checks passed`)
process.exit(fail.length ? 1 : 0)
