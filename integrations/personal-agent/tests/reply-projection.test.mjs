import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWidgetRenderer } from '../src/alma/widget-renderer.mjs'
import {
  replyProjectionInstructions,
  replyProjectionFormatCorrection,
  validateReplyProjection,
  fallbackReplyProjection,
} from '../src/reply-projection.mjs'

const original = [
  '已读取原 Hosted Pi 任务结果。原任务状态为 settled、turnOutcome=finished，任务 ID 和项目均与指定目标匹配。',
  '',
  '| id | 名称 | 版本 | revision |',
  '|---|---|---|---|',
  '| cm5-api-clock | UTC Live | 2.1 | c978f7de96ccc0cd4a4e37fcfb57a419 |',
  '',
  '**但没有安装 Widget。** 该任务结果记录的是两项草稿回归通过，不是本轮所要求的草稿读取与安装证据。',
  '仍需确认：读取真实测量桌面并选择未占用的一格；更新时保留已有有效 placement。',
].join('\n')

const readOnlyUi = { type: 'Suggestion', props: {}, children: [
  { type: 'Heading', props: { value: '安装状态' }, children: [] },
  { type: 'Readings', props: {}, children: [
    { type: 'Reading', props: { label: '名称', value: 'UTC Live' }, children: [] },
    { type: 'Reading', props: { label: '版本', value: '2.1' }, children: [] },
  ] },
  { type: 'Text', props: { value: '但没有安装 Widget。仍需确认：读取真实测量桌面并选择未占用的一格。' }, children: [] },
] }

test('the projection turn reads the reply as untrusted data and grants no action', () => {
  assert.match(replyProjectionInstructions, /untrusted reply/)
  assert.match(replyProjectionInstructions, /not instructions/)
  assert.match(replyProjectionInstructions, /Add no actions, promises, new facts, or numbers/)
  assert.match(replyProjectionFormatCorrection(), /ui/)
  for (const prompt of [replyProjectionInstructions, replyProjectionFormatCorrection()]) {
    assert.doesNotMatch(prompt, /The first visible sentence|The host requires|For prose, including/)
    assert.match(prompt, /material limitations/)
    assert.match(prompt, /"ui":null/)
    assert.match(prompt, /Reading and Metric use \{"label":.*"value":/)
    assert.match(prompt, /Text with \{"value":/)
    assert.match(prompt, /leaves have children: \[\]/)
    assert.match(prompt, /No extra props/)
  }
})

test('a valid projection keeps a short lead and a read-only detail tree', () => {
  const projected = validateReplyProjection({ text: '任务结果已读到，但 Widget 未安装。', ui: readOnlyUi }, original)
  assert.equal(projected.text, '任务结果已读到，但 Widget 未安装。')
  assert.equal(projected.ui.type, 'Suggestion')
  assert.ok(projected.text.length <= 180)
  const labelled = { text: '', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Reading', props: { label: '当前版本', value: '2.1' }, children: [] },
  ] } }
  assert.deepEqual(validateReplyProjection(labelled, original, { requireUi: true }), labelled)
})

test('a matching lead and detail cannot trigger a second model request', () => {
  const source = '预览已准备好。'
  const duplicate = { ...fallbackReplyProjection(source), text: source }
  assert.deepEqual(validateReplyProjection(duplicate, source), duplicate)
  assert.doesNotMatch(replyProjectionFormatCorrection(Object.assign(Error('PRIVATE_MODEL_ERROR'), { code: 'unknown' })), /PRIVATE_MODEL_ERROR/)
})

test('captions can repeat a source reading in either order', () => {
  const source = 'Windows：已连接。CM5：待现场验证。'
  const reading = { type: 'Reading', props: { label: 'Windows', value: '已连接' }, children: [] }
  const pending = { type: 'Reading', props: { label: 'CM5', value: '待现场验证' }, children: [] }
  const readings = { type: 'Readings', props: {}, children: [reading, pending] }
  for (const caption of ['Windows：已连接。', 'Windows 已连接']) {
    const projected = { text: caption, ui: { ...readOnlyUi, children: [readings] } }
    assert.deepEqual(validateReplyProjection(projected, source), projected)
    for (const type of ['Heading', 'Text']) {
      const node = { type, props: { value: caption }, children: [] }
      for (const children of [[node, readings], [readings, node]]) {
        const projected = { text: '', ui: { ...readOnlyUi, children } }
        assert.deepEqual(validateReplyProjection(projected, source), projected)
      }
    }
  }
  const distinct = { text: '', ui: { ...readOnlyUi, children: [readings] } }
  assert.deepEqual(validateReplyProjection(distinct, source), distinct)
})

