# CHANGELOG

## 0.3.10 — 2026-12-12

第九轮全面自检（audit9a 状态链 + audit9b 中继/工具两路深审，主会话逐项复核与修复）。

### Fixed

- **P2 checkin 外层取消被 soft() 吞成 done**：宿主 55s/用户取消触发 abort 后，`soft` 只重抛 401 与 `__deadline`，取消异常被吞 → 各消费点 break 走到最终 return（done/claimed 终态）→ 宿主/模型认为今天已查过「无可领项」当天不再重试，而 daily 明明 available → 每日奖励静默丢失。修复：`soft` 重抛条件加 `signal?.aborted`；run 外层 catch 返回 `outcome:"cancelled"` 的 partial（已入账部分如实保留）；`summarize` 对 cancelled 返回取消文案，绝不说「没有新的可领项」。
- **P3 credstore 陈旧锁抢占 TOCTOU**：旧式「比对内容再 unlink」在比对与 unlink 两个 syscall 之间可被对手完成「比对+unlink+wx」全流程 → 我方 unlink 删掉对手新锁 → 双持锁并发 read-modify-write，最新活链覆盖丢失。修复：改 rename 原子搬走（两抢者恰一个成功）+ 搬走后校验内容仍是判陈旧那一份（误搬活锁原样放回）。
- **P3 AUTH_UNAUTHORIZED 大小写三处口径不一**：session 用 `/i` 正则、console 与 getter 用字面量 `===`；站点改小写时三路行为分叉。修复：errors.mjs 导出 `isAuthCode()`（大小写不敏感），session/console/getter 三处共用。
- **P3 usage billing 无 inflight 去重**：0.3.4 changelog 宣称的去重只做了 console 半边，billing 3 并发 = 3 次上游。修复：按 who 共享发起方 promise（记账全在发起方内完成 → 搭车方取消结构上不可能污染节流），搭车方带自己的 signal 可即时取消（B7 契约保持）。
- **P3 checkin runner maxSpins=0 被 `||` 吞成 10**：与 tools 侧 0.3.4 同款修复（0/NaN 分开处理）自相矛盾。修复：`Number.isFinite` 判定，0 合法（不转）。
- **P3 usage 订阅缓存 data:null 永不命中**：命中判据 `subsCache.value && …`，无订阅账号（免费主流形态）每个周期重打订阅端点。修复：加 `has` 哨兵，查过即缓存（60s TTL）。
- **测试基建 cleanup 测试误伤外部占用**：并发子代理/magpie 占用 tmpdir 夹具时断言零残留会假红。改为容忍 ≤2 个被占用夹具。
- **源码注释编码损坏清理**：7 文件 18 处 U+FFFD（丢字：调/不/程/宿/余/装/直/这/示/登/许/返/刷/独/分/钟/端/组）按上下文逐一修复。

## 0.3.9 — 2026-12-12

第八轮全面自检（audit8a/8b 双路深审）。

