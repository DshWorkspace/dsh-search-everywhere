import './providers.test.mjs'
import './input-search.mjs'
import './paging.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createIndex, initialRows, refreshMatches, updateRecent } from '../src/search.js'
import { keyboardGestures } from '../src/keyboard.js'
import { recentSidebarRows, sidebarRows, adjacent } from '../src/navigation.js'
import { settingsRows } from '../src/settings.js'
import { modelRows } from '../src/models.js'
import { menuActions, sessionBarReveal } from '../src/actions.js'
import { labels } from '../src/labels.js'

test('信息栏定位只接受当前主会话，忽略分栏、未就绪的侧栏、已切换及已撤销的操作', () => {
  let current = 'codex:one'
  let ready = false
  const selection = { getSnapshot: () => ({ sessionId: current }) }
  const phase = { getSnapshot: () => ready ? 'ready' : 'pending' }
  const calls = []
  const action = sessionBarReveal(selection, phase, () => calls.push(current))
  const target = { sessionId: current, embedded: false }
  const embedded = { ...target, embedded: true }
  const { signal } = new AbortController()
  assert.deepEqual(action.observe(target), [selection, phase])
  assert.equal(action.resolve(target), null)
  action.run(target, signal)
  ready = true
  assert.equal(action.resolve(embedded), null)
  action.run(embedded, signal)
  assert.ok(action.resolve(target))
  action.run(target, signal)
  action.run(target, AbortSignal.abort())
  current = 'fixture:one'
  assert.equal(action.resolve(target), null)
  action.run(target, signal)
  assert.deepEqual(calls, ['codex:one'])
})

test('标题、路径、拼音首字母和多词跨字段搜索，相关结果先于项目命中', async () => {
  const items = [
    { label: '普通会话', detail: '模型管理', path: '/home/a/b' },
    { label: '模型配置', detail: '测试', terms: ['switch model'] },
  ]
  const index = await createIndex(items)
  assert.deepEqual(index.search('mx'), [items[1], items[0]])
  assert.deepEqual(index.search('模型'), [items[1], items[0]])
  assert.deepEqual(index.search('mXpZ 测试'), [items[1]])
  assert.deepEqual(index.search('SWITCH'), [items[1]])
  assert.deepEqual(index.search('/a/b 普通'), [items[0]])
})

test('长会话标题不能跨整段拼出查询词，末尾的真实命中仍可找到', async () => {
  const query = 'Checked browser access availability'
  const scattered = 'And verify all imported libraries are built in local independent tests yearly'
  const noise = { kind: 'session', id: 'noise', label: 'Checked browser access. ' + scattered }
  const hit = { kind: 'session', id: 'hit', label: scattered + ' · ' + query }
  const index = await createIndex([noise, hit])
  for (const term of [query, 'availability', 'availability CHECKED']) {
    assert.deepEqual(index.search(term), [hit], term)
  }
  assert.deepEqual((await createIndex([noise])).search(query), [])
})

test('组合搜索逐词限制跳字，保留跨字段和标题后段的紧凑命中', async () => {
  const session = { kind: 'session', detail: 'Codex' }
  const far = { ...session, id: 'far', label: '显示应用程序使用的所有存储占用' }
  const near = { ...session, id: 'near', label: far.label + ' · 显示存储占用' }
  const index = await createIndex([far, near])
  for (const query of ['显存占用 Codex', 'codex 显存', '显存']) {
    assert.deepEqual(index.search(query), [near], query)
  }
})

test('只有项目或操作时，拼音首字母和别名也不能远距离跳字', async () => {
  const project = { kind: 'project', label: '模型在使用时会发生一些变化，配置' }
  const action = { kind: 'action', label: '设置', terms: ['model experimental preview zone'] }
  const near = { kind: 'project', label: '模型与配置' }
  const index = await createIndex([project, action, near])
  assert.deepEqual(index.search('mxpz'), [near])
  assert.deepEqual(index.search('experimental zone'), [action])
})

