import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, IconSearchOutlineRegular, modalSelector } from '@deepseek-ai/dsh-client-ui-primitives'
import { useSyncExternalStore } from 'react'
import { labels, locale } from './labels.js'
import { actionRows, commands, terms } from './actions.js'
import { listenForShift } from './keyboard.js'
import { sidebar } from './sidebar.jsx'
import { updateRecent } from './search.js'
import { settingsRows } from './settings.js'
import { Palette } from './palette.jsx'

export const inject = ['slots', 'locale', 'shortcuts', 'sessions', 'workspaces', 'uiWorkspace', 'contextMenus']

/** 双 Shift 和快捷键都关闭后仍能从侧栏进入并恢复偏好。 */
function Launcher({ wide, show, t }) {
  return <Button size="sm" icon={<IconSearchOutlineRegular size={16} />} title={t('open')}
    aria-label={t('open')} onClick={show}>{wide && t('open')}</Button>
}

function Overlay({ panel, ...props }) {
  const page = useSyncExternalStore(panel.subscribe, panel.getSnapshot)
  return page && <Palette {...props} page={page} close={() => panel.set(null)} />
}

/** 操作不预占字母、翻页或浏览器快捷键。由 DSH 管理用户改键和冲突。 */
function register(ctx, key, t, run) {
  const defaults = {}
  const { platform, runtime } = ctx.shortcuts
  if (key === 'open' && runtime === 'web') {
    const binding = platform === 'windows'
      ? { code: 'KeyS', modifiers: ['primary', 'alt'] }
      : { code: 'Comma', modifiers: ['primary', 'shift'] }
    // 其他插件已占用时仍可双击 Shift 或通过侧栏唤起，由用户在原生设置中另行绑定。
    const candidate = ctx.shortcuts.describeBinding(binding)
    if (!candidate.issue && !candidate.conflicts.length) defaults['web:' + platform] = binding
  }
  ctx.effect(() => ctx.shortcuts.register({
    id: 'searchEverywhere.' + key, label: () => t(key), aliases: terms(key),
    regions: ['page', 'editable'], modals: [], defaults,
    resolve: () => ({ status: 'handled', run }),
  }))
}

/** 仅在显式打开时投影目录；按当前页面记录访问次序，不读日志或预加载其他会话。 */
export function apply(ctx) {
  ctx.effect(() => ctx.locale.register(locale, labels))
  const t = ctx.locale.bind(locale)
  const getSidebar = sidebar(ctx)
  const panel = createSnapshotStore(null)
  const enabled = createSnapshotStore(true, { persist: { name: 'dsh.search-everywhere.double-shift' } })
  const recent = createSnapshotStore([])
  const used = createSnapshotStore([])
  const { selection } = ctx.uiWorkspace
  const actions = commands(ctx, getSidebar, recent)
  const show = () => {
    if (document.querySelector(modalSelector) || panel.getSnapshot()) return
    const data = getSidebar()
    if (!data) return
    const target = document.activeElement
    const sessionId = selection.getSnapshot().sessionId
    for (const row of data.projects) row.run = () => actions.switchProject(data, row)
    for (const row of data.sessions) row.run = () => row.archived ? data.notifyArchivedNotOpenable() : data.open(row.id)
    const entries = actionRows(ctx, t, actions.commands, data, target)
    panel.set({ data, sessionId, rows: [...data.projects, ...data.sessions, ...entries, ...settingsRows(ctx, t)], recent: recent.getSnapshot() })
  }
  ctx.effect(() => {
    function selected() {
      const id = selection.getSnapshot().sessionId
      if (panel.getSnapshot()?.sessionId !== id) panel.set(null)
      recent.set(updateRecent(recent.getSnapshot(), id))
    }
    selected()
    return selection.subscribe(selected)
  })
  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: locale, locale, inject: () => ({ panel, ctx, enabled, used }),
  }, Overlay))
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
    name: 'sidebar.footer.action', id: locale, locale, inject: () => ({ show }),
  }, Launcher))
  ctx.effect(() => listenForShift(ctx.shortcuts, enabled, show))
  register(ctx, 'open', t, show)
  for (const [key, run] of Object.entries(actions.commands)) register(ctx, key, t, run)
}