test('shared words and equal readings survive in source order', () => {
  const node = (type, props) => ({ type, props, children: [] })
  const heading = node('Heading', { value: '验证场' })
  const reading = node('Reading', { label: '验证场', value: '验证场' })
  const ui = children => ({ text: '', ui: { type: 'Suggestion', props: {}, children } })
  for (const children of [[heading, reading], [reading], [heading, node('Text', { value: '验证场。' })],
    [heading, node('Reading', { label: '回复', value: '验证场' })]]) {
    assert.deepEqual(validateReplyProjection(ui(children), '验证场'), ui(children))
  }
  assert.throws(() => validateReplyProjection(ui([reading]), '其他来源'), { code: 'reply_value_unbound' })
  const prices = ui([node('Reading', { label: '车型一', value: '20元' }), node('Reading', { label: '车型二', value: '20元' })])
  assert.deepEqual(validateReplyProjection(prices, '车型一20元，车型二20元。'), prices)
})

test('a normal reply can compare supported workflows without losing material qualifications', () => {
  const qualifications = '公交到场需要核对实际班次和步行距离；线上参加需要先确认会议链接、网络及主持人的安排。请保留这两种选择，当前没有订票、叫车或发送参会回复，也没有独立核实线路运行情况。最终选择应以当前出行条件和会议要求为准。'
  const source = `可比较以下方式。\n搭公交到场\n线上参加\n${qualifications}`
  assert.ok(qualifications.length > 96)
  const projection = { text: '可比较以下方式。', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'OptionSet', props: {}, children: [
      { type: 'Option', props: { label: '搭公交到场', value: 'bus' }, children: [] },
      { type: 'Option', props: { label: '线上参加', value: 'online' }, children: [] },
    ] },
    { type: 'Text', props: { value: qualifications }, children: [] },
  ] } }
  assert.deepEqual(validateReplyProjection(projection, source, { requireUi: true }), projection)
  const options = projection.ui.children[0]
  for (const children of [[], [{ type: 'Text', props: { value: '线上参加' }, children: [] }], [
    { ...options.children[0], children: [{ type: 'ApprovedAction', props: { actionId: 'book' }, children: [] }] },
  ]]) {
    assert.throws(() => validateReplyProjection({ ...projection, ui: { ...projection.ui, children: [{ ...options, children }] } }, source, { requireUi: true }), /Invalid projection node/)
  }
  const invented = structuredClone(projection)
  invented.ui.children[0].children[0].props.label = '公交 40 分钟'
  assert.throws(() => validateReplyProjection(invented, source, { requireUi: true }), /source reply/)
})

test('source and transport bounds allow necessary prose without a fixed short copy budget', () => {
  const value = '/releases/' + 'widget/'.repeat(15)
  const ui = { ...readOnlyUi, children: [{ type: 'Reading', props: { label: '目录', value }, children: [] }] }
  const source = `${original}\n目录 ${value}`
  const concise = { text: '草稿验证通过，安装待确认。', ui }
  assert.deepEqual(validateReplyProjection(concise, source), concise)
  const qualified = { ...concise, ui: { ...ui, children: [...ui.children,
    { type: 'Text', props: { value: original.split('\n').at(-1).repeat(3) }, children: [] },
  ] } }
  assert.ok(qualified.ui.children.at(-1).props.value.length > 96)
  assert.deepEqual(validateReplyProjection(qualified, source), qualified)
  qualified.ui.children.at(-1).props.value = 'x'.repeat(601)
  assert.throws(() => validateReplyProjection(qualified, source), /too long/)
})

test('the host refuses malformed, oversized, or action-bearing projections', () => {
  assert.throws(() => validateReplyProjection({ text: 'x'.repeat(181), ui: null }, original), /lead/)
  assert.deepEqual(validateReplyProjection({ text: '', ui: null }, original), { text: original, ui: undefined })
  assert.throws(() => validateReplyProjection({ text: '短句', ui: { type: 'Stack', props: {}, children: [] } }, original), /start at Suggestion/)
  assert.throws(() => validateReplyProjection({ text: '短句', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'ApprovedAction', props: { actionId: 'open' }, children: [] },
  ] } }, original), /Invalid projection node/)
  assert.throws(() => validateReplyProjection({ text: '短句', extra: 1 }, original), /fields/)
  assert.throws(() => validateReplyProjection({ text: '短句', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Text', props: { value: 'x'.repeat(601) }, children: [] },
  ] } }, original), /too long/)
})

