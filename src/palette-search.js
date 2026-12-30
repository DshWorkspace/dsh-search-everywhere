import { observeContributions } from './providers.js'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { canOpenSession, menuActions } from './actions.js'
import { activeModels, modelRows } from './models.js'
import { continuousMatches, createIndex, initialRows, refreshMatches } from './search.js'
import { settingsRows } from './settings.js'
import { inputSources, mergeInputs, searchInputs } from './input-search.js'

const none = () => null
const idle = () => () => {}
const empty = []
const blank = { projects: empty, sessions: empty }

// 只在需要时解析菜单。进入项目会话列表后会释放项目菜单，返回时要重新取得可用的选择回调。
function useMenuActions(ctx, t, row, current, providers, menuPath) {
  const [rows, setRows] = useState(empty)
  const active = useRef()
  // 同一个目标内逐层导航时沿用原来的解析和订阅，包括异步菜单。
  useLayoutEffect(() => {
    if (!row) {
      setRows(empty)
      return
    }
    const menu = menuActions(ctx, t, row, providers)
    let previous
    function sync() {
      const next = menu.rows(active.current.direct, active.current.path)
      // 其他会话的状态也会触发原生菜单更新，操作不变时保留已建好的全局搜索索引。
      if (previous?.length === next.length && next.every((item, i) =>
        item.id === previous[i].id && item.label === previous[i].label
        && !!item.submenu === !!previous[i].submenu
        && item.terms.length === previous[i].terms.length
        && item.terms.every((term, j) => term === previous[i].terms[j]))) return
      previous = next
      setRows(next)
    }
    active.current = { direct: current, path: menuPath, sync }
    const stop = menu.resolution.source.subscribe(sync)
    sync()
    return () => { active.current = undefined; stop(); menu.resolution.dispose() }
  }, [ctx, t, row, providers])
  useLayoutEffect(() => {
    if (!active.current || active.current.path === menuPath && active.current.direct === current) return
    active.current.direct = current
    active.current.path = menuPath
    active.current.sync()
  }, [current, menuPath])
  return row ? rows : empty
}

const noContributions = { actions: empty, models: empty }

function useContributions(providers, category, sessionId, workspaceId) {
  const request = useMemo(() => ({ category, sessionId, workspaceId }), [category, sessionId, workspaceId])
  const [state, setState] = useState()
  useEffect(() => {
    if (category && providers.length) {
      return observeContributions(providers, request, rows => setState({ providers, request, rows }))
    }
  }, [request, providers])
  return state?.request === request && state.providers === providers ? state.rows : noContributions
}

function useModels(ctx, id, source, extra) {
  const owner = useMemo(() => activeModels(ctx, id), [ctx, id])
  const directory = owner?.directory
  const state = useSyncExternalStore(directory?.subscribe ?? idle, directory?.getSnapshot ?? none)
  useEffect(() => { owner?.load() }, [owner])
  return useMemo(() => ({
    rows: [...(state ? modelRows(state, owner.select, source) : empty), ...extra.models],
    loading: state?.status === 'loading' || state?.status === 'selecting' || extra.loading, error: state?.error || extra.error,
  }), [state, owner, source, extra])
}

// 会话目录和模型目录在不同时间就绪。为同一批候选建一次索引，用户连续输入只改变查询词。
function useMatches(entries, { query, category, parent }, cache) {
  const [prepared, setPrepared] = useState(null)
  const searchable = query.trim() && entries.length ? entries : null
  // 同一层补齐来源时，已完成的索引仍可响应输入。切换分类或进入子菜单不能借用旧范围的命中。
  const active = searchable && prepared?.category === category && prepared?.parent === parent ? prepared : null
  useEffect(() => {
    if (!searchable || searchable === active?.entries) return
    const controller = new AbortController()
    createIndex(searchable, controller.signal, cache).then(index => {
      if (!controller.signal.aborted) setPrepared({ entries: searchable, index, category, parent })
    })
    return () => controller.abort()
  }, [searchable, cache, active, category, parent])
  const matches = useMemo(() => active?.index.search(query) ?? null, [active, query])
  return useMemo(() => {
    if (!searchable) return entries
    if (!matches?.length || active.entries === entries) return matches
    return refreshMatches(matches, entries)
  }, [entries, matches, active, searchable])
}

