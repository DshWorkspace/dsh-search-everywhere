import { labels } from './labels.js'
import { adjacent } from './navigation.js'
import { focusInput, readConversation } from './reading.js'

const aliases = {
  new: ['新会话', 'new chat'], models: ['换模型', 'model picker'],
  expand: ['打开分组'], collapse: ['收起当前项目'], expandAll: ['全部展开'], collapseAll: ['全部折叠', '收起全部'],
  previousProject: ['上个工作区'], nextProject: ['下个工作区'], previousSession: ['上个对话'], nextSession: ['下个对话'],
  focus: ['输入', '写消息', 'composer'], read: ['阅读', 'read'], bottom: ['到底', '最新消息', 'end'],
  pageUp: ['上滚', '向上滚动'], pageDown: ['下滚', '向下滚动'], previousTurn: ['上一条'], nextTurn: ['下一条'],
}

/** 原生设置页和搜索结果共用的别名。 */
export function terms(key) {
  return [labels.en[key], labels.zh[key], ...aliases[key] ?? []]
}

/** 每次执行直接快捷键时读取当前目标，不能复用上一次打开面板时的会话。 */
export function commands(ctx, getSidebar, recent) {
  function switchProject(data, project) {
    const available = data.sessions.filter(row => row.project === project.id && !row.archived)
    const members = new Map(available.map(row => [row.id, row]))
    const visited = recent.getSnapshot().map(id => members.get(id)).find(Boolean)
    const target = visited ?? available.toSorted((a, b) => b.updatedAt - a.updatedAt)[0]
    data.expand(project.id, true)
    if (target) data.open(target.id)
    else data.startSession(project.id)
  }
  const commands = { focus: () => focusInput(ctx) }
  for (const name of ['read', 'pageUp', 'pageDown', 'previousTurn', 'nextTurn', 'bottom']) {
    commands[name] = () => readConversation(name)
  }
  for (const [prefix, delta] of [['previous', -1], ['next', 1]]) {
    commands[prefix + 'Project'] = () => {
      const data = getSidebar()
      if (!data) return
      const next = adjacent(data.projects, data.project, delta)
      if (next) switchProject(data, next)
    }
    commands[prefix + 'Session'] = () => {
      const data = getSidebar()
      if (!data) return
      const next = adjacent(data.sessions.filter(row => !row.archived), data.current, delta)
      if (next) data.open(next.id)
    }
  }
  for (const [key, value] of [['expand', true], ['collapse', false]]) {
    commands[key] = () => {
      const data = getSidebar()
      if (!data) return
      if (data.project) data.expand(data.project, value)
    }
    commands[key + 'All'] = () => {
      const data = getSidebar()
      if (!data) return
      for (const row of data.projects) data.expand(row.id, value)
    }
  }
  return { commands, switchProject }
}

function action(t, id, run) {
  return { kind: 'action', id, label: t(id), terms: terms(id), run }
}

/** 面板只列举可安全作为查找目标的原生命令，危险操作由具体会话的二级菜单持有。 */
export function actionRows(ctx, t, commands, target) {
  const entries = new Map(ctx.shortcuts.catalog.getSnapshot().map(item => [item.id, item]))
  const rows = [
    { ...action(t, 'new', () => ctx.uiWorkspace.startSession()), shortcut: entries.get('session.new') },
    { ...action(t, 'models'), category: 'model' },
    ...Object.entries(commands).map(([id, run]) => ({
      ...action(t, id, run), shortcut: entries.get('searchEverywhere.' + id),
    })),
  ]
  // rc.2 的菜单执行入口保留命令自己的上下文解析和可用性检查，无需合成键盘事件。
  const registry = ctx.shortcuts.registry
  if (registry?.invoke) {
    for (const id of ['shortcuts.open', 'settings.open', 'session.search', 'workspace.add', 'sidebar.left.toggle',
      'sidebar.right.toggle', 'workspace.files', 'terminal.new']) {
      const item = entries.get(id)
      if (item) rows.push({ kind: 'action', id, label: item.label, terms: item.aliases, shortcut: item,
        run: () => registry.invoke(id, { region: 'page', modal: null, target }) })
    }
  }
  return rows
}

/** 二级项目操作使用原始工作区 ID，即使标题、路径相同也不会串到其他项目。 */
export function projectActions(t, data, project) {
  const { id } = project
  return [
    action(t, 'switchProject', project.run),
    { ...action(t, 'browse'), items: data.sessions.filter(item => item.project === id) },
    action(t, 'newHere', () => { data.expand(id, true); data.startSession(id) }),
    action(t, project.expanded ? 'hide' : 'show', () => data.expand(id, !project.expanded)),
  ]
}

/** 会话菜单使用原生权限、确认和错误处理。关闭菜单时同时释放订阅。 */
export function sessionActions(ctx, t, row) {
  const resolution = ctx.contextMenus.resolve({
    kind: 'session', value: { sessionId: row.id, displayTitle: row.label },
  })
  return {
    resolution,
    rows() {
      const entries = resolution.source.getSnapshot()
        .filter(item => !item.disabled && !item.children && typeof item.label === 'string')
        .map(item => ({ kind: 'action', id: item.id, label: item.label, run: () => resolution.select(item.id) }))
      return row.archived ? entries : [action(t, 'openSession', row.run), ...entries]
    },
  }
}
