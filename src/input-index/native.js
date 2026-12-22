import { randomUUID } from 'node:crypto'

export function searchable({ cwd, origin }) {
  return cwd !== undefined && origin !== 'subagent' && origin !== 'side'
}

/** 只读当前可见消息。与 DSH 导出一致，带工具调用的步骤和同轮较早的回复属于过程。 */
export async function nativeTexts(ctx, id, signal, surface, expected) {
  const snapshot = await ctx.sessionQuery.observeSession(id, { signal, projectionMode: 'none' })
  try {
    if (expected && expected.session !== ctx.sessions.get(id)) return
    if (expected && !expected.session && expected.revision !== snapshot.revision) return
    // 活动会话的 surface 由 DSH 增量维护。同一实例且旧内容没有替换时只读取新增事件。
    const state = expected?.state
    const current = expected?.session?.surface
    const generation = current?.contentGeneration
    const start = state && state.generation === generation && state.through <= snapshot.cursor + 1 ? state.through : 0
    const events = await snapshot.data.readEvents(start, snapshot.cursor + 1)
    signal.throwIfAborted()
    if (current && current.contentGeneration !== generation) return
    const texts = start ? state.texts.slice() : []
    let lastReply = start ? state.lastReply : undefined
    for (const seq of (current ?? surface(events)).nodes) {
      if (seq < start || seq > snapshot.cursor) continue
      const { type, data } = events[seq - start]
      const user = type === 'user/message' && data.source.kind === 'user'
      if (!user && (type !== 'assistant/message' || data.interrupted)) continue
      const content = user ? data.content : data.message.content
      const text = content.filter(block => block.type === 'text').map(block => block.text).join('')
      if (user) {
        texts.push(text)
        continue
      }
      // 同轮追加的用户输入可能位于两个步骤之间，不能假定数组末项就是上一次回答。
      const calls = content.some(block => block.type === 'tool-call')
      if (!text && !calls) continue
      if (lastReply && lastReply.turn === data.turn) {
        texts[lastReply.index] = { ...texts[lastReply.index], reply: 'commentary' }
      }
      lastReply = calls ? undefined : { turn: data.turn, index: texts.length }
      if (text) texts.push({ reply: calls ? 'commentary' : 'final', text })
    }
    if (state) Object.assign(state, { generation, through: snapshot.cursor + 1, texts, lastReply })
    return texts
  } finally {
    snapshot[Symbol.dispose]()
  }
}

export function nativeIndex(ctx, service, signal, surface) {
  const instance = randomUUID()
  const live = new WeakMap()
  const index = service.open('dsh:1', signal, async rows => {
    const results = []
    for (const row of rows) {
      signal.throwIfAborted()
      try {
        const texts = await nativeTexts(ctx, row.id, signal, surface, row)
        if (row.session) {
          results.push(row.liveVersion === liveRow(row.session).liveVersion ? texts : undefined)
        } else {
          const latest = await ctx.sessionPersistence.stat(row.id, { signal })
          results.push(latest?.revision === row.revision ? texts : undefined)
        }
      } catch { results.push(undefined) }
    }
    return results
  }, { before: 40, after: 60, batchSize: 4, replies: true })

  // 只在消息提交或可见内容替换时更新，流式分片不触发提取。
  function liveRow(session, stored) {
    if (!live.has(session)) live.set(session, { token: randomUUID(), input: 0 })
    const state = live.get(session)
    const { token, input } = state
    const liveVersion = token + ':' + input + ':' + session.surface.contentGeneration
    // 持久化清单追上当前序号后，才允许这份活动快照在下次启动时复用。
    if (stored && stored.eventCount === session.seq) return { ...stored, session, state, liveVersion }
    return { id: session.id, session, state, version: liveVersion, liveVersion, durable: false }
  }

  function storedRow({ header, location, eventCount, revision }) {
    // JSONL 的物理文件身份和 SQLite 不复用的头段 UUID + 事件数可跨启动核对。
    // 其他后端的 revision 只在同一存储实例内有意义。
    const key = location?.kind === 'jsonl' ? location.path
      : ctx.sessionPersistence.constructor.name === 'SqliteSessionPersistence' && eventCount != null ? 'sqlite' : instance
    return { id: header.id, eventCount, revision, version: JSON.stringify([key, revision]) }
  }

  let previous, listing
  async function refresh() {
    const stored = await ctx.sessionPersistence.list({ signal })
    signal.throwIfAborted()
    const rows = new Map()
    for (const item of stored) if (searchable(item.header)) rows.set(item.header.id, storedRow(item))
    for (const session of ctx.sessions.list()) {
      if (searchable(session.header)) rows.set(session.id, liveRow(session, rows.get(session.id)))
    }
    const prune = !previous || [...previous.keys()].some(id => !rows.has(id))
    previous = rows
    await index.sync([...rows.values()], prune)
    return rows
  }
  function list() {
    return listing ??= refresh().finally(() => { listing = undefined })
  }

  let scheduled
  function reconcile() {
    if (scheduled) return
    scheduled = setImmediate(() => {
      scheduled = undefined
      if (!signal.aborted) void list().catch(() => {})
    })
  }
  ctx.on('session/created', reconcile)
  ctx.on('session/disposed', reconcile)
  // flush 与持久层监听器并行运行，不阻塞写入，也不在每次刷盘时重列整份目录。
  ctx.on('session/flush', session => {
    if (!searchable(session.header)) return
    setImmediate(async () => {
      if (signal.aborted || ctx.sessions.get(session.id) !== session) return
      try {
        const stored = await ctx.sessionPersistence.stat(session.id, { signal })
        if (stored?.eventCount !== session.seq || ctx.sessions.get(session.id) !== session) return
        const row = liveRow(session, storedRow(stored))
        previous?.set(session.id, row)
        await index.sync([row])
      } catch { /* 下次目录核对时继续。 */ }
    })
  })
  ctx.on('session/event', (session, event) => {
    if (!searchable(session.header)) return
    const row = liveRow(session)
    if (event.type === 'user/message' || event.type === 'assistant/message') live.get(session).input++
    else if (previous?.get(session.id)?.liveVersion === row.liveVersion) return
    const next = liveRow(session)
    previous?.set(session.id, next)
    void index.sync([next]).catch(() => {})
  })
  reconcile()

  return async function* search(request, query, ids, cancelled) {
    if (!query.trim() || !ids.length) return
    const rows = await list()
    cancelled.throwIfAborted()
    const allowed = id => rows.has(id) && request.remoteAccess.allows({ kind: 'session', id })
    for await (const batch of index.search(query, ids.filter(allowed), cancelled)) {
      const valid = batch.filter(item => allowed(item.sessionId))
      if (valid.length) yield valid
    }
  }
}
