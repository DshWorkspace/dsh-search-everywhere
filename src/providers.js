/** 按注册生命周期隔离候选。外部插件只需依赖 Cordis 服务，无需导入本包。 */
export function searchProviders() {
  let providers = []
  const listeners = new Set()
  function publish(next) {
    providers = next
    for (const listener of listeners) listener()
  }
  return {
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener) },
    getSnapshot: () => providers,
    register(provider) {
      if (providers.some(item => item.id === provider.id || item.directory && provider.directory)) {
        throw new Error('Duplicate search provider: ' + provider.id)
      }
      const lifetime = new AbortController()
      const entry = { ...provider, signal: lifetime.signal }
      publish([...providers, entry])
      return () => {
        lifetime.abort()
        publish(providers.filter(item => item !== entry))
      }
    },
  }
}

/** 每个来源独立发布。清单变化仅重读该来源，旧请求不能覆盖新结果。 */
export function observeContributions(providers, options, publish) {
  const batches = new Map()
  function update() {
    const rows = [...batches.values()]
    publish({
      actions: rows.flatMap(batch => batch.actions ?? []),
      models: rows.flatMap(batch => batch.models ?? []),
      loading: rows.some(batch => batch.pending),
      error: rows.find(batch => batch.error)?.error,
    })
  }
  const stops = []
  for (const provider of providers) {
    const kinds = ['action', 'model'].filter(kind =>
      (options.category === 'all' || options.category === kind) && provider[kind + 's'])
    if (!kinds.length) continue
    let request
    function refresh() {
      request?.abort()
      request = new AbortController()
      const signal = AbortSignal.any([provider.signal, request.signal])
      for (const kind of kinds) {
        const key = JSON.stringify([provider.id, kind])
        const field = kind + 's'
        batches.set(key, { pending: true })
        Promise.resolve().then(() => {
          if (!signal.aborted) return provider[field]({ ...options, signal })
        }).then(items => {
          if (signal.aborted) return
          const rows = items.map(item => ({
            ...item, kind, id: JSON.stringify([provider.id, item.id]), workspaceId: options.workspaceId,
            available: () => !signal.aborted && (!item.available || item.available()),
          }))
          batches.set(key, { [field]: rows })
          update()
        }).catch(error => {
          if (signal.aborted) return
          batches.set(key, { error: error.message })
          update()
        })
      }
    }
    refresh()
    const stop = provider.subscribe?.(refresh)
    stops.push(() => { stop?.(); request.abort() })
  }
  update()
  return () => { for (const stop of stops) stop() }
}
