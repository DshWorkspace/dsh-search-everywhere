import { labels } from './labels.js'
import { adjacent } from './navigation.js'
import { focusInput, readConversation } from './reading.js'

const aliases = {
  new: ['新会话', 'new chat'], models: ['换模型', 'model picker'],
  reveal: ['定位', '侧栏', '侧边栏', '定位当前会话', 'Select In', 'Reveal in Sidebar'],
  expand: ['打开分组'], collapse: ['收起当前项目'], expandAll: ['全部展开'], collapseAll: ['全部折叠', '收起全部'],
  previousProject: ['上个工作区'], nextProject: ['下个工作区'], previousSession: ['上个对话'], nextSession: ['下个对话'],
  renameSession: ['改名会话', '会话改名', '重命名会话', 'rename session'],
  pinSession: ['置顶会话', 'pin session'], unpinSession: ['取消置顶会话', 'unpin session'],
  archiveSession: ['归档会话', 'archive session'], unarchiveSession: ['取消归档会话', '恢复会话', 'unarchive session'],
  copySessionId: ['复制 ID', '复制会话 ID', '复制Session ID', 'copy session id', 'sessionid'],
  markRead: ['标记已读', '标为已读', 'mark as read'], markUnread: ['标记未读', '标为未读', 'mark as unread'],
  forkSession: ['分叉会话', 'fork session'],
  renameProject: ['项目改名', '改名项目', '重命名项目', '工作区改名', '重命名工作区', 'rename workspace'],
  pinProject: ['置顶项目', '置顶工作区', 'pin workspace'], unpinProject: ['取消置顶项目', '取消置顶工作区', 'unpin workspace'],
  focus: ['输入', '写消息', 'composer'], read: ['阅读', 'read'], bottom: ['到底', '最新消息', 'end'],
  pageUp: ['上滚', '向上滚动'], pageDown: ['下滚', '向下滚动'], previousTurn: ['上一条'], nextTurn: ['下一条'],
}

/** 原生设置页和搜索结果共用的别名。 */
export function terms(key) {
  return [labels.en[key], labels.zh[key], ...aliases[key] ?? []]
}

/** 每次执行直接快捷键时读取当前目标，不能复用上一次打开面板时的会话。 */
export function commands(ctx, getSidebar, recent, reveal) {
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
  commands.reveal = reveal
  return { commands, switchProject }
}

function action(t, id, run) {
  return { kind: 'action', id, label: t(id), terms: terms(id), run }
}

/** 通用命令不依赖当前项目或会话的菜单。 */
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
export function projectActions(t, data, project, switchProject) {
  const { id } = project
  return [
    action(t, 'switchProject', () => switchProject(data, project)),
    { ...action(t, 'browse'), memberOf: id },
    action(t, 'newHere', project.run),
    action(t, project.expanded ? 'hide' : 'show', () => data.expand(id, !project.expanded)),
  ]
}

// DSH 的切换操作复用相同 ID，图标键随菜单状态变化。按注册项识别来源，避免按翻译文案猜测行为。
function menuKey(item) {
  const icon = item.icon?.key
  switch (item.id) {
    case 'session.rename/rename': return 'renameSession'
    case 'session.pin/pin':
    case 'codex.archived-pin/pin': return icon === 'workspace.unpin' ? 'unpinSession' : 'pinSession'
    case 'session.archive/archive': return icon === 'workspace.unarchive' ? 'unarchiveSession' : 'archiveSession'
    case 'session.id/copy': return 'copySessionId'
    case 'session.read-state/mark': return icon === 'workspace.markRead' ? 'markRead' : 'markUnread'
    case 'session.fork/fork': return 'forkSession'
    case 'workspace.rename/rename': return 'renameProject'
    case 'workspace-order.pin/pin': return icon === 'workspace.unpin' ? 'unpinProject' : 'pinProject'
  }
}

/** 两种入口都由原生菜单绑定目标并执行。直接搜索和项目菜单只列已接入项，保留原有会话扩展操作。 */
export function menuActions(ctx, t, row, current) {
  const session = row.kind === 'session'
  const resolution = ctx.contextMenus.resolve(session
    ? { kind: 'session', value: { sessionId: row.id, displayTitle: row.title } }
    : { kind: 'workspace', value: { workspaceId: row.id, path: row.path, displayTitle: row.label } })
  return {
    resolution,
    rows() {
      const entries = []
      if (!current && session && !row.archived) entries.push(action(t, 'openSession', row.run))
      for (const item of resolution.source.getSnapshot()) {
        if (item.disabled || item.children || typeof item.label !== 'string') continue
        const key = menuKey(item)
        if (!key && (current || !session)) continue
        entries.push({
          kind: 'action', id: item.id, label: current ? t(key) : item.label,
          targetLabel: current ? row.label : undefined, terms: key ? [item.label, ...terms(key)] : [],
          select: () => resolution.select(item.id),
        })
      }
      return entries
    },
  }
}
