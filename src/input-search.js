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

const rank = hit => hit.reply === 'commentary' ? 2 : hit.reply === 'final' ? 1 : 0

/** 每个来源可以独立分批返回。后到的高优先级命中可替换此前的回复，同级保留首次命中。 */
export async function searchInputs(groups, query, lifetime, publish) {
  const hits = new Map()
  let pending = groups.size
  let failed = false
  const update = () => {
    if (!lifetime.aborted) publish({ hits: new Map(hits), loading: pending > 0, failed })
  }
  await Promise.all([...groups].map(async ([source, sessions]) => {
    const signal = AbortSignal.any([source.signal, lifetime])
    const ids = new Set(sessions.map(row => row.id))
    try {
      signal.throwIfAborted()
      for await (const batch of source.userInputs({ query, sessions, signal, replies: true })) {
        if (signal.aborted) return
        for (const { sessionId, snippet, reply } of batch) {
          if (!ids.has(sessionId)) continue
          const hit = reply === 'final' || reply === 'commentary' ? { reply } : snippet && { snippet }
          const old = hits.get(sessionId)
          if (hit && (!old || rank(hit) < rank(old))) hits.set(sessionId, hit)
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

/** 目录直接命中保留原样及用户原话，助手回复只压缩纯正文或原本仅跳字命中的会话。 */
export function mergeInputs(matches, sessions, hits, direct) {
  if (!hits?.size) return matches
  const listed = new Set()
  const rows = []
  const fuzzy = []
  for (const row of matches) {
    const hit = row.kind === 'session' && hits.get(row.id)
    if (direct.has(row)) {
      if (hit) listed.add(row.id)
      rows.push(hit?.snippet ? { ...row, snippet: hit.snippet } : row)
    } else if (!hit) fuzzy.push(row)
  }
  const messages = sessions.filter(row => hits.has(row.id) && !listed.has(row.id))
    .map(row => ({ ...row, ...hits.get(row.id) }))
    .sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt)
  return rows.concat(messages, fuzzy)
}
