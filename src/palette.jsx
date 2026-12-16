import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import {
  Button, IconCloseOutlineRegular, IconSearchOutlineRegular, Input,
  Modal, SegmentedTabs, Switch, Tag, modalSelector, observeComposition,
} from '@deepseek-ai/dsh-client-ui-primitives'
import guide from '@deepseek-ai/dsh-client-ui-agent-preset/src/client/PresetGuideDialog.module.css'
import preset from '@deepseek-ai/dsh-client-ui-agent-preset/src/client/AgentPresetSection.module.css'
import directory from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/DirectoryBrowser.module.css'
import { Paging, Results } from './results.jsx'
import { useResultScroll } from './result-scroll.js'
import { createIndex, initialRows, updateRecent } from './search.js'
import { activeModels, modelRows } from './models.js'
import { SettingEditor } from './setting-editor.jsx'
import { projectActions, sessionActions } from './actions.js'

const categories = ['all', 'project', 'session', 'action', 'settings', 'model']
const none = () => null
const idle = () => () => {}
const root = { category: 'all', query: '', index: 0 }
const canExpand = row => row?.kind === 'project' || row?.kind === 'session' || row?.editor || row?.choices

function useModels(ctx, id) {
  const owner = useMemo(() => activeModels(ctx, id), [ctx, id])
  const directory = owner?.directory
  const state = useSyncExternalStore(directory?.subscribe ?? idle, directory?.getSnapshot ?? none)
  useEffect(() => { owner?.load() }, [owner])
  return useMemo(() => ({
    rows: state ? modelRows(state, owner.select) : [],
    loading: state?.status === 'loading' || state?.status === 'selecting', error: state?.error,
  }), [state, owner])
}