- **P2** 候选环淘汰改用 `ConsoleError.unauthorized` getter：200 + `{success:false, code:"AUTH_UNAUTHORIZED"}` 信封认证失败不再击穿候选环（0.3.8 只认 HTTP 401，漏了站点 /api/* 的 200 信封形态）
- **P2** SSE `judgeData` 移除 truthy 内容字段豁免：`choices:[]` / `delta:{}` / `candidates:[]` 不再让错误信封逃过归一（A1/A9 铁律：错误绝不吞成 200 正文）
- **P2** usage 账单路径：signal 取消不再写 `failedAt`（0.3.10 起 by 结构：记账收进发起方 promise）
- **P3** SSE carry 护栏移到 `continue` 之前：上游持续发无换行超长单行时不再绕过 1MiB 上限

## 0.3.8 — 2026-12-12

第七轮全面自检（audit7 只读深审 + 活体回归）。**推翻 0.3.7 的 B3 修法**：那一版假设「完成时刻 = 服务端轮换顺序」，实测不成立。

### P1

- **B3 双向倒挂 → 改用候选环（session/credstore）**：站点刷新链单次有效，活链是**服务端最后处理**的那一枚，客户端只看得见响应到达顺序，两个方向都会判错（0.3.7 只修了「先发后完成」，反向仍留死链 → 重启后持续假 401）。修复：`saveRefresh` 不再按时间戳拒绝覆盖，改为保存最近 4 枚候选（去重、最新在前）；`mint()` 按「内存 → 盘上候选 → 账号原件」逐枚尝试，由 401 淘汰死值。与顺序无关，0.3.4–0.3.7 反复回归的同一类 bug 从根上消除。
- **跨进程采纳守卫致活链永不尝试（session）**：无轮换分支把内存 stamp 推到 now 后，`storedAt >= refreshMintedAt` 永久为假，盘上更早铸的活 cookie 从未被尝试（实测 `tries = [dead, raw, raw]`，活值一次没试）。候选环一并修复：不再比较时间戳。

### P2

- **多行 `data:` 错误事件被吞成 200（F3，relay）**：`sseHandshake` 逐行独立 `JSON.parse`，失败即 `continue`。上游把错误信封拆成两条 data 行时（`data: {"error":{"code":401,` + `data: "message":"..."}}`），认证/限流错误被当正文透传成 200，宿主 failover 与重新登录语义全丢。修复：按空行聚合事件、拼接同事件多条 data 后再解析；保留单行快路径，另加 1 MiB 未终止事件护栏。
- **账单慢失败节流失效（usage）**：`failedAt`/`at` 锚在 `await` 之前的 `now`，`viaBillingApi` 最坏挂 15s，5s 的 FAIL_TTL 在等待期间就过期（实测两次慢失败连打 2 次上游，10419ms）。修复：缓存锚点改取完成时刻。

### P3

- **锁活性判定把 EPERM 当死进程（credstore）**：Windows 上对活进程 `process.kill(pid,0)` 可能抛 EPERM，原逻辑判死抢锁 → 双持锁。修复：只有 ESRCH 判死，EPERM 视为活着。
- **mintOnce 时钟源不一致（session）**：改用注入的 `now()`，与 `expired()` 同源。

测试 140 → 145（新增候选环双向、采纳守卫、环封顶/兼容旧条目、F3 错误与正常帧、FAIL_TTL 共 6 条；改写 4 条编码旧语义的测试）。

## 0.3.7 — 2026-12-12

第六轮全面自检（audit6-deep + audit6-live 双会话）。真机回归：0.3.6 四条协议线 / tool_calls 并行 index / plan-gate 503 / 无效 key 401 语义 / 四个修复点全部通过，无插件层性能回归。

### P1

- **relay 流式路由 Gemini 数组错误信封吞成 200 SSE（F1）**：`:streamGenerateContent`/`?alt=sse` 上游回 200+JSON 数组错误 `[{error:{...}}]` 时，wantsSse 分支内联判断没解数组首元素（0.3.3–0.3.6 的解包只修在 errors.asApiError，此分支不走它）→ 认证/限流语义丢失、错误当正文补帧还多发 `[DONE]`。修复：与 sniffBusinessError/sseHandshake 同口径先解首元素。补流式路由数组错误回归（401/429 两形态）。

### P2

- **relay 二进制直通首块后忽略宿主 abort（F2）**：cleanup() 每次 pull 后连 abort 监听一起摘掉，onAbort 只在 start 注册一次；abort 也不在 pull 的 race 里 → 首块后 abort 要等满 120s idle 才落定且报 idle timeout，上游连接泄漏。修复：拆 clearIdle（每 pull 清计时）与 detach（settle/cancel/error/abort 才摘监听），abort 常驻进 race，abortPromise 预挂 catch 防 unhandledRejection。
- **session mintedAt 取请求起点 → 跨进程慢 mint 倒挂（B3 残余）**：先发的请求网络慢/站点排队后处理才是活链，但起点 stamp 更小，saveRefresh「旧铸拒写」守卫把它拒之门外，盘上留死链（0.3.6 的 >= 守卫只解决同毫秒撞 stamp，未解决此倒挂，探针实证）。修复：mintedAt 改取「轮换完成时刻」（token 确认后），与服务端轮换顺序一致。
- **usage viaBillingApi 不接收调用方 signal（B7）**：sk- 账号账单端点挂死时 abort 被无视，read 白等满 15s。修复：signal 联动 ctrl，guard 同时监听 timer 超时与 ctrl abort；已 abort 由前置检查兜底避免 unhandledRejection。

### P3

- **errors 401+欠费文案归会话失效（F4）**：st===401 兜底先于 CREDIT 判断，401+欠费文案（无认证词）被当 session_expired 而非 429 noRetry。修复：CREDIT 判断提前到 401 兜底之前。
- **文档工具数漂移（F5）**：README:204 与 index 头注写 6 个工具，实际 7 个（含 model_health）。同步为 7。
- **F3 已知边界（文档化，未改）**：sseHandshake 逐行独立 parse 只支持单行 JSON 帧；SSE 多行 data: 拼接形状会漏判错误帧。new-api/OpenAI/Gemini 实测均单行，真遇到再按空行聚合——不动已验证的握手路径。

测试 133 → 140（新增 F1×2 / F2 / B3 / F4 / B7×2 共 7 条回归）。

## 0.3.6 — 2026-12-11

第五轮全量审计（audit5-deep + audit5-regress 双会话交叉验证）。133 项回归测试全绿。

### P1

- **checkin soft() 吞 \_\_deadline**：deadline 落在 spin/daily 等 soft 步时被 catch 吞成 null → break 走到最终 return（done/claimed 无 timed_out）→ hook 直传终态成功 → 宿主当天不再重试，剩余转数静默丢失。修复：soft 增 `error?.__deadline` 重抛，外层 catch 正确返回 partial。

### P2

- **errors rateMask 用原始 status 而非提升后 st**：站点用 200 信封包 code:429+认证文案时，原始 status=200 导致 rateMask=false → 有效账号被标退出。修复：改用 st === 429。
- **usage viaConsole self={} 缺 quota 字段**：通过对象类型守卫 → usd(undefined)=0 → broke=true used:100 误判耗尽。修复：加 `self.quota==null||!Number.isFinite` 守卫，缺 quota 抛异常走未知口径。
- **tools status/quota 对 self 缺 quota 谎报 walletUsd:0 ok:true**：同上守卫 → consoleError / ok:false。
- **provider costOf completionRatio||1 吞 0**：输出免费模型算错价。修复：Number.isFinite 守卫。

### P3

- checkin runner.run maxSpins 无内部钳制 → Math.min(MAX_SPINS,...)
- checkin spin skipped 去重 → spinAttempted 标志
- catalog completion_ratio=0 被 ||1 吞 → Number.isFinite 守卫
- catalog group filter 放过 enable_groups=[] → 去掉 groups.length 守卫
- tools crew_status 顶层 resetsAt 恒 null → 从 bank 同步
- tools status apiKey 对 JWT 账号显示令牌片段 → 仅 /^sk-/ 输出
- tools key name slice UTF-16 码元切 → [...s].slice 码点切
- tools key description 与实际 ensureKey 逻辑不一致 → 对齐
- credstore stale-lock unlink 无身份校验 → 重读比对 raw
- session else 分支 stamp 有条件更新 → 无条件 mintedAt；磁盘采纳守卫 `>` → `>=`（同毫秒新写 cookie 不被拒）
- gen-models/scripts completion_ratio||1 → 同 catalog 修复
- docs crowllm-api.md billing/subscription 与 /usage 实测形状漂移修正
- free_models 描述补充 :free 后缀模型可能按次收费说明

### Tests

- 新增 12 个回归测试（deadline partial ×2、maxSpins 钳制、usage 缺 quota、tools 空数据 ×3、resetsAt、key 码点切、catalog cr=0/group filter、rateMask st B1、cleanup 真断言）
- 总计 133/133 通过

## 0.3.5 — 2026-12-11

第四轮全量 bug 审计（两个独立审计会话：接线缝隙/回归 + 真机协议矩阵/测试空转扫描）。122 项回归测试全绿。
真机复核 7 条协议线（OpenAI 流/非流、Anthropic、Gemini 重写、/v1/models、tool_calls 并行 index、429、无效 key）均正确。

### P2（宿主契约 / 预算 / 0.3.4 回归）

- **checkin hook outcome:"partial" 宿主不认**：宿主 checkinOutcomes 无 partial → 强转 failed + credit 清零，
  已入账奖励报成没领到。映射成 claimed（claimed>0）/done，保留 timedOut 文案与 credit。
- **console call() 预算只包 attempt**：mint≤20s + force mint + 重试不在预算内，hook「10s」实际最坏 60s+run35s=95s。
  显式 timeoutMs 时整段（mint+attempt+重试）套 race；默认调用仍按每 attempt 20s。
- **session 回退原件成功后 stamp 归 0（0.3.4 回归）**：无轮换 else 分支 refreshMintedAt=0 → 下次重读盘上旧死值
  （stamp>0）重新排到活值前面。改为 stamp=mintedAt（刚证明可用的值）。
- **credstore mkdir 失败仍白旋 5s**：目录建不了（父路径是文件/EACCES/EROFS）时锁 wx 永远 ENOENT →
  同步 Atomics.wait 冻住宿主事件循环 5s/次。mkdir 失败直接放弃落盘。

### P3（健壮性 / 串卡 / 限流伪装）

- **usage 共享 inflight 捕获调用方 signal**：一个卡片卸载取消 → 并发另一个拿 aborted + 5s 节流毒死。
  共享 inflight 丢调用方 signal（session 同款）；abort 错误不置 failedAt。
- **consoleOf metadata.consoleToken 分支不剥 Bearer/不校验**：遗留记录 "Bearer eyJ…" → mode:none 401 死循环。
  与 key 分支同口径剥 Bearer + isConsoleToken 守卫。
- **status meta(group||undefined) 落回共享 lastGroup**：新登录无 group → 显示别组目录数。未知组显式传 ""，
  meta 如实报静态口径。
- **subscriptionSelf data:null → subsOk=true 误判耗尽**：与 self=null 同款守卫，null/非对象按失败处理。
- **GET-body TypeError 正则 /not a valid/i 过宽**：可能误伤网络层文案。删裸词，只认具体形状。
- **accountGroup self 无整段预算**：冷启动 mint 链最坏 ~80s。self 调用 timeoutMs 8s 封顶。
- **站点限流伪装 key 无效**：有效 key 并行突发/窗口耗尽时站点回 429+retry-after 却文案 "This API key is not valid"
  （真机并行×8 实证）→ 此前判 401 kept:false 会把有效账号标退出。HTTP 429+认证文案改 kept:true 保留账号
  （真无效 key 稳定回 401，仍按账号失效）；maxConcurrency:3 已缓解触发。

### 测试质量（空转扫描修复）

- jwtOf 签名随 exp 变化（防双账号夹具 maskKey 撞名假绿）；TTFB 断言收紧到 504（此前接受 503|504）；
  config 补免费模型 tool_call 真值断言（此前只同源结构相等）；Bearer 测试删死变量、真调 methods[1].validate
  + metadata 分支；429 错误体测试改名名实相符；新增 trailing cleanup 测试扫掉遗留夹具（此前 6 处泄漏）。
- 新增 10 个回归测试守住本轮全部修复。

### 审计澄清（非 bug）

- /v1/models 匿名可读（真机实测 200 带 data）：catalog 那条腿正常，liveIds 有值（审计代理误报已澄清）。
- free 层 plan-gate 用 503 不是 403（站点行为）；网关 countTokens 是宿主本地 stub；网关默认策展 8 of 25
  （其余需 magpie provider models +id 手动暴露）——均非插件 bug。

## 0.3.4 — 2026-12-11

第三轮全量 bug 审计（两个独立审计会话 + 主会话逐行复核）后的集中修复。111 项回归测试全绿。

### P1（错误路由 / 登录死循环 / 丢链回归）

- **plan-gate 信封被 404 搁置模型**：站点 pro-only 模型回 `503 + code:"model_not_found" +
  "No provider is serving … for your plan right now"`（真机实测），MODEL_ONLY 先判码 → 404
  搁置模型（跨账号连坐），违反自家「容量/计划 → 503 kept 可重试」铁律。CAPACITY 文案判定
  提前到 MODEL_ONLY 码判定之前。
- **控制台令牌带 Bearer 前缀登录死循环**：方式② validate 剥 Bearer 后放行，存储却原样带前缀；
  consoleOf 拒空格 → "" → loader 401「重新登录」→ 再登再 401。consoleOf 现在与 validate 同口径剥 Bearer。
- **落盘失败后内存活链被盘上死值覆盖（0.3.3 回归）**：mint 前重读无条件采纳盘值；persist 失败一次后
  盘上是旧死值，内存活链被毁 → 假 401。session 记录 refreshMintedAt，盘值只有更新才采纳；
  轮换成功立刻 stamp（内存是权威）。credstore 新增 latestEntry 暴露 mintedAt。

### P2（竞态 / 形状 / 串账号 / 挂死）

- **usage 控制台失败回退串账号**：cachedValue 回退不查 cachedBy → B 的卡片显示 A 的余额。按账号隔离。
- **billingCache 失败改 by 不改 value**：A 的账单挂到 B 名下，5s/60s 两条路径都串。失败时只保留本账号旧值。
- **catalog /v1/models 挂死拖垮 pricing**：Promise.all 一起等 12s → 静态兜底循环。models 独立 4s 预算 + 吞错，
  pricing 成功目录即成功。
- **credstore 非 ENOENT 读错误当空库**：EACCES/EBUSY 时全量重写抹掉别的账号活链。仅 ENOENT 建新库，其余中止写入。
- **credstore 目录缺失白旋 5s**：锁文件 wx 永远 ENOENT → 每次落盘静默丢弃 + 阻塞事件循环。withLock 先 mkdir。
- **console 200 信封 AUTH_UNAUTHORIZED 不归一 401**：刷新重试与「重新登录」提示全失效。归一 401。
- **200 信封数字码被吞成 502**：Gemini 错误帧/new-api 200 信封带 429/401 数字码时语义丢失。
  asApiError 用信封数字码当状态提示（429 带 retry-after、401 走认证）。
- **裸 JSON 补帧 tool_calls 缺 index**：非流式 message.tool_calls 没有 index，宿主把并行多 call 全解成 0 号
  → 折叠成一个（args 拼坏 JSON）。合成 delta 时补 index。
- **session 过期时间未知 + 刷新链 → 每次重铸**：expiresAt=0 恒过期 → 轮换风暴。铸后保守信任 60s。
- **usage self=null 判耗尽**：success:true data:null 被当钱包 0 → used:100。按失败/未知处理。
- **checkin hook 状态读取无预算**：crewStatus 默认 20s + 401 重试最坏 60s，加 run 40s 超宿主硬限。
  状态 10s + run 35s。
- **catalog __proto__ 定价行污染原型**：条目静默消失 + 原型被改。目录对象 Object.create(null)。
- **console force 刷新网络错掩盖原始 401**：上层拿到 status 0 显示「暂时不可达」而非「重新登录」。保留原始 401。

### P3（健壮性 / 精度 / 体积）

- **欠费 429 被强加 retry-after**：CREDIT 类 429 本意「立即失败」，relay 统一加 10s 让宿主空转重试。noRetry 标记豁免。
- **/models 成功体无看门狗也不 sniff**：body 挂死吊宿主；200+success:false 信封当成功透传 → 静默空目录。补 withBodyTimeout + sniff。
- **GET 带 body 的 TypeError 被重试且误报 503**：调用方错误归一 400，单次不重试。
- **msg 提取 ?? 不跳空串**：顶层 message:"" 遮蔽嵌套 error.message → 认证文案丢失。trim-pick。
- **wantsSse 裸 JSON 成功体只给 15s**：慢思考模型已计费的答案被掐成 504。改 120s（与非流式同预算）。
- **transportError 谎报固定 30s**：各阶段超时都报「30s 内没有响应」。改为带真实原因。
- **tools max_spins=0 被 || 吞成 10**：NaN 才回落默认，0/负数钳到 1，小数 floor。
- **tools key 空名建无名 key**：空白名回落 magpie。
- **tools quota 单位硬编码**：改与 provider 同源 QUOTA_PER_UNIT。
- **tools meta()/free_models/model_health 串组**：meta(group) 显式传组；免费货架固定读 free 组；
  model_health 读全量（不过滤分组）保证在架状态准。
