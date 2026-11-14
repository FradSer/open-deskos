import { randomUUID } from 'node:crypto'

const text = value => typeof value === 'string' && value.trim() && value.length <= 256
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).every(k => keys.includes(k))
export function validRidePreview(p) {
  const place = value => exact(value, ['handle', 'name', 'city', 'address', 'location']) && text(value.handle) && text(value.name) && text(value.city) && typeof value.address === 'string' && value.address.length <= 256 && exact(value.location, ['lng', 'lat']) && Number.isFinite(value.location.lng) && Math.abs(value.location.lng) <= 180 && Number.isFinite(value.location.lat) && Math.abs(value.location.lat) <= 90
  if (!exact(p, ['handle', 'status', 'from', 'to', 'expiresAt', 'measuredAt', 'items', 'sandbox', 'message']) || !['quoted', 'choose_places', 'needs_location'].includes(p.status) || Buffer.byteLength(JSON.stringify(p)) > 16384 || (p.sandbox !== undefined && typeof p.sandbox !== 'boolean')) return false
  if (p.status === 'needs_location' && p.handle === undefined) return typeof p.message === 'string' && p.message.length <= 256
  return text(p.handle) && Number.isFinite(p.expiresAt) && Number.isFinite(Date.parse(p.measuredAt)) && ['from', 'to'].every(k => Array.isArray(p[k]) && p[k].length <= 8 && p[k].every(place)) &&
    (p.items === undefined || (Array.isArray(p.items) && p.items.length > 0 && p.items.length <= 16 && p.items.every(i => exact(i, ['productName', 'productCategory', 'priceText']) && [i.productName, i.productCategory, i.priceText].every(text))))
}
const cityKey = value => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/市$/, '') : ''
/** Read-only discovery shares the reviewed transport, never the transaction's quote or confirmation turn. */
export function createRidePreview({ call, now = Date.now, ttlMs = 120000 }) {
  const previews = new Map()
  function prune() { for (const [id, p] of previews) if (p.expiresAt <= now() || !p.valid()) previews.delete(id) }
  function routeFrom(p, from, to) {
    const start = p.from.find(place => place.handle === from), end = p.to.find(place => place.handle === to)
    if (!start || !end) throw Error('Choose actual returned place handles')
    return { from_lng: String(start.location.lng), from_lat: String(start.location.lat), from_name: start.name, to_lng: String(end.location.lng), to_lat: String(end.location.lat), to_name: end.name }
  }
  return {
    async search({ city, from, to }, signal, valid = () => true) {
      if (![city, from, to].every(text)) throw Error('A city and both place names are required')
      prune()
      if (previews.size >= 16) throw Error('Ride preview limit reached')
      const search = async keywords => {
        signal?.throwIfAborted()
        const results = await call('maps_textsearch', { city, keywords })
        signal?.throwIfAborted()
        if (!valid()) throw Error('Intent changed')
        if (!Array.isArray(results) || results.length > 100) throw Error('Invalid place results')
        return results.filter(p => text(p.display_name) && text(p.city) && cityKey(p.city) === cityKey(city) && Number.isFinite(p.location?.lng) && Math.abs(p.location.lng) <= 180 && Number.isFinite(p.location?.lat) && Math.abs(p.location.lat) <= 90)
          .slice(0, 8).map(p => ({ handle: randomUUID(), name: p.display_name, city: p.city, address: typeof p.address_all === 'string' ? p.address_all.slice(0, 256) : typeof p.address === 'string' ? p.address.slice(0, 256) : '', location: { lng: p.location.lng, lat: p.location.lat } }))
      }
      const starts = await search(from), ends = await search(to)
      const p = { handle: randomUUID(), from: starts, to: ends, expiresAt: now() + ttlMs, valid }
      let items
      if (starts.length === 1 && ends.length === 1) {
        const quote = await call('taxi_estimate', routeFrom(p, starts[0].handle, ends[0].handle))
        signal?.throwIfAborted()
        if (!valid()) throw Error('Intent changed')
        if (!text(quote?.traceId) || !Array.isArray(quote.items) || quote.items.length < 1 || quote.items.length > 16 || !quote.items.every(i => text(i.productName) && text(i.productCategory) && text(i.priceText))) throw Error('Invalid ride estimate')
        items = quote.items.map(({ productName, productCategory, priceText }) => ({ productName, productCategory, priceText }))
      }
      if (!valid()) throw Error('Intent changed')
      const output = { handle: p.handle, status: items ? 'quoted' : starts.length && ends.length ? 'choose_places' : 'needs_location', from: starts, to: ends,
        expiresAt: p.expiresAt, measuredAt: new Date(now()).toISOString(), ...(items ? { items } : {}) }
      if (!validRidePreview(output)) throw Error('Ride preview exceeds the safe projection limits')
      previews.set(p.handle, p)
      return output
    },
    route({ handle, from, to }) {
      prune()
      const p = previews.get(handle)
      if (!p) throw Error('Ride preview expired or changed; search again')
      return routeFrom(p, from, to)
    },
    clear() { previews.clear() },
  }
}

