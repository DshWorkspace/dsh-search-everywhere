import { applyTargetModel } from './models.js'
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { flushSync } from 'react-dom'
import {
  Button, IconCloseOutlineRegular, IconSearchOutlineRegular, Input,
  Modal, SegmentedTabs, Switch, Tag, modalSelector, observeComposition,
} from '@deepseek-ai/dsh-client-ui-primitives'
import guide from '@deepseek-ai/dsh-client-ui-agent-preset/src/client/PresetGuideDialog.module.css'
import preset from '@deepseek-ai/dsh-client-ui-agent-preset/src/client/AgentPresetSection.module.css'
import directory from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/DirectoryBrowser.module.css'
import styles from './palette.module.css'
import { Paging, Results } from './results.jsx'
import { useResultScroll } from './result-scroll.js'
import { updateRecent } from './search.js'
import { usePaletteSearch } from './palette-search.js'
import { SettingEditor } from './setting-editor.jsx'
import { projectActions } from './actions.js'
import { focusInput } from './reading.js'

const categories = ['all', 'project', 'session', 'action', 'settings', 'model']
const root = { category: 'all', query: '', index: 0 }
const headerGroup = guide.guideExampleHeader + ' ' + styles.headerGroup
const canExpand = row => row?.kind === 'project' || row?.kind === 'session' || row?.editor || row?.choices || row?.submenu

