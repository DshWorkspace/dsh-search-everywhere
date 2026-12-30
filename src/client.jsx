import { searchProviders } from './providers.js'
import { inputSearchApi } from './input-search-api.js'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { Button, IconSearchOutlineRegular, closeTopModal, modalSelector } from '@deepseek-ai/dsh-client-ui-primitives'
import { useSyncExternalStore } from 'react'
import { labels, locale } from './labels.js'
import { actionRows, commands, sessionBarReveal, terms } from './actions.js'
import { RevealIcon } from './reveal.jsx'
import { listenForGestures } from './keyboard.js'
import { sidebar } from './sidebar.jsx'
import { updateRecent } from './search.js'
import { Palette } from './palette.jsx'

export const inject = ['slots', 'locale', 'shortcuts', 'sessions', 'workspaces', 'uiWorkspace', 'contextMenus']

/** 双 Shift 和快捷键都关闭后仍能从侧栏进入并恢复偏好。 */
function Launcher({ wide, show, t }) {
  return <Button size="sm" icon={<IconSearchOutlineRegular size={16} />} title={t('open')}
    aria-label={t('open')} onClick={event => show('all', event.currentTarget)}>{wide && t('open')}</Button>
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
  const providers = searchProviders()
  const { read: getSidebar, phase, reveal } = sidebar(ctx, t, providers)
  ctx.provide('searchEverywhere', { register: providers.register })
  ctx.inject(['remote', 'remote.session'], async scope => {
    await scope.remote.$mount(inputSearchApi)
    const remote = scope.get('remote.searchEverywhereInputs')
    scope.effect(() => providers.register({
      id: 'dsh.inputs',
      userInputs: ({ query, sessions, signal }) => remote.search(query, sessions.map(row => row.id), signal),
    }))
  })
  const panel = createSnapshotStore(null)
  const initials = new WeakMap()
  const enabled = createSnapshotStore(true, { persist: { name: 'dsh.search-everywhere.double-shift' } })
  const recent = createSnapshotStore([])
  const used = createSnapshotStore([])
  const { selection } = ctx.uiWorkspace
  ctx.inject(['dshSessionBar'], scope => scope.effect(() => scope.dshSessionBar.register({
    id: 'dsh-search-everywhere/reveal', label: () => t('reveal'), Icon: RevealIcon,
    mobileArea: 'more', defaultIconOnly: true,
    ...sessionBarReveal(selection, phase, reveal),
  })))
  const actions = commands(ctx, getSidebar, recent, reveal)
  const show = (category, launcher) => {
    if (panel.getSnapshot()) return
    const layers = document.querySelectorAll(modalSelector)
    if (layers.length) {
      // 只允许抽屉自己的按钮交接唯一的模态层。让 DSH 在同一批更新里回焦并打开搜索。
      if (layers.length !== 1 || layers[0] !== launcher?.closest('[data-shortcut-modal="sidebar"]')) return
      closeTopModal(document)
    }
    const target = document.activeElement
    const sessionId = selection.getSnapshot().sessionId
    const entries = actionRows(ctx, t, actions.commands, target)
    // 反复打开同一目录时仅复用文本的拼音。旧清单释放后不再保留标题或转写。
    const summaries = ctx.sessions.list.getSnapshot().byId
    if (!initials.has(summaries)) initials.set(summaries, new Map())
    panel.set({ sessionId, target, entries, getSidebar, phase, providers, initials: initials.get(summaries),
      switchProject: actions.switchProject, recent: recent.getSnapshot(),
      models: category === 'model', showModels: () => show('model') })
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
  ctx.effect(() => listenForGestures(ctx.shortcuts, enabled, show, actions.commands.focus))
  register(ctx, 'open', t, show)
  for (const [key, run] of Object.entries(actions.commands)) register(ctx, key, t, run)
}