/** Protect current transaction facts without giving presentation any action authority.
 * @param {string} reply
 * @param {{quote?: {expiresAt?: number, route?: {from_name?: string, to_name?: string}} | null, proposal?: {kind?: string, product?: {productName?: string, priceText?: string}} | null, order?: {orderId?: string, statusCode?: string | number} | null}} [snapshot]
 */
export function rideReplyRequiredText(reply, snapshot = undefined) {
  const confirmations = [...reply.matchAll(/确认叫车[\t ]+[^\r\n]{1,64}?[\t ]+\d{6}(?!\d)|确认取消订单[\t ]+\d{6}(?!\d)/g)].map(match => match[0])
  const caveats = reply.split(/[。\n；]/u).map(text => text.trim().replace(/^[-*]\s+/, '')).filter(text =>
    /取消费|费用|车费|预估价|估价|下单结果|取消结果|订单状态|途经点|分段|全程报价/.test(text) && /未|不|无法|未知|不明|可能|只读|非/.test(text))
  const quote = snapshot?.quote
  const values = [...confirmations, ...caveats,
    ...[...reply.matchAll(/\d{2}:\d{2}:\d{2}/g)].map(match => match[0]),
    '沙箱测试，不代表真实车辆或真实行程', snapshot?.order?.orderId,
    ...(String(snapshot?.order?.statusCode) === '7' ? ['已取消'] : []),
    ...(snapshot?.proposal?.kind === 'create' ? [quote?.route?.from_name, quote?.route?.to_name,
      snapshot.proposal.product?.productName, snapshot.proposal.product?.priceText, String(quote?.expiresAt)] : []),
  ]
  return [...new Set(values.filter(value => typeof value === 'string' && value.length > 0 && reply.includes(value)))]
}

export function rideEstimateReply(estimate) {
  if (estimate.status === 'choose_places') return { message: '滴滴找到了多个匹配地点。请在对话中明确起点和终点，再查预估价。' }
  if (estimate.status === 'needs_location') return { message: '滴滴未找到完整路线。请在对话中提供城市、起点和终点，再查预估价。' }
  if (estimate.status !== 'quoted' || !estimate.items?.length) throw Error('Ride estimate unavailable')
  const expiry = new Intl.DateTimeFormat('zh-CN', { timeZone: estimate.timeZone, timeStyle: 'medium' }).format(estimate.expiresAt)
  const label = estimate.sandbox ? '滴滴模拟预估价' : '滴滴预估价'
  const validUntil = `${expiry} 前有效`
  const route=estimate.route ? `${estimate.route.from_name} → ${estimate.route.to_name}` : ''
  const qualification=estimate.orderingUnavailable ? '计划路线，起点位置未核验。只读估价，订单状态未核验；不能据此下单。'
    : estimate.interactive === true && estimate.readOnly !== true ? '计划路线，请核对本次上车点。预估价非最终车费；请选择车型，再确认叫车。'
      : '计划路线，起点位置未核验。只读估价，非最终车费。'
  const notes=[...(route ? [route,validUntil,qualification] : []),...(estimate.sandbox ? ['沙箱测试，不代表真实车辆或真实行程'] : [])]
  const message = [`${label} · ${validUntil}`, ...(route ? [route] : []), '', ...estimate.items.map(({ productName, priceText }) => `- ${productName}　${priceText}`),
    ...(route ? ['',qualification] : []),...(estimate.sandbox ? ['沙箱测试，不代表真实车辆或真实行程'] : [])].join('\n')
  const readings = estimate.items.map(({ productName, priceText }) => ({
    type: 'Reading', props: { label: productName, value: priceText }, children: [],
  }))
  const ui = { type: 'Suggestion', props: {}, children: [{ type: 'Readings', props: {}, children: readings },
    ...notes.map(value=>({type:'Text',props:{value},children:[]}))] }
  return { message, expiresAt: estimate.expiresAt, validUntil, presentation: { text: label, ui } }
}

export function rideQuoteReply(quote) {
  return rideEstimateReply({ ...quote, status: 'quoted', interactive: true, items: quote.items.slice(0, 3), timeZone: 'Asia/Shanghai' })
}