test('跳字的起点和跨度必须由同一处命中满足，保留驼峰词首和字符归一化', async () => {
  const noise = { label: 'A distant B · xayb' }
  const camel = { label: 'xAyB' }
  const accented = { label: 'Résumé' }
  const index = await createIndex([noise, camel, accented])
  assert.deepEqual(index.search('ＡＢ'), [camel])
  assert.deepEqual(index.search('resme'), [accented])
})

test('会话 ID 可按原文或连续片段查找，支持跨字段组合，不匹配其他类型的内部 ID', async () => {
  const id = '019398dc-41ea-7131-b55b-f762702f15df'
  const session = { kind: 'session', id: 'codex:' + id, label: '索引优化', detail: '开发项目' }
  const other = { ...session, id: 'acp:local:41ea-7131', label: '打包' }
  const index = await createIndex([{ kind: 'project', id, label: '开发项目' }, session, other])
  assert.deepEqual(index.search(id), [session])
  assert.deepEqual(index.search(session.id), [session])
  assert.deepEqual(index.search('41EA-7131'), [other, session])
  assert.deepEqual(index.search('开发项目 41ea 索引'), [session])
  assert.deepEqual(index.search('41ea7131'), [])
})

test('完整 ID、连续标题、ID 前缀、跳字标题依次优先，聚合来源和多词查询沿用同一规则', async () => {
  const session = { kind: 'session', detail: '开发项目' }
  const fuzzy = { ...session, id: 'old', label: '日志 01-a2-7f-3a', updatedAt: 1 }
  const prefix = { ...session, id: 'codex:01a27f3a-1234', label: '诊断展示', updatedAt: 2 }
  const exact = { ...session, id: 'acp:local:01a27f3a', label: '任务记录', updatedAt: 0 }
  const title = { ...session, id: 'new', label: '提交 01a27f3a', updatedAt: 3 }
  const index = await createIndex([fuzzy, prefix, title, exact])
  for (const query of [' 01A27F3A ', '开发项目 01a27f3a']) {
    assert.deepEqual(index.search(query), [exact, title, prefix, fuzzy])
  }
  assert.deepEqual(index.search('codex:01a27f3a'), [prefix])
  assert.deepEqual(index.search('开发项目 01a27f3a 诊断'), [prefix])
})

test('短查询保留项目、拼音和操作别名的连续命中，ID 只允许连续匹配', async () => {
  const project = { kind: 'project', label: '工具 hx' }
  const action = { kind: 'action', label: '操作', terms: ['hx action'] }
  const accented = { kind: 'action', label: 'Résumé' }
  const title = { kind: 'session', id: 'other', label: '会话核心' }
  const prefix = { kind: 'session', id: 'hx-1', label: '诊断' }
  const gap = { kind: 'session', id: 'h-x', label: '其他' }
  const fuzzy = { kind: 'session', id: 'x', label: '活动项目' }
  const other = { kind: 'session', id: 'resume-1', label: '历史' }
  const index = await createIndex([project, prefix, gap, title, fuzzy, action, other, accented])
  assert.deepEqual(index.search('hx'), [action, project, title, prefix, fuzzy])
  assert.deepEqual(index.search('resume'), [accented, other])
})

test('会话标题开头和中间连续命中同分，按更新时间排列，时间相同保留目录顺序', async () => {
  const session = (id, label, updatedAt) => ({ kind: 'session', id, label, updatedAt, detail: '开发项目' })
  const old = session('native', '游戏设计与开发讨论', 1)
  const recent = session('codex:arena', '设计可复现的 LLM 游戏比赛管线', 3)
  const same = session('acp:local:play', '游戏指导', 3)
  const fuzzy = session('other', '游玩戏剧', 4)
  const index = await createIndex([old, recent, same, fuzzy])
  for (const query of ['游戏', '开发项目 游戏', 'yx']) {
    assert.deepEqual(index.search(query), [recent, same, old, fuzzy], query)
  }
})

