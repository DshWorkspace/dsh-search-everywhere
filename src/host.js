import { inputSearchApi } from './input-search-api.js'

/** 按 ID 复用 DSH 的只读快照。readSurface 会为每条冷会话再次枚举整个存储目录。 */
async function readInput(ctx, id, term, signal, surface) {
  const snapshot = await ctx.sessionQuery.observeSession(id, { signal, projectionMode: 'none' })
  try {
    const events = await snapshot.data.readEvents(0, snapshot.cursor + 1)
    signal.throwIfAborted()
    for (const seq of surface(events).nodes) {
      const { type, data } = events[seq]
      if (type !== 'user/message' || data.source.kind !== 'user') continue
      const text = data.content.filter(block => block.type === 'text').map(block => block.text).join('')
      const at = text.toLowerCase().indexOf(term)
      if (at >= 0) return text.slice(Math.max(0, at - 40), at + term.length + 60)
    }
  } finally {
    snapshot[Symbol.dispose]()
  }
}

/** 原生全文索引按词匹配，会漏掉中文词中间的连续片段。只读当前可见消息，不激活 Agent。 */
export async function* searchNativeInputs(ctx, query, sessionIds, signal, surface) {
  if (!query.trim() || !sessionIds.length) return
  const wanted = new Set(sessionIds)
  const term = query.trim().toLowerCase()
  const allowed = id => ctx.remoteAccess.allows({ kind: 'session', id })
  const records = await ctx.sessionQuery.listSessions(signal)
  let items = []
  let failed = false
  let checked = 0
  for (const { header: { id, cwd, origin } } of records) {
    signal.throwIfAborted()
    if (!wanted.has(id) || cwd === undefined || origin === 'subagent' || origin === 'side' || !allowed(id)) continue
    try {
      const snippet = await readInput(ctx, id, term, signal, surface)
      if (snippet) items.push({ sessionId: id, snippet })
    } catch {
      signal.throwIfAborted()
      // 删除或不可读的单个会话不应遮住其他会话的结果。
      failed = true
    }
    if (++checked % 20 === 0) {
      if (items.length) yield items.filter(item => allowed(item.sessionId))
      items = []
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  if (items.length) yield items.filter(item => allowed(item.sessionId))
  if (failed) throw new Error('部分会话无法读取。')
}

export function apply(ctx) {
  // 独立的第三方来源可以没有 DSH 的原生会话存储。
  ctx.inject(['loader', 'typert', 'sessionQuery', 'remoteAccess'], async scope => {
    const [{ TypertRemoteService }, { foldSurface }, { currentSessionMessageProjections }] = await Promise.all([
      scope.loader.import('@deepseek-ai/dsh-typert-protocol'),
      scope.loader.import('@deepseek-ai/dsh-session-store'),
      scope.loader.import('@deepseek-ai/dsh-session-format-catalog/message-projections'),
    ])
    const surface = events => foldSurface(events, currentSessionMessageProjections)
    class InputSearch extends TypertRemoteService {
      constructor() { super(scope, 'searchEverywhereInputs') }
      async *search(query, sessionIds, signal) {
        yield* searchNativeInputs(this.ctx, query, sessionIds, signal, surface)
      }
    }
    new InputSearch()
    scope.typert.register({ package: inputSearchApi.package, face: 'host', schemas: [],
      invocations: inputSearchApi.descriptors, model: { services: [], events: [], objects: [] } })
  })
}
