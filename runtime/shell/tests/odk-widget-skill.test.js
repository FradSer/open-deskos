const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const RUNTIME_ROOT = path.resolve(__dirname, '..')
const REPOSITORY_ROOT = fs.existsSync(path.join(RUNTIME_ROOT, 'release.json'))
  ? RUNTIME_ROOT
  : path.resolve(RUNTIME_ROOT, '..', '..')
const SKILL_ROOT = path.join(REPOSITORY_ROOT, '.agents', 'skills', 'odk-widget')
const SKILL = path.join(SKILL_ROOT, 'SKILL.md')
const FEATURE = path.join(__dirname, 'features', 'odk-widget-skill.feature')
const REFERENCES = path.join(SKILL_ROOT, 'references')
const IMPLEMENTATION_REFERENCES = ['design', 'verification']
const REVIEW_REFERENCES = ['review']

function section(content, heading) {
  const start = content.indexOf(heading)
  assert.notEqual(start, -1, `missing ${heading}`)
  const next = content.indexOf('\n## ', start + heading.length)
  return content.slice(start, next === -1 ? undefined : next)
}

function markdownFiles(root) {
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(root, entry.name)
    return entry.isDirectory() ? markdownFiles(target) : entry.name.endsWith('.md') ? [target] : []
  })
}