- **usage 并发卡片刷新无去重**：3 并发 = 3 次上游。按 who inflight 去重。
- **checkin detail 每步带完整 bank**：10 转 = 10 份 bank 副本（数 KB）。detail 去 bank，最终结果附一份紧凑 bank。
- **catalog 动态 endpoints 漂移**：rowFromPricing 不读 live supported_endpoint_types → 新模型恒落 openai。跟站点 live 数据走。
- **gen-models body 无上限/非原子写/UA 形状漂移**：json() 纳入 20s race；tmp+rename 原子写；UA 与 provider 同源同形状。

## 0.3.3 — 2026-12-11

第二轮全量 bug 审计（两个独立审计会话 + 主会话逐行复核）后的集中修复。86 项回归测试全绿。

### P1（丢链 / 双倍计费 / 错误路由 / 永久挂死）

- **credstore 锁竞争下零互斥**：拿不到锁（新鲜活锁）时不等待、不重试，直接裸跑 read-modify-write
  临界区 —— 两进程并发写会整库覆盖，丢掉另一账号刚轮换的 refresh Cookie（重启即 401）。
  现改为有界自旋等待（5s，Atomics.wait 短睡），拿不到就放弃本次落盘（内存已是最新值）；
  释放只删 token 匹配的锁（抢锁后原持有者不再误删新持有者的锁）。
