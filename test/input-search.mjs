import assert from 'node:assert/strict'
import test from 'node:test'
import { searchNativeInputs } from '../src/host.js'
import { inputSources, mergeInputs, searchInputs } from '../src/input-search.js'
import { searchProviders } from '../src/providers.js'

test('原生会话仅搜已授权的用户文本，排除助手、系统注入、子会话及目录外条目', async t => {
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
        const events = [{ type: 'assistant/message' }, event('显存', 'system'), event('显'), event('存')]
        if (id === 'hit') events.push(event('查看显存占用'))
        events.push(event('已替换的显存消息'))
        return { data: { readEvents: async () => events }, cursor: events.length - 1, [Symbol.dispose]() { released.push(id) } }
      },
    },
  }
  const pages = searchNativeInputs(ctx, '显存', ['private', 'child', 'other', 'hit'], t.signal,
    events => ({ nodes: events.slice(0, -1).keys() }))
  assert.deepEqual(await Array.fromAsync(pages), [[{ sessionId: 'hit', snippet: '查看显存占用' }]])
  assert.deepEqual(read, ['other', 'hit'])
  assert.deepEqual(released, read)
})

test('当次会话各自路由，原有排名优先，正文按时间排序并使用最新导航', async t => {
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
  const merged = mergeInputs(matches, [rows[0], { ...rows[2], run }, rows[3]], result.snippets)
  assert.deepEqual(merged.map(row => row.id), ['agent', 'duplicate', 'codex', 'dsh'])
  assert.equal(merged[0].snippet, undefined)
  assert.equal(merged[2].run, run)
  assert.equal(merged[2].snippet, 'hit codex')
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
      state => received.push(...state.snippets.values()))
    if (unload) stop()
    else controller.abort()
    assert.ok(active.aborted)
    gate.resolve()
    await work
    assert.deepEqual(received, [])
  }
})