/** 每一层独立保存查询和光标位置。返回时恢复原列表，不重新发起会话操作。 */
export function Palette({ page, ctx, enabled, used, t, close }) {
  const [view, setView] = useState(page.models ? { ...root, category: 'model' } : root)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const alive = useRef(false)
  const input = useRef(null)
  const composition = useRef(null)
  const prefix = useId()
  const shift = useSyncExternalStore(fn => enabled.subscribe(fn), () => enabled.get())
  const form = ctx.get('configForms')?.get('dsh-search-everywhere')
  const writable = useSyncExternalStore(fn => form?.subscribe(fn) ?? (() => {}), () => {
    const state = form?.getSnapshot()
    return state?.status === 'ready' && state.writable
  })
  async function changeShift(value) {
    try {
      if (await form?.set('doubleShift', value)) return
    } catch {}
    ctx.contextMenus.notify(t('failed'), false)
  }
  const { results, loading, models, data, directory: getDirectory, home, inputs } = usePaletteSearch(ctx, page, view, used, t)
  const at = Math.min(view.index, results.length - 1)
  const selected = results[at]
  const scroll = useResultScroll(view, setView, at, results)
  useLayoutEffect(() => {
    alive.current = true
    const dialog = input.current.closest('[role="dialog"]')
    // 手机软键盘可能只缩小可视视口。跟随浏览器平移，用户捏合缩放时保留原布局。
    const viewport = window.visualViewport
    function fitKeyboard() {
      if (viewport.scale !== 1) return
      dialog.style.setProperty('--search-height', viewport.height + 'px')
      dialog.style.setProperty('--search-top', viewport.offsetTop + 'px')
    }
    if (viewport) {
      fitKeyboard()
      viewport.addEventListener('resize', fitKeyboard)
      viewport.addEventListener('scroll', fitKeyboard)
    }
    // 输入栏解锁时会恢复选区，原生 Modal 只负责初次聚焦、Tab 和关闭还原。
    // 仅当前景仍属于搜索对话框时，阻止后台控件取走随后的输入。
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
      viewport?.removeEventListener('resize', fitKeyboard)
      viewport?.removeEventListener('scroll', fitKeyboard)
      document.removeEventListener('focusin', keepFocus)
      composition.current.dispose()
    }
  }, [])

  useLayoutEffect(() => {
    if (!view.editor) input.current?.focus()
  }, [view.editor])

  function change(next) {
    setError('')
    setView(next)
    input.current?.focus()
  }
  function dismiss() {
    // Modal 只归还 DOM 焦点，需在浏览器把行首同步给编辑器之前恢复原来的选区。
    flushSync(close)
    const { target } = page
    if (target !== document.activeElement || !target?.matches('[data-composer-input]')) return
    const id = target.closest('[data-conversation-session]')?.dataset.conversationSession
    if (id) return focusInput(ctx, id)
  }
  function back() {
    if (view.parent) change(view.parent)
    else dismiss()
  }
  function category(key) {
    change({ ...root, category: key, query: view.query })
  }
  async function closeAndRun(row) {
    const restoredDraft = dismiss()
    // Lexical 在微任务里提交选区。立即转移焦点会把弹窗回焦产生的行首位置存回草稿。
    if (restoredDraft) await Promise.resolve()
    try {
      await row.run(row.workspaceId)
    } catch (error) {
      ctx.contextMenus.notify(error.message || t('failed'), false)
    }
  }
  function revealProject(row) {
    if (!saving) return closeAndRun({ run: row.reveal })
  }
  function currentLevel(row) {
    // 触摸和点击可以直接选中另一行，返回时以实际打开的目标为准。
    return { ...view, index: results.indexOf(row), offset: scroll.list.current.scrollTop, manual: true }
  }
  function drill(row) {
    if (row.kind === 'settings') return closeAndRun(row)
    const next = { ...root, parent: currentLevel(row), title: row.label }
    if (row.submenu) change({ ...next, ...row.submenu })
    else if (row.kind === 'session') change({ ...next, target: row })
    else if (row.memberOf) change({ ...next, memberOf: row.memberOf })
    else {
      // 最近项目只带摘要，进入操作菜单后再取完整成员和树形展开状态。
      const directory = getDirectory()
      const project = directory.projects.find(item => item.id === row.id)
      if (project) change({ ...next, target: project, items: projectActions(t, directory, project, page.switchProject) })
    }
  }
  async function run(row) {
    if (!row || saving) return
    if (row.available && !row.available()) return close()
    if (row.editor) return change({ ...root, parent: currentLevel(row), editor: row })
    if (row.choices) return change({ ...root, parent: currentLevel(row), title: row.label, items: row.choices() })
    if (row.workspace && !row.workspaceId) {
      return change({ ...root, parent: currentLevel(row), title: row.label, choose: row })
    }
    if (row.submenu || row.memberOf) return drill(row)
    if (row.category) return change({ ...root, category: row.category })
    if (row.kind === 'model') {
      setSaving(true)
      try {
        const target = await row.run(row.workspaceId)
        if (target?.sessionId) await applyTargetModel(ctx, target, page, t)
        if (alive.current) close()
      } catch (e) {
        setSaving(false)
        if (alive.current) setError(e.message || t('failed'))
        else ctx.contextMenus.notify(e.message || t('failed'), false)
      }
      return
    }
    // 原生菜单在弹窗卸载时释放，需要先提交选择。带目标的操作不进入空查询首页。
    if (row.select) {
      row.select()
      return close()
    }
    if (row.kind === 'action' && !view.parent) used.set(updateRecent(used.getSnapshot(), row.id))
    closeAndRun(row)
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
    if (saving || event.target !== input.current) return
    if (event.shiftKey && event.key !== 'Tab') {
      if (event.key === 'Enter' && selected?.kind === 'project') {
        event.preventDefault()
        if (!event.repeat) void revealProject(selected)
      }
      return
    }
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
  return <Modal open title={t('open')} headless={!view.editor} closeLabel={t('close')} onClose={dismiss}
    className={view.editor ? preset.dialog : guide.guideDialog + ' ' + preset.dialog + ' ' + styles.dialog}
    shortcutModal="searchEverywhere" onKeyDownCapture={keydown}>
    {view.editor ? <SettingEditor row={view.editor} t={t} back={back} locate={() => closeAndRun(view.editor)} /> : <>
      <header className={directory.header}>
        <div className={guide.guideTitleRow + ' ' + styles.title}>
          <h2 className={preset.title}>{t('open')}</h2>
          <div className={headerGroup}>
            <Tag tone="quiet">{t('shift')}</Tag>
            <Switch checked={shift} disabled={!writable} onChange={changeShift} label={t('shift')} title={t('shift')} />
            <Button className={guide.guideClose} aria-label={t('close')} onClick={dismiss}>
              <IconCloseOutlineRegular size={18} />
            </Button>
          </div>
        </div>
        <Input type="search" ref={input} data-modal-autofocus autoComplete="off" spellCheck={false}
          icon={<IconSearchOutlineRegular size={16} />} aria-label={t('filter')}
          aria-controls={prefix + 'results'} aria-activedescendant={at >= 0 ? prefix + at : undefined}
          placeholder={view.title ?? t('placeholder')} value={view.query}
          onChange={event => change({ ...view, query: event.target.value, index: 0, offset: 0, manual: false })} />
        {view.parent ? <div className={headerGroup}>
          <Button size="sm" onClick={back}>← {t('back')}</Button>
          <span className={directory.rowName} title={view.title}>{view.title}</span>
        </div> : <SegmentedTabs size="sm" items={tabs} value={view.category} onChange={category} label={t('categories')} />}
      </header>
      <div className={directory.content} id={prefix} role="tabpanel" aria-labelledby={view.parent ? undefined : prefix + view.category}>
        {error && <span role="alert" className={directory.error}>{error}</span>}
        {inputs?.failed && <span role="alert" className={directory.error}>{t('inputError')}</span>}
        {view.category === 'model' && models.rows.length > 0 && models.error && <span role="alert" className={directory.error}>{models.error}</span>}
        {!results.length && !inputs?.failed && <div className={directory.status}>{loading ? t('wait') : view.category === 'model' && !models.rows.length
          ? models.loading ? t('wait') : models.error || t('unavailable') : t('empty')}</div>}
        <Results {...{ ctx, t, prefix, data, view, results, at, scroll, run, drill, revealProject, canExpand, home }} />
      </div>
      <Paging searching={inputs?.loading} hint={canExpand(selected) && t(selected.kind === 'settings' ? 'locate' : 'more')}
        range={scroll.range} total={results.length} turn={turn} t={t} />
    </>}
  </Modal>
}