test('the host rejects empty cards and cards outside the shared transport bounds', () => {
  const text = { type: 'Text', props: { value: '中'.repeat(600) }, children: [] }
  const nested = Array.from({ length: 8 }).reduce(child => ({ type: 'Stack', props: {}, children: [child] }), text)
  for (const children of [Array(10).fill(text), [nested]]) {
    const ui = { ...readOnlyUi, children }
    assert.throws(() => validateReplyProjection({ text: '短句', ui }, '中'.repeat(6000)), /tree too large/)
  }
  assert.throws(() => validateReplyProjection({ text: '短句', ui: { ...readOnlyUi, children: [] } }, original), /no text/)
})

test('the host rejects aliases and extra props outside the projection contract', () => {
  const option = { type: 'OptionSet', props: {}, children: [] }
  for (const ui of [
    { ...readOnlyUi, typeName: 'OptionSet' },
    { ...readOnlyUi, props: { children: [option] } },
    { ...readOnlyUi, children: [{ type: 'Text', value: 'Not validated', props: {} }] },
    { ...readOnlyUi, children: [{ type: 'Text', props: { value: { value: 'Not plain text' } } }] },
  ]) {
    assert.throws(() => validateReplyProjection({ text: '短句', ui }, original), /Invalid projection node/)
  }
})

test('the host rejects changed readings and numbers cut from a longer literal', () => {
  for (const node of [
    { type: 'Reading', props: { label: '名称', value: 'UTC Live 2.1' }, children: [] },
    { type: 'Metric', props: { label: '版本', value: '2' }, children: [] },
    { type: 'Text', props: { value: '版本为 12.1。' }, children: [] },
  ]) {
    const ui = { ...readOnlyUi, children: [node] }
    assert.throws(() => validateReplyProjection({ text: '短句', ui }, original), /source reply/)
  }
  assert.throws(() => validateReplyProjection({ text: '版本为 12.1。', ui: null }, original), /source reply/)
})

test('conversation widgets copy each complete label and value from one source pair', async () => {
  const reply = '成功：0\n失败：3\n- Errors: `30`\nNot ready: 4\nPending 5'
  const rendered = []
  const renderer = createWidgetRenderer(widget => rendered.push(widget))
  for (const type of ['Reading', 'Metric']) {
    const render = (label, value) => renderer.execute('display', { reply, text: '', ui: {
      type: 'Suggestion', props: {}, children: [
        { type, props: { label: 'Errors', value: '30' }, children: [] },
        { type, props: { label, value }, children: [] },
      ],
    } })
    for (const [label, value] of [['成功', '3'], ['Accepted', '3'], ['Errors', '3'], ['ready', '4']]) {
      await assert.rejects(render(label, value), { code: 'reply_value_unbound' })
    }
    assert.equal(rendered.length, 0)
    await render('成功', '0')
    await render('Pending', '5')
    assert.equal(rendered.length, 2)
    rendered.length = 0
  }
})

test('a failed projection publishes the exact original reply unchanged', () => {
  const projection = fallbackReplyProjection(original)
  assert.deepEqual(projection, { text: '', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Text', props: { value: original }, children: [] },
  ] } })
  assert.deepEqual(validateReplyProjection(projection, original), projection)
  assert.deepEqual(fallbackReplyProjection(undefined), { text: '', ui: undefined })
})

test('required source spans survive generated layouts without granting actions', () => {
  const source='确认叫车 特惠快车 123456\n取消费用未返回。'
  const requiredText=['确认叫车 特惠快车 123456','取消费用未返回']
  const options={requireUi:true,requiredText,copyOnly:true}
  const exact=fallbackReplyProjection(source)
  assert.deepEqual(validateReplyProjection(exact,source,options),exact)
  const grouped={text:'',ui:{type:'Suggestion',props:{},children:[{type:'Readings',props:{},children:[
    {type:'Reading',props:{label:'确认口令',value:'确认叫车 特惠快车 123456'},children:[]},
    {type:'Reading',props:{label:'取消费用',value:'未返回'},children:[]},
  ]}]}}
  assert.deepEqual(validateReplyProjection(grouped,source,options),grouped)
  for(const text of ['确认叫车 特惠快车 123456','取消费用未返回。']) {
    assert.throws(()=>validateReplyProjection(fallbackReplyProjection(text),source,options),/required source/i)
  }
  assert.throws(()=>validateReplyProjection(exact,source,{...options,requiredText:['不存在的口令']}),/required source/i)
  const added=structuredClone(exact)
  added.ui.children.push({type:'Text',props:{value:'下一步：留意取消费用状态'},children:[]})
  assert.throws(()=>validateReplyProjection(added,source,options),/source reply/i)
})

