import { preferenceRows, pluginFields } from './settings-fields.js'

// DSH 在多处复用同一个 settings shell 实例。只有有权查看设置的页面才会注册它。
function settingsShell(ctx) {
  return ctx.slots.entries('sidebar.settings').find(entry => entry.store && entry.inject)
}

function sectionRows(ctx, t) {
  const shell = settingsShell(ctx)
  const sections = shell?.inject().hooks.sections
  if (!sections) return []
  const rows = []
  const pages = ctx.slots.entries('settings.section')
  const seen = new Set()
  const registered = sections.getSnapshot()
  for (const { id, label } of registered) {
    const entry = pages.find(page => page.options.id === id)
    if (!entry || !label || seen.has(id)) continue
    seen.add(id)
    // 搜索期间可热卸载或撤销权限，不能让旧结果误开重用相同 ID 的页面。
    const live = () => shell === settingsShell(ctx) && ctx.slots.entries('settings.section').includes(entry)
    const open = () => {
      if (!live()) return false
      shell.store.create().actions.openSection(id)
      return true
    }
    const terms = [id, entry.module]
    if (id === 'models') terms.push('模型供应商', 'model providers', 'API key')
    const duplicate = registered.some(page => page.id !== id && page.label === label)
    const detail = duplicate ? id : t('settingsPage')
    rows.push({ kind: 'settings', id: 'section/' + id, label, terms, detail, run: open })
    if (entry.children) rows.push(...preferenceRows(ctx, entry, label, open, live))
  }
  return rows
}

// 使用插件管理器自己的目录和跨插件导航，保留原生插件配置页的草稿、校验和保存流程。
function pluginRows(ctx, t) {
  const manager = ctx.slots.entries('main').find(entry => entry.options.key === 'plugins')
  const source = manager?.inject().hooks.configLedger
  const navigation = ctx.get('pluginNavigation')
  if (!source || !navigation) return []
  const ledger = source.getSnapshot()
  const rows = []
  function add(type, id, label, open) {
    const run = () => {
      if (!ctx.slots.entries('main').includes(manager)) return false
      const now = source.getSnapshot()
      if (type === 'items' ? !now.items.some(item => item.id === id) : !now[type].has(id)) return false
      open()
      return true
    }
    rows.push({ kind: 'settings', id: type + '/' + id, label, detail: t('pluginSettings'), terms: [id], run })
    return run
  }
  for (const { id, label } of ledger.items) {
    const open = add('items', id, label || id, () => navigation.openItem(id))
    const entry = ctx.slots.entries('plugins.item').find(item => item.options.id === id)
    if (entry) rows.push(...pluginFields(ctx, entry, label, open))
  }
  for (const name of ledger.bundles) add('bundles', name, name, () => navigation.openBundle(name))
  for (const key of ledger.rows) {
    const split = key.indexOf('#')
    const name = key.slice(0, split)
    const rowId = key.slice(split + 1)
    add('rows', key, name + ' · ' + rowId, () => {
      navigation.openBundle(name)
      manager.store.create().actions.setView({ kind: 'row', name, rowId })
    })
  }
  return rows
}

/** 只投影页面登记信息，启动和查询均不渲染设置组件，也不收集配置值。 */
export function settingsRows(ctx, t) {
  return [...sectionRows(ctx, t), ...pluginRows(ctx, t)]
}
