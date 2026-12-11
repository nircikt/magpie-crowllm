// 由 scripts/gen-models.mjs 从 https://crowllm.com/api/pricing（可售清单）+ 站点模型页（事实）生成。
// 生成时间：2026-12-11T11:42:13.604Z   可售模型：96   免费：20
// 抓取基线：pricing_version=a42d372ccf0b5dd13ecf71203521f9d2
// 注意：/v1/models 会多列 52 个没有定价行的 id，真调用会 503 No provider is serving … for your plan，
// 所以 PRICED_IDS 只放定价表里的（别再把它们并进目录）。
export const GENERATED_AT = "2026-12-11T11:42:13.604Z"
export const PRICING_VERSION = "a42d372ccf0b5dd13ecf71203521f9d2"
export const DROPPED_IDS = ["qwen3.6-27b-thinking","qwen3.7-plus-thinking","qwen3.8-flash-thinking","qwen3.8-max-preview-thinking","qwen3.8-max-thinking","qwen3.8-omni-flash-thinking","qwen4-max-thinking","claude-fable-5-thinking","claude-haiku-5-5-thinking","claude-opus-5-5-thinking","claude-opus-5-thinking","claude-sonnet-5-5-thinking","claude-sonnet-5-thinking","deepseek-v4-flash-thinking","deepseek-v4-flash-vision-exp-thinking","deepseek-v4-pro-0813-thinking","deepseek-v4-pro-thinking","deepseek-v4.1-flash-1017-thinking","deepseek-v4.1-flash-thinking","deepseek-v4.1-flash-uncensored-thinking","gemini-3.6-flash-thinking","gemini-3.8-flash-thinking","gemini-4-argon-thinking","gemini-4-carbon-thinking","gemini-4-hydrogen-thinking","gemini-4-neon-thinking","minimax-m3-thinking","minimax-m3.1-flash-thinking","minimax-m4-thinking","kimi-k2.6-thinking","kimi-k2.8-thinking","kimi-k3-thinking","kimi-k3.1-pro-thinking","gpt-5.6-luna-thinking","gpt-5.6-sol-thinking","gpt-6-luna-thinking","gpt-6-sol-thinking","gpt-6.2-astra-thinking","gpt-6.2-sol-thinking","step-5-preview-thinking","hy4-flash-thinking","grok-4.7-build-fast-thinking","grok-4.7-thinking","mimo-v2.5-pro-thinking","mimo-v2.5-thinking","mimo-v2.6-flash-thinking","glm-5.1-thinking","glm-5.2-thinking","glm-5.3-flash-thinking","glm-5.3-flashx-thinking","glm-5.3-thinking","glm-5.4-thinking"]
export const PRICED_IDS = ["nemotron-3-ultra-550b-a55b-uncensored:free","deepseek-v4.1-flash-1017","nemotron-3-ultra-550b-a55b:free","hy4-flash","minimax-m3.1-flash:free","nemotron-3.5-super-vl:free","nemotron-3.5-super-vl-120b-a12b:free","laguna-xs-2.1:free","deepseek-v4.1-flash-uncensored","gemma-4-31b-uncensored:free","k2-horizon-375b-a23b:free","k2-horizon-375b-a23b-uncensored:free","particle-1-uncensored:free","ernie-5.5-flash-preview:free","nemotron-3.5-lightning-30b-a3b-uncensored:free","crow-roleplay:free","particle-1:free","step-5-preview:free","glm-4.7-flash:free","nemotron-3.5-lightning-30b-a3b:free","glm-4.6v-flash:free","nemotron-3.5-bolt-e4b:free","gpt-6.2-astra","minimax-m3.1-flash-uncensored","mistral-large-4-1t-a52b:free","deepseek-v4.1-flash","gpt-6.2-sol","solar-mini4:free","glm-5.3-flash","jais-3-mova-36b-a4b:free","gemini-3.8-flash","glm-5.3","glm-5.4","minimax-m4","qwen4-max","deepseek-v4-pro","typhoon-v2.5-30b-a3b-instruct","mimo-v2.5","glm-5.2","gemini-4-neon","DeepSeek-V4-Flash-0731","gemini-4-argon","kimi-k2.5","gemini-4-carbon","claude-sonnet-5-5","gpt-6-luna","mimo-v2.6-pro-thinking","deepseek-v4-flash","mimo-v2.5-pro","kimi-k2.6","kimi-k3.1-pro","mimo-v2.6-flash","mimo-v2.6-pro","gpt-6-sol","claude-haiku-5-5","glm-5.3-flashx","gemini-4-hydrogen","claude-opus-5","kimi-k2.8","kimi-k3","qwen3.8-max-preview","deepseek-v4-flash-vision-exp","minimax-m3","gemini-3.7-flash-thinking","gemini-3.6-flash","minimax-m3.1-flash","qwen3.8-flash","gemini-3.7-flash","claude-opus-5-5","deepseek-v4-pro-0813","qwen3.8-omni-flash","hy4-thinking","claude-sonnet-5","hy4","qwen3.8-max","qwen3.6-27b","grok-4.7-build-fast","claude-fable-5","glm-5.1","step-5-preview","gpt-5.6-sol","gpt-5.6-luna","gpt-6-astra-thinking","grok-4.7","hy4-preview-thinking","gpt-5.6-terra-thinking","qwen3.7-plus","gpt-6-astra","gpt-5.6-terra","gpt-6.1-sol-thinking","hy4-preview","gpt-6.1-sol","crow/auto","crow/auto:balanced","crow/auto:quality_first","crow/auto:latency_critical"]
export const MODEL_ROWS = [
  {
    "id": "nemotron-3-ultra-550b-a55b-uncensored:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "free"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 68.62,
    "latencyMs": 22632,
    "requests24h": 29525
  },
  {
    "id": "deepseek-v4.1-flash-1017",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.04,
    "completionRatio": 3,
    "price": 0,
    "context": 1048576,
    "output": 1048576,
    "reasoning": true,
    "toolcall": true,
    "structured": false,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "2025-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.65,
    "latencyMs": 23461,
    "requests24h": 23525
  },
  {
    "id": "nemotron-3-ultra-550b-a55b:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 71.13,
    "latencyMs": 19349,
    "requests24h": 18993
  },
  {
    "id": "hy4-flash",
    "vendor": "Tencent",
    "free": false,
    "ratio": 0.0175,
    "completionRatio": 4.014285714286,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.95,
    "latencyMs": 8475,
    "requests24h": 17499
  },
  {
    "id": "minimax-m3.1-flash:free",
    "vendor": "MiniMax",
    "free": true,
    "ratio": 0,
    "completionRatio": 4,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 76.44,
    "latencyMs": 35686,
    "requests24h": 15396
  },
  {
    "id": "nemotron-3.5-super-vl:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 85.35,
    "latencyMs": 32224,
    "requests24h": 13382
  },
  {
    "id": "nemotron-3.5-super-vl-120b-a12b:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 83.54,
    "latencyMs": 14162,
    "requests24h": 12579
  },
  {
    "id": "laguna-xs-2.1:free",
    "vendor": "Crow",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "free"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 89.21,
    "latencyMs": 3960,
    "requests24h": 11791
  },
  {
    "id": "deepseek-v4.1-flash-uncensored",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.0733335,
    "completionRatio": 2.999993181834,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 95.59,
    "latencyMs": 24750,
    "requests24h": 10370
  },
  {
    "id": "gemma-4-31b-uncensored:free",
    "vendor": "Google",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 92.41,
    "latencyMs": 23560,
    "requests24h": 9920
  },
  {
    "id": "k2-horizon-375b-a23b:free",
    "vendor": "custom",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 8277,
    "requests24h": 8344
  },
  {
    "id": "k2-horizon-375b-a23b-uncensored:free",
    "vendor": "custom",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.89,
    "latencyMs": 8646,
    "requests24h": 7821
  },
  {
    "id": "particle-1-uncensored:free",
    "vendor": "custom",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 98.34,
    "latencyMs": 45271,
    "requests24h": 7623
  },
  {
    "id": "ernie-5.5-flash-preview:free",
    "vendor": "Baidu",
    "free": false,
    "ratio": 0.14,
    "completionRatio": 4.607142857143,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "free"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 98.05,
    "latencyMs": 31849,
    "requests24h": 7594
  },
  {
    "id": "nemotron-3.5-lightning-30b-a3b-uncensored:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "free"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 87.37,
    "latencyMs": 8392,
    "requests24h": 6970
  },
  {
    "id": "crow-roleplay:free",
    "vendor": "Crow",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 5013,
    "requests24h": 6826
  },
  {
    "id": "particle-1:free",
    "vendor": "custom",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.56,
    "latencyMs": 39748,
    "requests24h": 6742
  },
  {
    "id": "step-5-preview:free",
    "vendor": "StepFun",
    "free": true,
    "ratio": 0,
    "completionRatio": 2.857183825638,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 81.32,
    "latencyMs": 39471,
    "requests24h": 6373
  },
  {
    "id": "glm-4.7-flash:free",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0.02,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 97.65,
    "latencyMs": 35259,
    "requests24h": 6307
  },
  {
    "id": "nemotron-3.5-lightning-30b-a3b:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 85.97,
    "latencyMs": 7273,
    "requests24h": 6140
  },
  {
    "id": "glm-4.6v-flash:free",
    "vendor": "Zhipu",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 98.25,
    "latencyMs": 36496,
    "requests24h": 4453
  },
  {
    "id": "nemotron-3.5-bolt-e4b:free",
    "vendor": "Nvidia",
    "free": true,
    "ratio": 0,
    "completionRatio": 0.76,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 79.59,
    "latencyMs": 2469,
    "requests24h": 3819
  },
  {
    "id": "gpt-6.2-astra",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 1.995,
    "completionRatio": 2.503759398496,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-05-18",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 98.33,
    "latencyMs": 9266,
    "requests24h": 3764
  },
  {
    "id": "minimax-m3.1-flash-uncensored",
    "vendor": "MiniMax",
    "free": false,
    "ratio": 0.0007,
    "completionRatio": 3.571428571429,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "free"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 76.59,
    "latencyMs": 22203,
    "requests24h": 3500
  },
  {
    "id": "mistral-large-4-1t-a52b:free",
    "vendor": "Mistral",
    "free": false,
    "ratio": 0.125,
    "completionRatio": 3,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 82.06,
    "latencyMs": 53080,
    "requests24h": 1992
  },
  {
    "id": "deepseek-v4.1-flash",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.04,
    "completionRatio": 3,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "2025-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.95,
    "latencyMs": 14409,
    "requests24h": 1886
  },
  {
    "id": "gpt-6.2-sol",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.15,
    "completionRatio": 3.3,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-06-01",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 96.93,
    "latencyMs": 19046,
    "requests24h": 1402
  },
  {
    "id": "solar-mini4:free",
    "vendor": "Upstage",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 93.48,
    "latencyMs": 34749,
    "requests24h": 1320
  },
  {
    "id": "glm-5.3-flash",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0.0225,
    "completionRatio": 3.333333333333,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "pdf"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 97.28,
    "latencyMs": 44167,
    "requests24h": 1295
  },
  {
    "id": "jais-3-mova-36b-a4b:free",
    "vendor": "custom",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "free",
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 8632,
    "requests24h": 913
  },
  {
    "id": "gemini-3.8-flash",
    "vendor": "Google",
    "free": false,
    "ratio": 0.375,
    "completionRatio": 5,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "gemini"
    ],
    "successRate": 98.86,
    "latencyMs": 20734,
    "requests24h": 882
  },
  {
    "id": "glm-5.3",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0.2988,
    "completionRatio": 3.499916331995,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.9,
    "latencyMs": 11874,
    "requests24h": 631
  },
  {
    "id": "glm-5.4",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0.495,
    "completionRatio": 3.020202020202,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "pdf"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 99.83,
    "latencyMs": 11219,
    "requests24h": 615
  },
  {
    "id": "minimax-m4",
    "vendor": "MiniMax",
    "free": false,
    "ratio": 0.27964,
    "completionRatio": 3.875,
    "price": 0,
    "context": 1000000,
    "output": 262144,
    "reasoning": true,
    "toolcall": true,
    "structured": false,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 98.35,
    "latencyMs": 15456,
    "requests24h": 605
  },
  {
    "id": "qwen4-max",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.375,
    "completionRatio": 3,
    "price": 0,
    "context": 1000000,
    "output": 262144,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "pdf"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 12944,
    "requests24h": 353
  },
  {
    "id": "deepseek-v4-pro",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.275,
    "completionRatio": 3.272727272727,
    "price": 0,
    "context": 1048576,
    "output": 393216,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 94.56,
    "latencyMs": 18593,
    "requests24h": 302
  },
  {
    "id": "typhoon-v2.5-30b-a3b-instruct",
    "vendor": "custom",
    "free": true,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "free"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 96.91,
    "latencyMs": 6494,
    "requests24h": 266
  },
  {
    "id": "mimo-v2.5",
    "vendor": "Xiaomi",
    "free": false,
    "ratio": 0.07,
    "completionRatio": 2,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": false,
    "input": [
      "text",
      "image",
      "audio",
      "video"
    ],
    "knowledge": "2024-12",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 36499,
    "requests24h": 262
  },
  {
    "id": "glm-5.2",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0.495,
    "completionRatio": 3.525252525253,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 28834,
    "requests24h": 261
  },
  {
    "id": "gemini-4-neon",
    "vendor": "Google",
    "free": false,
    "ratio": 1.5,
    "completionRatio": 5,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "gemini"
    ],
    "successRate": 95.75,
    "latencyMs": 35346,
    "requests24h": 237
  },
  {
    "id": "DeepSeek-V4-Flash-0731",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.05,
    "completionRatio": 9.9,
    "price": 0,
    "context": 1048576,
    "output": 384000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "2025-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 32492,
    "requests24h": 205
  },
  {
    "id": "gemini-4-argon",
    "vendor": "Google",
    "free": false,
    "ratio": 1,
    "completionRatio": 4,
    "price": 0,
    "context": 1048576,
    "output": 32768,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "gemini"
    ],
    "successRate": 100,
    "latencyMs": 21835,
    "requests24h": 203
  },
  {
    "id": "kimi-k2.5",
    "vendor": "Moonshot",
    "free": false,
    "ratio": 0.15,
    "completionRatio": 9.633333333333,
    "price": 0,
    "context": 262144,
    "output": 32768,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "2025-01",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 20218,
    "requests24h": 193
  },
  {
    "id": "gemini-4-carbon",
    "vendor": "Google",
    "free": false,
    "ratio": 0.75,
    "completionRatio": 6,
    "price": 0,
    "context": 1048576,
    "output": 32768,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "gemini"
    ],
    "successRate": 96.94,
    "latencyMs": 32841,
    "requests24h": 151
  },
  {
    "id": "claude-sonnet-5-5",
    "vendor": "Anthropic",
    "free": false,
    "ratio": 1,
    "completionRatio": 4,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-06",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "anthropic"
    ],
    "successRate": 100,
    "latencyMs": 10120,
    "requests24h": 148
  },
  {
    "id": "gpt-6-luna",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.05,
    "completionRatio": 4,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-05-18",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 13144,
    "requests24h": 113
  },
  {
    "id": "mimo-v2.6-pro-thinking",
    "vendor": "Xiaomi",
    "free": false,
    "ratio": 0.175,
    "completionRatio": 2.257142857143,
    "price": 0,
    "context": 1048576,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "audio",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 12308,
    "requests24h": 107
  },
  {
    "id": "deepseek-v4-flash",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.07,
    "completionRatio": 3.928571428571,
    "price": 0,
    "context": 1048576,
    "output": 393216,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "2025-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 6763,
    "requests24h": 103
  },
  {
    "id": "mimo-v2.5-pro",
    "vendor": "Xiaomi",
    "free": false,
    "ratio": 0.215,
    "completionRatio": 1.744186046512,
    "price": 0,
    "context": 1048576,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "2024-12",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 85.17,
    "latencyMs": 86204,
    "requests24h": 93
  },
  {
    "id": "kimi-k2.6",
    "vendor": "Moonshot",
    "free": false,
    "ratio": 0.425,
    "completionRatio": 2.929411764706,
    "price": 0,
    "context": 262144,
    "output": 262144,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "2025-01",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 20281,
    "requests24h": 79
  },
  {
    "id": "kimi-k3.1-pro",
    "vendor": "Moonshot",
    "free": false,
    "ratio": 1,
    "completionRatio": 4.495,
    "price": 0,
    "context": 1048576,
    "output": 1048576,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 14875,
    "requests24h": 73
  },
  {
    "id": "mimo-v2.6-flash",
    "vendor": "Xiaomi",
    "free": false,
    "ratio": 0.07,
    "completionRatio": 2,
    "price": 0,
    "context": 1048576,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "audio",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 32375,
    "requests24h": 67
  },
  {
    "id": "mimo-v2.6-pro",
    "vendor": "Xiaomi",
    "free": false,
    "ratio": 0.175,
    "completionRatio": 2.257142857143,
    "price": 0,
    "context": 1048576,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "audio",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 24089,
    "requests24h": 64
  },
  {
    "id": "gpt-6-sol",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.5,
    "completionRatio": 8.99,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-04-20",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 28488,
    "requests24h": 53
  },
  {
    "id": "claude-haiku-5-5",
    "vendor": "Anthropic",
    "free": false,
    "ratio": 0.05,
    "completionRatio": 4.8,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-06",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "anthropic"
    ],
    "successRate": 100,
    "latencyMs": 16982,
    "requests24h": 41
  },
  {
    "id": "glm-5.3-flashx",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0.185,
    "completionRatio": 2.675675675676,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "pdf"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 27197,
    "requests24h": 37
  },
  {
    "id": "gemini-4-hydrogen",
    "vendor": "Google",
    "free": false,
    "ratio": 0.495,
    "completionRatio": 7.323232323232,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "gemini"
    ],
    "successRate": 100,
    "latencyMs": 16071,
    "requests24h": 25
  },
  {
    "id": "claude-opus-5",
    "vendor": "Anthropic",
    "free": false,
    "ratio": 2.5,
    "completionRatio": 4,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "anthropic"
    ],
    "successRate": 100,
    "latencyMs": 27618,
    "requests24h": 22
  },
  {
    "id": "kimi-k2.8",
    "vendor": "Moonshot",
    "free": false,
    "ratio": 0.5,
    "completionRatio": 3.99,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 23416,
    "requests24h": 18
  },
  {
    "id": "kimi-k3",
    "vendor": "Moonshot",
    "free": false,
    "ratio": 1.245,
    "completionRatio": 5.21686746988,
    "price": 0,
    "context": 1048576,
    "output": 1048576,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 87.09,
    "latencyMs": 23944,
    "requests24h": 17
  },
  {
    "id": "qwen3.8-max-preview",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.17,
    "completionRatio": 2.911764705882,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 86.39,
    "latencyMs": 7212,
    "requests24h": 16
  },
  {
    "id": "deepseek-v4-flash-vision-exp",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.075,
    "completionRatio": 4,
    "price": 0,
    "context": 1048576,
    "output": 393216,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "2025-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 47768,
    "requests24h": 15
  },
  {
    "id": "minimax-m3",
    "vendor": "MiniMax",
    "free": false,
    "ratio": 0.15,
    "completionRatio": 4.166666666667,
    "price": 0,
    "context": 1000000,
    "output": 524288,
    "reasoning": true,
    "toolcall": true,
    "structured": false,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 23344,
    "requests24h": 13
  },
  {
    "id": "gemini-3.7-flash-thinking",
    "vendor": "Google",
    "free": false,
    "ratio": 0.375,
    "completionRatio": 5,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "gemini",
      "openai"
    ],
    "successRate": 35.37,
    "latencyMs": 5373,
    "requests24h": 12
  },
  {
    "id": "gemini-3.6-flash",
    "vendor": "Google",
    "free": false,
    "ratio": 0.375,
    "completionRatio": 2.333333333333,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "gemini",
      "openai"
    ],
    "successRate": 3.78,
    "latencyMs": 12661,
    "requests24h": 12
  },
  {
    "id": "minimax-m3.1-flash",
    "vendor": "MiniMax",
    "free": false,
    "ratio": 0.075,
    "completionRatio": 4,
    "price": 0,
    "context": 1000000,
    "output": 524288,
    "reasoning": true,
    "toolcall": true,
    "structured": false,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 7436,
    "requests24h": 11
  },
  {
    "id": "qwen3.8-flash",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.075,
    "completionRatio": 3.133333333333,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 17379,
    "requests24h": 9
  },
  {
    "id": "gemini-3.7-flash",
    "vendor": "Google",
    "free": false,
    "ratio": 0.375,
    "completionRatio": 5,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "audio",
      "pdf"
    ],
    "knowledge": "2026-03",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "gemini",
      "openai"
    ],
    "successRate": 13.94,
    "latencyMs": 65656,
    "requests24h": 8
  },
  {
    "id": "claude-opus-5-5",
    "vendor": "Anthropic",
    "free": false,
    "ratio": 2,
    "completionRatio": 4.9725,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-06",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "anthropic"
    ],
    "successRate": 100,
    "latencyMs": 2427,
    "requests24h": 7
  },
  {
    "id": "deepseek-v4-pro-0813",
    "vendor": "DeepSeek",
    "free": false,
    "ratio": 0.595,
    "completionRatio": 1.924369747899,
    "price": 0,
    "context": 1048576,
    "output": 1048576,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 151739,
    "requests24h": 5
  },
  {
    "id": "qwen3.8-omni-flash",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.075,
    "completionRatio": 2.133333333333,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "audio",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 56602,
    "requests24h": 5
  },
  {
    "id": "hy4-thinking",
    "vendor": "Tencent",
    "free": false,
    "ratio": 0.2,
    "completionRatio": 3,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 51307,
    "requests24h": 4
  },
  {
    "id": "claude-sonnet-5",
    "vendor": "Anthropic",
    "free": false,
    "ratio": 1,
    "completionRatio": 4,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-01-31",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "anthropic"
    ],
    "successRate": 100,
    "latencyMs": 1845,
    "requests24h": 3
  },
  {
    "id": "hy4",
    "vendor": "Tencent",
    "free": false,
    "ratio": 0.2,
    "completionRatio": 3,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 2960,
    "requests24h": 2
  },
  {
    "id": "qwen3.8-max",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.745,
    "completionRatio": 2.275167785235,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video",
      "pdf"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 2977,
    "requests24h": 2
  },
  {
    "id": "qwen3.6-27b",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.225,
    "completionRatio": 6.644444444444,
    "price": 0,
    "context": 262144,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 2180,
    "requests24h": 2
  },
  {
    "id": "grok-4.7-build-fast",
    "vendor": "xAI",
    "free": false,
    "ratio": 0.5,
    "completionRatio": 1.99,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 193470,
    "requests24h": 1
  },
  {
    "id": "claude-fable-5",
    "vendor": "Anthropic",
    "free": false,
    "ratio": 4.5,
    "completionRatio": 5.333333333333,
    "price": 0,
    "context": 1000000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-01-31",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response",
      "anthropic"
    ],
    "successRate": 100,
    "latencyMs": 3792,
    "requests24h": 1
  },
  {
    "id": "glm-5.1",
    "vendor": "Zhipu",
    "free": false,
    "ratio": 0.4,
    "completionRatio": 4.375,
    "price": 0,
    "context": 202752,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 49781,
    "requests24h": 1
  },
  {
    "id": "step-5-preview",
    "vendor": "StepFun",
    "free": false,
    "ratio": 0.17435,
    "completionRatio": 2.857183825638,
    "price": 0,
    "context": 1000000,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 229913,
    "requests24h": 1
  },
  {
    "id": "gpt-5.6-sol",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 1.5,
    "completionRatio": 4.663333333333,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-02-16",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 24206,
    "requests24h": 1
  },
  {
    "id": "gpt-5.6-luna",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.1,
    "completionRatio": 4.95,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-02-16",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 100,
    "latencyMs": 21388,
    "requests24h": 1
  },
  {
    "id": "gpt-6-astra-thinking",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 2.5,
    "completionRatio": 4.998,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "grok-4.7",
    "vendor": "xAI",
    "free": false,
    "ratio": 0.845,
    "completionRatio": 2.952662721893,
    "price": 0,
    "context": 500000,
    "output": 500000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-05",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "hy4-preview-thinking",
    "vendor": "Tencent",
    "free": false,
    "ratio": 0.415,
    "completionRatio": 2.397590361446,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "gpt-5.6-terra-thinking",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.5,
    "completionRatio": 8.99,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-02-16",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "qwen3.7-plus",
    "vendor": "Alibaba",
    "free": false,
    "ratio": 0.1,
    "completionRatio": 20,
    "price": 0,
    "context": 1000000,
    "output": 131072,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "video"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "gpt-6-astra",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 2.5,
    "completionRatio": 4.998,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-04-30",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "gpt-5.6-terra",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.5,
    "completionRatio": 8.99,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-02-16",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "gpt-6.1-sol-thinking",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.7,
    "completionRatio": 6.421428571429,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "hy4-preview",
    "vendor": "Tencent",
    "free": false,
    "ratio": 0.415,
    "completionRatio": 2.397590361446,
    "price": 0,
    "context": 1048576,
    "output": 65536,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "gpt-6.1-sol",
    "vendor": "OpenAI",
    "free": false,
    "ratio": 0.7,
    "completionRatio": 6.421428571429,
    "price": 0,
    "context": 1050000,
    "output": 128000,
    "reasoning": true,
    "toolcall": true,
    "structured": true,
    "input": [
      "text",
      "image",
      "pdf"
    ],
    "knowledge": "2026-04-30",
    "groups": [
      "pro"
    ],
    "endpoints": [
      "openai",
      "openai-response"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "crow/auto",
    "vendor": "",
    "free": false,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "premium",
      "enterprise"
    ],
    "endpoints": [
      "openai"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "crow/auto:balanced",
    "vendor": "",
    "free": false,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "premium",
      "enterprise"
    ],
    "endpoints": [
      "openai"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "crow/auto:quality_first",
    "vendor": "",
    "free": false,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "premium",
      "enterprise"
    ],
    "endpoints": [
      "openai"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  },
  {
    "id": "crow/auto:latency_critical",
    "vendor": "",
    "free": false,
    "ratio": 0,
    "completionRatio": 1,
    "price": 0,
    "context": 0,
    "output": 0,
    "reasoning": false,
    "toolcall": true,
    "structured": false,
    "input": [
      "text"
    ],
    "knowledge": "",
    "groups": [
      "pro",
      "premium",
      "enterprise"
    ],
    "endpoints": [
      "openai"
    ],
    "successRate": 0,
    "latencyMs": 0,
    "requests24h": 0
  }
]