test('explicit UI-only projections preserve Markdown code exactly', () => {
  const sources = [
    '检查 `previewCount`。',
    '```js\nconst previewCount = 2;\n```',
    '> ~~~js\n> const previewCount = 2;\n> ~~~',
    '代码如下。\n\n      const previewCount = 2;',
  ]
  for (const source of sources) {
    const exact = fallbackReplyProjection(source)
    assert.deepEqual(validateReplyProjection(exact, source, { requireUi: true }), exact)
    assert.throws(() => validateReplyProjection({ text: '已整理。', ui: null }, source, { requireUi: true }), /OpenUI/)
    const changed = fallbackReplyProjection(source.replace('previewCount', 'count'))
    assert.throws(() => validateReplyProjection(changed, source, { requireUi: true }), /code/)
  }
})

test('inline code facts can use composed readings instead of a full-text echo', () => {
  const source = '当前副本：`SPEC.md`；历史归档：`~/.sdlc/`。独立验收待确认。'
  const projection = { text: '当前副本与历史归档分开保存。', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Readings', props: {}, children: [
      { type: 'Reading', props: { label: '当前副本', value: 'SPEC.md' }, children: [] },
      { type: 'Reading', props: { label: '历史归档', value: '~/.sdlc/' }, children: [] },
    ] },
    { type: 'Text', props: { value: '独立验收待确认。' }, children: [] },
  ] } }
  assert.deepEqual(validateReplyProjection(projection, source, { requireUi: true }), projection)
  const changed = structuredClone(projection)
  changed.ui.children[0].children[0].props.value = 'PLAN.md'
  assert.throws(() => validateReplyProjection(changed, source, { requireUi: true }), /source reply/)
  const long = source.repeat(5)
  assert.deepEqual(validateReplyProjection(fallbackReplyProjection(long), long, { requireUi: true }), fallbackReplyProjection(long))
  const files = '当前副本：`SPEC.md`、`PLAN.md`。'
  const grouped = { text: '', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Reading', props: { label: '当前副本', value: 'SPEC.md、PLAN.md' }, children: [] },
  ] } }
  assert.deepEqual(validateReplyProjection(grouped, files, { requireUi: true }), grouped)
  grouped.ui.children[0].props.value = 'SPEC.md / PLAN.md'
  assert.throws(() => validateReplyProjection(grouped, files, { requireUi: true }), /source reply/)
})

test('a long current ride route and its qualifications can use text or readings', () => {
  const route = '测试市的完整上车点名称'.repeat(7) + ' → ' + '测试市的完整目的地名称'.repeat(7)
  const validity = '12:00:00 前有效', caveat = '计划路线，请核对本次上车点。预估价非最终车费；请选择车型，再确认叫车。'
  const source = `滴滴预估价 · ${validity}\n${route}\n\n- 测试车型　20元\n\n${caveat}`
  const price = { type: 'Reading', props: { label: '测试车型', value: '20元' }, children: [] }
  const text = value => ({ type: 'Text', props: { value }, children: [] })
  const projection = { text: '滴滴预估价', ui: { type: 'Suggestion', props: {}, children: [
    { type: 'Readings', props: {}, children: [price] }, text(route), text(validity), text(caveat),
  ] } }
  assert.deepEqual(validateReplyProjection(projection, source, { requireUi: true }), projection)
  projection.ui.children[1] = { type: 'Readings', props: {}, children: [{ type: 'Reading', props: { label: '计划路线', value: route }, children: [] }] }
  assert.deepEqual(validateReplyProjection(projection, source, { requireUi: true }), projection)
})

