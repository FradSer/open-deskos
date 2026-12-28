'use strict'

// The native desk and installed packages share palette data. A theme
// selection can replace colors only. No stylesheet or code is loaded.
const { validatePluginManifest } = require('./plugin-host')
const colors = require('../assets/appearance.json')
const FONTS = {
  'zpix': { file: 'assets/fonts/zpix.woff2', contentType: 'font/woff2', family: 'Zpix', weight: 400, format: 'woff2' },
  'montserrat-bold': { file: 'assets/fonts/Montserrat-Bold.ttf', contentType: 'font/ttf', family: 'Montserrat', weight: 700, format: 'truetype' },
  'noto-sans-sc': { file: 'assets/fonts/NotoSansSC-Regular.ttf', contentType: 'font/ttf', family: 'Noto Sans SC', weight: 400, format: 'truetype' },
}

const SHARED_TOKENS = {
  '--odk-radius-pill': '999px',
  '--odk-status-control-h': '44px',
  '--odk-space-1': '4px',
  '--odk-space-2': '8px',
  '--odk-space-3': '16px',
  '--odk-space-4': '24px',
  '--odk-ease-out': 'cubic-bezier(0.23, 1, 0.32, 1)',
}

// The Shell derives its text roles from the grid cell; a package frame *is* a cell,
// so the same ratios are expressed against the viewport the package is given.
const CELL_TOKENS = {
  '--odk-cell': '100cqi',
  '--odk-text-label': 'clamp(12px, calc(var(--odk-cell) * 0.05), 16px)',
  '--odk-text-body': 'clamp(16px, calc(var(--odk-cell) * 0.06), 20px)',
  '--odk-text-heading': 'clamp(24px, calc(var(--odk-cell) * 0.1), 36px)',
  '--odk-widget-inset': 'clamp(16px, calc(var(--odk-cell) * 0.08), 28px)',
}

const DEFAULT_THEME = 'system'
const faces = ['noto-sans-sc', 'montserrat-bold', 'zpix']
const font = '"Noto Sans SC", "Montserrat", "Zpix", sans-serif'
const themes = {
  instrument: { name: 'Instrument', faces },
  pixel: { name: 'Pixel', faces: ['zpix'], extra: 'image-rendering:pixelated;',
    tokens: { '--odk-font': '"Zpix", monospace', '--odk-radius-card': '0px', '--odk-radius-pill': '0px',
      '--odk-page-marker-active': 'var(--odk-accent-green)' } },
  'border-beam': { name: 'Border Beam', faces },
  'liquid-glass': { name: 'Liquid Glass', faces,
    tokens: { '--odk-radius-card': '32px' } },
}
const systemAppearance = {
  theme: DEFAULT_THEME, name: 'System', faces: ['noto-sans-sc'], extra: 'color-scheme:light dark;',
  tokens: {
    ...SHARED_TOKENS, ...CELL_TOKENS, '--odk-font': 'system-ui, "Noto Sans SC", sans-serif',
    '--odk-primary': 'CanvasText', '--odk-bg': 'Canvas', '--odk-surface': 'Canvas',
    '--odk-elevated': 'ButtonFace', '--odk-button': 'ButtonFace', '--odk-stroke': 'ButtonBorder',
    '--odk-stroke-focus': 'Highlight', '--odk-secondary': 'GrayText', '--odk-secondary-strong': 'GrayText',
    '--odk-accent-blue': 'AccentColor', '--odk-radius-card': '6px',
    '--odk-accent-green': 'light-dark(#16a34a, #22c55e)',
    '--odk-accent-red': 'light-dark(#dc2626, #ef4444)',
  },
}

function createAppearancePlugins() {
  return Object.entries(themes).map(([theme, rule]) => ({
    manifest: { schemaVersion: 1, id: 'odk.theme.' + theme, name: rule.name, version: '1.0.0', kind: 'surface',
      host: 'shell-ui', provides: [{ interface: 'odk:theme/' + theme + '/v1' }], requires: [], permissions: [] },
    appearance: { theme, extra: '', ...rule, faces: [...rule.faces],
      tokens: { ...SHARED_TOKENS, ...CELL_TOKENS, '--odk-font': font, '--odk-radius-card': '36px',
        ...colors.instrument, ...colors[theme], ...rule.tokens } },
  }))
}

function validateAppearanceReplacement(raw) {
  const manifest = validatePluginManifest(raw)
  const allowed = ['schemaVersion', '$schema', 'id', 'name', 'version', 'kind', 'host', 'provides', 'requires', 'permissions', 'appearance']
  const value = manifest.appearance
  if (Object.keys(manifest).some(key => !allowed.includes(key)) || !value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key => !['theme', 'name', 'tokens', 'faces', 'extra'].includes(key))) throw Error('invalid appearance replacement')
  const original = createAppearancePlugins().find(plugin => plugin.manifest.id === manifest.id)
  if (!original || manifest.host !== original.manifest.host || manifest.kind !== original.manifest.kind
    || JSON.stringify(manifest.provides) !== JSON.stringify(original.manifest.provides)
    || manifest.requires.length || manifest.permissions.length
    || value.theme !== original.appearance.theme
    || JSON.stringify(value.faces) !== JSON.stringify(original.appearance.faces) || (value.extra || '') !== original.appearance.extra
    || !value.tokens || typeof value.tokens !== 'object' || Array.isArray(value.tokens)
    || Object.entries(value.tokens).some(([key, color]) => !Object.hasOwn(colors.instrument, key)
      || typeof color !== 'string' || !/^#(?:[a-f0-9]{3}|[a-f0-9]{4}|[a-f0-9]{6}|[a-f0-9]{8})$/i.test(color))) throw Error('invalid appearance replacement contract')
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 128) throw Error('invalid appearance name')
  return manifest
}

function selectAppearancePlugins(replacements = []) {
  if (!Array.isArray(replacements) || replacements.length > 4) throw Error('invalid appearance selections')
  const selected = new Map()
  for (const raw of replacements) {
    const manifest = validateAppearanceReplacement(raw)
    if (selected.has(manifest.id)) throw Error('duplicate appearance selection')
    const original = createAppearancePlugins().find(plugin => plugin.manifest.id === manifest.id)
    selected.set(manifest.id, { manifest, appearance: { ...original.appearance, ...manifest.appearance,
      tokens: { ...original.appearance.tokens, ...manifest.appearance.tokens } } })
  }
  return createAppearancePlugins().map(plugin => selected.get(plugin.manifest.id) || plugin)
}

module.exports = { createAppearancePlugins, validateAppearanceReplacement, selectAppearancePlugins, DEFAULT_THEME, FONTS, systemAppearance }
