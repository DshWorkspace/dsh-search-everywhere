import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createInputIndex } from '../src/input-index/service.js'

async function fixture(t) {
  const dir = await mkdtemp('.runtime/index-')
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}
const row = (id, version = 'one') => ({ id, version })
const collect = async (index, term, ids, signal) => (await Array.fromAsync(index.search(term, ids, signal))).flat()

test('持久化独立发言、空记录和来源隔离，重启后只重读变化版本，完整清单清理删除项', async t => {
  const dir = await fixture(t)
  const old = new AbortController()
  const initial = createInputIndex(dir, old.signal)
  const read = async rows => rows.map(({ id }) => id === 'b' ? [] : ['看看显存', 'GPU'])
  const index = initial.open('one', old.signal, read)
  const rows = [row('a'), row('b'), row('c'), { ...row('d'), durable: false }]
  await index.sync(rows, true)
  const ids = rows.map(r => r.id)
  assert.equal((await collect(index, '显', ids, t.signal)).length, 3)
  assert.deepEqual(await collect(index, '存G', ids, t.signal), [])
  old.abort()
  const next = createInputIndex(dir, t.signal)
  const reads = []
  const source = next.open('one', t.signal, async rows => {
    reads.push(...rows.map(row => row.id))
    return rows.map(() => ['新内容'])
  })
  await source.sync([row('a'), row('b'), row('c', 'new'), rows[3]], true)
  assert.deepEqual(await collect(source, 'gpu', ids, t.signal), [{ sessionId: 'a', snippet: 'GPU' }])
  assert.deepEqual(reads, ['c', 'd'])
  const other = next.open('two', t.signal, async () => [['other']])
  await other.sync([row('a')])
  assert.deepEqual(await collect(other, 'gpu', ids, t.signal), [])
  await source.sync([row('b')], true)
  const db = new DatabaseSync(join(dir, 'inputs.sqlite'), { readOnly: true })
  assert.deepEqual(db.prepare('SELECT id FROM inputs WHERE source=?').all('one').map(r => r.id), ['b'])
  db.close()
})

test('索引升级重读旧版本，重启后恢复角色，助手只返回最优类别且不跨消息', async t => {
  const dir = await fixture(t)
  const open = async (replies, read) => {
    const owner = new AbortController()
    const index = createInputIndex(dir, owner.signal).open('source', owner.signal, read, { replies })
    await index.sync([row('a')], true)
    return { close: () => owner.abort(), find: term => collect(index, term, ['a'], t.signal) }
  }
  const old = await open(false, async () => [['用户显存']])
  assert.deepEqual(await old.find('GPU'), [])
  old.close()
  const current = await open(true, async () => [[{ reply: 'commentary', text: '过程 GPU 显存' },
    { reply: 'final', text: '结果 GPU 显存' }, '用户显存']])
  assert.deepEqual(await current.find('gpu'), [{ sessionId: 'a', reply: 'final' }])
  current.close()
  const next = await open(true, assert.fail)
  assert.deepEqual(await next.find('过程'), [{ sessionId: 'a', reply: 'commentary' }])
  assert.deepEqual(await next.find('结果'), [{ sessionId: 'a', reply: 'final' }])
  assert.deepEqual(await next.find('显存'), [{ sessionId: 'a', snippet: '用户显存' }])
  assert.deepEqual(await next.find('显存结果'), [])
  next.close()
})

test('热命中先到，改词和多个页面复用未完成的读取，版本变化使迟到的结果失效', async t => {
  const gate = Promise.withResolvers()
  const started = Promise.withResolvers()
  let reads = 0
  const index = createInputIndex(undefined, t.signal).open('shared', t.signal, async rows => {
    reads++
    if (rows[0].version === 'slow') {
      started.resolve()
      await gate.promise
    }
    return rows.map(r => ['hit ' + r.version])
  })
  await index.sync([row('a')])
  await collect(index, 'hit', ['a'], t.signal)
  await index.sync([row('b', 'slow')])
  await started.promise
  const abort = new AbortController()
  const first = index.search('hit', ['a', 'b'], abort.signal)
  assert.equal((await first.next()).value[0].sessionId, 'a')
  const wait = first.next()
  const second = collect(index, 'hit', ['b'], t.signal)
  abort.abort()
  await assert.rejects(wait, { name: 'AbortError' })
  await index.sync([row('b', 'new')])
  gate.resolve()
  assert.deepEqual(await second, [{ sessionId: 'b', snippet: 'hit new' }])
  assert.equal(reads, 3)
})

