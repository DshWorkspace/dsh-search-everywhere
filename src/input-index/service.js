import { Worker } from 'node:worker_threads'

/** 每个 Profile 只开一个 Worker。只在首次接入来源时启动，插件卸载后释放连接。 */
export function createInputIndex(directory, owner, warn = () => {}) {
  let worker, serial = 0, failure
  const pending = new Map()
  function stop(error) {
    failure = error
    for (const job of pending.values()) job.reject(error)
    pending.clear()
  }
  owner.addEventListener('abort', () => {
    stop(owner.reason)
    worker?.terminate()
  }, { once: true })

  function call(message) {
    if (owner.aborted || failure) return Promise.reject(owner.reason ?? failure)
    if (!worker) {
      worker = new Worker(new URL('./worker.js', import.meta.url), { workerData: directory })
      worker.on('error', stop)
      worker.on('exit', () => stop(new Error('搜索索引已停止。')))
      worker.on('message', ({ request, result, error, warning }) => {
        if (warning) return warn('会话消息索引无法持久化。' + warning)
        const job = pending.get(request)
        pending.delete(request)
        if (error) job?.reject(new Error(error))
        else job?.resolve(result)
      })
    }
    const job = Promise.withResolvers()
    worker.postMessage({ ...message, request: ++serial })
    pending.set(serial, job)
    return job.promise
  }
  return {
    replies: true,
    open(source, signal, read, options) {
      return openSource(message => call({ ...message, source }), AbortSignal.any([owner, signal]), read, options)
    },
  }
}

/** 来源给出经核实的会话版本。不同浏览器共享同一个读取队列，替换版本会使旧任务自然失效。 */
function openSource(send, signal, read, { batchSize = 8, before = 50, after, replies = false } = {}) {
  // 同一主键覆盖旧缓存。新旧提供者切换时不能将只含用户消息的旧版快照当成完整历史。
  function stamp({ id, version, durable = true }) {
    return { id, version: replies ? 'replies:1:' + version : version, durable }
  }
  const entries = new Map()
  const queue = new Set()
  const priority = new Set()
  const waiting = new Set()
  let running = false, reconciled = false
  function wake() {
    for (const resolve of waiting) resolve()
    waiting.clear()
  }
  signal.addEventListener('abort', () => {
    entries.clear()
    queue.clear()
    priority.clear()
    wake()
    void send({ op: 'release' }).catch(() => {})
  }, { once: true })

  function current(entry) {
    return entries.get(entry.row.id) === entry
  }

  function schedule() {
    if (running || !queue.size || signal.aborted) return
    running = true
    setImmediate(async () => {
      const batch = []
      for (const list of [priority, queue]) {
        for (const id of list) {
          if (batch.length === batchSize) break
          priority.delete(id)
          if (queue.delete(id)) batch.push(entries.get(id))
        }
      }
      try {
        if (!batch.length) return
        const results = await read(batch.map(entry => entry.row), signal)
        signal.throwIfAborted()
        const rows = []
        for (const [i, entry] of batch.entries()) {
          if (!current(entry)) continue
          const texts = results[i]
          if (!Array.isArray(texts)) entry.state = 'failed'
          else rows.push({ ...stamp(entry.row), texts })
        }
        if (rows.length) await send({ op: 'save', rows })
        for (const entry of batch) if (entry.state !== 'failed') entry.state = 'ready'
      } catch {
        for (const entry of batch) entry.state = 'failed'
      } finally {
        running = false
        wake()
        schedule()
      }
    })
  }

  function remove(ids) {
    for (const id of ids) {
      entries.delete(id)
      priority.delete(id)
      queue.delete(id)
    }
    wake()
    return send({ op: 'remove', ids })
  }

  // 只有完整的来源清单能清理磁盘孤儿。项目过滤、授权子集和分页不能触发清理。
  async function sync(rows, complete = false) {
    signal.throwIfAborted()
    const changed = []
    const keep = complete && new Set()
    for (const row of rows) {
      const previous = entries.get(row.id)
      if (complete) keep.add(row.id)
      if (previous && previous.row.version === row.version && previous.row.durable === row.durable
        && previous.state !== 'failed') {
        previous.row = row
        continue
      }
      const entry = { row, state: 'loading' }
      entries.set(row.id, entry)
      queue.delete(row.id)
      priority.delete(row.id)
      changed.push(entry)
    }
    if (complete && (!reconciled || keep.size !== entries.size)) {
      for (const id of entries.keys()) if (!keep.has(id)) {
        entries.delete(id)
        queue.delete(id)
        priority.delete(id)
      }
      wake()
      await send({ op: 'prune', ids: [...keep] })
      reconciled = true
    }
    if (!changed.length) return
    signal.throwIfAborted()
    const active = changed.filter(current)
    try {
      const restored = new Set(await send({ op: 'restore', rows: active.map(entry => stamp(entry.row)) }))
      for (const entry of active) if (current(entry)) {
        if (restored.has(entry.row.id)) entry.state = 'ready'
        else queue.add(entry.row.id)
      }
      schedule()
    } catch (error) {
      for (const entry of active) entry.state = 'failed'
      throw error
    } finally { wake() }
  }

  /** 先交付热命中，随后只检查尚未完成的会话。调用方在交付边界复核权限。 */
  async function* search(query, ids, cancelled) {
    const term = query.trim().toLowerCase()
    if (!term) return
    const lifetime = AbortSignal.any([signal, cancelled])
    const remaining = new Set(ids)
    let failed = false
    while (remaining.size) {
      lifetime.throwIfAborted()
      const ready = new Map()
      for (const id of remaining) {
        const entry = entries.get(id)
        if (entry?.state === 'loading') {
          if (queue.has(id)) priority.add(id)
          continue
        }
        remaining.delete(id)
        if (entry?.state === 'failed') failed = true
        if (entry?.state === 'ready') ready.set(id, entry)
      }
      if (ready.size) {
        const hits = await send({ op: 'search', ids: [...ready.keys()], term, before, after })
        lifetime.throwIfAborted()
        const valid = hits.filter(item => current(ready.get(item.sessionId)))
        if (valid.length) yield valid
      } else if (remaining.size) {
        const { promise, resolve } = Promise.withResolvers()
        waiting.add(resolve)
        lifetime.addEventListener('abort', resolve, { once: true })
        await promise
        lifetime.removeEventListener('abort', resolve)
        waiting.delete(resolve)
      }
    }
    if (failed) throw new Error('部分会话无法读取。')
  }
  return { sync, remove, search }
}
