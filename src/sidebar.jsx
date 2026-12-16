import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { cloneElement, createElement, isValidElement, useLayoutEffect } from 'react'
import { orderByRecency, reconcileManualOrder, sessionMemberIds } from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'
import { recentSidebarRows, sidebarRows } from './navigation.js'

const slot = 'sidebar.workspaces'

// 关闭侧栏或打开原生搜索会卸载列表。只在卸载时保留筛选后的 ID，
// 避免把隐藏来源重新列出，也避免在流式更新时遍历整个目录。
function observeList(Native, state, ctx) {
  return function ObserveRows(rows) {
    useLayoutEffect(() => {
      state.rows = rows
      // 卸载时同一批服务可能已被释放，只在活动视图中读取所属清单。
      state.filtered = !rows.sessionIds && (rows.list.ids.length !== ctx.sessions.list.getSnapshot().ids.length
        || rows.workspaces.length !== ctx.workspaces.list.getSnapshot().items.length)
    }, [rows])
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
    return Native(rows)
  }
}

/** 从原生浏览器的最终列表取得已筛选的会话和工作区。保留原有属性，让其他插件继续筛选和排序。 */
function observeBrowser(Native, state, ctx) {
  const wrappers = new WeakMap()
  function visit(node) {
    if (Array.isArray(node)) return node.map(visit)
    if (!isValidElement(node)) return node
    const { type, props, key } = node
    if (typeof type === 'function') {
      const list = props.rowState && props.list && props.setSessionOrder
      const browser = props.useSessions && props.useWorkspaces && props.useStore
      if (list || browser) {
        if (!wrappers.has(type)) {
          wrappers.set(type, list ? observeList(type, state, ctx) : observeBrowser(type, state, ctx))
        }
        return createElement(wrappers.get(type), { ...props, key })
      }
    }
    const children = visit(props.children)
    return children === props.children ? node : cloneElement(node, {}, children)
  }
  return function SearchBrowser(props) {
    const view = props.useStore(value => value)
    const sessionsReady = props.useSessions(value => value.phase === 'ready')
    const projectsReady = props.useWorkspaces(value => value.phase === 'ready')
    // 必须等列表子组件提交已筛选的行以后才通知搜索面板。只同步就绪切换，不跟随每个流式事件。
    useLayoutEffect(() => {
      state.browser = props
      state.view = view
      state.phase.set(sessionsReady && projectsReady ? 'ready' : 'pending')
    }, [props, view, sessionsReady, projectsReady])
    return visit(Native(props))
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
export function sidebar(ctx) {
  let current, restore
  const state = { phase: createSnapshotStore(null) }
  function sync() {
    const entry = ctx.slots.entries(slot).find(item => item.locale === 'workspace')
    if (current === entry) return
    restore?.()
    current = entry
    const Native = entry?.component
    if (!Native) return
    const Browser = observeBrowser(Native, state, ctx)
    entry.component = Browser
    restore = () => {
      if (entry.component === Browser) entry.component = Native
      state.browser = state.view = state.rows = state.scope = undefined
      state.phase.set(null)
    }
  }
  ctx.effect(() => {
    const stop = ctx.slots.subscribe(slot, sync)
    sync()
    return () => { stop(); restore?.() }
  })
  function read(recent, directory) {
    // 聚合搜索取完整控制器，保留当前页面的导航注入，避免绕过历史会话的打开流程。
    const browser = state.browser ?? (directory && current?.inject())
    if (!browser) return
    const rows = !directory && state.rows ? state.rows : withoutTree(ctx, state, recent, directory)
    const workspaces = rows.workspaces ?? ctx.workspaces.list.getSnapshot().items
    const source = { ...rows, workspaces, directory, untitled: ctx.locale.bind('workspace')('session.untitled') }
    const scope = directory || state.rows ? undefined : state.scope
    if (recent) return { ...recentSidebarRows(source, recent, scope), open: browser.open }
    // 只取渲染后的分组次序，成员仍取完整列表，避免「显示更多」截断结果。
    const order = Array.from(document.querySelectorAll('[data-row-key^="workspace:"]'), el => el.dataset.rowKey.slice(10))
    if (order.length) state.order = order
    const data = sidebarRows(source, state.order ?? [], scope)
    const { actions = current.store?.actions, startSession, open, notifyArchivedNotOpenable } = browser
    function expand(id, value) {
      if (!actions) return
      if (state.view?.groupBy === 'flat') actions.setGroupBy('workspace')
      if (value) {
        for (let parent = data.parents.get(id); parent; parent = data.parents.get(parent)) {
          actions.setGroupExpanded(parent, true)
        }
      }
      actions.setGroupExpanded(id, value)
    }
    return { ...data, expand, startSession, open, notifyArchivedNotOpenable }
  }
  return { read, phase: state.phase }
}
