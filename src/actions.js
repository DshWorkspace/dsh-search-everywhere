import { labels } from './labels.js'
import { adjacent } from './navigation.js'
import { focusInput, readConversation } from './reading.js'

const aliases = {
  new: ['新会话', 'new chat'], models: ['换模型', 'model picker'],
  reveal: ['定位', '侧栏', '侧边栏', '定位当前会话', 'Select In', 'Reveal in Sidebar'],
  revealProject: ['定位项目', '定位工作区', '侧边栏', 'Select In', 'Reveal project in sidebar'],
  expand: ['打开分组'], collapse: ['收起当前项目'], expandAll: ['全部展开'], collapseAll: ['全部折叠', '收起全部'],
  previousProject: ['上个工作区'], nextProject: ['下个工作区'], previousSession: ['上个对话'], nextSession: ['下个对话'],
  renameSession: ['改名会话', '会话改名', '重命名会话', 'rename session'],
  pinSession: ['置顶会话', 'pin session'], unpinSession: ['取消置顶会话', 'unpin session'],
  archiveSession: ['归档会话', 'archive session'], unarchiveSession: ['取消归档会话', '恢复会话', 'unarchive session'],
  copySessionId: ['复制 ID', '复制会话 ID', '复制Session ID', 'copy session id', 'sessionid'],
  markRead: ['标记已读', '标为已读', 'mark as read'], markUnread: ['标记未读', '标为未读', 'mark as unread'],
  forkSession: ['分叉会话', 'fork session'],
  renameProject: ['项目改名', '改名项目', '重命名项目', '工作区改名', '重命名工作区', 'rename workspace'],
  focus: ['输入', '写消息', 'composer'], read: ['阅读', 'read'], bottom: ['到底', '最新消息', 'end'],
  pageUp: ['上滚', '向上滚动'], pageDown: ['下滚', '向下滚动'], previousTurn: ['上一条'], nextTurn: ['下一条'],
}

/** 原生设置页和搜索结果共用的别名。 */
export function terms(key) {
  return [labels.en[key], labels.zh[key], ...aliases[key] ?? []]
}

/** 定位始终读取主视图。分栏可能重现同一会话，打开菜单后也可能已经切换目标。 */
export function sessionBarReveal(selection, phase, reveal) {
  const available = target => !target.embedded && phase.getSnapshot() === 'ready'
    && selection.getSnapshot().sessionId === target.sessionId
  return {
    observe: target => target.embedded ? [] : [selection, phase],
    resolve: target => available(target) ? {} : null,
    run(target, signal) {
      if (!signal.aborted && available(target)) reveal()
    },
  }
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
    action(t, 'revealProject', project.reveal),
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
    case 'workspace.rename/rename':
    case 'workspace.edit/edit': return 'renameProject'
  }
}

function enabled(item) {
  return item && !item.disabled && !item.danger && typeof item.label === 'string'
}

function searchable(item) {
  return enabled(item) && (!item.children || item.children.some(searchable))
}

/** 原生 DSH 不能查看归档。Codex 和 ACP 通过展示 ID 认领会话，归档历史仍走各自的主视图导航。 */
export function canOpenSession(row, providers) {
  return !row.archived || providers.some(provider => provider.ownsSession?.(row.id))
}

/** 只将显式登记的菜单分支交给搜索。每层按原生 ID 找回当前子项，回调始终由 DSH 持有。 */
export function menuActions(ctx, t, row, providers = []) {
  const session = row.kind === 'session'
  const kind = session ? 'session' : 'workspace'
  const sources = providers.filter(provider => provider.menus?.[kind])
  const owner = id => sources.find(provider => !provider.signal?.aborted && Object.hasOwn(provider.menus[kind], id))
  const resolution = ctx.contextMenus.resolve(session
    ? { kind: 'session', value: { sessionId: row.id, displayTitle: row.title } }
    : { kind: 'workspace', value: { workspaceId: row.id, path: row.path, displayTitle: row.label } })

  function level(path) {
    if (path.length && !owner(path[0])) return []
    let items = resolution.source.getSnapshot()
    for (const id of path) {
      const parent = items.find(item => item.id === id)
      if (!enabled(parent) || !parent.children) return []
      items = parent.children
    }
    return items
  }
  return {
    resolution,
    rows(current, path = []) {
      const entries = []
      const root = !path.length
      if (root && !current && session && canOpenSession(row, providers)) entries.push(action(t, 'openSession', row.run))
      for (const item of level(path)) {
        const provider = root ? owner(item.id) : undefined
        const key = root && !provider && menuKey(item)
        // 保留选中会话原有的单项扩展。未知子菜单不能仅凭文字或图标自动开放。
        const sessionExtra = session && !current && !item.children
        if (root && !provider && !key && !sessionExtra) continue
        if (!searchable(item)) continue
        const meta = provider?.menus[kind][item.id](item)
        const label = key ? t(key) : meta?.currentLabel ?? item.label
        const aliases = key ? terms(key) : meta?.terms ?? []
        entries.push({
          kind: 'action', id: JSON.stringify([kind, row.id, item.id]),
          label: root && current ? label : item.label,
          targetLabel: root && current ? row.label : undefined,
          terms: root ? [current ? item.label : label, ...aliases] : [],
          ...(item.children ? { submenu: { target: row, menuPath: [...path, item.id] } } : {
            select() {
              // 原生 select 会检查叶项，父级撤回或同 ID 切换操作时也不能执行旧命中。
              if (provider && provider.signal?.aborted) return
              const latest = level(path).find(next => next.id === item.id)
              if (enabled(latest) && latest.label === item.label) resolution.select(item.id)
            },
          }),
        })
      }
      return entries
    },
  }
}
