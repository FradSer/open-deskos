import { statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { MAX_SELECTED_BYTES } from '../../src/personal-agent-driver.js'

export function androidDevice(args) {
  const serial = args.get('device') ?? process.env.ANDROID_SERIAL
  if (!serial || /^-|\s/.test(serial)) throw Error('Select one ADB serial with --device or ANDROID_SERIAL')
  return serial
}

export function selectionFile(args) {
  const file = args.get('selected') ?? process.env.ODK_LINK_PERSONAL_AGENT_SELECTED
  if (!file || !isAbsolute(file)) throw Error('Set --selected or ODK_LINK_PERSONAL_AGENT_SELECTED to the absolute selection file path')
  const original = statSync(file, { throwIfNoEntry: false })
  if (original && (!original.isFile() || original.size > MAX_SELECTED_BYTES)) throw Error('Invalid development selection file')
  return file
}