- **relay Request 对象输入丢 method/body/signal**：init 缺省时 POST 被当 GET 发（连接失败还按
  GET 重试 = 双倍计费），body 的 stream:true 看不见 → include_usage 不注入（流式无 usage 帧）。
  入口统一归一成 (url, init)；显式 init 里的 undefined 值不再盖掉 Request 自带 signal。
- **session 跨进程假 401**：会话内存 refresh 构造后永不重读 credstore，别的进程轮换落盘后
  本会话两枚候选全是死值。mint 前与 401 回退前各重读一次盘。
- **usage 订阅失败误判耗尽**：subscriptionSelf 5xx/超时被当「无订阅」，纯订阅账号（钱包 0 赠金 0）
  被打 used:100 排到队尾。现 subsOk 门控：订阅未知 ≠ 无订阅。失败回退按账号隔离，不再串卡。
- **控制台/目录/账单路径只靠 AbortSignal**：宿主 fetchImpl 可能吞信号（relay 早已 race 防御，
  这些路径没有）→ 上游挂死时永久不落地，吊死目录/额度/签到。console.attempt、session.mintOnce、
  catalog.load、viaBillingApi、verifyQuotaUnit 全部补 Promise.race 超时兜底 + 预先 abort 立刻落定。
- **rawFetch 预先 abort 永挂**：ctrl.abort 发生在 abortPromise 监听器挂上之前，fetchImpl 吞信号时
  race 永不落定。现监听器挂上后立即检查 ctrl.signal.aborted 直接 throw。

### P2（竞态 / 形状 / 健壮性）

- **SSE 错误帧被承诺 200**：Anthropic 原生线 `type:"error"` 首帧因 hasContent 过宽被当正常帧透传。
  现 type==="error" 不算内容，按真实码归一。
- **裸 JSON 补帧形状错误**：chat.completion 整对象包成单帧，openai-compatible 解析器取不到 delta →
  宿主「空回复」。现合成 chunk 序列（message→delta、finish 帧、usage 帧、[DONE]）；Gemini 体
  逐元素成帧且不发 [DONE]（Google SDK 不认）。
- **二进制直通无背压无看门狗**：start() 无界泵全量堆内存、body 中途停住永久挂死。改 pull 驱动
  （消费端要一帧才读一帧）+ 120s 空闲看门狗。SSE 看门狗同样加 pull 背压（等消费端期间暂停空闲判定），
  并续用握手 decoder（跨 chunk 多字节检查不丢）。