function assertLocalLinksResolve(file) {
  const content = fs.readFileSync(file, 'utf8')
  for (const [, link] of content.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
    if (/^https?:/.test(link)) continue
    const [relative, anchor] = link.split('#')
    const target = relative ? path.resolve(path.dirname(file), relative) : file
    const label = `${path.relative(REPOSITORY_ROOT, file)} → ${link}`
    assert.ok(fs.existsSync(target), `broken link ${label}`)
    const local = path.relative(fs.realpathSync(SKILL_ROOT), fs.realpathSync(target))
    assert.ok(!path.isAbsolute(local) && !local.startsWith('..' + path.sep), `unpackaged link ${label}`)
    if (!anchor) continue
    const headings = [...fs.readFileSync(target, 'utf8').matchAll(/^#+ (.+)$/gm)]
      .map(([, text]) => text.toLowerCase().replace(/[^\w\s-]/g, '').replaceAll(' ', '-'))
    assert.ok(headings.includes(anchor), `broken section ${label}`)
  }
}

test('skill is scoped to Widget and App design-development with explicit surface routing', () => {
  const feature = fs.readFileSync(FEATURE, 'utf8')
  const skill = fs.readFileSync(SKILL, 'utf8')
  const routing = section(skill, '## 1. Route the surface')
  const workflow = section(skill, '## 4. Design-development workflow')
  const verification = section(skill, '## 5. Verification')

  assert.match(feature, /distinguishes trusted built-in plugins from installable user applications/)
  assert.match(feature, /distinguishes display-only Widgets from interactive Apps/)
  assert.match(feature, /does not include Git commit or CM5 deployment operations/)
  assert.match(skill, /MyGo desk on Linux, Windows, macOS and Android/)
  assert.match(routing, /internal\/desk\//)
  assert.match(routing, /internal\/agentui\//)
  assert.match(routing, /assets\/layout\.json/)
  assert.match(routing, /desktop service client or Android host/)
  assert.match(routing, /Desktop packages use opaque frames/)
  assert.match(routing, /docs\/AI_PLUGIN_GUIDE\.md/)
  assert.match(routing, /docs\/USER_APPLICATIONS\.md/)
  assert.match(routing, /Widget.*display-only/s)
  assert.match(routing, /App.*interactive/s)
  assert.match(skill, /Built-in views use the MyGo palette/)
  assert.match(skill, /Installable packages use the documented Appearance Context tokens/)
  assert.match(skill, /Keep the package document canvas transparent/)
  assert.match(skill, /Use the documented `--odk-\*` tokens for text, controls, and inner surfaces/)
  assert.doesNotMatch(skill, /shared-worktree-git/)
  assert.doesNotMatch(skill, /cm5-stage-release/)
  assert.doesNotMatch(skill, /git-agent commit/)
  assert.match(workflow, /BDD-first/)
  assert.match(verification, /pnpm --dir runtime\/shell run geometry/)
  assert.match(verification, /USER_APPLICATIONS\.md#check-desk-readability/)
})

test('Widget and App workflow references every inherited interface discipline', () => {
  const feature = fs.readFileSync(FEATURE, 'utf8')
  const skill = fs.readFileSync(SKILL, 'utf8')
  const implementation = section(skill, '## 4. Design-development workflow')
  const review = section(skill, '## 6. Post-creation interface review')

  assert.match(feature, /covered by consolidated domain guides/)
  assert.match(feature, /without an upstream skill directory/)
  assert.match(feature, /every linked local reference resolves within the skill reference tree/)
  assert.match(feature, /ends at deterministic runtime verification/)
  assert.match(implementation, /Read every linked reference in its assigned phase/)
  assert.match(implementation, /Read linked supporting documents when the selected surface exercises that concern/)
  assert.doesNotMatch(implementation, /references\/review\.md/)
  assert.match(review, /after implementation and required verification are complete/)
  assert.match(review, /Classify introduced regressions separately from pre-existing findings/)
  assert.match(review, /does not commit or deploy/)
  assert.doesNotMatch(skill, /jakubkrehel-skills/)
  assert.equal(fs.existsSync(path.join(REFERENCES, 'jakubkrehel-skills')), false)

  for (const reference of [...IMPLEMENTATION_REFERENCES, ...REVIEW_REFERENCES]) {
    assert.equal(fs.existsSync(path.join(REFERENCES, `${reference}.md`)), true, `missing ${reference}`)
    assert.match(skill, new RegExp(`references/${reference}\\.md`))
  }

  const design = fs.readFileSync(path.join(REFERENCES, 'design.md'), 'utf8')
  const evidence = fs.readFileSync(path.join(REFERENCES, 'verification.md'), 'utf8')
  const reviewGuide = fs.readFileSync(path.join(REFERENCES, 'review.md'), 'utf8')
  for (const domain of ['Information and layout', 'Typography, color, and copy', 'Controls and motion', 'Icons', 'Implementation patterns']) {
    assert.match(design, new RegExp(domain))
  }
  assert.match(design, /accessible names/)
  assert.match(design, /prefers-reduced-motion/)
  assert.match(design, /Pixelarticons/)
  assert.match(design, /Copyright \(c\) 2019 Gerrit Halfmann/)
  assert.match(evidence, /Do not widen tolerance or lower a floor/)
  assert.match(evidence, /In isolated harnesses, do not show foreground windows, steal focus, use production credentials/)
  assert.match(evidence, /fixture pass does not prove live-source recovery or physical input/)
  assert.match(reviewGuide, /read-only by default/)
  assert.match(reviewGuide, /Introduced.*Regression.*Pre-existing/)

  for (const file of markdownFiles(SKILL_ROOT)) assertLocalLinksResolve(file)
})


test('creation workflow retains composition, optional identity, System and custom themes and evidence boundaries', () => {
  const skill = fs.readFileSync(SKILL, 'utf8')
  const design = fs.readFileSync(path.join(REFERENCES, 'design.md'), 'utf8')
  const evidence = fs.readFileSync(path.join(REFERENCES, 'verification.md'), 'utf8')
  const feature = fs.readFileSync(FEATURE, 'utf8')
  assert.match(feature, /Creation preserves the accepted composition and optional headings/)
  assert.match(feature, /Verification separates shared rendering from host acceptance/)
  assert.match(skill, /creation contract/)
  assert.match(section(skill, '## 3. Shape behavior with BDD'), /existing shared Widget harness/)
  assert.match(skill, /normal and replacement paths/)
  assert.match(skill, /title and icon choices per Widget/)
  assert.match(skill, /accessible App name/)
  assert.match(skill, /accepted spans, page order, and the retained Overview/)
  assert.match(skill, /System in light and dark mode/)
  for (const theme of ['Pixel', 'Instrument', 'Border Beam', 'Liquid Glass']) {
    assert.ok(skill.includes(theme) && evidence.includes(theme), theme)
  }
  assert.match(design, /source authority, units, freshness/)
  assert.match(design, /top inset; center the reading within the remaining space/)
  assert.match(design, /Remove the unused header slot/)
  assert.match(design, /Do not prefix every heading with an icon/)
  assert.doesNotMatch(design, /plugins\/(?:clock|almanac)\.js/)
  assert.match(evidence, /Session 0 does not prove interactive Session 1 rendering/)
  assert.match(evidence, /bin\/odk-shell --smoke --screenshot=/)
  assert.match(evidence, /status and navigation icon contrast/)
  assert.match(evidence, /return to System and the next cold start/)
  assert.match(evidence, /actual saved frame/)
  assert.match(evidence, /bounded retries/)
  assert.match(evidence, /Focused repair/)
  assert.match(evidence, /Keep complete-gate failures open/)
})

test('all Widget workflow commands use current Shell scripts and separate fixture evidence', () => {
  const feature = fs.readFileSync(FEATURE, 'utf8')
  assert.match(feature, /every documented pnpm command has a matching script/)
  const { scripts } = JSON.parse(fs.readFileSync(path.join(RUNTIME_ROOT, 'package.json'), 'utf8'))
  const commands = new Set()
  for (const file of markdownFiles(SKILL_ROOT)) {
    const content = fs.readFileSync(file, 'utf8')
    for (const [, command] of content.matchAll(/\x60(pnpm [^\x60\n]+)\x60/g)) {
      const name = command.match(/^pnpm (?:--dir runtime\/shell )?run ([\w:-]+)(?: |$)/)?.[1]
      assert.ok(name && Object.hasOwn(scripts, name), `unknown Shell command ${command}`)
      commands.add(name)
    }
  }
  for (const expected of ['geometry', 'preview:home', 'build', 'smoke', 'test:acceptance']) {
    assert.ok(commands.has(expected), `missing command ${expected}`)
  }
  const evidence = fs.readFileSync(path.join(REFERENCES, 'verification.md'), 'utf8')
  assert.match(evidence, /fixture images of Home, App navigation and the catalog/)
  assert.match(evidence, /label emulator evidence separately/)
  assert.match(evidence, /actual WebView output separately from the native desk/)
})
