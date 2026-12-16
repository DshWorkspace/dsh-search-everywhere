import './paging.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createIndex, initialRows, updateRecent } from '../src/search.js'
import { shiftGesture } from '../src/keyboard.js'
import { sidebarRows, adjacent } from '../src/navigation.js'
import { settingsRows } from '../src/settings.js'
import { modelRows } from '../src/models.js'

test('标题、路径、拼音首字母和多词跨字段搜索，相关结果先于项目命中', () => {
  const items = [
    { label: '普通会话', detail: '模型管理', path: '/home/a/b' },
    { label: '模型配置', detail: '测试', terms: ['switch model'] },
  ]
  const index = createIndex(items)
  assert.deepEqual(index.search('mx'), [items[1], items[0]])
  assert.deepEqual(index.search('模型'), [items[1], items[0]])
  assert.deepEqual(index.search('mXpZ 测试'), [items[1]])
  assert.deepEqual(index.search('SWITCH'), [items[1]])
  assert.deepEqual(index.search('/a/b 普通'), [items[0]])
})

test('切回最近访问的会话，过滤已消失的记录，不因列表更新改变顺序', () => {
  const rows = ['old', 'new', 'else'].map((id, i) => ({ id, kind: 'session', project: i === 2 ? 'b' : 'a' }))
  const history = ['old', 'hidden', 'else']
  const recent = updateRecent(history, 'new')
  assert.deepEqual(recent, ['new', ...history])
  assert.equal(updateRecent(recent, 'new'), recent)
  assert.deepEqual(initialRows(rows, 'new', 'a', recent).map(row => row.id), ['old', 'else'])
  assert.deepEqual(initialRows(rows, 'old', 'a', updateRecent(recent, 'old')).map(row => row.id), ['new', 'else'])
})

test('区分双击与按住、组合、切焦、输入法、终端和模态交互', () => {
  const gesture = shiftGesture()
  const shift = { code: 'ShiftLeft', shift: true }
  const plain = { modal: null, region: 'editable' }
  const press = (at, key = shift, context = plain) => gesture.down({ type: 'keydown', gesture: key, context }, at)
  const tap = (at, ...args) => { press(at, ...args); return gesture.up('ShiftLeft', at + 45) }
  assert.equal(tap(1), false)
  assert.equal(tap(188), true)
  for (const interrupt of [
    time => press(time, { ...shift, code: 'KeyX' }),
    time => press(time, { ...shift, repeat: true }),
    time => press(time, { ...shift, composing: true }),
    time => press(time, shift, { modal: 'settings', region: 'page' }),
    time => press(time, shift, { modal: null, region: 'terminal' }),
    () => gesture.down({ type: 'reset' }),
  ]) {
    tap(1000)
    interrupt(1080)
    assert.equal(tap(1180), false)
    gesture.down({ type: 'reset' })
  }
  press(2000)
  assert.equal(gesture.up('ShiftLeft', 2700), false)
  assert.equal(tap(2800), false)
  assert.equal(tap(4000), false)
})

test('工作区列表沿用 DSH 成员、置顶和手动顺序，折叠不漏项，跳过归档、空白和子会话', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'free']
  const byId = Object.fromEntries(ids.map(id => [id, { id, title: id, retainedBy: {}, updatedAt: 1 }]))
  byId.c.retainedBy.mainView = 1
  byId.d.blank = true
  byId.e.origin = 'subagent'
  const list = { byId, ids, projectionsBySession: {} }
  const workspaces = [
    { workspaceId: 'x', sessionIds: ['c', 'a', 'b', 'd', 'e', 'f'], title: 'X' },
    { workspaceId: 'y', sessionIds: ['g'], title: 'Y' },
  ]
  const rowState = { pinnedSessionIds: ['b'], archivedSessionIds: ['f'], archivedFilter: 'default' }
  const source = { workspaces, list, rowState, groupExpansion: { x: false } }
  const data = sidebarRows(source, ['y', 'x'])
  assert.deepEqual(data.projects.map(row => row.id), ['y', 'x'])
  assert.deepEqual(data.sessions.map(row => row.id), ['g', 'b', 'c', 'a', 'free'])
  assert.equal(data.project, 'x')
  assert.equal(adjacent(data.sessions, 'c', -1).id, 'b')
  assert.equal(adjacent(data.sessions, 'free', 1).id, 'g')
  const flat = sidebarRows({ ...source, sessionIds: ['a', 'f', 'd', 'e', 'free'] }, [])
  assert.deepEqual(flat.sessions.map(row => row.id), ['a', 'free'])
  assert.deepEqual(flat.projects.map(row => row.id), ['x'])
  assert.equal(adjacent(flat.projects, 'x', 1), undefined)
})

test('同名模型保留供应商，选择仅调用当前目录一次，原有选择不重写', async () => {
  const chosen = []
  const state = { current: { model: 'X', provider: 'a' }, groups: ['a', 'b'].map(id => ({
    id, name: id.toUpperCase(), models: [{ id: 'X', name: 'Same' }],
  })) }
  const rows = modelRows(state, value => { chosen.push(value); return { ok: true } })
  assert.notEqual(rows[0].id, rows[1].id)
  await rows[0].run()
  await rows[1].run()
  assert.deepEqual(chosen, [{ model:'X', provider:'b' }])
})

