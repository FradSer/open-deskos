import { isAbsolute } from 'node:path'

export function androidDevice(args) {
  const serial = args.get('device') ?? process.env.ANDROID_SERIAL
  if (!serial || /^-|\s/.test(serial)) throw Error('Select one ADB serial with --device or ANDROID_SERIAL')
  return serial
}

export function selectionFile(args) {
  const file = args.get('selected') ?? process.env.ODK_LINK_PERSONAL_AGENT_SELECTED
  if (!file || !isAbsolute(file)) throw Error('Set --selected or ODK_LINK_PERSONAL_AGENT_SELECTED to the absolute selection file path')
  return file
}