// 目录中的时间、名称和操作回调会随流式回复变化，只有查询范围改变才需要重新读取历史。
function useInputMatches(providers, sessions, text, category, memberOf) {
  const query = text.trim()
  const scope = useMemo(() => query && sessions.length
    ? JSON.stringify(sessions.map(({ id, archived }) => (archived ? '1' : '0') + id).sort())
    : '', [sessions, Boolean(query)])
  const groups = useMemo(() => scope && inputSources(providers, sessions), [scope, providers])
  const request = useMemo(() => groups?.size ? { groups, query } : undefined, [groups, query, category, memberOf])
  const [state, setState] = useState()
  useEffect(() => {
    if (!request) return
    const controller = new AbortController()
    const frame = requestAnimationFrame(() => {
      void searchInputs(request.groups, query, controller.signal, result => setState({ request, ...result }))
    })
    return () => { cancelAnimationFrame(frame); controller.abort() }
  }, [request])
  return request && (state?.request === request ? state : { loading: true })
}

/** 当前打开周期内的目录快照。只在需要完整成员时读取，首页不创建每个会话的操作闭包。 */
function directoryFor(page, provider) {
  let full
  function read(recent) {
    const data = page.getSidebar(recent, provider)
    if (!data) return blank
    for (const row of data.sessions) row.run = () => canOpenSession(row, page.providers.getSnapshot())
      ? data.open(row.id) : data.notifyArchivedNotOpenable()
    // 首页的项目只有摘要，执行默认操作时才读取完整目录。
    for (const row of data.projects) {
      row.reveal = () => directory().revealProject(row.id)
      row.run = () => {
        const full = directory()
        full.expand(row.id, true)
        full.startSession(row.id)
      }
    }
    return data
  }
  function directory() {
    return full ??= read()
  }
  return { recent: read(page.recent), directory }
}