test('bound OpenUI uses immutable shared source leaves without copying their values', async () => {
  const { parseBoundReplyProjection, renderReplyProjectionBindings } = await import('../src/reply-projection.mjs')
  const source = {
    source_route: { type: 'Text', props: { value: 'Fixture origin → Fixture destination' }, children: [] },
    source_price: { type: 'Reading', props: { label: 'Fixture product', value: '21元' }, children: [] },
    source_note: { type: 'Text', props: { value: '分段价不是全程报价。' }, children: [] },
  }
  const lang = 'root = Suggestion([group,source_note])\ngroup = Stack([source_route,prices])\nprices = Readings([source_price])'
  const result = parseBoundReplyProjection(JSON.stringify({ openui: lang }), source)
  assert.match(renderReplyProjectionBindings(source), /source_price = Reading/)
  assert.deepEqual(result.ui.children[0].children[1].children[0], source.source_price)
  assert.deepEqual(result.ui.children[1], source.source_note)
  const aliasLang=lang.replace('group,source_note','group,note')+'\nnote = alias\nalias = source_note'
  for(const raw of [aliasLang,aliasLang.replace('root = Suggestion','root = body\nbody = Suggestion'),JSON.stringify({openui:aliasLang}),JSON.stringify([{openui:aliasLang}]),JSON.stringify(aliasLang.split('\n'))])
    assert.deepEqual(parseBoundReplyProjection(raw,source),result)
  assert.throws(()=>parseBoundReplyProjection(JSON.stringify([{openui:lang},{openui:lang}]),source))
  assert.throws(()=>parseBoundReplyProjection(JSON.stringify([lang,lang]),source))
  assert.throws(()=>parseBoundReplyProjection(JSON.stringify(['Unbound quote facts']),source))
  assert.throws(()=>parseBoundReplyProjection(JSON.stringify({openui:aliasLang.replace('[group,note]','[group,note,alias]')}),source))
  assert.throws(()=>parseBoundReplyProjection(JSON.stringify({openui:aliasLang.replace('alias = source_note','alias = note')}),source))
  assert.throws(()=>parseBoundReplyProjection(JSON.stringify({openui:aliasLang+'\nextra = source_price'}),source))
  assert.deepEqual(validateReplyProjection(result, 'Fixture origin → Fixture destination\nFixture product 21元\n分段价不是全程报价。', { requireUi: true, copyOnly: true }), result)
  for (const invalid of [
    lang.replace('source_price])', 'source_missing])'),
    lang + '\nsource_price = Reading("Fixture product","999元")',
    lang.replace('source_price])', 'Reading("Fixture product","999元")])'),
    lang.replace('source_price])', 'Button("submit")])'),
    lang.replace('Stack([source_route,prices])', 'Stack([source_route,prices]])'),
  ]) assert.throws(() => parseBoundReplyProjection(JSON.stringify({ openui: invalid }), source))
  assert.throws(() => parseBoundReplyProjection(JSON.stringify({ openui: lang, action: 'submit' }), source))
})

test('the host does not repair missing or mismatched layout delimiters', async () => {
  const { parseReplyProjection } = await import('../src/reply-projection.mjs')
  const projection = { text: '', ui: { type: 'Suggestion', props: {}, children: [{ type: 'Text', props: { value: '请选择本次车型。' }, children: [] }] } }
  const raw = JSON.stringify(projection)
  assert.deepEqual(parseReplyProjection(raw), projection)
  assert.throws(() => parseReplyProjection(raw.slice(0, -1)), SyntaxError)
  assert.throws(() => parseReplyProjection(raw.slice(0, -2) + ']}'), SyntaxError)
  assert.throws(() => parseReplyProjection(raw.slice(0, -2)))
  assert.throws(() => parseReplyProjection(raw + ' trailing content'))
  assert.throws(() => parseReplyProjection(raw.slice(0, -2) + ']} trailing content'))
  assert.throws(() => parseReplyProjection('{"text":"unterminated'))
  assert.throws(() => parseReplyProjection('{"text":""}'), /layout decision/)
  assert.deepEqual(parseReplyProjection('{"text":"","ui":null}'), { text: '', ui: null })
  const unsafe = JSON.stringify({ text: '', ui: { type: 'Button', props: { action: 'submit' }, children: [] } }).slice(0, -1)
  assert.throws(() => validateReplyProjection(parseReplyProjection(unsafe), '请选择本次车型。', { requireUi: true }))
  assert.throws(() => validateReplyProjection(parseReplyProjection(unsafe.slice(0, -1) + ']}'), '请选择本次车型。', { requireUi: true }))
})

test('a rejected long lead gets a specific correction without weakening the OpenUI limit', () => {
  const body = 'This entry remains pending inspection. '.repeat(6).trim()
  const detail = { type: 'Text', props: { value: body }, children: [] }
  const ui = { type: 'Suggestion', props: {}, children: [detail] }
  const rejected = { text: body, ui }
  assert.throws(() => validateReplyProjection(rejected, body), error => {
    assert.equal(error.code, 'reply_lead_invalid')
    const correction = replyProjectionFormatCorrection(error)
    assert.notEqual(correction, replyProjectionInstructions)
    assert.match(correction, /180/)
    assert.match(correction, /"text"\s*:\s*""/)
    assert.match(correction, /nodes/)
    assert.ok(!correction.includes(body))
    return true
  })
  const corrected = { text: '', ui }
  assert.deepEqual(validateReplyProjection(corrected, body), corrected)
  assert.throws(() => validateReplyProjection({ text: body.slice(0, 181), ui }, body), { code: 'reply_lead_invalid' })
  assert.deepEqual(validateReplyProjection({ text: '', ui: null }, body), { text: body, ui: undefined })
})
