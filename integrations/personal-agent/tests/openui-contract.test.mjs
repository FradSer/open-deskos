import { OPENUI_EXAMPLE, OPENUI_EXAMPLES } from './fixtures/suggestion-examples.mjs'
// OpenUI owns the generation contract, syntax, parser and full UI tree.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  generationSystemPrompt, suggestionPrompt, parseSuggestionDocument, openuiFormatCorrection,
  presentationRules, validateGeneratedBatch,
} from '../src/recommendations/index.mjs'
import { replyProjectionInstructions } from '../src/reply-projection.mjs'
import {
  REGISTERED_PRIMITIVES, EMPTY_DOCUMENT, FULL_TREE_DOCUMENT, FULL_TREE_TYPE_COUNTS,
  componentNames, openuiSuggestion, uiNodes, uiTypes, uiTypeCounts,
} from './openui-fixtures.test.mjs'

test('the library generates the contract and carries host authority rules', () => {
  assert.match(generationSystemPrompt, /openui-lang/i)
  assert.match(generationSystemPrompt, /root = Suggestions\(/)
  assert.ok(generationSystemPrompt.length < 12000, `contract is ${generationSystemPrompt.length} chars`)
  for (const name of REGISTERED_PRIMITIVES) assert.match(generationSystemPrompt, new RegExp(`\\b${name}\\b`), name)
  for (const rule of [
    /Only the host binds approved actions/,
    /Decide which suggestions to offer and in what order/,
    /Preparing a reply draft never sends it/,
    /One recommendation proposes one logical next step/,
    /OptionSet.*read-only.*alternatives/i,
    /Every number the owner can see/i,
    /exactly one Advice/i,
    /Omit a Suggestion.*no current need/i,
    /Compose the card freely/i,
    /Never emit source, timestamp, state or provenance metadata as card text/i,
    /session source on the left and a Reply control on the right/i,
  ]) assert.match(generationSystemPrompt, rule)
  assert.doesNotMatch(generationSystemPrompt, /preview\.items|boundedPreview|generationInstructions/)
  assert.doesNotMatch(generationSystemPrompt, /prefer the host prepare_reply action|requires a suggestion/)
  assert.doesNotMatch(generationSystemPrompt, /Do not add alternative workflows|OptionSet is only for choosing necessary parameters/)
})

test('batch syntax and missing Advice repairs show only the permitted control', () => {
  for (const intentPreview of [true, false]) {
    const topics = [{ id: 'private-topic', intentPreview, actions: [{ id: 'private-action' }] }]
    const correction = openuiFormatCorrection(Object.assign(Error('private-draft'), { code: 'advice_required' }), topics)
    assert.match(correction, /missing.*Advice/i)
    for (const text of [suggestionPrompt(topics), correction]) {
      assert.doesNotMatch(text, /private-(topic|action|draft)/)
      const sample = text.split('\n').find(line => line.startsWith('root = Suggestions([Suggestion('))
      assert.ok(sample, 'complete nonempty syntax example')
      const [item] = parseSuggestionDocument(sample).suggestions
      assert.ok(item.advice && item.evidenceIds.length)
      assert.equal(Boolean(item.actionId), !intentPreview)
      assert.equal(Boolean(item.nextStep), intentPreview)
    }
  }
})

test('an invalid argument count returns only a trusted component signature', () => {
  const draft = 'root = Suggestions([Suggestion([Advice("private-draft"),Row([Badge("value")],"row"),ApprovedAction("test")],"topic","key",["e0"])])'
  assert.throws(() => parseSuggestionDocument(draft), error => {
    const correction = openuiFormatCorrection(error)
    assert.match(correction, /Row\(children: any\[\]\)/)
    assert.doesNotMatch(correction, /private-draft|Badge|test/)
    return true
  })
  const forged = { code: 'component_arguments', component: 'private-draft' }
  assert.doesNotMatch(openuiFormatCorrection(forged), /private-draft/)
})

test('the model sees the same list element types enforced on visible cards', () => {
  assert.match(generationSystemPrompt, /Readings\(children: Reading\[\]\)/)
  assert.match(generationSystemPrompt, /OptionSet\(children: Option\[\]\)/)
  assert.match(generationSystemPrompt, /Suggestions\(children: Suggestion\[\]\)/)
  const readings = 'root = Suggestions([s])\ns = Suggestion([a,r,n],"t","k",["e0"])\na = Advice("Check.")\nr = Readings([m])\nm = Reading("Current","42")\nn = OwnerStep("Review.")'
  assert.equal(parseSuggestionDocument(readings).suggestions.length, 1)
  assert.throws(() => parseSuggestionDocument(readings.replace('m = Reading(', 'm = Metric(')))
})

test('a conditional heartbeat can omit the entire card when the condition is unmet', () => {
  assert.match(generationSystemPrompt, /condition is unmet.*omit the topic/i)
  assert.match(generationSystemPrompt, /no current need.*HEARTBEAT_OK/)
  assert.deepEqual(parseSuggestionDocument('HEARTBEAT_OK'), { suggestions: [] })
})

test('normal replies and proactive suggestions share composition rules and read-only alternatives', () => {
  for (const rule of presentationRules) {
    assert.ok(generationSystemPrompt.includes(rule))
    assert.ok(replyProjectionInstructions.includes(rule))
  }
  assert.doesNotMatch(replyProjectionInstructions, /two to four Reading|under 72|under 96/)
  const topic = { id: 'meeting', actions: [{ id: 'open', label: '查看会议' }], evidence: [
    { id: 'e0', value: '公交到场约34分钟；也可线上参加。会议链接待确认。' },
  ] }
  const document = `root = Suggestions([s])
s = Suggestion([a, choices, caveat, action],"meeting","compare",["e0"])
a = Advice("参会方式可以比较。")
choices = OptionSet([bus, online])
bus = Option("搭公交到场 · 34分钟","bus")
online = Option("线上参加","online")
caveat = Text("会议链接待确认。")
action = ApprovedAction("open")`
  const raw = parseSuggestionDocument(document)
  const [candidate] = validateGeneratedBatch(raw, [topic], 1)
  assert.deepEqual(uiTypes(candidate.ui).filter(type => type === 'ApprovedAction' || type === 'OwnerStep'), ['ApprovedAction'])
  assert.equal(uiTypes(candidate.ui).filter(type => type === 'Option').length, 2)
  for (const invalid of [document.replace('34分钟', '40分钟'), document.replace('"open")', '"book")')]) {
    assert.throws(() => validateGeneratedBatch(parseSuggestionDocument(invalid), [topic], 1))
  }
  for (const invalid of [
    document.replace('OptionSet([bus, online])', 'OptionSet([])'),
    document.replace('OptionSet([bus, online])', 'OptionSet([bus, online, action])').replace('[a, choices, caveat, action]', '[a, choices, caveat]'),
    document.replace('[a, choices, caveat, action]', '[a, bus, online, caveat, action]').replace('choices = OptionSet([bus, online])\n', ''),
  ]) assert.throws(() => parseSuggestionDocument(invalid))
})

test('the generated prompt distinguishes read-only Intent steps from approved actions', () => {
  assert.match(generationSystemPrompt, /intentPreview.*true.*exactly one OwnerStep/i)
  assert.match(generationSystemPrompt, /intentPreview.*true.*no ApprovedAction/i)
  assert.match(generationSystemPrompt, /ordinary topic.*exactly one ApprovedAction/i)
  assert.match(generationSystemPrompt, /intentConditionMet.*host has verified the owner condition.*omit the suggestion/i)
  assert.match(generationSystemPrompt, /threshold.*approved observation/i)
  const readOnly = OPENUI_EXAMPLES.map(example => parseSuggestionDocument(example).suggestions[0])
    .find(suggestion => suggestion.nextStep && !suggestion.actionId)
  assert.ok(readOnly, 'the fixtures include a complete read-only example')
  assert.equal(uiTypes(readOnly.ui).filter(type => type === 'OwnerStep').length, 1)
  assert.equal(uiTypes(readOnly.ui).includes('ApprovedAction'), false)
})

test('the commute example compares the two values without a repeated status or heading', () => {
  const names = componentNames(OPENUI_EXAMPLE)
  assert.ok(names.every(name => REGISTERED_PRIMITIVES.includes(name)))
  const { suggestions } = parseSuggestionDocument(OPENUI_EXAMPLE)
  assert.equal(suggestions.length, 1)
  const [s] = suggestions
  assert.ok(s.topicId && s.key && s.advice)
  assert.ok(Array.isArray(s.evidenceIds) && s.evidenceIds.length > 0)
  assert.ok(s.actionId || s.nextStep)
  assert.equal(s.ui.type, 'Suggestion')
  assert.deepEqual(uiTypes(s.ui), ['Suggestion', 'Advice', 'Readings', 'Reading', 'Reading', 'ApprovedAction'])
  assert.deepEqual(JSON.parse(JSON.stringify(s.ui)), s.ui, 'the UI tree is plain JSON')
  assert.equal(Object.hasOwn(s, 'preview'), false)
})

test('the parsed ui keeps every emitted component node', () => {
  const inline = parseSuggestionDocument(FULL_TREE_DOCUMENT.replace('Stack([text1, row1, options1])', 'Stack([text1, row1, options1],"inline")'))
  assert.equal(uiNodes(inline.suggestions[0].ui).find(node => node.type === 'Stack').props.direction, 'inline')
  const { suggestions } = parseSuggestionDocument(FULL_TREE_DOCUMENT)
  assert.equal(suggestions.length, 1)
  const [s] = suggestions
  assert.equal(s.topicId, 'commute-anomaly')
  assert.equal(s.key, 'k-full')
  assert.equal(s.advice, '通勤比平时多了28分钟。')
  assert.deepEqual(s.evidenceIds, ['e0', 'e1'])
  assert.equal(s.actionId, 'open')
  assert.equal(Object.hasOwn(s, 'preview'), false)
  assert.equal(s.ui.type, 'Suggestion')
  assert.deepEqual(uiTypeCounts(s.ui), FULL_TREE_TYPE_COUNTS, 'no emitted component is dropped')
  assert.deepEqual(JSON.parse(JSON.stringify(s.ui)), s.ui, 'the UI tree is serialisable over IPC')
  assert.equal(JSON.stringify(s.ui).includes('"items"'), false, 'the tree is never collapsed to preview items')
  for (const type of ['Heading', 'Badge', 'Divider']) {
    const node = uiNodes(s.ui).find(candidate => candidate.type === type)
    assert.ok(node, `${type} survives parsing into ui`)
    assert.equal(typeof node.props, 'object')
  }
  const heading = uiNodes(s.ui).find(node => node.type === 'Heading')
  const badge = uiNodes(s.ui).find(node => node.type === 'Badge')
  const options = uiNodes(s.ui).filter(node => node.type === 'Option')
  assert.equal(heading.props.value, '通勤观察')
  assert.equal(badge.props.value, '需要留意')
  assert.deepEqual(options.map(node => node.props.value), ['open', 'later'])
})

test('a document with no current need yields no candidates', () => {
  assert.deepEqual(parseSuggestionDocument(EMPTY_DOCUMENT), { suggestions: [] })
})

test('an Intent preview carries a read-only OwnerStep and its UI node', () => {
  const s = openuiSuggestion({
    topicId: 'ride', key: 'k-ride', advice: '查看行程候选。', nextStep: '选择起终点。', evidenceIds: ['e3'],
  })
  assert.equal(s.nextStep, '选择起终点。')
  assert.equal(Object.hasOwn(s, 'actionId'), false)
  assert.ok(uiTypes(s.ui).includes('OwnerStep'))
  assert.equal(uiTypes(s.ui).includes('ApprovedAction'), false)
  assert.deepEqual(JSON.parse(JSON.stringify(s.ui)), s.ui)
})

test('malformed documents are rejected before judgment', () => {
  for (const doc of [
    'root = NotAComponent([])',
    'root = Suggestions([ghost])',
    'root = Suggestions([s1])\ns1 = Suggestion([b1],"t","k",["e0"])\nb1 = ApprovedAction("open")',
    'root = Suggestions([s1])\ns1 = Suggestion([a1],"t","k",[])\na1 = Advice("变了。")',
    'root = Suggestions([])\nh1 = Heading("orphaned")',
    '',
  ]) assert.throws(() => parseSuggestionDocument(doc), undefined, doc.slice(0, 48))
})

test('the correction uses only the control types from this batch', () => {
  const data = { id: 'PRIVATE', actions: [{ id: 'PRIVATE' }] }
  const preview = { id: 'PRIVATE', intentPreview: true }
  const correction = topics => openuiFormatCorrection(Error('INTERNAL'), topics)
  assert.match(correction([data]), /exactly one ApprovedAction/i)
  assert.match(correction([preview]), /exactly one OwnerStep/i)
  assert.match(correction([preview, data]), /intentPreview/)
  for (const topics of [[preview], [data], [preview, data]]) {
    assert.doesNotMatch(correction(topics), /PRIVATE|INTERNAL/)
  }
})

test('the format correction never echoes private model output', () => {
  const secret = 'PRIVATE_MODEL_OUTPUT_2b6f'
  const text = openuiFormatCorrection(new Error(secret))
  assert.ok(!text.includes(secret))
  assert.ok(text.length < 2000, `correction is ${text.length} chars`)
  assert.match(text, /root = Suggestions\(/)
  assert.ok(componentNames(text).length > 0, 'the correction supplies one valid OpenUI document')
})

test('reply draft documents reuse shared primitives and return only an unsent notice and draft paragraphs', async () => {
  const { parseReplyDraftDocument, replyDraftSystemPrompt } = await import('../src/recommendations/index.mjs')
  const doc = [
    'root = Suggestions([s1])',
    's1 = Suggestion([a1,h1,stack1],"reply-draft","reply-draft",["source"])',
    'a1 = Advice("unsent")',
    'h1 = Heading("回复内容")',
    'stack1 = Stack([t1,row1,d1])',
    't1 = Text("您好，感谢邀请。")',
    'row1 = Row([t2])',
    't2 = Text("这个时间方便，期待交流。")',
    'd1 = Divider()',
  ].join('\n')
  assert.equal(typeof parseReplyDraftDocument, 'function')
  assert.match(replyDraftSystemPrompt, /no tools|zero tools/i)
  assert.match(replyDraftSystemPrompt, /reply-draft/)
  assert.doesNotMatch(replyDraftSystemPrompt, /simplified Chinese|回复草稿/i)
  assert.match(replyDraftSystemPrompt, /Advice\("unsent"\)/)
  const sample = replyDraftSystemPrompt.split('\n').find(line => line.startsWith('root = Suggestions([Suggestion('))
  assert.ok(sample)
  assert.match(parseReplyDraftDocument(sample, 'en').text, /^Unsent draft\./)
  assert.deepEqual(parseReplyDraftDocument(doc, 'zh-CN'), { text: '回复草稿，尚未发送。\n\n您好，感谢邀请。\n\n这个时间方便，期待交流。' })
  assert.match(parseReplyDraftDocument(doc, 'en-US').text, /^Unsent draft\.\n\n/)
  assert.throws(() => parseReplyDraftDocument(doc.replace('unsent', 'Draft not sent. Already sent.')))
  const extraTextNames = Array.from({ length: 6 }, (_, i) => 'extra' + i)
  const eightParagraphs = doc.replace('a1,h1,stack1', 'a1,h1,stack1,' + extraTextNames.join(','))
    + '\n' + extraTextNames.map(name => name + ' = Text("感谢。")').join('\n')
  assert.equal(parseReplyDraftDocument(eightParagraphs).text.split('\n\n').length, 9)
  assert.throws(() => parseReplyDraftDocument(eightParagraphs.replace('a1,h1,stack1', 'a1,h1,stack1,ninth') + '\nninth = Text("再见。")'))
  for (const forbidden of ['ApprovedAction("send")', 'OwnerStep("Send")', 'Option("Send","send")', 'OptionSet([])',
    'Reading("State","Ready")', 'Readings([r1])', 'Metric("Count","1")', 'Badge("Ready")']) {
    const invalid = doc.replace('a1,h1,stack1', 'a1,h1,stack1,bad').replace('d1 = Divider()', 'd1 = Divider()\nbad = ' + forbidden + (forbidden.startsWith('Readings') ? '\nr1 = Reading("State","Ready")' : ''))
    assert.throws(() => parseReplyDraftDocument(invalid), undefined, forbidden)
  }
  for (const invalid of [
    doc.replace('["source"]', '["another"]'),
    doc.replace('"reply-draft","reply-draft"', '"other","reply-draft"'),
    doc.replace('您好，感谢邀请。', '   '),
    doc.replace('您好，感谢邀请。', 'sourceSnapshot: private-origin'),
    doc.replace('您好，感谢邀请。', 'x'.repeat(4000)),
    doc.replace('unsent', '已发送回复。'),
    doc.replace('Suggestions([s1])', 'Suggestions([s1,s1])'),
    doc.replace('a1,h1,stack1', 'a1,h1').replace(/stack1 = [\s\S]*/, ''),
    doc.replace('a1,h1,stack1', 'a1,h1,stack1,a2') + '\na2 = Advice("未发送草稿。")',
    doc.replace('a1,h1,stack1', 'a1,h1,stack1,s2') + '\ns2 = Suggestion([],"reply-draft","reply-draft",["source"])',
  ]) assert.throws(() => parseReplyDraftDocument(invalid))
})

test('the generation request carries the component contract without a domain plan or a sample action', () => {
  assert.doesNotMatch(generationSystemPrompt, /commute-anomaly|release-pipeline|intent-training|intent-review|commitment-guard|compactDetails|查看预估价|pending reply is a neutral status/)
  assert.match(generationSystemPrompt, /requiredEvidenceIds/)
  assert.doesNotMatch(openuiFormatCorrection({ code: 'compact_estimate_step' }), /route|查看预估价|compactDetails/)
})
