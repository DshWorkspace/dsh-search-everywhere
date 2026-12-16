import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import {
  Button, IconChevronRightOutlineRegular, IconSearchOutlineRegular, Input, MenuItemButton,
  Modal, SegmentedTabs, Switch, Tag, modalSelector, observeComposition,
} from '@deepseek-ai/dsh-client-ui-primitives'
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

/** 原生对话框内按可用高度分页，查询输入保持焦点，箭头指向回车将执行的行。 */
function pageSize() {
  return Math.min(10, Math.max(2, Math.floor((window.innerHeight - 310) / 36)))
}

function Result({ row, active, run, t }) {
  const caption = row.detail || (row.kind === 'project' ? row.path : '')
  return <MenuItemButton current={active} onSelect={run}
    shortcut={row.shortcut?.keys.length ? row.shortcut : undefined}
    icon={active ? <IconChevronRightOutlineRegular size={16} /> : null}>
    <span title={[row.label, row.detail, row.path].filter(Boolean).join('\n')}>
      <Tag tone={active ? 'solid' : 'neutral'}>{t(row.archived ? 'archived' : row.selected ? 'current' : row.kind)}</Tag>
      {' '}{row.label}{caption && ' · ' + caption}
    </span>
  </MenuItemButton>
}

/** 每一层独立保存查询和光标位置。返回时恢复原列表，不重新发起会话操作。 */
export function Palette({ page, ctx, enabled, used, t, close }) {
  const { data, rows, sessionId, recent } = page
  const [view, setView] = useState(root)
  const [size, resize] = useState(pageSize)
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
  const start = Math.max(0, Math.floor(at / size) * size)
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
    const onResize = () => resize(pageSize())
    window.addEventListener('resize', onResize)
    composition.current = observeComposition(document)
    return () => {
      alive.current = false
      document.removeEventListener('focusin', keepFocus)
      window.removeEventListener('resize', onResize)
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
  function drill(row) {
    if (row.kind === 'settings') return closeAndRun(row)
    const next = { ...root, parent: view, title: row.label }
    if (row.kind === 'session') change({ ...next, menu: sessionActions(ctx, t, row) })
    else change({ ...next, items: row.items ?? projectActions(t, data, row) })
  }
  async function run(row) {
    if (!row || saving) return
    if (row.available && !row.available()) return close()
    if (row.editor) return change({ ...root, parent: view, editor: row })
    if (row.choices) return change({ ...root, parent: view, title: row.label, items: row.choices() })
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
  function move(delta) {
    if (results.length) setView({ ...view, index: (at + delta + results.length) % results.length })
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
      case 'ArrowUp': move(-1); break
      case 'ArrowDown': move(1); break
      case 'PageUp': change({ ...view, index: Math.max(0, at - size) }); break
      case 'PageDown': if (selected) change({ ...view, index: Math.min(results.length - 1, at + size) }); break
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
  return <Modal open title={t('open')} closeLabel={t('close')} onClose={close}
    shortcutModal="searchEverywhere" onKeyDownCapture={keydown}
    footer={view.editor ? null : <>
      <Tag tone="quiet">{Math.max(0, at + 1)} / {results.length}</Tag>
      {results.length > size && <>
        <Button size="sm" aria-label={t('previous')} disabled={!start} onClick={() => change({ ...view, index: start - size })}>‹</Button>
        <Button size="sm" aria-label={t('next')} disabled={start + size >= results.length} onClick={() => change({ ...view, index: start + size })}>›</Button>
      </>}
      {canExpand(selected) && <Button size="sm" onClick={() => drill(selected)}>{t(selected.kind === 'settings' ? 'locate' : 'more')} →</Button>}
      <Switch checked={shift} onChange={value => enabled.set(value)} label={t('shift')} title={t('shift')} />
      <Tag tone="quiet">{t('shift')}</Tag>
    </>}>
    {view.editor ? <SettingEditor row={view.editor} t={t} back={back} locate={() => closeAndRun(view.editor)} /> : <>
      {view.parent ? <Button size="sm" title={view.title} onClick={back}>← {t('back')}</Button>
        : <SegmentedTabs size="sm" items={tabs} value={view.category} onChange={category} label={t('categories')} />}
      <Input type="search" ref={input} data-modal-autofocus autoComplete="off" spellCheck={false}
        icon={<IconSearchOutlineRegular size={16} />} aria-label={t('filter')}
        placeholder={view.title ?? t('placeholder')} value={view.query}
        onChange={event => change({ ...view, query: event.target.value, index: 0 })} />
      <div id={prefix} role="tabpanel" aria-labelledby={view.parent ? undefined : prefix + view.category}>
        {error && <span role="alert">{error}</span>}
        {!results.length && <Tag tone="quiet">{view.category === 'model' && !models.rows.length
          ? models.loading ? t('wait') : models.error || t('unavailable') : t('empty')}</Tag>}
        {results.slice(start, start + size).map((row, i) =>
          <Result key={row.kind + ':' + row.id} row={row} t={t} active={start + i === at} run={() => void run(row)} />)}
      </div>
    </>}
  </Modal>
}
