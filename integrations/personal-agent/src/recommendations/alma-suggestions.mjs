// Ported from yetone/alma 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b
// server-go/internal/afterturn/suggestions.go normalizeForComparison,
// looksLikeCode and sanitizeSuggestions. See ../agent-tasks/ALMA-LICENSE.
// OpenUI alternatives remain read-only. Reject a malformed set as a unit
// rather than silently dropping one of the alternatives the owner should see.
export const normalizeSuggestion = text => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

function looksLikeCode(text) {
  if (/[{}()[\]<>]/.test(text) && !/^[（）【】「」]/.test(text)) return true
  if (/^[/\\]|[/\\]{2}|\.{2,}[/\\]|`/.test(text)) return true
  return /^(?:npm|yarn|pnpm|git|cd|ls|cat|rm|mkdir|curl|wget)\s/.test(text)
}

export function checkAlternatives(options) {
  const seen = new Set()
  for (const option of options) {
    const label = option.props.label.trim()
    const key = normalizeSuggestion(label)
    if (!key || label.length > 80 || looksLikeCode(label) || seen.has(key)) throw Error('Invalid generated alternative')
    seen.add(key)
  }
}
