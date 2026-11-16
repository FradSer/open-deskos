;(function (root) {
  'use strict'

  // Widgets retain their glanceable scale; Apps use their expanded reading lane.
  root.odkWeReadTypography = {
    fit(frame, copy, text, foot, { expanded = false } = {}) {
      if (!frame || !copy || !text || !foot) return
      const styles = getComputedStyle(copy)
      const measured = {
        width: copy.clientWidth || 900,
        height: copy.clientHeight,
        padding: (parseFloat(styles.paddingTop) || 0) + (parseFloat(styles.paddingBottom) || 0),
        gap: Number.isFinite(parseFloat(styles.rowGap)) ? parseFloat(styles.rowGap) : 28,
        ceiling: expanded ? frame.clientWidth >= 800 ? 96 : 64 : frame.clientWidth >= 800 ? 64 : 48,
      }
      const height = measured.height - measured.padding - foot.offsetHeight - measured.gap
      if (expanded) {
        let lower = 24, upper = measured.ceiling, fitted = lower
        while (lower <= upper) {
          const size = Math.floor((lower + upper) / 2)
          text.style.fontSize = `${size}px`
          if (text.scrollHeight <= height) { fitted = size; lower = size + 1 }
          else upper = size - 1
        }
        text.style.fontSize = `${fitted}px`
        return
      }
      const columns = Math.max(4, Math.sqrt(Math.max(1, text.textContent.length)) * 2.2)
      let size = height <= 0 ? 14 : Math.min(measured.ceiling, Math.max(14, measured.width / columns))
      text.style.fontSize = `${size}px`
      let remaining = 60
      while (remaining-- > 0 && size > 14 && text.scrollHeight > height) {
        size = Math.max(14, size - 2)
        text.style.fontSize = `${size}px`
      }
    },
  }
})(typeof window !== 'undefined' ? window : globalThis)
