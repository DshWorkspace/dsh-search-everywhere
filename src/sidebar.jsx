import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { cloneElement, createElement, isValidElement, useLayoutEffect, useSyncExternalStore } from 'react'
import {
  currentRowSessionId, orderByRecency, reconcileManualOrder, sessionMemberIds, visibleSessionIds,
} from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'
import { recentSidebarRows, sidebarRows } from './navigation.js'
import { RevealButton, showWorkspaceRow } from './reveal.jsx'

const slot = 'sidebar.workspaces'

// 关闭侧栏或打开原生搜索会卸载列表。只在卸载时保留筛选后的 ID，
// 避免把隐藏来源重新列出，也避免在流式更新时遍历整个目录。
function observeList(Native, state, ctx) {
  return function ObserveRows(rows) {
    // 同一目录可能被投影成多棵展示树。只记录筛选后的原始目录，保留真实的操作目标。
    const source = rows.sidebarSource ?? rows
    // 来源插件可能在浏览器外层筛选。等最终列表到达再判断，折叠和「显示更多」不影响成员资格。
    const request = state.request.getSnapshot()
    const locating = request?.id && rows.revealSessionId === request.id && rows.onSessionRevealed === request.onSessionRevealed
    const { archivedSessionIds, archivedFilter } = rows.rowState
    const hidden = locating && ((rows.sessionIds && !rows.sessionIds.includes(request.id))
      || !visibleSessionIds(rows.list, archivedSessionIds, archivedFilter).includes(request.id))
    useLayoutEffect(() => {
      if (hidden) request.done('hiddenSession')
      state.rows = source
      // 卸载时同一批服务可能已被释放，只在活动视图中读取所属清单。
      state.filtered = !source.sessionIds && (source.list.ids.length !== ctx.sessions.list.getSnapshot().ids.length
        || source.workspaces.length !== ctx.workspaces.list.getSnapshot().items.length)
    }, [source, hidden, request])
    // 收起的侧栏和文本搜索都没有目录。等实际列表提交后再定位，同一请求只处理一次。
    const workspace = rows.workspaceReady && rows.list.phase === 'ready' && request?.workspaceId
    useLayoutEffect(() => {
      if (!workspace || request.hiddenSection) return
      const frame = requestAnimationFrame(() => {
        if (state.request.getSnapshot() !== request) return
        request.done(showWorkspaceRow(workspace) ? undefined : 'hiddenProject')
      })
      return () => cancelAnimationFrame(frame)
    }, [workspace, request])
    useLayoutEffect(() => () => {
      const last = state.rows
      if (!last) return
      state.rows = undefined
      const flat = last.sessionIds
      const filtered = flat ? flat.length !== sessionMemberIds(last.list).length : state.filtered
      state.scope = filtered ? {
        sessions: new Set(flat ?? last.list.ids),
        projects: flat ? undefined : new Set(last.workspaces.map(row => row.workspaceId)),
      } : undefined
    }, [])
    // 与工作区浏览器一样透传列表的返回结构，外层排序和归档插件需要读到原生分区。
    return Native(hidden ? { ...rows, revealSessionId: undefined } : rows)
  }
}

/** 从原生浏览器的最终列表取得已筛选的会话和工作区。保留原有属性，让其他插件继续筛选和排序。 */
function observeBrowser(Native, state, ctx) {
  const wrappers = new WeakMap()
  function visit(node, request, browser) {
    if (Array.isArray(node)) return node.map(child => visit(child, request, browser))
    if (!isValidElement(node)) return node
    const { type, props, key } = node
    if (browser.wide && Object.hasOwn(props, 'data-sidebar-workspace-header')) {
      // 原生视图菜单和添加按钮共用定宽容器，准星放在搜索框与容器之间。
      const [title, search, ...actions] = props.children
      return cloneElement(node, {}, title, search,
        <RevealButton label={state.t('reveal')} onClick={state.reveal} request={request} browser={browser} />, ...actions)
    }
    if (typeof type === 'function') {
      const list = props.rowState && props.list && props.setSessionOrder
      const nested = props.useSessions && props.useWorkspaces && props.useStore
      if (list || nested) {
        if (!wrappers.has(type)) {
          wrappers.set(type, list ? observeList(type, state, ctx) : observeBrowser(type, state, ctx))
        }
        // 目录就绪后再把 ID 交给树，外层的工作区分组也能按同一请求展开原行的祖先。
        const reveal = list && request?.id && props.workspaceReady && props.list.phase === 'ready'
          && { revealSessionId: request.id, onSessionRevealed: request.onSessionRevealed }
        return createElement(wrappers.get(type), { ...props, ...reveal, key })
      }
    }
    const children = visit(props.children, request, browser)
    return children === props.children ? node : cloneElement(node, {}, children)
  }
  return function SearchBrowser(props) {
    const request = useSyncExternalStore(state.request.subscribe, state.request.getSnapshot)
    const view = props.useStore(value => value)
    const sessionsReady = props.useSessions(value => value.phase === 'ready')
    const projectsReady = props.useWorkspaces(value => value.phase === 'ready')
    // 必须等列表子组件提交已筛选的行以后才通知搜索面板。只同步就绪切换，不跟随每个流式事件。
    useLayoutEffect(() => {
      state.browser = props
      state.view = view
      state.phase.set(sessionsReady && projectsReady ? 'ready' : 'pending')
    }, [props, view, sessionsReady, projectsReady])
    const tree = Native(props)
    return request === undefined ? tree : visit(tree, request, props)
  }
}

