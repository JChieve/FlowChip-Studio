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
  const isFast =
    /(?:^|[-_/.:])(flash|mini|haiku|lite|air|turbo|nano|small)(?:$|[-_/.:\d])/.test(m) ||
    /(deepseek-chat|qwen-turbo|qwen[\d.]*-plus|glm-4-air|glm-4-flash|kimi-k2\.5)/.test(m);
  const isHeavyThinking = /(reasoner|(^|[-_/])r1($|[-_/])|(^|[-_/])o[134]($|[-_/])|thinking|qwq)/.test(m);
  const isExpensive =
    isHeavyThinking ||
    /(opus|(^|[-_/.])max($|[-_/.])|qwen[\d.]*[-_]max|gpt-5-pro|gpt-6|gemini-2\.5-pro|gemini-3[\d.]*-pro|claude-opus)/.test(m);
  const isStrong =
    !isFast &&
    (isHeavyThinking ||
      /(opus|sonnet|gpt-5|gpt-4\.1|gpt-4o|gemini-2\.5-pro|gemini-3|glm-5|deepseek-v3|deepseek-v4|qwen[\d.]*[-_]max|qwen3-coder|kimi-k3|minimax-m[34])/.test(m));
  const isVision =
    /(?:^|[-_/.:])(vl|vision)(?:$|[-_/.:])/.test(m) ||
    /(gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-5|sonnet|opus|haiku|gemini|glm-4\.5v|glm-4\.6v|glm-4v|glm-5v|qwen2\.5-vl|qwen3-vl|qvq|internvl|pixtral|llama-4|nemotron.*vl)/.test(m);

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
