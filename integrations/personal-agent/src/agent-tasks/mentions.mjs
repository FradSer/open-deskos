// Adapted from yetone/alma server-go/internal/bots/mentions.go at
// 45ee5e9600dd29d1c85a0ca3a645c7e33705a02b. See ALMA-LICENSE.
const word = character => Boolean(character && /[\p{L}\p{Nd}_]/u.test(character))
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u
const spaced = character => word(character) && !unspaced.test(character)
const fold = value => value.replace(/[\ufe00-\ufe0f]/gu, '').replace(/＠/gu, '@').replace(/[^\S\n]/gu, ' ').toLowerCase()
const plain = value => value.replace(/[\p{So}\p{Sk}\u200d\u20e3]/gu, '').trim().replace(/\s+/gu, ' ')

function ends(label, next, following) {
  if (!next) return true
  if (!spaced(label.at(-1))) return label.length > 1 || !word(next)
  if (next === '@') return false
  if (next === '-' || next === '/') return !spaced(following)
  return !spaced(next)
}

// Only explicit mentions can narrow a room. An unknown or ambiguous address
// must not turn an intended one-member message into a broadcast.
export function roomRecipients(text, members) {
  const labels = [{ label: [...'all'], bot: undefined }]
  for (const bot of members) {
    const name = fold(bot.name.trim())
    for (const value of new Set([bot.id, name, plain(name)])) {
      if (value) labels.push({ label: [...value], bot })
    }
  }
  const input = [...fold(text)]
  const selected = new Set()
  let everyone = false
  for (let i = 0; i < input.length; i++) {
    if (input[i] !== '@' || input[i - 1] === '/' || input[i - 1] === '@' || spaced(input[i - 1])) continue
    let length = 0
    const hits = new Set()
    for (const { label, bot } of labels) {
      const end = i + 1 + label.length
      if (label.length < length || !label.every((value, j) => input[i + 1 + j] === value)
        || !ends(label, input[end], input[end + 1])) continue
      if (label.length > length) { hits.clear(); length = label.length }
      hits.add(bot)
    }
    if (hits.size !== 1) return []
    const [bot] = hits
    if (!bot) everyone = true
    else selected.add(bot)
    i += length
  }
  return everyone || !selected.size ? members : [...selected]
}
