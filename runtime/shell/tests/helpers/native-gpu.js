'use strict'

const assert = require('node:assert/strict')
const { configureGpuSwitches } = require('../../src/gpu-config')

function nativeGpuCheck(app) {
  const policy = configureGpuSwitches(app, process.env, { offscreen: true })
  assert.equal(policy.hardwareAcceleration, true, 'Native GPU acceptance cannot use a software override')
  const exits = []
  app.on('child-process-gone', (_event, details) => {
    if (details.type !== 'GPU' || details.reason === 'clean-exit') return
    exits.push({ reason: details.reason, exitCode: details.exitCode })
    console.error('NATIVE_GPU_FAILED ' + JSON.stringify(exits))
    app.exit(1)
  })
  return async win => {
    const sample = await win.webContents.executeJavaScript(`(() => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = 8
      const gl = canvas.getContext('webgl')
      if (!gl) return { available: false }
      const extension = gl.getExtension('WEBGL_debug_renderer_info')
      const renderer = gl.getParameter(extension ? extension.UNMASKED_RENDERER_WEBGL : gl.RENDERER)
      gl.clearColor(17 / 255, 83 / 255, 239 / 255, 1)
      gl.clear(gl.COLOR_BUFFER_BIT)
      const pixel = new Uint8Array(4)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel)
      const error = gl.getError()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
      return { available: true, renderer, pixel: [...pixel], error }
    })()`)
    assert.equal(sample.available, true, 'Native offscreen WebGL must be available')
    assert.doesNotMatch(sample.renderer, /swiftshader|llvmpipe|softpipe|software/i)
    if (policy.backend === 'mali') assert.match(sample.renderer, /Mali-G610/i)
    assert.deepEqual(sample.pixel, [17, 83, 239, 255])
    assert.equal(sample.error, 0)
    assert.deepEqual(exits, [])
    const features = app.getGPUFeatureStatus()
    assert.match(features.webgl, /^enabled/)
    assert.match(features.rasterization, /^enabled/)
    if (policy.backend === 'mali') assert.match(features.gpu_compositing, /^enabled/)
    const receipt = { policy, sample, features, exits, offscreen: win.webContents.isOffscreen(), visible: win.isVisible() }
    assert.equal(receipt.offscreen, true)
    assert.equal(receipt.visible, false, 'Isolated graphics acceptance must not take the desktop foreground')
    console.log('NATIVE_GPU_PASS ' + JSON.stringify(receipt))
    return receipt
  }
}

module.exports = { nativeGpuCheck }
