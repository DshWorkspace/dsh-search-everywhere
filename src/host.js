import z from '@deepseek-ai/schemastery'
import { join } from 'node:path'
import { createInputIndex } from './input-index/service.js'
import { nativeIndex, nativeTexts, searchable } from './input-index/native.js'
import { matchMessages, prepare } from './input-index/match.js'
import { inputSearchApi } from './input-search-api.js'

export const Config = z.object({ doubleShift: z.boolean().default(true).volatile() })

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
  for (const { header } of records) {
    const { id } = header
    signal.throwIfAborted()
    if (!wanted.has(id) || !searchable(header) || !allowed(id)) continue
    try {
      const texts = await nativeTexts(ctx, id, signal, surface)
      const hit = matchMessages(id, prepare(texts), term, 40, 60)
      if (hit) items.push(hit)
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
  const owner = new AbortController()
  const profile = ctx.get('profileContext')
  const index = createInputIndex(profile && join(profile.dir, 'dsh-search-everywhere'), owner.signal,
    message => ctx.logger.warn(message))
  ctx.effect(() => () => owner.abort())
  ctx.provide('searchEverywhereInputIndex', index)
  // 独立的第三方来源可以没有 DSH 的原生会话存储。
  ctx.inject(['loader', 'typert', 'sessionQuery', 'remoteAccess'], async scope => {
    const [{ TypertRemoteService }, { foldSurface }, { currentSessionMessageProjections }] = await Promise.all([
      scope.loader.import('@deepseek-ai/dsh-typert-protocol'),
      scope.loader.import('@deepseek-ai/dsh-session-store'),
      scope.loader.import('@deepseek-ai/dsh-session-format-catalog/message-projections'),
    ])
    const surface = events => foldSurface(events, currentSessionMessageProjections)
    let inputs
    scope.inject(['sessions', 'sessionPersistence'], local => {
      const lifecycle = new AbortController()
      inputs = nativeIndex(local, index, lifecycle.signal, surface)
      local.effect(() => () => { inputs = undefined; lifecycle.abort() })
    })
    class InputSearch extends TypertRemoteService {
      constructor() { super(scope, 'searchEverywhereInputs') }
      async *search(query, sessionIds, signal) {
        if (inputs) return yield* inputs(this.ctx, query, sessionIds, signal)
        yield* searchNativeInputs(this.ctx, query, sessionIds, signal, surface)
      }
    }
    new InputSearch()
    scope.typert.register({ package: inputSearchApi.package, face: 'host', schemas: [],
      invocations: inputSearchApi.descriptors, model: { services: [], events: [], objects: [] } })
  })
}
