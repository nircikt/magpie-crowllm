# CHANGELOG

## 0.1.0 — 2026-12-11

首个版本。

- provider `crowllm`：`https://crowllm.com/v1` 反代，SSE 看门狗 + 二进制直通 + 200 业务码归一
- 144 条模型元数据（真实 context/output/reasoning/toolcall/模态/美元单价/免费标记），运行时用匿名
  `/api/pricing` 刷新（10 分钟缓存，失败回退静态表）
- 登录两式：贴 sk- API key；贴控制台令牌自动复用/新建 sk- key 并解锁额度与活动
- `auth.checkin`：Crew 每日免费转盘 → 里程碑 → 转帖 → 转盘，UTC 日界重置；关停时如实返回 inactive
- 额度卡片：钱包 / 赠金 / 订阅 + 3 个动作（领今日奖励、转一次、打开 Crew）
- 6 个工具：status / free_models / crew_status / crew_daily / quota / key
