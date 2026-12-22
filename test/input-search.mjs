import assert from 'node:assert/strict'
import test from 'node:test'
import { searchNativeInputs } from '../src/host.js'
import { inputSources, mergeInputs, searchInputs } from '../src/input-search.js'
import { searchProviders } from '../src/providers.js'
import { continuousMatches, createIndex } from '../src/search.js'

test('原生会话区分可见回复，排除推理、工具内容、系统注入、子会话及目录外条目', async t => {
  const event = (text, kind = 'user') => ({ type: 'user/message', data: { source: { kind }, content: [{ type: 'text', text }] } })
  const read = []
  const released = []
  const ctx = {
    remoteAccess: { allows: ({ id }) => id !== 'private' },
    sessionQuery: {
      listSessions: async () => ['outside', 'private', 'other', 'child', 'hit'].map(id =>
        ({ header: { id, cwd: '/', origin: id === 'child' ? 'subagent' : 'user' } })),
      async observeSession(id) {
        read.push(id)
        const events = [{ type: 'assistant/message', data: { turn: 1, message: { content: [
          { type: 'text', text: '查询显存' }, { type: 'reasoning', text: '私密内容' }, { type: 'tool-call', arguments: '私密内容' },
        ] } } }, event('显存', 'system'), event('显'), event('存')]
        events.push({ type: 'assistant/message', data: { turn: 1, interrupted: true,
          message: { content: [{ type: 'text', text: '私密内容' }] } } })
        if (id === 'hit') events.push(event('查看显存占用'))
        events.push(event('已替换的显存消息'))
        return { data: { readEvents: async () => events }, cursor: events.length - 1, [Symbol.dispose]() { released.push(id) } }
      },
    },
  }
  const pages = searchNativeInputs(ctx, '显存', ['private', 'child', 'other', 'hit'], t.signal,
    events => ({ nodes: events.slice(0, -1).keys() }))
  assert.deepEqual(await Array.fromAsync(pages), [[{ sessionId: 'other', reply: 'commentary' },
    { sessionId: 'hit', snippet: '查看显存占用' }]])
  assert.deepEqual(read, ['other', 'hit'])
  assert.deepEqual(released, read)
  const hidden = searchNativeInputs(ctx, '私密内容', ['other'], t.signal, events => ({ nodes: events.keys() }))
  assert.deepEqual(await Array.fromAsync(hidden), [])
})

test('当次会话各自路由，连续目录命中优先，正文按时间排序并使用最新导航', async t => {
  const providers = searchProviders()
  const rows = ['dsh', 'agent', 'codex', 'duplicate'].map((id, updatedAt) => ({ id, updatedAt, kind: 'session' }))
  const batch = sessions => sessions.map(({ id }) => ({ sessionId: id, snippet: 'hit ' + id }))
  providers.register({ id: 'dsh.inputs', async *userInputs({ sessions }) {
    yield [...batch(sessions), { sessionId: 'codex', snippet: 'wrong source' }]
  } })
  providers.register({ id: 'external', ownsSession: id => id === 'codex' || id === 'agent', async *userInputs({ sessions }) {
    yield batch(sessions)
    yield [{ sessionId: 'codex', snippet: 'duplicate' }]
    throw new Error('unavailable')
  } })
  const groups = inputSources(providers.getSnapshot(), rows)
  assert.deepEqual([...groups.values()].map(items => items.map(row => row.id)), [['dsh', 'duplicate'], ['agent', 'codex']])
  let result
  await searchInputs(groups, 'hit', t.signal, state => { result = state })
  assert.ok(result.failed && !result.loading)
  const run = () => {}
  const matches = [{ id: 'agent', kind: 'action' }, rows[3]]
  const merged = mergeInputs(matches, [rows[0], { ...rows[2], run }, rows[3]], result.hits, new Set(matches))
  assert.deepEqual(merged.map(row => row.id), ['agent', 'duplicate', 'codex', 'dsh'])
  assert.equal(merged[0].snippet, undefined)
  assert.equal(merged[2].run, run)
  assert.equal(merged[2].snippet, 'hit codex')
})

