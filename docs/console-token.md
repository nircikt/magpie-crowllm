# 控制台令牌：一键拿法（不用 DevTools）

「额度」和「每日 Crew 签到」要走站点的 `/api/*`，那里认的是**网页登录态的访问令牌**（长串，`eyJ…` 那种），
不是你聊天用的 `sk-` key。所以要额外拿一次令牌 —— 但不需要翻 DevTools。

## 只有 sk- key 也能用的部分

| 能力 | 只需 sk- key | 需要控制台令牌 |
|---|---|---|
| 聊天 / 模型反代 | ✅ | — |
| 额度（钱包、用量窗口） | ✅ 走 `/v1/dashboard/billing/subscription` + `/usage` | 令牌方式额度更细（赠金/订阅） |
| 模型目录、免费货架 | ✅ | — |
| Crew 每日奖励 / 转盘 / 转帖 | ❌ | ✅ |

所以：**只想聊天，贴 key 就完事**；想要签到和赠金，再补一次令牌。

## 一键书签（推荐）

原理：你在 crowllm.com 上本来就带着登录 Cookie，书签里的一段脚本用同源请求
`POST /api/user/auth/refresh`（实测需要 `Origin: https://crowllm.com`，在站点页面里天然满足）
换回 `access_token`，然后弹窗把令牌显示出来 —— 你复制、粘到 magpie 就行。

### 添加一次

1. 在 Chrome 里按 `Ctrl+Shift+B` 显示书签栏
2. 右键书签栏 → **添加网页 / Add page**
3. 名称随便写：`CrowLLM 令牌`
4. 网址一栏粘这一整段（**必须包含开头的 `javascript:`**）：

```js
javascript:void(async()=>{try{const r=await fetch('/api/user/auth/refresh',{method:'POST',credentials:'include',headers:{'content-type':'application/json'}});const j=await r.json().catch(()=>null);const t=j&&(j.data&&j.data.access_token||j.access_token);if(!t){alert('没拿到令牌：'+JSON.stringify(j).slice(0,300));return}prompt('CrowLLM 控制台令牌 —— 复制这一整串，粘到 magpie 的「CrowLLM 控制台令牌」登录里',t)}catch(e){alert('失败：'+e.message)}})()
```

### 每次要令牌时

1. 浏览器里打开并**已登录** https://crowllm.com/ （页面停在站内任意一页）
2. 点书签栏的「CrowLLM 令牌」
3. 弹出的输入框里就是令牌 → 全选复制
4. 终端：

```bash
magpie plugin login crowllm     # 选第 2 项「CrowLLM 控制台令牌（额度 + 签到，自动换 sk- key）」，粘上
magpie provider on crowllm
magpie quota crowllm            # 应能显示钱包 / 赠金
```

## 备选：DevTools 里抄

1. 在 crowllm.com 按 `F12` → **Network** 面板 → 筛选 `self`
2. 刷新页面，点第一条 `self` 请求
3. **Headers → Request Headers → Authorization**，值是 `Bearer eyJ…`
4. 只复制 `Bearer ` **后面**那一整串（本插件也会自动去掉多余的 `Bearer `）

## 常见回执

| 回执 | 含义 |
|---|---|
| `AUTH_ORIGIN_FORBIDDEN: request origin is not allowed` | 书签不是在 crowllm.com 页面上点的（换了域名/本地文件） |
| `AUTH_UNAUTHORIZED: Your session is no longer valid` | 网页登录态过期了：重新在站点登录一次再点书签 |
| `控制台令牌已过期` | 令牌到期：重复上面步骤换一枚（sk- key 仍然有效，聊天不受影响） |
| 不想再要令牌了 | `magpie plugin login crowllm` 选第 1 项重新用 sk- key 覆盖即可 |

## 令牌的寿命（实测）

站点发的是 15 分钟的访问令牌，实测签发的 JWT 里 `exp - iat = 900` 秒：

```json
{"token_use":"access","sid":"…","aud":["new-api-dashboard"],"exp":1796987103,"iat":1796986203}
```

- 聊天**不受影响**：插件第一次用令牌时已经换出一条 sk- key（名字 `magpie`），之后一直用它。
- 额度 / Crew 签到要在令牌活着的时候做；过期后额度卡片会退回 `/v1` 账单端点（sk- key 就能读），
  只是看不到赠金细分，签到钩子会如实报「控制台令牌已过期（sk- key 仍可用）」，不会假装领到。
- 想让签到每天都跑：令牌过期后按本文再取一次（书签一下 + `magpie plugin login crowllm` 一次），
  或者干脆保持网页登录态，过期时重取。
- `/api/user/token` 会返回一个 32 位串，但它**不能**当控制台令牌用（实测拿它打 `/api/user/self` 是 401），
  别拿它登录。

## 长期方案：刷新 Cookie（推荐给要签到的人）

访问令牌 15 分钟，刷新 Cookie 是持久凭据。插件用 Cookie 现场换 access_token，所以额度/签到一直可用。

1. 浏览器登录 crowllm.com
2. `F12` → **Application**（应用）→ 左侧 **Cookies** → `https://crowllm.com`
3. 找 `new_api_refresh` → 复制 **Value**（约 100 字符，HttpOnly、`Path=/api/user/auth`）
4. `magpie plugin login crowllm` → 选 **第 3 项「CrowLLM 刷新 Cookie（长期，自动续期，推荐）」** → 粘贴

实测（2026-12-11，真机）：

| 观察 | 结果 |
|---|---|
| `POST /api/user/auth/refresh` 带 Cookie | `200`，`{data:{access_token, access_expires_at}}`，并 `Set-Cookie: new_api_refresh=…`（轮换） |
| 用同一枚旧 Cookie 再刷一次 | `200`（不是一次性，短时间内可复用） |
| 换出的 access_token 打 `/api/user/self` | `200` |
| 令牌寿命 | JWT `exp - iat = 900` 秒；插件提前 2 分钟换新，401 时强制刷新重试一次 |

### 轮换与「链的主人」

每次刷新都会换一枚新 Cookie，**只有最新那枚活着**：

- 插件每换一次就把它记到 `~/.config/magpie/crowllm-session.json`（权限 0600，按账号指纹分组），
  所以 magpie 重启也接着用最新那枚，不会突然 401
- 代价是「一条链只能有一个主人」：插件刷新过之后，浏览器里那枚就失效了，网页会退出登录。
  想让网页继续登着，就在 magpie 里再用「控制台令牌」方式补一次（15 分钟，聊天不受影响）