- **catalog 跨分组串目录**：entries/freeModels 失败兜底读共享 lastGroup（并发时是别的账号的分组）。
  现兜底只用本分组缓存或静态表；read(explicitGroup) 支持调用方显式传分组，provider.models 把
  本次 auth 的分组传进去（全局 getAuthRef 最后写入者可能是别的账号）。
- **checkin 单跳不受 40s 截止约束**：console 单跳 20s、401 重试最坏 60s 超宿主 55s 硬限。现截止
  信号 abort 所有在途调用 + 每跳 timeoutMs=剩余预算 + 任何 await 到点立刻落定 partial。
- **ensureKey 选到受限/耗尽 key**：usable 只查 status/过期。现加 unlimited_quota/remain_quota>0
  且 !model_limits_enabled，不满足宁可新建。
- **derivedKeys 缓存命中永不复核**：被吊销的 sk- key 卡死到重启。加 10 分钟 TTL 自愈；
  keyInflight 去重（并发首用不再重复建 key）。
- **consoleTokenProvider 单槽会话**：多账号交替即重建风暴。改按凭据 LRU Map（上限 8）。
- **usage 冷启动失败无节流**：FAIL_TTL 守卫要求必须有旧值，首次失败后每次卡片刷新都真打站点。
  控制台与账单路径都改为失败即节流（无旧值返回错误形状）。
- **loader/usage/action 的 getAuth 裸抛**：宿主存储抖动时 loader 抛异常（宿主只见空响应）。
  全部包 try/catch → 503 kept / 错误形状。
- **入站 headers 非法值抛 TypeError**：rawFetch 的 new Headers 包 try/catch → 502 Response；
  已归一的 ApiError 不再重试、保留原状态码。
- **JWT-only 账号提前 2 分钟谎报过期**：LEAD 提前量只用于有刷新链的场景，纯 JWT 按硬过期判。
- **saveRefresh 拒绝覆盖仍 bump updatedAt**：给死链续命挤掉活跃账号。拒绝时原样保留。
- **0% 成功率模型被藏掉健康度**：health 门控 successRate>0 改 requests24h>0（有流量就报，
  0% 恰恰最该警告）。
- **tools max_spins 小数多转一轮**：Math.floor。

## 0.3.2 — 2026-12-11

全量自检后的可靠性/效率集中修复。三个独立审计会话实测复现 P0/P1 级问题，逐条修复并补回归测试。

### P0（会永久挂死 / 永久掉线）

- **relay 预先 abort 的 signal 会让请求永挂**：`withBodyTimeout` 在已 abort 的 signal 上挂
  abort 监听器（永不触发），120s 定时器对已 abort 的 controller 也是空操作 —— 宿主取消 3 次
  就占满 `maxConcurrency=3`，provider 永久无槽。现改为入口直接检测 `ctrl.signal.aborted` 落定。
- **跨会话 Cookie 轮换乱序落盘**：两个会话并发刷新时先铸的旧 Cookie 可能后写盘、把活链盖掉，
  重启后永久 401。credstore 落盘带 `mintedAt` 单调序号，只接受更新的；加 O_EXCL 文件锁 +
  陈旧 pid/时间戳抢占。
- **credstore 文件损坏时一次写入抹掉所有账号**：解析失败静默返回 `{}` 后全量重写。现改名
  `.corrupt-<ts>` 保全原文件，再只写当前条目。容量 8 → 32。

### P1（错分 / 泄漏 / 竞态）

- `new URL(input)` 在 try 外，`Request`/相对路径输入直接抛异常：改为在 try 内归一化，恒返回 Response。
- SSE 看门狗预先 abort 时仍继续 pull 上游烧 token：入口检测 `signal.aborted` 立即 cancel。
- body 超时/取消不 `reader.cancel()`：连接不释放；已补。
- console / session 的 `res.text()` 在定时器外，headers 到 body 挂死即无限等：纳入同一超时。
- session inflight 绑定首个调用方的 signal：A 取消连坐 B（额度卡片/签到一起报错）。改为不带调用方
  signal，刷新自身 20s 超时兜底。
- catalog inflight 期间切分组会把旧分组目录发给并发调用方（free 账号拿到 pro-only 模型，真调用
  503）：inflight 按分组隔离；分组过滤后为空视同失败（短 TTL + 旧表兜底）。
- groupCache 按凭据指纹隔离 + inflight 去重（3 并发 `/api/user/self` → 1 次）。
- `headerSafe` 用带 `g` 的正则 `.test()`，`lastIndex` 抖动导致坏 key 交替漏判 → 503 ByteString
  错分；改用无 `g` 的单一正则。
- 错误映射五例实测修正：200 + `AUTH_UNAUTHORIZED`/无效 key → 401；200 + 字符串 error → 归一；
  400 context-window capacity → 400（不再被当可重试 503）；403 plan gate → `kept:true` 不搁置模型。
- 落盘失败不再每次重建会话、反复重铸 sk key；401 时清派生 key 内存缓存。
- cardActions 闸门：宿主没置 `input.magpie.cardActions=true` 时不声明 actions；静态目录回退打
  `Symbol.for("magpie.fellBack")`。
- usage：billing 兜底 `hard_limit_usd` 与 `total_usage/100` 同源（`0.120022 == 12.0022/100`），
  按 hard-used 算 used 会误报 100% 把 sk-only 账号排后；改为 `aside:true` 只展示不参与排序。
  控制台钱包仅在「钱包 0 + 赠金 0 + 无有效订阅」时给 used:100。sk-only 路径加 60s/5s 缓存。
- checkin：40s 内部 deadline + partial 结果（宿主工具 55s 硬限下不再整批超时）；daily/collect/
  repost/spin 单步失败记录后继续（401 除外）；复用已取的 crew/status（省一次/账号/天）；
  `creditUsd` 按 `QUOTA_PER_UNIT` 换算。

### 功能 / 效率

