(function (window) {
  'use strict'

  const messages = Object.freeze({
    loading: 'Loading…', live: '', empty: 'No data', stale: 'Data is out of date',
    unavailable: 'Data unavailable', unauthorized: 'Access unavailable', unconfigured: 'Source not configured',
    malformed: 'Invalid data', error: 'Could not read data',
  })
  const aliases = Object.freeze({ syncing: 'loading', expired: 'stale', offline: 'unavailable', disconnected: 'unavailable',
    'needs-auth': 'unauthorized', 'needs-operator-trust': 'unauthorized', forbidden: 'unauthorized' })
  const field = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
  const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  const scalarText = value => typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value) ? String(value) : ''
  const own = (object, key) => Object.hasOwn(object, key) ? object[key] : undefined
  const valueAt = (row, key) => own(row, key)

  function reading(root) {
    root.setAttribute('data-odk-reading', '')
    const status = root.querySelector('[data-odk-status]')
    const measured = root.querySelector('time[data-odk-measured]')
    const metrics = [...root.querySelectorAll('[data-odk-metric]')]
    const details = [...root.querySelectorAll('[data-odk-detail]')]
    if (status && !status.hasAttribute('role')) status.setAttribute('role', 'status')
    function set({ state, values, measuredAt } = {}) {
      const normalized = typeof state === 'string' && (own(aliases, state) || (Object.hasOwn(messages, state) ? state : null))
      const acceptedState = normalized || 'malformed'
      const current = acceptedState === 'live' && !record(values) ? 'malformed' : acceptedState
      const live = current === 'live'
      root.dataset.odkState = current
      if (status) {
        const message = root.getAttribute('data-odk-message-' + current) ?? messages[current]
        if (status.textContent !== message) status.textContent = message
        status.hidden = !message
      }
      for (const node of metrics) {
        const text = live ? scalarText(valueAt(values, node.dataset.odkMetric)) : ''
        if (node.textContent !== text) node.textContent = text
      }
      for (const detail of details) detail.hidden = !live
      if (measured) {
        const date = live && (typeof measuredAt === 'string' || typeof measuredAt === 'number') ? new Date(measuredAt) : null
        if (date && Number.isFinite(date.getTime())) {
          measured.dateTime = date.toISOString()
          measured.textContent = date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })
          measured.hidden = false
        } else {
          measured.removeAttribute('datetime')
          measured.textContent = ''
          measured.hidden = true
        }
      }
    }
    set({ state: 'loading' })
    return Object.freeze({ set })
  }

  function table(root, { columns, searchKeys, defaultSort, label } = {}) {
    if (!Array.isArray(columns) || !columns.length || columns.some(column => !record(column) || typeof column.key !== 'string'
      || !field.test(column.key) || typeof column.label !== 'string' || !column.label.trim()
      || !['text', 'number'].includes(column.type ?? 'text') || ![1, 2, 3].includes(column.priority ?? 1)
      || (column.format !== undefined && typeof column.format !== 'function'))) throw new TypeError('Invalid table columns')
    const definitions = columns.map(column => ({ ...column, type: column.type ?? 'text', priority: column.priority ?? 1 }))
    const columnsByKey = new Map(definitions.map(column => [column.key, column]))
    if (columnsByKey.size !== definitions.length) throw new TypeError('Duplicate table column')
    const keys = searchKeys === undefined ? definitions.map(column => column.key) : searchKeys
    if (!Array.isArray(keys) || keys.some(key => typeof key !== 'string' || !field.test(key))) throw new TypeError('Invalid table search keys')
    if (defaultSort !== undefined && (!record(defaultSort) || !columnsByKey.has(defaultSort.key)
      || !['asc', 'desc'].includes(defaultSort.direction))) throw new TypeError('Invalid table sort')
    const doc = root.ownerDocument
    const create = (name, text) => {
      const node = doc.createElement(name)
      if (text !== undefined) node.textContent = text
      return node
    }
    const title = label || root.getAttribute('aria-label') || 'Data'
    const section = create('section')
    section.setAttribute('data-odk-table', '')
    const controls = create('div')
    controls.className = 'odk-table-controls'
    const filter = create('input')
    filter.className = 'input'
    filter.type = 'search'
    filter.setAttribute('data-odk-filter', '')
    if (keys.length) {
      const filterLabel = create('label', 'Filter rows')
      filterLabel.append(filter)
      controls.append(filterLabel)
    }
    const status = create('p')
    status.setAttribute('data-odk-table-status', '')
    status.setAttribute('role', 'status')
    controls.append(status)
    section.append(controls)
    const region = create('div')
    region.className = 'odk-table-region'
    region.setAttribute('role', 'region')
    region.setAttribute('aria-label', title + ' table')
    region.tabIndex = 0
    const grid = create('table')
    grid.className = 'table'
    grid.setAttribute('aria-label', title)
    const head = create('thead')
    const headers = create('tr')
    const body = create('tbody')
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
    let rows = []
    let unavailable = false
    let sort = defaultSort && { key: defaultSort.key, direction: defaultSort.direction }
    let disposed = false
    const sortable = []
    function mark(cell, column) {
      cell.dataset.odkPriority = String(column.priority)
      cell.dataset.odkType = column.type
    }
    for (const column of definitions) {
      const header = create('th')
      header.scope = 'col'
      mark(header, column)
      const button = create('button', column.label)
      button.className = 'btn'
      button.dataset.variant = 'ghost'
      button.type = 'button'
      button.dataset.odkSort = column.key
      const activate = () => {
        sort = { key: column.key, direction: sort?.key === column.key && sort.direction === 'asc' ? 'desc' : 'asc' }
        render()
      }
      button.addEventListener('click', activate)
      sortable.push({ column, header, button, activate })
      header.append(button)
      headers.append(header)
    }
    head.append(headers)
    grid.append(head, body)
    region.append(grid)
    section.append(region)
    root.append(section)

    function formatCell(row, column) {
      const value = valueAt(row, column.key)
      if ((column.type === 'number' && !Number.isFinite(value)) || value === undefined || value === null) return '—'
      try { return scalarText(column.format ? column.format(value, row) : value) || '—' } catch { return '—' }
    }
    function compare(a, b, column) {
      const left = valueAt(a, column.key), right = valueAt(b, column.key)
      const numeric = column.type === 'number'
      const leftValid = numeric ? Number.isFinite(left) : scalarText(left) !== ''
      const rightValid = numeric ? Number.isFinite(right) : scalarText(right) !== ''
      if (leftValid !== rightValid) return leftValid ? -1 : 1
      if (!leftValid) return 0
      const comparison = numeric ? left - right : collator.compare(scalarText(left), scalarText(right))
      return sort.direction === 'asc' ? comparison : -comparison
    }
    function render() {
      const query = filter.value.trim().toLocaleLowerCase()
      const visible = rows.map((row, index) => ({ row, index })).filter(({ row }) => !query || keys.some(key => {
        const column = columnsByKey.get(key)
        return (column ? formatCell(row, column) : scalarText(valueAt(row, key))).toLocaleLowerCase().includes(query)
      }))
      const column = sort && columnsByKey.get(sort.key)
      if (column) visible.sort((a, b) => compare(a.row, b.row, column) || a.index - b.index)
      const fragment = doc.createDocumentFragment()
      for (const { row, index } of visible) {
        const tr = create('tr')
        tr.dataset.odkRow = String(index)
        for (const definition of definitions) {
          const cell = create('td', formatCell(row, definition))
          mark(cell, definition)
          tr.append(cell)
        }
        fragment.append(tr)
      }
      if (!visible.length) {
        const empty = create('tr'), cell = create('td', unavailable ? messages.unavailable : rows.length ? 'No matching rows' : 'No rows')
        cell.colSpan = definitions.length
        empty.append(cell)
        fragment.append(empty)
      }
      body.replaceChildren(fragment)
      const count = unavailable ? messages.unavailable : visible.length === rows.length ? `${visible.length} ${visible.length === 1 ? 'row' : 'rows'}` : `${visible.length} of ${rows.length} rows`
      if (status.textContent !== count) status.textContent = count
      for (const { column, header, button } of sortable) {
        const direction = sort?.key === column.key ? sort.direction : null
        if (direction) header.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending')
        else header.removeAttribute('aria-sort')
        const text = column.label + (direction === 'asc' ? ' ↑' : direction === 'desc' ? ' ↓' : '')
        if (button.textContent !== text) button.textContent = text
        button.setAttribute('aria-label', `Sort by ${column.label} ${direction === 'asc' ? 'descending' : 'ascending'}`)
      }
    }
    function setRows(next) {
      if (disposed) return
      if (!Array.isArray(next) || next.some(row => !record(row))) throw new TypeError('Invalid table rows')
      rows = [...next]
      unavailable = false
      render()
    }
    filter.addEventListener('input', render)
    render()
    return Object.freeze({ setRows, clear() {
      if (disposed) return
      rows = []
      unavailable = true
      render()
    }, dispose() {
      if (disposed) return
      disposed = true
      rows = []
      filter.removeEventListener('input', render)
      for (const { button, activate } of sortable) button.removeEventListener('click', activate)
      section.remove()
    } })
  }

  window.odkComponents = Object.freeze({ reading, table })
})(window)
