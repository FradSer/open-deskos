import { poseFromExpression, renderAvatar } from '@bible-strong/avatar-core/geometry'

// build-onee-avatar.mjs supplies the validated Onee expressions and timing.
const { surface, colors, animations, expressions } = ONEE
export const poses = Object.fromEntries(Object.entries(animations).map(([key, animation]) => [key, animation.steps[0].expression]))
let nextId = 0

function transition(from, to, progress) {
  if (progress >= 1) return to
  const amount = progress * progress * (3 - 2 * progress)
  const pose = { ...to }
  for (const key in to) {
    if (typeof to[key] === 'number') pose[key] = from[key] + (to[key] - from[key]) * amount
  }
  return pose
}

export function create(target, { defaultExpression = 'neutral', onAnimationEnd } = {}) {
  const scene = document.createElement('span')
  const clip = `onee-head-${++nextId}`
  scene.className = 'bs-avatar'
  scene.innerHTML = `<svg viewBox="-150 -150 300 300" role="img" aria-label="Onee">
    <defs><clipPath id="${clip}"><path /></clipPath></defs>
    <path /><g clip-path="url(#${clip})"><path /><path /></g>
  </svg>`
  const [mask, head, left, right] = scene.querySelectorAll('path')
  let current, frame, timer
  function draw(expression, openness = 1) {
    current = expression
    const g = renderAvatar(poseFromExpression(expression), surface, openness, { includeWire: false })
    mask.setAttribute('d', g.headPath)
    head.setAttribute('d', g.headPath)
    head.setAttribute('fill', expression.bodyColor || colors.body)
    left.setAttribute('d', g.leftVisible ? g.leftPath : '')
    right.setAttribute('d', g.rightVisible ? g.rightPath : '')
    left.setAttribute('fill', expression.eyeColor || colors.eyes)
    right.setAttribute('fill', expression.eyeColor || colors.eyes)
  }
  draw(expressions[defaultExpression])
  target.append(scene)

  function pause() {
    cancelAnimationFrame(frame)
    clearTimeout(timer)
  }

  function play(key) {
    pause()
    const { steps, playbackMode, blink } = animations[key]
    const duration = steps.reduce((sum, step) => sum + step.transitionMs + step.holdMs, 0)
    const first = current, last = expressions[steps.at(-1).expression]
    const start = performance.now()
    let blinkAt = blink.enabled ? blink.initialDelayMs : Infinity
    function tick() {
      const elapsed = performance.now() - start
      if (playbackMode === 'once' && elapsed >= duration) {
        draw(last)
        onAnimationEnd?.(key)
        return
      }
      if (elapsed >= blinkAt + blink.durationMs) {
        blinkAt = elapsed + blink.minIntervalMs + Math.random() * (blink.maxIntervalMs - blink.minIntervalMs)
      }
      const blinking = elapsed >= blinkAt
      const openness = blinking ? 1 - Math.sin(Math.PI * (elapsed - blinkAt) / blink.durationMs) : 1
      let from = elapsed < duration ? first : last
      let time = elapsed % duration
      for (const { expression, transitionMs, holdMs } of steps) {
        const to = expressions[expression]
        const remaining = transitionMs + holdMs - time
        if (remaining > 0) {
          draw(transition(from, to, time / transitionMs), openness)
          // The CM5 can sleep between changes while the pose is held.
          if (blinking || time < transitionMs) frame = requestAnimationFrame(tick)
          else timer = setTimeout(tick, Math.min(remaining, blinkAt - elapsed))
          return
        }
        from = to
        time = -remaining
      }
    }
    frame = requestAnimationFrame(tick)
  }

  return { play, pause, destroy() { pause(); scene.remove() } }
}
