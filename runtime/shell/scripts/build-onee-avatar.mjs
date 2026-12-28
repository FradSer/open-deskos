import { readFile, writeFile } from 'node:fs/promises'
import { bodyFromDefinition, expressionFromDefinition, poseFromExpression, renderAvatar, validateAvatarDefinition } from '@bible-strong/avatar-core'

// Bake the original Studio poses once. The native window needs no JS animation runtime.
const directory = new URL('../assets/onee/', import.meta.url)
const model = validateAvatarDefinition(JSON.parse(await readFile(new URL('onee.avatar.json', directory), 'utf8')))
if (!model.ok) throw Error(JSON.stringify(model.errors))
const { body, colors, animations, expressions } = model.value
const surface = bodyFromDefinition(body).primary
const poses = {}
for (const { steps } of Object.values(animations)) {
  for (const { expression } of steps) {
    if (poses[expression]) continue
    const pose = expressionFromDefinition(expression, expressions[expression])
    const frame = renderAvatar(poseFromExpression(pose), surface, 1, { includeWire: false })
    const path = (d, color) => d ? '<path d="' + d + '" fill="' + color + '"/>' : ''
    poses[expression] = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-150 -150 300 300">'
      + path(frame.headPath, pose.bodyColor || colors.body)
      + path(frame.leftVisible && frame.leftPath, pose.eyeColor || colors.eyes)
      + path(frame.rightVisible && frame.rightPath, pose.eyeColor || colors.eyes) + '</svg>'
  }
}
await writeFile(new URL('poses.json', directory), JSON.stringify(poses, null, 2) + '\n')
