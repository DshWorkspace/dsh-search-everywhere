import assert from 'node:assert/strict'
import test from 'node:test'
import { searchProviders, observeContributions } from '../src/providers.js'

test('同名贡献独立执行，卸载使旧目标和未完成查询立即失效', async () => {
  const registry = searchProviders()
  const calls = []
  const delayed = Promise.withResolvers()
  const item = id => ({ id: 'one', label: 'Same', run: () => calls.push(id) })
  const remove = registry.register({ id: 'first', actions: () => [item('A')], models: () => delayed.promise })
  registry.register({ id: 'second', actions: () => [item('B')] })
  const snapshots = []
  const stop = observeContributions(registry.getSnapshot(), { category: 'all' }, data => snapshots.push(data))
  await new Promise(resolve => setImmediate(resolve))
  const { actions } = snapshots.at(-1)
  assert.equal(actions.length, 2)
  assert.notEqual(actions[0].id, actions[1].id)
  remove()
  assert.equal(actions[0].available(), false)
  actions[1].run()
  assert.deepEqual(calls, ['B'])
  delayed.resolve([item('C')])
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(snapshots.at(-1).models, [])
  stop()
})

test('仅加载所需分类，慢请求可取消，失败来源不影响其他候选', async () => {
  const registry = searchProviders()
  let signal
  let requested = false
  registry.register({ id: 'offline', models: () => { throw Error('offline') } })
  registry.register({ id: 'active', actions: () => { requested = true }, models: options => {
    signal = options.signal
    return [{ id: 'active', label: 'available', run() {} }]
  } })
  let result
  const stop = observeContributions(registry.getSnapshot(), { category: 'model' }, data => { result = data })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(result.models[0].label, 'available')
  assert.equal(requested, false)
  assert.equal(result.error, 'offline')
  stop()
  assert.equal(signal.aborted, true)
})