test('损坏的索引可以重建，失败会话可重试', async t => {
  const dir = await fixture(t)
  await writeFile(join(dir, 'inputs.sqlite'), 'not a database')
  let failed = true
  const index = createInputIndex(dir, t.signal).open('a', t.signal, async () => [failed ? undefined : ['恢复']])
  await index.sync([row('a')])
  await assert.rejects(collect(index, '恢复', ['a'], t.signal))
  failed = false
  await index.sync([row('a')])
  assert.equal((await collect(index, '恢复', ['a'], t.signal)).length, 1)
  const db = new DatabaseSync(join(dir, 'inputs.sqlite'), { readOnly: true })
  assert.equal(db.prepare('SELECT count(*) AS count FROM inputs').get().count, 1)
  db.close()
})

test('原生冷会话复用稳定文件身份，拒绝未授权片段，重新检查可见性变化与迟到的授权撤销', async t => {
  const { nativeIndex } = await import('../src/input-index/native.js')
  const dir = await fixture(t)
  const header = { id: 'native', cwd: '/project' }
  const saved = { header, location: { kind: 'jsonl', path: 'fixture' }, revision: 'first' }
  const listeners = {}
  const messages = ['输入显存', '替换后的文本']
  let reads = 0, visible = 0, allowed = true, gate
  const loading = Promise.withResolvers()
  const ctx = {
    on(event, cb) { listeners[event] = cb },
    sessions: { list: () => [], get: () => undefined },
    sessionPersistence: { list: async () => [saved], stat: async () => saved },
    sessionQuery: { async observeSession() {
      reads++
      if (gate) loading.resolve()
      await gate?.promise
      const events = messages.map(text => ({
        type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
      }))
      return { cursor: 1, revision: saved.revision, data: { readEvents: async () => events }, [Symbol.dispose]() {} }
    } },
  }
  const request = { remoteAccess: { allows: () => allowed } }
  function open(signal) {
    const search = nativeIndex(ctx, createInputIndex(dir, signal), signal, () => ({ nodes: [visible] }))
    return term => Array.fromAsync(search(request, term, [header.id], signal))
  }
  const old = new AbortController()
  const initial = open(old.signal)
  assert.equal((await initial('显存'))[0][0].snippet, messages[0])
  old.abort()
  const search = open(t.signal)
  assert.equal((await search('显存')).length, 1)
  assert.equal(reads, 1)
  visible++
  saved.revision = 'changed'
  gate = Promise.withResolvers()
  const next = search('替换')
  await loading.promise
  allowed = false
  gate.resolve()
  assert.deepEqual(await next, [])
  allowed = true
  assert.deepEqual(await search('显存'), [])
  assert.equal((await search('替换'))[0][0].snippet, messages[1])
  assert.equal(reads, 2)
})

test('活动原生会话追加只取新事件，替换时重查当前可见节点', async t => {
  const { nativeIndex } = await import('../src/input-index/native.js')
  const events = []
  const ranges = []
  const listeners = {}
  const session = { id: 'active', header: { id: 'active', cwd: '/project' },
    surface: { nodes: [], contentGeneration: 0 }, get seq() { return events.length } }
  function append(text) {
    const event = { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text }] } }
    session.surface.nodes.push(events.length)
    events.push(event)
    listeners['session/event'](session, event)
  }
  const ctx = {
    on(event, cb) { listeners[event] = cb },
    sessions: { list: () => [session], get: () => session },
    sessionPersistence: { list: async () => [] },
    sessionQuery: { async observeSession() {
      return { cursor: events.length - 1, data: { async readEvents(start, end) {
        ranges.push([start, end])
        return events.slice(start, end)
      } }, [Symbol.dispose]() {} }
    } },
  }
  const search = nativeIndex(ctx, createInputIndex(undefined, t.signal), t.signal, assert.fail)
  const find = term => Array.fromAsync(search({ remoteAccess: { allows: () => true } }, term, [session.id], t.signal))
  append('first')
  assert.equal((await find('first')).length, 1)
  append('second')
  assert.equal((await find('second')).length, 1)
  session.surface.nodes.shift()
  session.surface.contentGeneration++
  listeners['session/event'](session, { type: 'replaced' })
  assert.deepEqual(await find('first'), [])
  assert.deepEqual(ranges, [[0, 1], [1, 2], [0, 2]])
  function reply(text) {
    const event = { type: 'assistant/message', data: { turn: 1, message: { content: [{ type: 'text', text }] } } }
    session.surface.nodes.push(events.length)
    events.push(event)
    listeners['session/event'](session, event)
  }
  reply('checking')
  assert.equal((await find('checking'))[0][0].reply, 'final')
  append('followup')
  assert.equal((await find('followup'))[0][0].snippet, 'followup')
  reply('done')
  assert.equal((await find('checking'))[0][0].reply, 'commentary')
  assert.equal((await find('done'))[0][0].reply, 'final')
  assert.deepEqual(ranges.slice(3), [[2, 3], [3, 4], [4, 5]])
})