test('多词在标题和项目间交叉命中时，交换查询词不改变同分会话顺序', async () => {
  const old = { kind: 'session', id: 'old', label: '游戏设计', detail: '开发项目', updatedAt: 1 }
  const recent = { kind: 'session', id: 'recent', label: '新建项目', detail: '游戏开发', updatedAt: 2 }
  const both = { kind: 'session', id: 'both', label: '启动游戏项目', updatedAt: 0 }
  const index = await createIndex([old, recent, both])
  for (const query of ['游戏 项目', '项目 游戏']) {
    assert.deepEqual(index.search(query), [both, recent, old], query)
  }
})

test('标题重排只交换会话位置，保留同名项目、操作和完整 ID 的优先级', async () => {
  const project = { kind: 'project', label: 'Arena' }
  const action = { kind: 'action', label: 'Arena settings' }
  const exact = { kind: 'session', label: 'ＡＲＥＮＡ', id: 'full', updatedAt: 1 }
  const old = { ...exact, label: 'Arena matches', id: 'old', updatedAt: 2 }
  const recent = { ...exact, label: 'Test Arena', id: 'recent', updatedAt: 3 }
  const byId = { ...exact, label: 'Archive', id: 'codex:arena' }
  const index = await createIndex([project, old, recent, exact, byId, action])
  assert.deepEqual(index.search('arena'), [byId, project, exact, recent, action, old])
})

test('完整会话标题优先于其他连续命中，时间相同和空查询保留目录顺序', async () => {
  const rows = [1, 3, 3, 4].map((updatedAt, i) => ({
    kind: 'session', id: 'session-' + i, updatedAt, label: i === 3 ? '其他测试' : '测试',
  }))
  const [old, recent, same, partial] = rows
  const index = await createIndex(Object.freeze(rows))
  assert.deepEqual(index.search('测试'), [recent, same, old, partial])
  assert.deepEqual(index.search('session-'), [partial, recent, same, old])
  assert.deepEqual(index.search('  '), [old, recent, same, partial])
})