test('连续命中的用户输入排在跳字之前，兼有正文和跳字的会话按输入命中排序', async () => {
  const session = (id, label, updatedAt) => ({ kind: 'session', id, label, updatedAt })
  const title = session('title', '查看显存用量', 1)
  const fuzzy = session('fuzzy', '显示存档', 9)
  const both = session('both', '显示更多存档', 4)
  const target = session('target', '排查 Windows 黑屏重启原因', 6)
  const project = { kind: 'project', id: 'target', label: '显示项目存档' }
  const sessions = [title, fuzzy, both, target]
  const index = await createIndex([...sessions, project])
  const matches = index.search('显存')
  assert.ok(matches.includes(fuzzy) && matches.includes(both) && matches.includes(project))
  const hits = new Map([['both', { snippet: '显存大小' }], ['target', { snippet: '查询显存占用' }], ['title', { snippet: '显存' }]])
  const rows = mergeInputs(matches, sessions, hits, continuousMatches(matches, '显存', new Map()))
  assert.deepEqual(rows.slice(0, 3).map(row => row.id), ['title', 'target', 'both'])
  assert.deepEqual(rows.slice(3), matches.filter(row => row === fuzzy || row === project))
  assert.deepEqual(rows.map(row => row.snippet), ['显存', '查询显存占用', '显存大小', undefined, undefined])
})

test('原话补齐保留完整 ID、标题、ID 前缀与项目跨字段连续命中的优先级', async () => {
  const session = { kind: 'session', detail: '开发项目', updatedAt: 1 }
  const exact = { ...session, id: 'codex:ab', label: '旧会话' }
  const prefix = { ...session, id: 'codex:ab12', label: '另一个会话' }
  const title = { ...session, id: 'title', label: 'ＡＢ 更新' }
  const fuzzy = { ...session, id: 'fuzzy', label: 'A 和 B' }
  const input = { ...session, id: 'message', label: '新会话', updatedAt: 20 }
  const rows = [fuzzy, input, prefix, title, exact]
  const cache = new Map()
  const index = await createIndex(rows, undefined, cache)
  const query = '开发 ab'
  const matches = index.search(query)
  const merged = mergeInputs(matches, rows, new Map([[input.id, { snippet: query }]]), continuousMatches(matches, query, cache))
  assert.deepEqual(merged.map(row => row.id), [exact.id, title.id, prefix.id, input.id, fuzzy.id])
})

test('目录、用户、最终回复、过程、跳字分级，跨批合并按最高等级去重，回复不展示原文', async t => {
  const sessions = ['title', 'user', 'old', 'new', 'process', 'fuzzy'].map((id, updatedAt) => ({ id, updatedAt, kind: 'session' }))
  const provider = { id: 'dsh.inputs', signal: t.signal, async *userInputs({ replies }) {
    assert.equal(replies, true)
    yield sessions.slice(0, -1).map(({ id }) => ({ sessionId: id, reply: 'commentary', snippet: '不要展示' }))
    yield ['user', 'old', 'new'].map(sessionId => ({ sessionId, reply: 'final' }))
    yield [{ sessionId: 'user', snippet: '用户输入' }, { sessionId: 'old', reply: 'commentary' }]
  } }
  let state
  await searchInputs(inputSources([provider], sessions), '输入', t.signal, result => { state = result })
  assert.equal(state.failed, false)
  const [title, , , , process, fuzzy] = sessions
  const rows = mergeInputs([title, fuzzy, process], sessions, state.hits, new Set([title]))
  assert.deepEqual(rows.map(row => row.id), ['title', 'user', 'new', 'old', 'process', 'fuzzy'])
  assert.deepEqual(rows.map(row => row.reply), [undefined, undefined, 'final', 'final', 'commentary', undefined])
  assert.deepEqual(rows.map(row => row.snippet).filter(Boolean), ['用户输入'])
})

test('改词取消与来源卸载均丢弃晚到的命中', async () => {
  for (const unload of [true, false]) {
    const providers = searchProviders()
    const controller = new AbortController()
    const gate = Promise.withResolvers()
    let active
    const stop = providers.register({ id: 'slow', ownsSession: () => true, async *userInputs({ signal }) {
      active = signal
      await gate.promise
      yield [{ sessionId: 'one', snippet: 'late' }]
    } })
    const received = []
    const work = searchInputs(inputSources(providers.getSnapshot(), [{ id: 'one' }]), 'q', controller.signal,
      state => received.push(...state.hits.values()))
    if (unload) stop()
    else controller.abort()
    assert.ok(active.aborted)
    gate.resolve()
    await work
    assert.deepEqual(received, [])
  }
})