- 模型表从 `/api/pricing` 重新生成：97 可售行（20 免费），并消费 `official_pricing[id].facts`
  —— 有 context 事实的模型从 33 → 67。`gen-models.mjs` 补 `--facts-only`、20s 超时、UA 跟随版本、
  facts 正则不再因行形状变化丢失。
- `wantsStream` 用正则快路径（1MB body JSON.parse 0.94ms → 0.001ms，实测 4258×）。
- 模型条目暴露 `rate`（倍率）、`costPerCallUsd`（按次计费）、`structuredOutput`、`health`
  （24h 成功率/延迟/请求数）；新增第 7 个工具 `model_health`，合并定价健康度与 `/api/perf-metrics` 时序。
- 测试套件 TTFB 用例注入 30ms 时钟：30.5s → 2.1s（15×）；回归测试 56 → 71 条全绿。
- SSE 握手同样修预先 abort 永挂；错误信封兜底绝不带 2xx 出门；checkin partial 闭包 TDZ 修复。
- 冷启动竞态：宿主先调 models() 后调 loader() 时，用调用方 auth 兜底取分组 —— 否则 free 账号首屏看到全部 pro-only 模型并缓存 10 分钟（实测 96 → 修复后 24，日志「71 models outside group free were hidden」）。
- model_health 时序深切片：groups[].series 也只留最近 12 桶（此前只切顶层，单次输出 ~6KB）。

### 契约/文档

- package.json `files` 含 `docs/`；README/protocol-coverage 与工具数同步。
- KNOWN_ISSUES 追加新发现的 bug/陷阱条目。

## 0.3.1 — 2026-12-11

- **修 relay 抛异常漏洞（真 bug）**：非流式 body 阶段的失败（宿主取消 / 上游断流 / body 超时）
  此前会 rethrow —— 违反「loader.fetch 永远返回 Response」铁律，宿主只看到「空响应」。
  现在整个 body 生命周期都归一成 5xx Response（kept，不连坐账号）。新增 2 条回归测试。
- 实测记录：`provider test` 的 `anthropic ✗ 404`（free 分组 plan gate，预期）与
  `codeassist ✗ Invalid URL (POST /v1)`（magpie CLI 对 google-npm 模型的内建探测打到裸 /v1，
  与插件模型真实调用路径无关；真实调用经 loader → relay 纠正到 /v1beta）。
- 卡片模型数陈旧问题自愈：rm+add 后 `magpie providers` 显示 24 of 97（此前 148），无需重启。

## 0.3.0 — 2026-12-11

上一轮审计遗留问题的集中清偿：协议线、工具契约、多账号、并发、观测端点。

### 协议（真 key 实测后接入）

- **Responses 线验证通过**：`POST /v1/responses` 非流式 200（output "二"，usage 256 tokens）、
  流式 SSE 200（response.created → … → response.completed 全事件链）。模型默认仍走
  chat completions（全部模型可用且已验证），Responses 由 relay 原样透传给外部客户端。
- **claude 模型 → `@ai-sdk/anthropic`**（原生 `/v1/messages`）；**gemini 模型 → `@ai-sdk/google`**
  （原生 `/v1beta/models/{id}:streamGenerateContent?alt=sse`）。两条线路由与鉴权已实测存在
  （Bearer / x-api-key / x-goog-api-key 都过鉴权闸门）；模型本身 pro-only，free 账号 503
  plan gate —— **端到端成功调用需要 pro 账号，未验证**，pro 用户开箱即用。
- relay 把宿主拼错基址的 `:generateContent` 从 `/v1` 纠正回 `/v1beta`（base 优先级
  loader.baseURL > model.api.url，实测契约）；Gemini 数组错误信封 `[{error}]` 不再吞成 200；
  `?alt=sse` / `:streamGenerateContent` 也按「要流」处理（裸 JSON 补 SSE 帧）。

### 修的 bug

- **retry-after 封顶补漏**：0.2.2 只封了 `asApiError` 默认值，relay 对上游响应头
  `retry-after: 60` 仍原样透传（真 429 时用户还是干等 60 秒）。现在两条路都封顶 10 秒。
- `The lane is busy right now`（responses 免费车道实测文案）归 503 容量 + kept，可重试。

### 工具契约与多账号

- 六个工具全部返回**普通对象**（dsh-plugin-dev §6 契约），不再 JSON.stringify 字符串。
- `status/crew_status/crew_daily/quota/key` 新增 `account` 参数：多账号按名精确选择，
  选不到报错并列出可用账号，绝不静默落到别的账号。
- `crew_status`/`status` 补透传 `ctx.abort`（宿主 55s 信号）。

### 能力与观测

- `status` 新增：`modelsByGroup`（free 24 / pro 96 …）、`plans`（匿名 `/api/subscription/plans`，
  10 分钟缓存）、`upgradeHint`（当前分组可用几个、升级解锁几个 —— 赠金买不动其他分组，实测）。
- console 客户端接入 `/api/perf-metrics?model=`（必须带 model，400 实测）与 `/api/subscription/plans`。
- `free_models` 每条带 `protocol`（openai/anthropic/gemini）；付费模型标 `costEstimated`。
- `cost` 推算来源显式标注：`costEstimated: true`（ratio×2 标定），免费 0 是站点声明不标注。
- `maxConcurrency` 2 → **3**（实测 3 并发 200/200/200 · 5.7s；限流是每分钟窗口，与并发无关）。

### 测试

49 条全绿（新增 7：协议 SDK 选择/推算标注、retry-after 透传封顶、gemini 路径纠正+SSE 补帧、
数组错误信封、lane busy、工具对象契约+多账号选择）；`scripts/check.mjs` 17 项全过。

## 0.2.2 — 2026-12-11

### 429 等待时间砍到 10 秒（实测证据）

`usage.jsonl` 最近 45 条 crowllm 记录里 **5 条 429**：上游免费通道是「每分钟」窗口，突发几次就限流。
原先把上游 `retry-after: 60` 原样透传，宿主就真的睡 60 秒 —— 基准测试里那两个 62.7 s / 73.2 s 的
尖峰就是它，不是插件开销。