/** 每一层独立保存查询和光标位置。返回时恢复原列表，不重新发起会话操作。 */
export function Palette({ page, ctx, enabled, used, t, close }) {
  const { data, rows, sessionId, recent } = page
  const [view, setView] = useState(root)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const alive = useRef(false)
  const input = useRef(null)
  const composition = useRef(null)
  const prefix = useId()
  const shift = useSyncExternalStore(enabled.subscribe, enabled.getSnapshot)
  const models = useModels(ctx, sessionId)
  const menu = view.menu
  const choices = useSyncExternalStore(menu?.resolution.source.subscribe ?? idle, menu?.resolution.source.getSnapshot ?? none)
  const entries = useMemo(() => {
    if (menu) return menu.rows()
    if (view.items) return view.items
    if (view.category === 'model') return models.rows
    if (view.category === 'all') return [...rows, ...models.rows]
    return rows.filter(row => row.kind === view.category)
  }, [menu, choices, view.items, view.category, rows, models.rows])
  const index = useMemo(() => createIndex(entries), [entries])
  const results = useMemo(() => !view.parent && view.category === 'all' && !view.query.trim()
    ? initialRows(rows, data.current, data.project, recent, used.getSnapshot())
    : index.search(view.query), [view.parent, view.category, view.query, index, data, rows, recent, used])
  const at = Math.min(view.index, results.length - 1)
  const selected = results[at]
  const scroll = useResultScroll(view, setView, at, results.length)
  useLayoutEffect(() => {
    alive.current = true
    // 输入栏解锁时会恢复选区，原生 Modal 只负责初次聚焦、Tab 和关闭还原。
    // 仅当前景仍属于搜索对话框时，阻止后台控件取走随后的输入。
    const dialog = input.current.closest('[role="dialog"]')
    const keepFocus = event => {
      if (dialog.contains(event.target)) return
      const top = [...document.querySelectorAll(modalSelector)].at(-1)
      if (top === dialog) {
        const target = input.current ?? dialog.querySelector('[data-settings-editor]')
        target?.focus({ preventScroll: true })
      }
    }
    document.addEventListener('focusin', keepFocus)
    composition.current = observeComposition(document)
    return () => {
      alive.current = false
      document.removeEventListener('focusin', keepFocus)
      composition.current.dispose()
    }
  }, [])
  useEffect(() => () => menu?.resolution.dispose(), [menu])

  useLayoutEffect(() => {
    if (!view.editor) input.current?.focus()
  }, [view.editor])

  function change(next) {
    setError('')
    setView(next)
    input.current?.focus()
  }
  function back() {
    if (view.parent) change(view.parent)
    else close()
  }
  function category(key) {
    change({ ...root, category: key, query: view.query })
  }
  // 先完成原生弹窗的回焦，再把键盘交给目标页面。
  function closeAndRun(row) {
    flushSync(close)
    row.run()
  }
  function currentLevel(row) {
    // 触摸和点击可以直接选中另一行，返回时以实际打开的目标为准。
    return { ...view, index: results.indexOf(row), offset: scroll.list.current.scrollTop }
  }
  function drill(row) {
    if (row.kind === 'settings') return closeAndRun(row)
    const next = { ...root, parent: currentLevel(row), title: row.label }
    if (row.kind === 'session') change({ ...next, menu: sessionActions(ctx, t, row) })
    else change({ ...next, items: row.items ?? projectActions(t, data, row) })
  }
  async function run(row) {
    if (!row || saving) return
    if (row.available && !row.available()) return close()
    if (row.editor) return change({ ...root, parent: currentLevel(row), editor: row })
    if (row.choices) return change({ ...root, parent: currentLevel(row), title: row.label, items: row.choices() })
    if (row.items || row.archived) return drill(row)
    if (row.category) return change({ ...root, category: row.category })
    if (row.kind === 'model') {
      setSaving(true)
      try {
        await row.run()
        if (alive.current) close()
      } catch (e) {
        setSaving(false)
        setError(e.message || t('failed'))
      }
      return
    }
    if (row.kind === 'action' && !view.parent) used.set(updateRecent(used.getSnapshot(), row.id))
    // 会话菜单在弹窗卸载时释放，需要先提交选择。
    if (menu) {
      row.run()
      close()
    } else {
      closeAndRun(row)
    }
  }
  function turn(direction) {
    input.current.focus({ preventScroll: true })
    scroll.turn(direction)
  }
  function keydown(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || composition.current?.guards(event.nativeEvent)) return
    if (view.editor && document.querySelector('[data-menu-popup], [role="menu"]')) return
    if (event.key === 'Escape' && !event.shiftKey) {
      event.preventDefault()
      if (!event.repeat) back()
      return
    }
    if (saving || event.target !== input.current || (event.shiftKey && event.key !== 'Tab')) return
    const field = input.current
    const caret = field.selectionStart === field.selectionEnd
    switch (event.key) {
      case 'Tab':
        if (view.parent) return
        category(categories[(categories.indexOf(view.category) + (event.shiftKey ? -1 : 1) + categories.length) % categories.length])
        break
      case 'ArrowUp': scroll.move(-1); break
      case 'ArrowDown': scroll.move(1); break
      case 'PageUp': turn(-1); break
      case 'PageDown': turn(1); break
      case 'ArrowRight':
        if (!caret || field.selectionEnd !== field.value.length || !canExpand(selected)) return
        if (!event.repeat) drill(selected)
        break
      case 'ArrowLeft':
        if (!view.parent || !caret || field.selectionStart !== 0) return
        if (!event.repeat) back()
        break
      case 'Enter': if (!event.repeat) void run(selected); break
      default: return
    }
    event.preventDefault()
  }
  const tabs = categories.map(value => ({ value, label: t(value === 'session' ? 'sessionTab' : value), id: prefix + value, panelId: prefix }))
  return <Modal open title={t('open')} headless={!view.editor} closeLabel={t('close')} onClose={close}
    className={view.editor ? preset.dialog : guide.guideDialog + ' ' + preset.dialog}
    shortcutModal="searchEverywhere" onKeyDownCapture={keydown}>
    {view.editor ? <SettingEditor row={view.editor} t={t} back={back} locate={() => closeAndRun(view.editor)} /> : <>
      <header className={directory.header}>
        <div className={guide.guideTitleRow}>
          <h2 className={preset.title}>{t('open')}</h2>
          <div className={guide.guideExampleHeader}>
            <Tag tone="quiet">{t('shift')}</Tag>
            <Switch checked={shift} onChange={value => enabled.set(value)} label={t('shift')} title={t('shift')} />
            <Button className={guide.guideClose} aria-label={t('close')} onClick={close}>
              <IconCloseOutlineRegular size={18} />
            </Button>
          </div>
        </div>
        <Input type="search" ref={input} data-modal-autofocus autoComplete="off" spellCheck={false}
          icon={<IconSearchOutlineRegular size={16} />} aria-label={t('filter')}
          aria-controls={prefix + 'results'} aria-activedescendant={at >= 0 ? prefix + at : undefined}
          placeholder={view.title ?? t('placeholder')} value={view.query}
          onChange={event => change({ ...view, query: event.target.value, index: 0, offset: 0 })} />
        {view.parent ? <div className={guide.guideExampleHeader}>
          <Button size="sm" onClick={back}>← {t('back')}</Button>
          <span className={directory.rowName} title={view.title}>{view.title}</span>
        </div> : <SegmentedTabs size="sm" items={tabs} value={view.category} onChange={category} label={t('categories')} />}
      </header>
      <div className={directory.content} id={prefix} role="tabpanel" aria-labelledby={view.parent ? undefined : prefix + view.category}>
        {error && <span role="alert" className={directory.error}>{error}</span>}
        {!results.length && <div className={directory.status}>{view.category === 'model' && !models.rows.length
          ? models.loading ? t('wait') : models.error || t('unavailable') : t('empty')}</div>}
        <Results {...{ ctx, t, prefix, data, view, results, at, scroll, run, drill, canExpand }} />
      </div>
      <Paging hint={canExpand(selected) && t(selected.kind === 'settings' ? 'locate' : 'more')}
        range={scroll.range} total={results.length} turn={turn} t={t} />
    </>}
  </Modal>
}
