import { resolveSlotLabel } from '@deepseek-ai/dsh-client-ui-slots/src/client/index.ts'
import { focusSetting } from './settings-focus.js'

// 已知项引用原组件的文案键。权限、导入、上传和带独立草稿的表单只允许定位。
const general = {
  language: [{ key: 'language.title', choices: languageChoices, terms: ['语言', 'language', 'locale'] }],
  appearance: [{ key: 'appearance.title', choices: themeChoices,
    terms: ['theme', 'dark mode', 'light mode', 'system', '主题', '外观', '深色模式', '浅色模式', '跟随系统'] }],
  'font-size': [
    { key: 'fontSize.text.title', terms: ['字号', 'font size'] },
    ...['text', 'code', 'terminal'].flatMap(role => [
      { key: 'fontFamily.' + role + '.title', fold: 'fontSize.more' },
      ...role === 'text' ? [] : [{ key: 'fontSize.' + role + '.title', fold: 'fontSize.more' }],
    ]),
  ],
  permission: [{ key: 'title', terms: ['权限', 'permission', '默认权限'] }],
  'transcript-view': [
    { key: 'settings.transcript.title', edit: true },
    { key: 'settings.collapse.title', edit: true },
    { key: 'settings.foldedReplies.title', edit: true },
  ],
  'performance-usage': [{ key: 'settings.performance.title', edit: true, terms: ['性能与用量', 'tokens', 'usage'] }],
  'action-cards': [{ key: 'settings.title', edit: true }],
  'developer-tools': [{ key: 'developerTools.title', edit: true, terms: ['developer tools', '开发工具'] }],
  'new-file-preview': [{ key: 'settings.title', edit: true }],
  'composer-enter': [{ key: 'settings.enter.title', edit: true }],
  'link-opening': [{ key: 'settings.links.title', edit: true }],
  shortcuts: [{ key: 'settings', terms: ['快捷键', 'keyboard shortcuts'] }],
  'session-log-deepseek': [{ key: 'title' }],
  'deepseek-chat-import': [{ key: 'settings.title' }],
}

const codex = {
  'settings.codex.item': {
    permission: general.permission,
    'codex-model-default': [
      { key: 'model', edit: true, terms: ['默认模型', 'default model'] },
      { key: 'effort', edit: true, terms: ['默认思考强度', 'default reasoning effort'] },
    ],
  },
  'settings.codex.history': [
    { key: 'firstItems' }, { key: 'firstMiB' }, { key: 'openTurns' }, { key: 'manualTurns' },
    { key: 'prefetch', edit: true, terms: ['预读', 'prefetch'] },
  ],
  'settings.codex.title': [
    { key: 'model' }, { key: 'useDshTitleService' },
    ...['follow', 'showHistory', 'restoreOnFork', 'restoreManualOnFork'].map(key => ({ key, edit: true })),
  ],
}

function languageChoices(ctx) {
  const { active, locales } = ctx.locale.getSnapshot()
  return locales.map(({ id, label }) => ({
    kind: 'settings', id, label, selected: id === active, run: () => ctx.locale.setLocale(id),
  }))
}

function themeChoices(ctx, translate) {
  const theme = ctx.get('theme')
  return ['light', 'dark', 'system'].map(id => ({
    kind: 'settings', id, label: translate('appearance.' + id), selected: theme.getTheme().preference === id,
    run: () => theme.setTheme(id),
  }))
}

// 不同插件允许在各自的槽内使用相同 ID。内置行只认原生槽与注册来源的组合。
function generalFields(slot, entry) {
  const { id } = entry.options
  if (!slot.startsWith('settings.general.') || !entry.module?.startsWith('@deepseek-ai/')) return [{}]
  const items = Object.hasOwn(general, id) ? general[id] : undefined
  if (!items) return [{}]
  if (id === 'permission' && !entry.inject().hooks?.permission) return []
  if (id === 'link-opening' && !entry.inject().hooks.browserAvailable.getSnapshot()) return []
  if (id === 'transcript-view' && entry.inject().hooks.transcriptView.getSnapshot() === 'verbose') {
    return items.filter(item => item.key !== 'settings.foldedReplies.title')
  }
  return items
}

/** 支持插件在原有列表槽声明 label。不执行未知插件的 inject 或读取整页 DOM 来猜测字段。 */
export function preferenceRows(ctx, section, title, open, live) {
  const rows = []
  const sectionId = section.options.id
  function add(slot, entry, group, item) {
    const translate = entry.locale && ctx.locale.bind(entry.locale)
    const label = item.key ? translate?.(item.key) : resolveSlotLabel(entry.options.label)
    if (!label || label === item.key) return
    const row = {
      kind: 'settings', id: [sectionId, slot, entry.options.id, item.key].join('/'),
      label, detail: title, terms: item.terms, path: group, slot,
      fold: item.fold ? translate(item.fold) : sectionId === 'codex-on-dsh' ? group : undefined,
      available: () => live() && ctx.slots.entriesOfSlot(slot).includes(entry),
      run() {
        if (row.available() && open()) focusSetting(row)
      },
    }
    if (item.choices) row.choices = () => item.choices(ctx, translate)
    if (item.edit) row.editor = { entry, translate }
    rows.push(row)
  }
  if (sectionId === 'general') {
    for (const group of ctx.slots.entriesOfSlot('settings.general.group')) {
      for (const slot of Object.keys(group.children ?? {})) {
        for (const entry of ctx.slots.entriesOfSlot(slot)) {
          for (const item of generalFields(slot, entry)) {
            add(slot, entry, resolveSlotLabel(group.options.label), item)
          }
        }
      }
    }
  } else {
    for (const slot of Object.keys(section.children)) {
      if (section.children[slot].scope !== 'root') continue
      const fields = sectionId === 'codex-on-dsh' && Object.hasOwn(codex, slot) ? codex[slot] : undefined
      const foldKey = slot === 'settings.codex.history' ? 'history' : slot === 'settings.codex.title' ? 'title' : undefined
      const group = foldKey && ctx.locale.bind(section.locale)(foldKey)
      if (group) rows.push({ kind: 'settings', id: sectionId + '/' + slot, label: group, detail: title,
        run() { if (open()) focusSetting({ fold: group, slot }) } })
      for (const entry of ctx.slots.entriesOfSlot(slot)) {
        const items = Array.isArray(fields) ? fields : fields && Object.hasOwn(fields, entry.options.id) && fields[entry.options.id]
        if (!items && section.children[slot].kind !== 'list') continue
        for (const item of items || [{}]) add(slot, entry, group, item)
      }
    }
  }
  return rows
}

const formFields = {
  'agent-loop': { maxParallel: 'agent-loop-parallel' },
  shell: { timeoutMs: 'shell-timeout', maxOutputBytes: 'shell-output' },
  subagent: { subagentMaxDepth: 'subagent-depth', subagentMaxActive: 'subagent-capacity' },
  'web-search': { searchSection: 'web-search-section', fetchSection: 'web-fetch-section' },
}

/** 官方插件表单已经有稳定的控件 ID。只做跳转，表单自己的提交和重置语义保持不变。 */
export function pluginFields(ctx, entry, title, open) {
  if (!entry.module?.startsWith('@deepseek-ai/')) return []
  const fields = formFields[entry.options.id]
  if (!fields) return []
  const t = ctx.locale.bind(entry.locale)
  return Object.entries(fields).map(([key, id]) => ({
    kind: 'settings', id: 'field/' + id, label: t(key), detail: title,
    run() { if (open()) focusSetting({ control: 'plugin-config-' + id }) },
  }))
}