test('未就绪项目预览不可切换，已被来源隐藏的会话在侧栏收起后保持隐藏', () => {
  const rows = ['a', 'b'].map(id => ({id, retainedBy: {}, title: id, updatedAt: 1}))
  const list = { ids: ['a', 'b'], byId: { a: rows[0], b: rows[1] }, projectionsBySession: {} }
  const workspaces = [
    { workspaceId: 'x', sessionIds: ['a', 'b'], title: 'X' },
    { workspaceId: 'loading', sessionIds: [], preview: true, title: 'Pending' },
  ]
  const rowState = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' }
  const data = sidebarRows({ list, workspaces, rowState }, [], { sessions: new Set(['a']), projects: new Set(['x', 'loading']) })
  assert.deepEqual(data.projects.map(row => row.id), ['x'])
  assert.deepEqual(data.sessions.map(row => row.id), ['a'])
})

test('模型目录提交期间不可发起第二次选择，来源拒绝的错误呈现给用户', async () => {
  const state = { groups: [{ id: 'local', models: [{ id: 'one' }] }], status: 'selecting' }
  const fail = () => ({ ok: false, error: { message: 'Session busy' } })
  assert.deepEqual(modelRows(state, fail), [])
  state.status = 'ready'
  await assert.rejects(modelRows(state, fail)[0].run(), /Session busy/)
})

test('最近访问的会话归档后不能成为无查询时的回车目标', () => {
  const archived = { id: 'hidden', kind: 'session', archived: true }
  const active = { id: 'seen', kind: 'session' }
  assert.deepEqual(initialRows([archived, active], 'now', 'x', ['hidden', 'seen']), [active])
})

test('同名页面由真实注册 ID 区分，卸载后旧结果不能误开另一个页面', () => {
  const calls = []
  const pages = [{ id: 'native', label: '模型' }, { id: 'extension', label: '模型' }]
  const sections = { getSnapshot: () => pages }
  const shell = { store: { create: () => ({ actions: { openSection: id => calls.push(id) } }) },
    inject: () => ({ hooks: { sections } }) }
  const registry = new Map([['sidebar.settings', [shell]],
    ['settings.section', pages.map(item => ({ options: item, inject() { assert.fail('检索不能启动页面') } }))]])
  const ctx = { slots: { entries: name => registry.get(name) ?? [] }, get() {} }
  const rows = settingsRows(ctx, key => key)
  assert.equal(rows.length, 2)
  assert.equal(new Set(rows.map(row => row.id)).size, 2)
  assert.equal(new Set(rows.map(row => row.detail)).size, 2, '同名设置页应在结果中区分来源')
  assert.deepEqual(calls, [])
  rows[1].run()
  registry.get('settings.section').pop()
  pages.pop()
  rows[1].run()
  assert.deepEqual(calls, ['extension'])
  registry.delete('sidebar.settings')
  assert.deepEqual(settingsRows(ctx, key => key), [])
})

test('插件管理按类型分发同名官方设置、包和行，不预读配置内容', () => {
  const opened = []
  const ledger = { items: [{ id: 'custom', label: 'Example' }], bundles: new Set(['custom']), rows: new Set(['custom#logs']) }
  const manager = { options: { key: 'plugins' }, inject: () => ({ hooks: { configLedger: { getSnapshot: () => ledger } } }),
    store: { create: () => ({ actions: { setView: view => opened.push(view) } }) } }
  const ctx = { slots: { entries: name => name === 'main' ? [manager] : [] },
    get: () => ({ openItem: id => opened.push('item/' + id), openBundle: id => opened.push('bundle/' + id) }) }
  const rows = settingsRows(ctx, key => key)
  assert.equal(new Set(rows.map(row => row.id)).size, 3)
  assert.deepEqual(opened, [])
  for (const row of rows) row.run()
  assert.deepEqual(opened, ['item/custom', 'bundle/custom', 'bundle/custom', { kind: 'row', name: 'custom', rowId: 'logs' }])
})

test('第三方设置组的条目即使与原生项同名也只索引登记标题，检索不读取插件配置', () => {
  const section = { options: { id: 'general' }, children: { 'settings.general.group': {} } }
  const title = { id: 'general', label: '通用设置' }
  const shell = { store: {}, inject: () => ({ hooks: { sections: { getSnapshot: () => [title] } } }) }
  const slots = new Map([
    ['sidebar.settings', [shell]], ['settings.section', [section]],
    ['settings.general.group', [{ options: { id: 'extension', label: () => '我的扩展' }, children: { 'extension.items': { kind: 'list' } } }]],
    ['extension.items', [{ options: { id: 'permission', label: () => '显示操作提示' },
      inject() { assert.fail('不能在搜索时调用第三方的注入函数') } }]],
  ])
  const entries = name => slots.get(name) ?? []
  const rows = settingsRows({ slots: { entries, entriesOfSlot: entries }, get() {} }, key => key)
  const [option] = createIndex(rows).search('xsczts 扩展')
  assert.equal(option.label, '显示操作提示')
  assert.equal(option.editor, undefined)
})