- 限流 429 → `retry-after: 10` + `x-magpie-sign-in: kept`
- 欠费 429 → **不带** `retry-after`（充值才会好，排队重试只会白等）+ kept
- `Too many requests` 从 CAPACITY(503) 改判 429：它是每人每分钟窗口，不是容量不足，
  当 503 会被宿主拿去搁置 provider
- `No provider is serving … right now（Try again later）` 归 503 + kept 可重试；
  「这个账号能不能用这个模型」改由目录按 `enable_groups` 判定，不再靠错误文案猜
## 0.2.1 — 2026-12-11

真 key 实测出来的两个「列表骗人」问题，连带把目录口径定死。

### 实测（真 key，2026-12-11 19:36）

```
glm-4.7-flash:free   200 ok  964 ms
deepseek-v4.1-flash-1017  503 No provider is serving deepseek-v4.1-flash-1017 for your plan right now.
glm-4.7-flash             503 No provider is serving glm-4.7-flash for your plan right now.
qwen3.8-max-thinking      503 No provider is serving qwen3.8-max-thinking for your plan right now.
```

- `/v1/models` 匿名给 **144** 个 id，但其中 **48 个没有定价行，任何分组都调不动**
- `/api/pricing` 给 **96** 条可售模型（含 4 个 `crow/auto` 路由），`enable_groups` 才是「这个账号能调什么」的判据
- 本站 free 账号：96 条里只有 **24** 条属于 `free` 分组（20 个免费 + 4 个可用赠金付费），
  连 9.96 USD 赠金也买不动 `pro` 分组的模型

### 改法

- `src/models.generated.mjs` 改为「按定价表生成」，新增 `PRICED_IDS` / `DROPPED_IDS`；
  `scripts/gen-models.mjs` 也从工作区挪进仓库（`node scripts/gen-models.mjs` 可复现）
- `provider.mjs` 只暴露 `PRICED_IDS` 里的模型（静态 96，不再是 144）
- `catalog.mjs` 按账号分组过滤：知道 `group` 后只下发 `enable_groups` 含该组的模型
  （日志会打 `catalog: 72 models are outside group "free" and were hidden`），分组一变自动作废缓存
- `errors.mjs`：`No provider is serving … for your plan` → **404 model_unavailable**（搁置该模型，
  不再 60s 重试，也不动账号）—— 这正是之前网关侧偶发 60s 卡顿的来源

### 测试

- 42 条（新增：分组过滤 + 无定价行 id 不进目录）；`scripts/check.mjs` 17 项全过（静态 96 / 免费 20 / 63 带 context）

## 0.2.0 — 2026-12-11

按 dsh-plugin-dev 交付自检做的全面体检，修掉 6 个能真打死用户的问题（每条都有回归用例）。

### 修掉的 bug

- **控制台一断，聊天跟着挂**：换 sk- key 失败时 `loader` 一律回 401，宿主把账号标成「已退出登录」。
  现在只有真 401 才报登录失效，网络/5xx/超时回 503 + `X-Magpie-Sign-In: kept`；同时 `src/credstore.mjs`
  会把换出来的 sk- key 也留一份，控制台不可达时直接用它（聊天不再需要控制台在线）
- **一次「野刷新」能把整条 Cookie 链顶掉**：自检时用临时脚本刷了一次没落盘，账号立刻 401。
  现在 `createConsoleSession` 默认自己落盘（不管调用方是谁），刷新 401 时还会回退到账号原件再试一次
- **上游连不上时 `fetch` 抛异常**：宿主只看到「空响应」。现在任何传输层失败都返回 Response（超时 504、
  连接层 503，均带 kept），POST 仍然绝不重发（双倍计费）
- **`stream:true` 但上游回裸 JSON**：宿主按 SSE 解析报 `did not stream`。现在补成单帧 SSE + `[DONE]`
- **非流式重包丢不掉的 hop-by-hop 头**：`content-encoding: gzip` / `content-length` 会跟着重包后的正文走，
  下游解压即失败。现在统一剔除（SSE 分支早就是这么做的）
- **`200 {"success":false}` 被当成功正文透传**：站点用这个形状报业务错误。现在也归一成真实状态码
- **容量类文案被误判成模型下线**：`no available channel` 曾映射 404（搁置模型），实际是上游过载 →
  现在 503 可重试 + kept；欠费/限流统一直说「额度或余额不足…请充值」并带 `retry-after: 60`

### 变强的地方

- **模型目录自更新**：`/v1/models` 实测匿名可读（200，144 条），`/api/pricing` 匿名给价格（95 条，含 4 个
  `crow/auto` 路由模型）。目录原来是「打包时抓一次」，现在两者取并集 —— **148 个模型**，上游新上模型
  不必等插件发版
- **目录失败节流**：有旧目录时，站点抖动不再每次读目录都白等 12s
- **额度卡片缓存**：成功 60s / 失败 5s；网络失败时保留上次窗口并标 kept，不再把卡片清空成一句 error
- **UA 单一真源**：`provider.mjs` 生成一次（原来 catalog/console/usage/session 各写一份，0.1.0 / 0.1.5 / 0.1.6 漂移）
- **`accept` 不再被硬写成 `application/json`**：流式客户端自己的 accept 优先
- **`/api/status` 配额单位自检**：站点 `quota_per_unit` 与硬编码 500000 不一致时日志告警（美元换算不会静默错）
- **`isRefreshCookieValue` 收紧**：只收 `[A-Za-z0-9._~-]{16,}`，带 `;` `,` `=` 的值会被拼成多条 Cookie
- **账单端点用净化后的 key**：`keyOf` → `apiKeyOf`，原文含中文时不再抛 TypeError

### 测试

- 41 条（新增 7 条 relay 硬约束：传输失败返 Response、TTFB 超时 504 且 POST 不重试、GET 重试一次、
  `success:false` 信封、裸 JSON → SSE、hop-by-hop 头剔除、容量类文案 503）+
  2 条凭据（Cookie 与 sk- key 并存、控制台 401 时回退存档 key）
- `scripts/check.mjs` 14 项全过

## 0.1.6 — 2026-12-11

刷新 Cookie 会轮换，且只有一枚是活的 —— 真机撞上后补的持久化。

