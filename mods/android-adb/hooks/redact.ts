const patterns: Array<[RegExp, string]> = [
  [/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED:aws-key]'],
  [/\bASIA[0-9A-Z]{16}\b/g, '[REDACTED:aws-sts-key]'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, '[REDACTED:github-token]'],
  [/\bgithub_pat_[A-Za-z0-9_]{60,}\b/g, '[REDACTED:github-pat]'],
  [/\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g, '[REDACTED:stripe-key]'],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, '[REDACTED:slack-token]'],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED:jwt]'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:google-api-key]'],
  [/\bsk-ant-[A-Za-z0-9_-]{40,}\b/g, '[REDACTED:anthropic-key]'],
  [/\bsk-proj-[A-Za-z0-9_-]{40,}\b/g, '[REDACTED:openai-key]'],
  [/\bsk-[A-Za-z0-9]{32,}\b/g, '[REDACTED:openai-key]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[REDACTED:private-key]'],
];

export function redact(input: string): string {
  let output = input;
  for (const [pattern, replacement] of patterns) output = output.replace(pattern, replacement);
  output = output.replace(/(Bearer\s+)[A-Za-z0-9_./+=-]{20,}/gi, '$1[REDACTED:bearer]');
  output = output.replace(/(Basic\s+)[A-Za-z0-9+/=]{16,}/g, '$1[REDACTED:basic-auth]');
  return output.replace(/((?:api[_-]?key|api[_-]?secret|access[_-]?token|auth[_-]?token|secret[_-]?key|client[_-]?secret|private[_-]?key|password|passwd)\s*[:=]\s*["']?)([A-Za-z0-9_./+=-]{12,})(["']?)/gi, '$1[REDACTED:secret]$3');
}
