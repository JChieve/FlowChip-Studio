/**
 * Single source of truth for parsing/formatting composite model selection keys
 * (`"configId"` or `"configId::modelOverride"`), classifying model capabilities/cost,
 * and estimating reference token costs.
 */

export interface ParsedModelSelection {
  configId: string;
  modelOverride?: string;
}

export function parseModelSelection(selection?: string | null): ParsedModelSelection {
  const raw = (selection || '').trim();
  if (!raw) return { configId: '' };
  const sep = raw.indexOf('::');
  if (sep < 0) return { configId: raw };
  const configId = raw.slice(0, sep).trim();
  const modelOverride = raw.slice(sep + 2).trim();
  return modelOverride ? { configId, modelOverride } : { configId };
}

export function formatModelSelection(configId: string, modelOverride?: string | null): string {
  const cid = (configId || '').trim();
  const mid = (modelOverride || '').trim();
  if (!cid) return '';
  return mid ? `${cid}::${mid}` : cid;
}

export interface ModelProfile {
  isFast: boolean;
  isStrong: boolean;
  isHeavyThinking: boolean;
  isVision: boolean;
  isExpensive: boolean;
  badge: string;
}

export function classifyModel(modelId: string): ModelProfile {
  const m = (modelId || '').trim().toLowerCase();
  const isFast = /(flash|mini|haiku|lite|air|turbo|nano|small|deepseek-chat|qwen-turbo|qwen[\d.]*-plus|glm-4-air|glm-4-flash|kimi-k2\.5)/.test(m);
  const isHeavyThinking = /(reasoner|(^|[-_/])r1($|[-_/])|(^|[-_/])o[134]($|[-_/])|thinking|qwq)/.test(m);
  const isExpensive =
    isHeavyThinking ||
    /(opus|(^|[-_/.])max($|[-_/.])|qwen[\d.]*[-_]max|gpt-5-pro|gpt-6|gemini-2\.5-pro|gemini-3[\d.]*-pro|claude-opus)/.test(m);
  const isStrong =
    !isFast &&
    (isHeavyThinking ||
      /(opus|sonnet|gpt-5|gpt-4\.1|gpt-4o|gemini-2\.5-pro|gemini-3|glm-5|deepseek-v3|deepseek-v4|qwen[\d.]*[-_]max|qwen3-coder|kimi-k3|minimax-m[34])/.test(m));
  const isVision =
    /(vl|vision|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-5|sonnet|opus|haiku|gemini|glm-4\.5v|glm-4\.6v|glm-4v|glm-5v|qwen2\.5-vl|qwen3-vl|qvq|internvl|pixtral|llama-4|nemotron.*vl)/.test(m);

  let badge = '通用';
  if (isExpensive && isHeavyThinking) {
    badge = ' · 高消耗·深度推理';
  } else if (isExpensive && isVision) {
    badge = ' · 高消耗·多模态';
  } else if (isExpensive) {
    badge = ' · 高消耗';
  } else if (isVision && isFast) {
    badge = ' · 快速·多模态';
  } else if (isVision && isStrong) {
    badge = ' · 强推理·多模态';
  } else if (isFast) {
    badge = ' · 高性价比';
  } else if (isStrong) {
    badge = ' · 强推理';
  } else if (isVision) {
    badge = ' · 多模态';
  } else {
    badge = '';
  }

  return { isFast, isStrong, isHeavyThinking, isVision, isExpensive, badge };
}

export function formatTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens < 0) return '0';
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 10_000) return `${(tokens / 1_000).toFixed(1)}K`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(2)}K`;
  return String(Math.round(tokens));
}

// Conservative reference pricing in CNY per 1M tokens: [inputCnyPer1M, outputCnyPer1M]
const REF_PRICING_CNY: Array<[RegExp, number, number]> = [
  [/claude.*opus|opus/, 108, 540],
  [/claude.*sonnet|sonnet/, 22, 108],
  [/claude.*haiku|haiku/, 6, 30],
  [/gpt-5-pro|gpt-6/, 72, 288],
  [/gpt-4o-mini|gpt-4\.1-mini|gpt-5-mini|nano/, 1.1, 4.4],
  [/gpt-4o|gpt-4\.1|gpt-5/, 18, 72],
  [/o[134]($|[-_/])/, 72, 288],
  [/gemini.*pro/, 9, 72],
  [/gemini.*flash/, 1.1, 4.4],
  [/deepseek.*(r1|reasoner)/, 4, 16],
  [/deepseek.*flash/, 1.0, 3.0],
  [/deepseek/, 2.0, 8.0],
  [/qwen[\d.]*[-_]max/, 12, 36],
  [/qwen[\d.]*[-_]vl/, 2.0, 6.0],
  [/qwen[\d.]*[-_](flash|turbo)/, 0.3, 1.2],
  [/qwen[\d.]*[-_]plus/, 0.8, 2.4],
  [/glm-5.*flash|glm-4.*(flash|air)|glm-5.*turbo/, 0.5, 2.0],
  [/glm-5/, 4.0, 16.0],
  [/kimi-k2\.5/, 2.0, 8.0],
  [/kimi-k3/, 6.0, 24.0],
  [/doubao.*(lite|flash|mini)/, 0.4, 1.5],
  [/doubao.*(pro|turbo)/, 1.5, 6.0],
  [/minimax/, 2.0, 8.0],
];

/** Estimate reference cost in CNY from input + output tokens; returns null for unknown models. */
export function estimateModelCostCny(
  modelId: string | null | undefined,
  inputTokens: number,
  outputTokens: number
): number | null {
  const m = (modelId || '').trim().toLowerCase();
  if (!m) return null;
  for (const [re, inPrice, outPrice] of REF_PRICING_CNY) {
    if (re.test(m)) {
      return (Math.max(0, inputTokens) * inPrice + Math.max(0, outputTokens) * outPrice) / 1_000_000;
    }
  }
  return null;
}
