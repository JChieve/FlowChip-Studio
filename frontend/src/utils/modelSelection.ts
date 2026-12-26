/**
 * Single source of truth for parsing/formatting composite model selection keys
 * (`"configId"` or `"configId::modelOverride"`) and classifying model capabilities.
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
  badge: string;
}

export function classifyModel(modelId: string): ModelProfile {
  const m = (modelId || '').trim().toLowerCase();
  const isFast = /(flash|mini|haiku|lite|air|turbo|nano|small|deepseek-chat|qwen-turbo|qwen-plus|glm-4-air|glm-4-flash)/.test(m);
  const isHeavyThinking = /(reasoner|(^|[-_/])r1($|[-_/])|(^|[-_/])o[134]($|[-_/])|thinking|qwq)/.test(m);
  const isStrong =
    !isFast &&
    (isHeavyThinking ||
      /(opus|sonnet|gpt-5|gpt-4\.1|gpt-4o|gemini-2\.5-pro|gemini-3|glm-5|deepseek-v3|deepseek-v4|qwen-max|qwen3-coder)/.test(m));
  const isVision =
    /(vl|vision|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-4|claude-5|sonnet|opus|haiku|gemini|glm-4\.5v|glm-4\.6v|glm-4v|glm-5|qwen2\.5-vl|qwen3-vl|qvq|internvl|pixtral|llama-4|nemotron.*vl)/.test(m);
  const badge = isVision && isFast
    ? '快速·多模态'
    : isVision && isStrong
    ? '旗舰·多模态'
    : isFast
    ? '轻量快速'
    : isHeavyThinking
    ? '深度推理'
    : isStrong
    ? '强推理'
    : isVision
    ? '多模态'
    : '通用';
  return { isFast, isStrong, isHeavyThinking, isVision, badge };
}