test('无标题会话和用原始 ID 作标题的聚合会话均显示未命名，保留各自的导航 ID', async () => {
  const ids = ['native-123', 'codex:thread-456']
  const byId = Object.fromEntries(ids.map(id => [id, { id, displayTitle: id, retainedBy: {}, updatedAt: 1 }]))
  byId[ids[1]].title = 'thread-456'
  const source = {
    list: { ids, byId, projectionsBySession: {} }, untitled: '未命名',
    workspaces: [{ workspaceId: 'p', title: '项目', sessionIds: ids }],
    rowState: { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' },
  }
  for (const { sessions } of [sidebarRows(source, []), recentSidebarRows(source, ids)]) {
    const index = await createIndex(sessions)
    assert.deepEqual(index.search('未命名').map(row => row.id), ids)
    assert.deepEqual(index.search('thread-456').map(row => row.id), [ids[1]])
  }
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

test('只有页面上的单个 / 能聚焦，输入框不可用时保留默认行为', () => {
  const calls = []
  let available = true
  const gesture = keyboardGestures(() => { calls.push('focus'); return available })
  function slash(key = {}, context = {}) {
    gesture.down({
      type: 'keydown', gesture: { code: 'Slash', ...key }, context: { region: 'page', modal: null, ...context },
      consume: () => calls.push('consume'),
    }, 0)
  }
  for (const flag of ['shift', 'alt', 'control', 'meta', 'repeat', 'composing', 'defaultPrevented']) slash({ [flag]: true })
  for (const context of [{ region: 'editable' }, { region: 'terminal' }, { modal: 'settings' },
    { target: { isContentEditable: true } }]) slash({}, context)
  assert.deepEqual(calls, [])
  slash()
  assert.deepEqual(calls, ['focus', 'consume'])
  available = false
  slash()
  assert.deepEqual(calls, ['focus', 'consume', 'focus'])
})

test('区分双击与按住、组合、切焦、输入法、终端和模态交互', () => {
  const gesture = keyboardGestures()
  const shift = { code: 'ShiftLeft', shift: true }
  const plain = { modal: null, region: 'editable' }
  const press = (at, key = shift, context = plain) => gesture.down({ type: 'keydown', gesture: key, context }, at)
  const tap = (at, ...args) => { press(at, ...args); return gesture.up('ShiftLeft', at + 45) }
  assert.equal(tap(1), false)
  assert.equal(tap(188), true)
  for (const interrupt of [
    time => press(time, { ...shift, code: 'KeyX' }),
    time => press(time, { code: 'Slash' }),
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

test('同名项目与会话按目标和原生权限区分，切换菜单状态后使用当前可执行的命令', async () => {
  const selected = []
  const rename = { id: 'session.rename/rename', label: 'Rename' }
  const mark = { id: 'session.read-state/mark', label: 'Mark as unread', icon: { key: 'workspace.markUnread' } }
  const actions = {
    session: [rename, mark, { id: 'session.fork/fork', label: 'Fork session', disabled: true }],
    workspace: [
      { id: 'workspace.rename/rename', label: 'Rename' },
      { id: 'workspace.archiveAllSessions/archiveAllSessions', label: 'Archive all sessions' },
      { id: 'workspace.delete/delete', label: 'Delete workspace' },
    ],
  }
  const ctx = { contextMenus: { resolve: ({ kind, value }) => ({
    source: { getSnapshot: () => actions[kind] },
    select: id => selected.push([value.workspaceId ?? value.sessionId, id]),
  }) } }
  const t = key => labels.zh[key]
  const project = { id: 'p', kind: 'project', label: '示例', path: '/home/projects' }
  const session = { id: 's', kind: 'session', label: '示例', title: '示例' }
  const projectMenu = menuActions(ctx, t, project)
  const sessionMenu = menuActions(ctx, t, session)
  const rows = [...sessionMenu.rows(true), ...projectMenu.rows(true)]
  const index = await createIndex(rows)
  assert.deepEqual(index.search('rename').map(row => row.label), ['重命名当前会话', '重命名当前项目'])
  assert.deepEqual(index.search('示例'), [], '仅搜标题不应带出同名对象的操作')
  assert.deepEqual(index.search('fork'), [])
  assert.deepEqual(projectMenu.rows(false).map(row => row.label), ['Rename'])
  index.search('重命名工作区')[0].select()
  index.search('改名会话')[0].select()
  index.search('标记未读')[0].select()
  actions.session = [{ ...mark, label: 'Mark as read', icon: { key: 'workspace.markRead' } }]
  assert.deepEqual(sessionMenu.rows(true).map(row => row.label), ['将当前会话标为已读'])
  assert.deepEqual(refreshMatches(index.search('标记未读'), sessionMenu.rows(true)), [], '原生菜单复用 ID 后不能执行相反操作')
  assert.deepEqual(selected, [['p', 'workspace.rename/rename'], ['s', 'session.rename/rename'], ['s', 'session.read-state/mark']])

  // 新宿主将改名合入编辑工作区，沿用旧关键词和新菜单的权限、回调。
  const edit = { id: 'workspace.edit/edit', label: 'Edit workspace…' }
  actions.workspace = [edit]
  const current = await createIndex(projectMenu.rows(true))
  const submenu = await createIndex(projectMenu.rows(false))
  assert.equal(current.search('rename')[0].label, '重命名当前项目')
  assert.equal(submenu.search('改名')[0].label, edit.label)
  current.search('edit workspace')[0].select()
  actions.workspace = [{ ...edit, disabled: true }]
  assert.deepEqual(projectMenu.rows(true), [])
  submenu.search('rename')[0].select()
  assert.deepEqual(selected.slice(3), [['p', edit.id]])
})

test('第三方菜单按目标声明分支，多层选择始终经过最新的原生菜单', async () => {
  const selected = []
  const project = { id: 'p', kind: 'project', label: '文档', path: '/docs' }
  const leaf = { id: 'formats/export/web/html', label: '网页' }
  const web = { id: 'formats/export/web', label: '站点', children: [leaf] }
  const branch = { id: 'formats/export', label: '导出', children: [web,
    { id: 'formats/export/pdf', label: 'PDF', disabled: true },
    { id: 'formats/export/remove', label: '清空', danger: true }] }
  const toggle = { id: 'formats/track', label: '开始跟踪' }
  const hidden = { id: 'formats/batch', label: '批量处理', children: [leaf] }
  let items = [branch, toggle, hidden]
  const ctx = { contextMenus: { resolve({ kind, value }) {
    assert.equal(kind, 'workspace')
    assert.equal(value.workspaceId, 'p')
    return { source: { getSnapshot: () => items }, select: id => selected.push(id) }
  } } }
  const lifetime = new AbortController()
  const providers = [{ signal: lifetime.signal, menus: {
    workspace: {
      [branch.id]: () => ({ terms: ['export'] }),
      [toggle.id]: item => ({ currentLabel: item.label + '当前项目' }),
    },
    session: { [hidden.id]: () => ({}) },
  } }]
  const t = key => labels.zh[key]
  const menu = menuActions(ctx, t, project, providers)
  assert.deepEqual(menu.rows(true).map(row => row.label), ['导出', '开始跟踪当前项目'])
  const [entry] = (await createIndex(menu.rows(true))).search('export')
  assert.equal(entry.submenu.target, project)
  assert.equal(entry.select, undefined)
  const first = entry.submenu.menuPath
  const children = menu.rows(false, first)
  assert.deepEqual(children.map(row => row.label), ['站点'])
  const second = children[0].submenu.menuPath
  const [before] = menu.rows(false, second)
  assert.equal(before.label, '网页')
  items = [{ ...branch, children: [{ ...web, disabled: true }] }, { ...toggle, label: '停止跟踪' }]
  before.select()
  assert.deepEqual(menu.rows(false, second), [])
  assert.deepEqual(menu.rows(true).map(row => row.label), ['停止跟踪当前项目'])
  items = [{ ...branch, children: [{ ...web, children: [{ ...leaf, label: '页面' }] }] }]
  const [updated] = menu.rows(false, second)
  assert.equal(updated.label, '页面')
  updated.select()
  lifetime.abort()
  updated.select()
  assert.deepEqual(selected, [leaf.id])
  assert.deepEqual(menu.rows(false, first), [])
  assert.deepEqual(menu.rows(false), [])
})

test('等待新索引时保留命中顺序和最新回调，移除已撤销的候选', async () => {
  const first = { kind: 'action', id: 'a', label: 'Launch', run: () => assert.fail('旧操作已释放') }
  const second = { ...first, id: 'b' }
  const removed = { ...first, id: 'c' }
  const index = await createIndex([first, second, removed])
  const next = { ...first, run: () => 'new' }
  const matches = refreshMatches(index.search('launch'), [second, next, { ...removed, kind: 'model' }])
  assert.deepEqual(matches, [next, second])
  assert.equal(matches[0].run(), 'new')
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

test('第三方设置组的条目即使与原生项同名也只索引登记标题，检索不读取插件配置', async () => {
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
  const [option] = (await createIndex(rows)).search('xsczts 扩展')
  assert.equal(option.label, '显示操作提示')
  assert.equal(option.editor, undefined)
})

test('空查询只保留最近会话、对应项目和有限常用操作，不追加整个目录', () => {
  const rows = Array.from({ length: 2000 }, (_, i) => ({ kind: 'session', id: 's' + i, project: 'p' + i }))
  rows.push(...rows.map(row => ({ kind: 'project', id: row.project })))
  rows.push(...Array.from({ length: 40 }, (_, i) => ({ kind: 'action', id: 'a' + i })))
  const names = initialRows(rows, 's1', 'p1', ['s1', 's9', 's6'], ['a39']).map(item => item.id)
  assert.equal(names[0], 's9')
  assert.ok(names.includes('a39') && names.includes('p6'))
  assert.ok(names.length <= 11)
  assert.ok(!names.includes('p1999') && !names.includes('s1999'))
})

test('从大侧栏恢复最近项时不展开全部摘要，仍遵守来源和归档筛选', () => {
  const ids = Array.from({ length: 2000 }, (_, index) => String(index))
  const reads = new Set()
  const byId = {}
  for (const id of ids) {
    Object.defineProperty(byId, id, { enumerable: true, get() {
      reads.add(id)
      return { id, title: '会话 ' + id, updatedAt: 1, retainedBy: id === '0' ? { mainView: 1 } : {} }
    } })
  }
  const list = { ids, byId, projectionsBySession: {} }
  const rowState = { pinnedSessionIds: [], archivedSessionIds: ['99'], archivedFilter: 'default' }
  const workspace = { workspaceId: 'p', title: '项目', sessionIds: ids }
  const recent = ['0', '99', '140', '1999']
  const data = recentSidebarRows({ list, rowState, workspaces: [workspace] }, recent, {
    sessions: new Set(['0', '99', '1999', '1']), projects: new Set(['p']),
  })
  const rows = initialRows([...data.projects, ...data.sessions], data.current, data.project, recent)
  assert.equal(rows[0].id, '1999')
  assert.deepEqual(rows.map(row => row.id), ['1999', '1', 'p'])
  assert.ok(reads.size < 12, '未访问的远端会话无需加载其摘要')
})

test('切换范围后停止转写旧索引，保留已准备好的拼音供下一次查询复用', async () => {
  const stop = new AbortController()
  const cache = new Map()
  const first = { label: '输入框' }
  const cancel = { get label() { stop.abort(); return '设置' } }
  const old = await createIndex([first, cancel, { label: '其他会话' }], stop.signal, cache)
  assert.equal(old, undefined)
  assert.equal(cache.has('其他会话'), false)
  assert.deepEqual((await createIndex([first], undefined, cache)).search('srk'), [first])
})

test('聚合目录可按来源区分同名会话，来源名不匹配合并项目', async () => {
  const ids = ['one', 'two']
  const byId = Object.fromEntries(ids.map(id => [id, { id, title: '同名', displayTitle: '同名', retainedBy: {}, updatedAt: 1 }]))
  const directory = { sessionSource: id => id === 'one' ? 'Aster' : 'Orchid', workspaceSources: () => ['Aster', 'Orchid'] }
  const data = sidebarRows({
    list: { ids, byId, projectionsBySession: {} }, directory,
    workspaces: [{ workspaceId: 'p', title: '项目', sessionIds: ids }],
    rowState: { pinnedSessionIds: [], archivedSessionIds: ['two'], archivedFilter: 'show' },
  }, [])
  assert.equal(data.projects.length, 1)
  const index = await createIndex([...data.projects, ...data.sessions])
  assert.deepEqual(index.search('Orchid').map(row => row.id), ['two'])
  assert.equal(index.search('Orchid 同名')[0].archived, true)
})

test('聚合项目按名称和路径匹配，不使用隐藏的来源别名', async () => {
  const paths = ['C:/Projects/SKSE/ModernInputSystem', '~/test', 'D:/Projects/StS2Net',
    '~/Projects/CodexLimitationOverlay', '~/Projects/Everything', '~/Projects/BilibiliExtender']
  const workspaces = paths.map(path => ({ workspaceId: path, path, title: path.split('/').at(-1), sessionIds: [] }))
  const { projects } = sidebarRows({
    list: { ids: [], byId: {}, projectionsBySession: {} },
    directory: { workspaceSources: () => ['Codex'] },
    workspaces, rowState: { pinnedSessionIds: [], archivedSessionIds: [] },
  }, [])
  const index = await createIndex(projects)
  assert.deepEqual(index.search('Codex').map(row => row.label), ['CodexLimitationOverlay'])
  assert.deepEqual(index.search('SKSE').map(row => row.label), ['ModernInputSystem'])
  assert.deepEqual(index.search('Codex SKSE'), [])
})