// 侧栏收成图标或正在进行原生搜索时没有 SessionTree，仍使用同一份视图和排序算法。
function withoutTree(ctx, state, preview, directory) {
  const list = ctx.sessions.list.getSnapshot()
  const { items, pinnedSessionIds, archivedSessionIds } = ctx.workspaces.list.getSnapshot()
  const { groupExpansion, archivedFilter = 'default', sessionOrderByAccount = {}, orderBy, groupBy } = state.view ?? {}
  const rowState = { pinnedSessionIds, archivedSessionIds, archivedFilter: directory ? 'show' : archivedFilter }
  if (preview) return { list, rowState, groupExpansion, workspaces: items }
  const order = (ids, key) => orderBy === 'manual'
    ? reconcileManualOrder(ids, sessionOrderByAccount[key], list.byId, rowState) : orderByRecency(ids, list.byId)
  const workspaces = items.map(row => ({ ...row, sessionIds: order(row.sessionIds, row.workspaceId) }))
  return { list, rowState, groupExpansion, workspaces, nestWorkspaces: groupBy === 'workspace-tree',
    ungroupedSessionIds: sessionOrderByAccount[''],
    sessionIds: groupBy === 'flat' ? order(sessionMemberIds(list), '__flat_session_order__') : undefined }
}

/** 注册期没有侧栏时等原生入口就绪；卸载不覆盖其他插件后来设置的组件。 */
export function sidebar(ctx, t, providers) {
  let current, restore
  // null 表示空闲，undefined 表示侧栏接入已撤销。
  const request = createSnapshotStore(null)
  const { selection } = ctx.uiWorkspace
  // 原生搜索的 open 还会切换主视图。这里仅向列表发送一次定位，等行滚入视口后撤回。
  function locate(browser, row) {
    const target = {
      ...row, sessionId: selection.getSnapshot().sessionId,
      done(error) {
        if (request.getSnapshot() !== target) return
        request.set(null)
        if (error) ctx.contextMenus.notify(t(error), false)
      },
      onSessionRevealed() { target.done() },
    }
    browser.expandSidebar()
    request.set(target)
  }
  function reveal() {
    const id = currentRowSessionId(ctx.sessions.list.getSnapshot())
    if (!id || !state.browser) return ctx.contextMenus.notify(t('noSession'), false)
    locate(state.browser, { id })
  }
  const state = { phase: createSnapshotStore(null), request, reveal, t }
  function sync() {
    const entry = ctx.slots.entries(slot).find(item => item.locale === 'workspace')
    if (current === entry) return
    restore?.()
    current = entry
    const Native = entry?.component
    if (!Native) return
    request.set(null)
    const Browser = observeBrowser(Native, state, ctx)
    entry.component = Browser
    restore = () => {
      if (entry.component === Browser) entry.component = Native
      // 其他插件可能仍包着旧浏览器，停用时也撤下按钮。
      request.set(undefined)
      state.browser = state.view = state.rows = state.scope = undefined
      state.phase.set(null)
    }
  }
  ctx.effect(() => {
    const stop = ctx.slots.subscribe(slot, sync)
    const cancel = selection.subscribe(() => {
      const pending = request.getSnapshot()
      if (pending && pending.sessionId !== selection.getSnapshot().sessionId) pending.done()
    })
    sync()
    return () => { stop(); cancel(); restore?.() }
  })
  function read(recent, directory) {
    // 聚合搜索取完整控制器，保留当前页面的导航注入，避免绕过历史会话的打开流程。
    const browser = state.browser ?? (directory && current?.inject())
    if (!browser) return
    const rows = !directory && state.rows ? state.rows : withoutTree(ctx, state, recent, directory)
    const workspaces = rows.workspaces ?? ctx.workspaces.list.getSnapshot().items
    const source = { ...rows, workspaces, directory, untitled: ctx.locale.bind('workspace')('session.untitled') }
    const scope = directory || state.rows ? undefined : state.scope
    const { open, notifyArchivedNotOpenable } = browser
    if (recent) return { ...recentSidebarRows(source, recent, scope), open, notifyArchivedNotOpenable }
    // 只取渲染后的分组次序，成员仍取完整列表，避免「显示更多」截断结果。
    const order = Array.from(document.querySelectorAll('[data-row-key^="workspace:"]'), el => el.dataset.rowKey.slice(10))
    if (order.length) state.order = order
    const data = sidebarRows(source, state.order ?? [], scope)
    const { actions = current.store?.actions, startSession } = browser
    function expand(id, value, keepView = false) {
      if (!actions) return
      if (!keepView && state.view?.groupBy === 'flat') actions.setGroupBy('workspace')
      if (value) {
        for (let parent = data.parents.get(id); parent; parent = data.parents.get(parent)) {
          actions.setGroupExpanded(parent, true)
        }
      }
      actions.setGroupExpanded(id, value)
    }
    function revealProject(workspaceId) {
      // 分区布局可能临时把原生平铺投影成树，不能覆盖退出分区后的视图偏好。
      const owner = providers.getSnapshot().find(entry => entry.prepareWorkspaceReveal)
      const mode = owner?.prepareWorkspaceReveal(workspaceId)
      if (!mode || mode === 'workspace') expand(workspaceId, true, mode === 'workspace')
      locate(browser, { workspaceId, hiddenSection: mode === 'hidden' })
    }
    return { ...data, expand, revealProject, startSession, open, notifyArchivedNotOpenable }
  }
  return { read, phase: state.phase, reveal }
}