- 实测：`Set-Cookie` 每次刷新都换新值；旧值几十秒内还能用，之后 `401`（实测第二次 200，两分钟后 401）
- 新增 `src/credstore.mjs`：把轮换后的最新 Cookie 记到 `~/.config/magpie/crowllm-session.json`
  （0600，按凭据 sha256 指纹分组、最多 8 条、45 天过期、原子写），下次启动优先用它
- `src/session.mjs` 增加 `persist` 回调；`index.mjs` 的 tokenProvider 先读「最新 Cookie」再开会话，
  轮换后立即落盘（内存里那枚也同步，避免同一进程内用旧值）
- 测试 31 条（新增：落盘/分组/读回、轮换即持久化）

> 一条链只能有一个主人：插件刷新后，浏览器那枚就死了。想要网页还登着，就用「控制台令牌」方式
> 临时补一次；想让签到一直跑，就用刷新 Cookie 方式。

## 0.1.5 — 2026-12-11

登录方式③：**刷新 Cookie（长期，自动续期）**，控制台功能不再 15 分钟就要重登一次。

- 新增 `src/session.mjs`：`createConsoleSession({credential})` 统一三种凭据 ——
  `sk-…`（不走这里）、JWT 访问令牌（原样用，过期即报 401）、刷新 Cookie（`new_api_refresh` 的值，
  按需 `POST /api/user/auth/refresh` 换 access_token，提前 2 分钟换新，吃下并复用 Set-Cookie 的轮换）
- `src/console.mjs` 增加 `tokenProvider`：调用方给了控制台凭据才走会话，401 时强制刷新后重试一次；
  公开端点（`/api/crew/status`）没有凭据时仍是匿名请求
- `index.mjs` 新增登录方式③ `CrowLLM 刷新 Cookie（长期，自动续期，推荐）`，校验拒收 sk- key 与 15 分钟令牌
- 实测（真机）：刷新端点 200 + `Set-Cookie` 轮换 `new_api_refresh`；旧 Cookie 短时间内仍可复用（非一次性）；
  换出的 access_token 打 `/api/user/self` 为 200
- 测试 23 → 29 条（会话缓存、提前换新、Cookie 轮换、401 重试、JWT 过期语义、登录校验）

## 0.1.4 — 2026-12-11

真机走通控制台令牌后补的实测结论。

- `docs/console-token.md` 增加「令牌的寿命」：访问令牌实测 15 分钟（JWT `exp - iat = 900`），
  聊天用换出来的 sk- key 不受影响；过期后额度退回 `/v1` 账单端点、签到如实报过期
- 记录 `/api/user/token` 的坑：它给的 32 位串打 `/api/user/self` 是 401，不能当控制台令牌用
## 0.1.3 — 2026-12-11

只有 `sk-` key 也能用，并且拿到控制台令牌不再需要 DevTools。

- 新增 `docs/console-token.md`：一键书签（在 crowllm.com 页面上点一下，用同源 `POST /api/user/auth/refresh`
  换出 `access_token` 并弹窗给出），附 DevTools 备选路线与回执对照表
- README 登录章节改成「能力矩阵 + 两种方式」，明确：聊天/额度只要 sk- key（额度走 `/v1/dashboard/billing/*`，
  实测端点存在），Crew 领奖与控制台赠金才需要令牌
- 额度卡片的提示改为指向 `docs/console-token.md`，不再要求用户自己翻请求头
## 0.1.2 — 2026-12-11

0.1.1 的收尾：坏 key 不再被「剥掉中文接着用」。

- `headerSafe` 只在能安全修复时修复（首尾空白、零宽字符、`Bearer ` 前缀）；正文出现中文等非 latin1
  字符时整条判定为无效（返回空串），避免 `继续全面自检 有bug 的 32 个字符` 被削成 `bug32` 发到上游
- 额度卡片对坏 key 的判定同步收紧（`keyOf && !apiKeyOf`）
- 新增 1 条回归测试（共 23 条）
## 0.1.1 — 2026-12-11

修 GUI 里「所有模型都没有响应 · Header 'authorization' has invalid value」这个事故。

事故链（实测）：登录框里粘进一句中文（32 字符）→ 旧的「长度 ≥ 12」校验放行 → 存成账号 key →
宿主在 `loader` 没返回 `apiKey` 时拿原始 key 顶包 → AI-SDK 拼出 `Bearer 继续全面自检…` →
undici 在发出前抛 `TypeError: Header 'authorization' has invalid value` → 上游根本没被请求到。

- 登录校验收紧：两种方式都拒绝含中文/空格/换行/零宽字符的粘贴，并分别要求 `sk-` 形态或 ASCII 令牌形态
- `loader` 现在始终返回 header 安全的 `apiKey`（真 key 由 relay 自带），宿主的兜底注入不再生效
- `relay` 自己净化 token（去 `Bearer` 前缀与一切非 latin1 字符），净化后为空时直接给 401 可读文案，
  不再把非法 header 交给 fetch
- 额度卡片：坏 key 不再被说成「只有 sk- key」，改为「账号里的 key 不是合法的 API key：重新登录」
- 新增 3 条回归测试（共 22 条），覆盖中文 key 的登录校验、loader 输出与 relay 净化
## 0.1.0 — 2026-12-11

首个版本。

- provider `crowllm`：`https://crowllm.com/v1` 反代，SSE 看门狗 + 二进制直通 + 200 业务码归一
- 144 条模型元数据（真实 context/output/reasoning/toolcall/模态/美元单价/免费标记），运行时用匿名
  `/api/pricing` 刷新（10 分钟缓存，失败回退静态表）
- 登录两式：贴 sk- API key；贴控制台令牌自动复用/新建 sk- key 并解锁额度与活动
- `auth.checkin`：Crew 每日免费转盘 → 里程碑 → 转帖 → 转盘，UTC 日界重置；关停时如实返回 inactive
- 额度卡片：钱包 / 赠金 / 订阅 + 3 个动作（领今日奖励、转一次、打开 Crew）
- 6 个工具：status / free_models / crew_status / crew_daily / quota / key