/** 首页和分类共用导航目标。等待来源首次就绪期间，搜索输入、操作和设置不依赖侧栏。 */
export function usePaletteSearch(ctx, page, view, used, t) {
  const { category, parent, target, query, menuPath } = view
  const home = !parent && category === 'all' && !query.trim()
  const all = !parent && category === 'all' && !home
  const browsing = !parent && (all || category === 'session' || category === 'project')
  const phase = useSyncExternalStore(page.phase.subscribe, page.phase.getSnapshot)
  const providers = useSyncExternalStore(page.providers.subscribe, page.providers.getSnapshot)
  const directory = providers.find(provider => provider.directory)?.directory
  // 首页仍只读最近项。跨来源目录按实际清单变化补齐，不能只等基座的 ready。
  const observe = directory && (browsing || view.memberOf || view.choose || target || category === 'model' || category === 'action')
  const sessions = useSyncExternalStore(observe ? ctx.sessions.list.subscribe : idle, observe ? ctx.sessions.list.getSnapshot : none)
  const workspaces = useSyncExternalStore(observe ? ctx.workspaces.list.subscribe : idle, observe ? ctx.workspaces.list.getSnapshot : none)
  const source = useMemo(() => directoryFor(page, directory), [page, phase, directory, sessions, workspaces])
  const [loaded, setLoaded] = useState(null)
  // 同一个目录的会话和工作区可能分批更新。完整投影就绪后整体替换，避免中途退回首页摘要。
  const data = loaded && loaded.directory === directory && (phase || directory) ? loaded.data : null
  useEffect(() => {
    if (!browsing || loaded?.source === source || (!phase && !directory)) return
    const timer = setTimeout(() => setLoaded({ source, directory, data: source.directory() }), 0)
    return () => clearTimeout(timer)
  }, [source, browsing, loaded, phase, directory])

  let scope
  if (view.choose) scope = parent.category
  else if (!menuPath && target?.kind === 'project') scope = 'action'
  else if (!parent && !home && ['all', 'action', 'model'].includes(category)) scope = category
  const extra = useContributions(providers, scope, page.sessionId, target?.id ?? source.recent.project)
  const modelId = all || category === 'model' ? page.sessionId : undefined
  const models = useModels(ctx, modelId, modelId && directory?.sessionSource(modelId), extra)
  const settings = all || (!parent && category === 'settings')
  const preferences = useMemo(() => settings ? settingsRows(ctx, t) : empty, [settings, ctx, t])
  // 最近项投影已包含当前会话和所属项目。按 ID 查找，不能将上一条会话当成空白草稿的操作对象。
  const current = all || (!parent && category === 'action')
  const { recent } = source
  const session = current ? recent.sessions.find(row => row.id === page.sessionId) : target?.kind === 'session' && target
  const project = current ? recent.projects.find(row => row.id === recent.project) : target?.kind === 'project' && target
  const sessionMenu = useMenuActions(ctx, t, session, current, providers, menuPath)
  const projectMenu = useMenuActions(ctx, t, project, current, providers, menuPath)
  const entries = useMemo(() => {
    if (view.editor) return empty
    if (target) return [...view.items ?? [], ...sessionMenu, ...projectMenu, ...extra.actions]
    if (view.choose) {
      const rows = view.choose.kind === 'model' ? extra.models : extra.actions
      const choice = rows.find(row => row.id === view.choose.id)
      if (!choice) return empty
      // 选择目标项目时保留执行回调，清除操作或模型自身的检索别名。
      return source.directory().projects.map(project => ({
        ...choice, id: project.id, workspaceId: project.id, label: project.label, detail: project.path, terms: undefined,
      }))
    }
    if (view.memberOf) return source.directory().sessions.filter(row => row.project === view.memberOf)
    if (view.items) return view.items
    if (home) {
      const { sessions, projects, current, project } = source.recent
      return initialRows([...sessions, ...projects, ...page.entries], current, project, page.recent, used.getSnapshot())
    }
    const actions = [...page.entries, ...sessionMenu, ...projectMenu, ...extra.actions]
    if (category === 'action') return actions
    if (category === 'settings') return preferences
    if (category === 'model') return models.rows
    if (!data) return all && !phase && !directory ? [...actions, ...preferences, ...models.rows] : empty
    if (category === 'project') return data.projects
    if (category === 'session') return data.sessions
    return [...data.projects, ...data.sessions, ...actions, ...preferences, ...models.rows]
  }, [category, home, all, phase, target, sessionMenu, projectMenu, view.items, view.choose, view.memberOf, view.editor, directory, extra, source, data, models.rows, preferences, page, used])
  const matches = useMatches(entries, view, page.initials)
  const inputSessions = view.memberOf ? entries : all || (!parent && category === 'session') ? data?.sessions ?? empty : empty
  const inputs = useInputMatches(providers, inputSessions, query, category, view.memberOf)
  const hasInputs = Boolean(inputs?.hits?.size)
  const direct = useMemo(() => hasInputs && matches?.length ? continuousMatches(matches, query, page.initials) : null,
    [hasInputs, matches, query, page.initials])
  const results = useMemo(() => mergeInputs(matches ?? empty, inputSessions, inputs?.hits, direct),
    [matches, inputSessions, inputs?.hits, direct])
  return {
    data: home || !data ? source.recent : data,
    directory: source.directory, models, home, results, inputs,
    loading: (browsing && (!data || phase === 'pending')) || matches === null || (!entries.length && extra.loading) || inputs?.loading,
  }
}
