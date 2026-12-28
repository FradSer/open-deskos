'use strict'

// Isolated documents receive public palette values and release fonts only.
// Every theme is present so the host can update a frame without reloading it.
const path = require('node:path')
const fs = require('node:fs')
const { createAppearancePlugins, systemAppearance, DEFAULT_THEME, FONTS } = require('./appearance-plugins')
const pixelGraphicsCss = fs.readFileSync(path.join(__dirname, 'packages/pixel-graphics.css'), 'utf8')
const defaults = createAppearancePlugins()
const appearances = (plugins = defaults) => [systemAppearance, ...plugins.map(p => p.appearance)]
const THEMES = appearances().map(appearance => appearance.theme)
const select = (theme, plugins) => appearances(plugins).find(item => item.theme === theme) || systemAppearance

function tileRadius(value) {
  const number = Number.parseFloat(String(value ?? ''))
  return Number.isFinite(number) && number >= 0 && number <= 120 ? `${Number(number.toFixed(2))}px` : null
}

function normalizeTheme(theme, { appearancePlugins } = {}) {
  return select(theme, appearancePlugins).theme
}

function fontFace(fontId) {
  const font = FONTS[fontId]
  if (!font) return ''
  const { family, weight, format } = font
  return `@font-face{font-family:"${family}";font-style:normal;font-weight:${weight};font-display:block;`
    + `src:url("odk-user-app://app/font/${fontId}") format("${format}")}`
}

function tokenBlock(selector, tokens, extra = '') {
  const declarations = Object.entries(tokens).map(([name, value]) => `${name}:${value}`).join(';')
  return `${selector}{${declarations};${extra}}`
}

/*
 * One stylesheet covering every appearance, so a live theme change is a single
 * attribute write inside the package instead of a reload.
 */
function buildContextStyle({ radius, appearancePlugins } = {}) {
  const declarations = appearances(appearancePlugins)
  const faces = [...new Set(declarations.flatMap(appearance => appearance.faces))].map(fontFace).join('')
  const blocks = declarations.map(appearance => tokenBlock(`[data-theme='${appearance.theme}']`, appearance.tokens, appearance.extra || '')).join('')
  const measured = tileRadius(radius)
  const fallback = tokenBlock(':root', declarations.find(appearance => appearance.theme === DEFAULT_THEME).tokens)
  const tile = measured ? `:root{--odk-radius-tile:${measured}}` : ':root{--odk-radius-tile:var(--odk-radius-card)}'
  // A legacy document may set a background on either element, including inline.
  // Reserve the canvas for the Shell and let inner surfaces keep their own styles.
  const canvas = '@layer odk-package-canvas{:root,:root>body{background:transparent!important}}'
  const type = ':root{color-scheme:dark;font-family:var(--odk-font);color:var(--odk-primary)}'
    + ':where(button,input,select,textarea){font:inherit;color:inherit;accent-color:var(--odk-accent-blue)}'
  return `${faces}${fallback}${type}${blocks}${tile}${canvas}${pixelGraphicsCss}`
}

function contextTokens(theme, { appearancePlugins } = {}) {
  return { ...select(theme, appearancePlugins).tokens }
}

function resolveFont(fontId, { runtimeRoot = process.env.ODK_RUNTIME_ROOT || path.join(__dirname, '..') } = {}) {
  const font = Object.prototype.hasOwnProperty.call(FONTS, fontId) ? FONTS[fontId] : null
  if (!font) return null
  const file = path.join(runtimeRoot, font.file)
  return { file, contentType: font.contentType }
}

function fontResponse(fontId, options) {
  const resolved = resolveFont(fontId, options)
  if (!resolved) return new Response('Font unavailable', { status: 404 })
  try {
    const bytes = fs.readFileSync(resolved.file)
    return new Response(bytes, {
      headers: {
        'Content-Type': resolved.contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        // A package frame is sandboxed without same-origin authority, so its origin is
        // opaque and every font request is cross-origin. These are public product
        // faces served from this process, so an open read is the whole policy.
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      },
    })
  } catch {
    return new Response('Font unavailable', { status: 404 })
  }
}

module.exports = {
  DEFAULT_THEME,
  THEMES,
  FONTS,
  tileRadius,
  normalizeTheme,
  buildContextStyle,
  contextTokens,
  fontResponse,
  resolveFont,
}
