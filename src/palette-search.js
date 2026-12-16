import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { activeModels, modelRows } from './models.js'
import { createIndex, initialRows } from './search.js'
import { settingsRows } from './settings.js'

const none = () => null
const idle = () => () => {}
const empty = []
const blank = { projects: empty, sessions: empty }

function useModels(ctx, id) {
  const owner = useMemo(() => activeModels(ctx, id), [ctx, id])
  const directory = owner?.directory
  const state = useSyncExternalStore(directory?.subscribe ?? idle, directory?.getSnapshot ?? none)
  useEffect(() => { owner?.load() }, [owner])
  return useMemo(() => ({
    rows: state ? modelRows(state, owner.select) : empty,
    loading: state?.status === 'loading' || state?.status === 'selecting', error: state?.error,
  }), [state, owner])
}

// 会话目录和模型目录在不同时间就绪。为同一批候选建一次索引，用户连续输入只改变查询词。
function useMatches(entries, query) {
  const [prepared, setPrepared] = useState(null)
  const cache = useMemo(() => new Map(), [])
  const searchable = query.trim() && entries.length ? entries : null
  useEffect(() => {
    if (!searchable || searchable === prepared?.entries) return
    const controller = new AbortController()
    createIndex(searchable, controller.signal, cache).then(index => {
      if (!controller.signal.aborted) setPrepared({ entries: searchable, index })
    })
    return () => controller.abort()
  }, [searchable, cache, prepared])
  return useMemo(() => {
    if (!searchable) return entries
    if (prepared?.entries === entries) return prepared.index.search(query)
    // 新范围尚未准备好时，不允许回车执行旧范围的首项。
    return null
  }, [entries, query, prepared, searchable])
}

/** 当前打开周期内的目录快照。只在需要完整成员时读取，首页不创建每个会话的操作闭包。 */
function directoryFor(page) {
  let full
  function read(recent) {
    const data = page.getSidebar(recent)
    if (!data) return blank
    for (const row of data.sessions) row.run = () => row.archived ? data.notifyArchivedNotOpenable() : data.open(row.id)
    for (const row of data.projects) row.run = () => page.switchProject(directory(), row)
    return data
  }
  function directory() {
    return full ??= read()
  }
  return { recent: read(page.recent), directory }
}

/** 首页和分类共用导航目标。等待来源首次就绪期间，搜索输入、操作和设置不依赖侧栏。 */
export function usePaletteSearch(ctx, page, view, used, t) {
  const { category, parent, menu, query } = view
  const home = !parent && category === 'all' && !query.trim()
  const all = !parent && category === 'all' && !home
  const browsing = !parent && (all || category === 'session' || category === 'project')
  const phase = useSyncExternalStore(page.phase.subscribe, page.phase.getSnapshot)
  const source = useMemo(() => directoryFor(page), [page, phase])
  const [loaded, setLoaded] = useState(null)
  const data = loaded?.source === source ? loaded.data : null
  useEffect(() => {
    if (!browsing || data || !phase) return
    const timer = setTimeout(() => setLoaded({ source, data: source.directory() }), 0)
    return () => clearTimeout(timer)
  }, [source, browsing, data, phase])

  const models = useModels(ctx, all || category === 'model' ? page.sessionId : undefined)
  const settings = all || (!parent && category === 'settings')
  const preferences = useMemo(() => settings ? settingsRows(ctx, t) : empty, [settings, ctx, t])
  const choices = useSyncExternalStore(menu?.resolution.source.subscribe ?? idle, menu?.resolution.source.getSnapshot ?? none)
  const entries = useMemo(() => {
    if (view.editor) return empty
    if (menu) return menu.rows()
    if (view.items) return view.items
    if (home) {
      const { sessions, projects, current, project } = source.recent
      return initialRows([...sessions, ...projects, ...page.entries], current, project, page.recent, used.getSnapshot())
    }
    if (category === 'action') return page.entries
    if (category === 'settings') return preferences
    if (category === 'model') return models.rows
    if (!data) return all && !phase ? [...page.entries, ...preferences, ...models.rows] : empty
    if (category === 'project') return data.projects
    if (category === 'session') return data.sessions
    return [...data.projects, ...data.sessions, ...page.entries, ...preferences, ...models.rows]
  }, [category, home, all, phase, menu, choices, view.items, view.editor, source, data, models.rows, preferences, page, used])
  const matches = useMatches(entries, query)
  return {
    data: home || !data ? source.recent : data,
    directory: source.directory, models, home, results: matches ?? empty,
    loading: (browsing && (!data || phase === 'pending')) || matches === null,
  }
}
