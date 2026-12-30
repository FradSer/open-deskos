import { createOdkDataControl, listenOdkData } from '../../../../runtime/shell/src/odk-data-control.js'
import { tokenFile } from '../../../../runtime/shell/src/local-channel.js'
import { endpoint } from './private-channel.mjs'

// Run the Shell transport against synthetic readings. Never inherit an owner's endpoint or token.
export async function openLiveData(root, registry, platform = process.platform) {
  const env = {
    ODK_DATA_SOCKET: endpoint(root, 'data.sock'),
    ODK_APPS_CONTROL_SOCKET: endpoint(root, 'unused.sock'),
    ODK_CHANNEL_TOKEN_FILE: tokenFile(root),
  }
  const server = await listenOdkData({ endpoint: env.ODK_DATA_SOCKET, stateDir: root,
    control: createOdkDataControl(registry), platform, requestTimeoutMs: 10_000 })
  return { env, close: () => server.close() }
}
