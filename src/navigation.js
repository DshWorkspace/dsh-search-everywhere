import {
  currentRowSessionId, sessionMemberIds, deriveFlat, deriveGroups, owningGroupKey, owningParentFolder,
} from '@deepseek-ai/dsh-client-ui-workspace/src/client/tree.ts'

/** 只把可导航的相邻目标交给调用方。无选择时从对应端点进入。 */
export function adjacent(rows, current, delta) {
  const at = rows.findIndex(row => row.id === current)
  const next = at < 0 ? rows.at(delta > 0 ? 0 : -1) : rows[(at + delta + rows.length) % rows.length]
  return next?.id === current ? undefined : next
}

/** 读取原生树完成手动排序与来源筛选后的数据。只在投影中展开所有组，不改写侧栏。 */
export function sidebarRows(source, order, scope) {
  const { list, rowState, workspaces, sessionIds, ungroupedSessionIds, nestWorkspaces, groupExpansion = {} } = source
  const current = currentRowSessionId(list)
  const activeGroup = owningGroupKey(workspaces, current)
  const ranks = new Map(order.map((id, index) => [id, index]))
  const statuses = new Map()
  const paths = new Map(workspaces.map(row => [row.path, row.workspaceId]))
  const parents = new Map()
  if (nestWorkspaces) {
    const folders = [...paths.keys()]
    for (const row of workspaces) {
      const parent = owningParentFolder(row.path, folders)
      if (parent) parents.set(row.workspaceId, paths.get(parent))
    }
  }
  const branches = new Set(parents.values())
  const groups = deriveGroups(list, workspaces, rowState, statuses, {
    expandedGroups: [...workspaces.map(row => row.workspaceId), ''], ungroupedOrder: ungroupedSessionIds,
  })
  const available = new Set(workspaces.filter(row => !row.preview).map(row => row.workspaceId))
  const projects = groups.filter(group => available.has(group.key)
    && (!scope?.projects || scope.projects.has(group.key))).map(group => ({
    id: group.key, label: group.label, path: group.cwd, kind: 'project',
    terms: source.directory?.workspaceSources(group.key),
    expanded: groupExpansion[group.key] ?? branches.has(group.key),
  })).sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity))
  const owners = new Map()
  const members = new Map()
  for (const group of groups) {
    members.set(group.key, group.sessions)
    for (const row of group.sessions) owners.set(row.id, group)
  }
  const rows = sessionIds ? deriveFlat(list, sessionIds, rowState, statuses)
    : [...projects, { id: '' }].flatMap(row => members.get(row.id) ?? [])
  const sessions = rows.filter(row => !row.blank && (!scope || scope.sessions.has(row.id))).map(row => {
    const { id, title } = row
    const owner = owners.get(id)
    // 部分来源用原始 ID 代替空标题，聚合页还会给导航 ID 加上来源前缀。
    const name = !title || title === id || id.endsWith(':' + title) ? '' : title
    return {
      id, kind: 'session', title: name, label: name || source.untitled, project: owner?.key, path: row.cwd,
      projectLabel: owner?.label, detail: [source.directory?.sessionSource(id), owner?.label].filter(Boolean).join(' · '),
      archived: row.archived, updatedAt: row.updatedAt,
    }
  })
  const project = projects.some(row => row.id === activeGroup) ? activeGroup : undefined
  if (sessionIds && (scope || sessionIds.length !== sessionMemberIds(list).length)) {
    const visible = new Set(sessions.map(row => row.project))
    return { current, project, parents, projects: projects.filter(row => visible.has(row.id)), sessions }
  }
  return { current, project, parents, projects, sessions }
}

/** 首页只向原生投影提供最近访问过的 ID 和当前项目开头的少量候选。
 * 不展开整个 byId，不给其他工作区排序，也不加载会话正文。
 */
export function recentSidebarRows(source, recent, scope) {
  const { list, workspaces, rowState, sessionIds } = source
  const current = recent[0]
  const active = current && workspaces.find(row => row.sessionIds.includes(current))
  const head = (sessionIds ?? active?.sessionIds ?? list.ids).slice(0, 6)
  const visible = sessionIds ?? list.ids
  const ids = [...new Set([...recent, ...head])].filter(id =>
    list.byId[id] && visible.includes(id) && (!scope || scope.sessions.has(id)))
  const byId = Object.fromEntries(ids.map(id => [id, list.byId[id]]))
  const groups = new Map()
  for (const id of ids) {
    const owner = workspaces.find(row => row.sessionIds.includes(id))
    if (!owner) continue
    if (!groups.has(owner)) groups.set(owner, { ...owner, sessionIds: [] })
    groups.get(owner).sessionIds.push(id)
  }
  return sidebarRows({ list: { ...list, ids, byId }, workspaces: [...groups.values()], rowState,
    groupExpansion: source.groupExpansion, directory: source.directory, ungroupedSessionIds: ids, untitled: source.untitled }, [], scope)
}
