'use strict'

const fs = require('node:fs')

// Mali userspace (ARM libmali blob plus CSF firmware) installed by
// scripts/cm5-gpu-userspace.sh. Its presence marks a CM5 that can render
// through the Mali-G610 instead of the llvmpipe software rasterizer.
const MALI_USERSPACE_DIR = '/usr/lib/aarch64-linux-gnu/libmali'

function hasMaliUserspace(dir = MALI_USERSPACE_DIR) {
  try {
    return fs.existsSync(dir)
  } catch {
    return false
  }
}

function resolveGpuBackend(env = process.env, options = {}) {
  const requested = env.ODK_GPU_BACKEND
  if (requested === 'mali' || requested === 'default') return requested
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const maliUserspacePresent = options.maliUserspacePresent ?? hasMaliUserspace()
  // The installed blob only serves the X11 and GBM EGL platforms, so a Wayland
  // session keeps the default backend.
  const x11Session = Boolean(env.DISPLAY) && !env.WAYLAND_DISPLAY
  return platform === 'linux' && arch === 'arm64' && maliUserspacePresent && x11Session
    ? 'mali'
    : 'default'
}

function configureGpuSwitches(targetApp, env = process.env, options = {}) {
  const forceSoftware = env.ODK_DISABLE_GPU === '1' || env.LIBGL_ALWAYS_SOFTWARE === '1'
  if (forceSoftware) {
    if (targetApp?.commandLine?.appendSwitch) {
      targetApp.commandLine.appendSwitch('disable-gpu')
    }
    return { hardwareAcceleration: false, backend: 'software' }
  }
  const backend = resolveGpuBackend(env, options)
  if (targetApp?.commandLine?.appendSwitch) {
    targetApp.commandLine.appendSwitch('ignore-gpu-blocklist')
    targetApp.commandLine.appendSwitch('enable-gpu-rasterization')
    targetApp.commandLine.appendSwitch('enable-zero-copy')
    if (backend === 'mali') {
      // Chromium rejects native GL implementations and only accepts the ANGLE
      // one (`gl=egl-angle`), so ANGLE must be pinned to its GLES/EGL backend to
      // reach the Mali blob.
      targetApp.commandLine.appendSwitch('use-gl', 'angle')
      targetApp.commandLine.appendSwitch('use-angle', 'gles-egl')
      // The blob drops the GPU context when Chromium swaps an X11 window
      // surface, which crash-loops the GPU process. Software display
      // compositing keeps GPU rasterization and WebGL on the Mali GPU.
      if (options.offscreen) {
        // Headless OSR has no X11 swap surface. Keep GPU composition and
        // avoid Electron's SoftwareOutputDeviceProxy resize crash.
        targetApp.commandLine.appendSwitch('ozone-platform', 'headless')
      } else targetApp.commandLine.appendSwitch('disable-gpu-compositing')
    }
  }
  return { hardwareAcceleration: true, backend }
}

module.exports = { configureGpuSwitches, resolveGpuBackend }
