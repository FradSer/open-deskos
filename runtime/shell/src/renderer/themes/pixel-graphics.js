;(function (install) {
  if (typeof module === 'object' && module.exports) module.exports = install
  else install(document)
})(function installAppearanceGraphics(doc) {
  'use strict'

  let sequence = 0
  const regions = new WeakMap()

  function definitions(markup) {
    const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('class', 'odk-pixel-filter-defs')
    svg.setAttribute('width', '0')
    svg.setAttribute('height', '0')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    svg.innerHTML = '<defs>' + markup + '</defs>'
    return svg
  }

  function sampler(id, size, region = '') {
    const radius = size / 2
    return `<filter id="${id}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
      <feFlood x="${radius}" y="${radius}" width="1" height="1" flood-color="white" result="dot"/>
      <feComposite in="dot" in2="dot" operator="in" width="${size}" height="${size}" result="tile"/>
      <feTile in="tile" result="grid"/>
      <feComposite in="SourceGraphic" in2="grid" operator="in" result="samples"/>
      <feMorphology in="samples" operator="dilate" radius="${radius}" result="pixels"/>
      ${region}
    </filter>`
  }

  function addMediaFilters() {
    doc.body.prepend(definitions(sampler('odk-pixel-media', 4) + sampler('odk-pixel-media-compact', 2)))
  }
  if (doc.body) addMediaFilters()
  else doc.addEventListener('DOMContentLoaded', addMediaFilters, { once: true })

  function setRegion(canvas, { x, y, width, height }) {
    if (canvas?.localName !== 'canvas' || canvas.ownerDocument !== doc || !canvas.parentElement
      || ![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return

    let bounds = regions.get(canvas)
    if (!bounds) {
      const id = 'odk-pixel-region-' + (++sequence)
      const svg = definitions(sampler(id, 2, `
        <feFlood result="bounds"/>
        <feComposite in="pixels" in2="bounds" operator="in" result="inside"/>
        <feComposite in="SourceGraphic" in2="bounds" operator="out" result="outside"/>
        <feMerge><feMergeNode in="outside"/><feMergeNode in="inside"/></feMerge>
      `))
      canvas.after(svg)
      canvas.dataset.odkGraphic = 'region'
      canvas.style.setProperty('--odk-graphic-region-filter', 'url(#' + id + ')')
      bounds = svg.querySelector('[result="bounds"]')
      regions.set(canvas, bounds)
    }
    for (const [name, value] of Object.entries({ x, y, width, height })) {
      const length = String(value)
      if (bounds.getAttribute(name) !== length) bounds.setAttribute(name, length)
    }
  }

  doc.defaultView.odkAppearanceGraphics = Object.freeze({ setRegion })
})
