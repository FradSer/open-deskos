// Ported from yetone/alma 3bf6b2f674418c2fb5240bb81598e7f439d32ed7
// server-go/internal/afterturn/suggestions.go normalizeForComparison,
// looksLikeCode and sanitizeSuggestions. See ../agent-tasks/ALMA-LICENSE.
// OpenUI alternatives remain read-only. Reject a malformed set as a unit
// rather than silently dropping one of the alternatives the owner should see.
export const normalizeSuggestion = text => text.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')

// Compare advice the same way in a batch, on refresh and in saved receipts.
export const normalizeAdvice = text => normalizeSuggestion(text.normalize('NFKC'))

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
