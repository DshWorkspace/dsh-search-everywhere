/** 按展示 ID 划分查询范围。原生控制器只接收未被外部来源认领的会话。 */
export function inputSources(providers, sessions) {
  const sources = providers.filter(provider => provider.userInputs)
  const native = sources.find(source => source.id === 'dsh.inputs')
  const groups = new Map()
  for (const { id, archived } of sessions) {
    const source = sources.find(source => source.ownsSession?.(id)) ?? native
    if (!source) continue
    if (!groups.has(source)) groups.set(source, [])
    groups.get(source).push({ id, archived })
  }
  return groups
}

/** 每个来源可以独立分批返回。只接受该来源在本次查询范围内的结果。 */
export async function searchInputs(groups, query, lifetime, publish) {
  const snippets = new Map()
  let pending = groups.size
  let failed = false
  const update = () => {
    if (!lifetime.aborted) publish({ snippets: new Map(snippets), loading: pending > 0, failed })
  }
  await Promise.all([...groups].map(async ([source, sessions]) => {
    const signal = AbortSignal.any([source.signal, lifetime])
    const ids = new Set(sessions.map(row => row.id))
    try {
      signal.throwIfAborted()
      for await (const batch of source.userInputs({ query, sessions, signal })) {
        if (signal.aborted) return
        for (const { sessionId, snippet } of batch) {
          if (ids.has(sessionId) && !snippets.has(sessionId)) snippets.set(sessionId, snippet)
        }
        update()
      }
    } catch {
      if (!signal.aborted) failed = true
    } finally {
      pending--
      update()
    }
  }))
}

/** 连续目录命中、用户原话、跳字依次展示。标题只命中跳字时，按用户原话重新参与排序。 */
export function mergeInputs(matches, sessions, snippets, direct) {
  if (!snippets?.size) return matches
  const listed = new Set()
  const rows = []
  const fuzzy = []
  for (const row of matches) {
    const hit = row.kind === 'session' && snippets.has(row.id)
    if (direct.has(row)) {
      if (hit) listed.add(row.id)
      rows.push(hit ? { ...row, snippet: snippets.get(row.id) } : row)
    } else if (!hit) fuzzy.push(row)
  }
  const inputs = sessions.filter(row => snippets.has(row.id) && !listed.has(row.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  return rows.concat(inputs.map(row => ({ ...row, snippet: snippets.get(row.id) })), fuzzy)
}
