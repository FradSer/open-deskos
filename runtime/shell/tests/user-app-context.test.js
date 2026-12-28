'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const FEATURE = fs.readFileSync(path.join(__dirname, 'features', 'user-app-context.feature'), 'utf8')
const runtimeRoot = path.join(__dirname, '..')
const {
  THEMES,
  DEFAULT_THEME,
  FONTS,
  normalizeTheme,
  buildContextStyle,
  contextTokens,
  resolveFont,
  fontResponse,
  tileRadius,
} = require('../src/user-app-context')

test('BDD feature states the appearance contract for packages', () => {
  assert.match(FEATURE, /Feature: Package appearance context/)
  assert.match(FEATURE, /reads the appearance from a data-theme attribute/)
  assert.match(FEATURE, /every theme's tokens are present, so a switch needs no reload/)
  assert.match(FEATURE, /still has no network, no host bindings and no access to other packages/)
})

test('an unknown or missing theme falls back to the base appearance', () => {
  assert.deepEqual(THEMES, ['system', 'instrument', 'pixel', 'border-beam', 'liquid-glass'])
  assert.equal(normalizeTheme('pixel'), 'pixel')
  assert.equal(normalizeTheme('midnight'), DEFAULT_THEME)
  assert.equal(normalizeTheme(undefined), DEFAULT_THEME)
  assert.equal(normalizeTheme(null), DEFAULT_THEME)
})

test('the context offers every appearance, so a switch needs no new document', () => {
  const style = buildContextStyle()
  for (const theme of THEMES) assert.match(style, new RegExp(`\\[data-theme='${theme}'\\]\\{`))
  assert.match(style, /:root\{/)
  assert.match(style, /--odk-primary:#ffffff/)
  assert.match(style, /font-family:var\(--odk-font\)/)
})

test('System uses the host font and native corners without Pixel lettering', () => {
  const tokens = contextTokens()
  assert.match(tokens['--odk-font'], /^system-ui,/)
  assert.doesNotMatch(tokens['--odk-font'], /Zpix|Montserrat/)
  assert.equal(tokens['--odk-radius-card'], '6px')
  assert.equal(tokens['--odk-accent-blue'], 'AccentColor')
  assert.equal(tokens['--odk-accent-green'], 'light-dark(#16a34a, #22c55e)')
  assert.equal(tokens['--odk-accent-red'], 'light-dark(#dc2626, #ef4444)')
  assert.equal(tokens['--odk-primary'], 'CanvasText')
})

test('Pixel has square corners and one font', () => {
  const tokens = contextTokens('pixel')
  assert.equal(tokens['--odk-radius-card'], '0px')
  assert.equal(tokens['--odk-radius-pill'], '0px')
  assert.equal(tokens['--odk-font'], '"Zpix", monospace')
  assert.equal(tokens['--odk-page-marker-active'], 'var(--odk-accent-green)')
  assert.equal(tokens['--odk-primary'], '#ffffff')
  assert.match(buildContextStyle(), /\[data-theme='pixel'\]\{[^}]*image-rendering:pixelated/)
})

test('a package receives the Pixel graphics and a local policy', () => {
  const css = fs.readFileSync(path.join(runtimeRoot, 'src/packages/pixel-graphics.css'), 'utf8')
  assert.ok(buildContextStyle().includes(css))
  const { buildUserAppDocument, USER_APP_CSP } = require('../src/user-app-content')
  const html = buildUserAppDocument('<html><head></head><body><img alt="Artwork"></body></html>')
  assert.match(html, /odkAppearanceGraphics/)
  assert.match(USER_APP_CSP, /connect-src 'none'/)
})

test('instrument and border beam share the default tokens', () => {
  const instrument = contextTokens('instrument')
  const borderBeam = contextTokens('border-beam')
  assert.equal(instrument['--odk-radius-card'], '36px')
  assert.equal(borderBeam['--odk-radius-card'], '36px')
  assert.equal(borderBeam['--odk-font'], instrument['--odk-font'])
  assert.deepEqual(borderBeam, instrument)
})

test('the measured tile radius is passed on, and a bad value is ignored', () => {
  assert.equal(tileRadius('23.04px'), '23.04px')
  assert.equal(tileRadius('  14.4px '), '14.4px')
  assert.equal(tileRadius('0px'), '0px')
  assert.equal(tileRadius('12'), '12px', 'a bare number still becomes a px value')
  for (const rejected of ['px', 'calc(1px)', '999px', '-4px', '', '   ', null, undefined, 'url(javascript:1)']) {
    assert.equal(tileRadius(rejected), null, `${rejected} must not become a radius token`)
  }
  assert.match(buildContextStyle({ radius: '23.04px' }), /:root\{--odk-radius-tile:23\.04px\}/)
  assert.match(buildContextStyle({}), /:root\{--odk-radius-tile:var\(--odk-radius-card\)\}/)
})

test('the appearance faces are resolved inside the release and nowhere else', () => {
  const zpix = resolveFont('zpix', { runtimeRoot })
  assert.equal(zpix.file, path.join(runtimeRoot, 'assets', 'fonts', 'zpix.woff2'))
  assert.equal(zpix.contentType, 'font/woff2')
  for (const font of Object.values(FONTS)) {
    assert.equal(fs.existsSync(path.join(runtimeRoot, font.file)), true, `${font.file} must ship with the runtime`)
  }
  for (const rejected of ['../../etc/passwd', 'zpix/../zpix', 'nope', '', null]) {
    assert.equal(resolveFont(rejected, { runtimeRoot }), null, `${rejected} must not resolve to a file`)
  }
})

test('a package can fetch exactly the faces the context declares', async () => {
  const served = await fontResponse('zpix', { runtimeRoot })
  assert.equal(served.status, 200)
  assert.equal(served.headers.get('Content-Type'), 'font/woff2')
  assert.equal(served.headers.get('X-Content-Type-Options'), 'nosniff')
  assert.equal(served.headers.get('Access-Control-Allow-Origin'), '*', 'a sandboxed frame requests fonts cross-origin')
  assert.equal(served.headers.get('Cross-Origin-Resource-Policy'), 'cross-origin')
  assert.ok((await served.arrayBuffer()).byteLength > 1000)
  assert.equal((await fontResponse('../../etc/passwd', { runtimeRoot })).status, 404)
  assert.equal((await fontResponse('missing', { runtimeRoot })).status, 404)
  assert.equal((await fontResponse('zpix', { runtimeRoot: '/nonexistent-release' })).status, 404)
})

test('every declared face is referenced by at least one appearance', () => {
  const style = buildContextStyle()
  for (const id of Object.keys(FONTS)) {
    assert.ok(style.includes(`url("/font/${id}")`), `${id} must resolve against the package host`)
  }
  assert.match(style, /font-family:"Zpix"/)
  assert.match(style, /font-family:"Montserrat";font-style:normal;font-weight:700/)
  assert.match(style, /font-family:"Noto Sans SC";font-style:normal;font-weight:400/)
})

test('WebView2 maps the package font path and keeps direct connections disabled', () => {
  const file = require.resolve('../src/user-app-content')
  const module = {exports:{}}
  require('node:vm').runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, require: require('node:module').createRequire(file), process: {platform:'win32'},
  })
  const {USER_APP_CSP, buildUserAppDocument} = module.exports
  const base = 'http://app.odk-user-app.localhost/'
  const html = buildUserAppDocument('<p>Clock</p>', {theme:'pixel'})
  assert.ok(USER_APP_CSP.includes(`font-src data: ${base}font/;`))
  assert.ok(USER_APP_CSP.includes("connect-src 'none'"))
  const fonts = [...html.matchAll(/src:url\("([^"]+)"\) format/g)].map(m => new URL(m[1], base+'frame/').href)
  assert.deepEqual(fonts.sort(), Object.keys(FONTS).map(id => base+'font/'+id).sort())
})
