import { memo, useLayoutEffect, useMemo } from 'react'
import { matchRanges } from '@deepseek-ai/dsh-client-ui-sidebar-files/src/client/search-tree.ts'
import {
  Button, IconChevronLeftOutlineRegular, IconChevronRightOutlineRegular, IconCheckOutlineRegular,
  IconDataOutlineRegular, IconFolderCloseRegular, IconFolderOpenRegular, IconKeyboardOutlineRegular,
  IconNewChatOutlineRegular, IconSettingsOutlineRegular, PathLabel, ShortcutKeys, Tag, relativeTime,
} from '@deepseek-ai/dsh-client-ui-primitives'
import directory from '@deepseek-ai/dsh-client-ui-directory-picker-browse/src/client/DirectoryBrowser.module.css'
import menu from '@deepseek-ai/dsh-client-ui-input-trigger/src/client/MenuView.module.css'
import model from '@deepseek-ai/dsh-client-ui-model-selection/src/client/ModelSelect.module.css'
import workspace from '@deepseek-ai/dsh-client-ui-workspace/src/client/rows/Rows.module.css'
import styles from './palette.module.css'
import { RevealIcon } from './reveal.jsx'
import reveal from './reveal.module.css'

const icons = {
  session: IconNewChatOutlineRegular, action: IconKeyboardOutlineRegular,
  settings: IconSettingsOutlineRegular, model: IconDataOutlineRegular,
}

// 不拆改 PathLabel 和原话片段的 DOM。一个词可以横跨目录与文件名两个文本节点。
function highlightMatches(container, query) {
  if (!query || !CSS.highlights) return
  const name = 'dsh-search-everywhere-match'
  const matches = new Highlight()
  const terms = [...new Set(query.split(/\s+/u))]
  for (const field of container.querySelectorAll('[data-search-field]')) {
    // 原话中的换行和制表符显示为等长空格，仍按原文查找整句。
    const snippet = field.dataset.searchField === 'snippet'
    const text = snippet ? field.title : field.textContent
    const ranges = snippet ? matchRanges(text, query) : terms.flatMap(term => matchRanges(text, term))
    if (!ranges.length) continue
    const walker = document.createTreeWalker(field, NodeFilter.SHOW_TEXT)
    let offset = 0
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const limit = offset + node.length
      for (const [start, end] of ranges) {
        if (start >= limit || end <= offset) continue
        matches.add(new StaticRange({
          startContainer: node, startOffset: Math.max(0, start - offset),
          endContainer: node, endOffset: Math.min(end, limit) - offset,
        }))
      }
      offset = limit
    }
  }
  if (!matches.size) return
  CSS.highlights.set(name, matches)
  return () => { if (CSS.highlights.get(name) === matches) CSS.highlights.delete(name) }
}

/** 窄窗优先留出命中和后文的位置，长前缀从左侧省略。悬停仍可查看完整片段。 */
function InputSnippet({ text, query }) {
  const start = matchRanges(text, query)[0]?.[0] ?? 0
  const line = text.replace(/[\r\n\t]/gu, ' ')
  return <span className={workspace.meta + ' ' + styles.snippet} title={text} data-search-field="snippet">
    {start > 0 && <span dir="rtl"><bdi>{line.slice(0, start)}</bdi></span>}
    <span>{line.slice(start)}</span>
  </span>
}

/** 与原生输入候选菜单共用单一高亮。当前使用状态独立标注，不随光标移动。 */
const Result = memo(function Result({ row, active, current, index, mixed, drillable, prefix, t, count, time, provider, measure, total, query }) {
  const project = row.kind === 'project'
  // 项目行内有独立的准星按钮，外层只承担列表选项语义，避免嵌套 button。
  const Item = project ? 'div' : 'button'
  const Icon = project ? row.expanded ? IconFolderOpenRegular : IconFolderCloseRegular : icons[row.kind]
  const subtitle = row.targetLabel || (row.kind === 'session' && !row.reply && (row.detail || row.path))
  const hint = drillable && t(row.kind === 'settings' ? 'locate' : 'more')
  // 翻屏时只重新格式化变化的行，不重复计算整个会话目录的相对时间。
  let info = provider ? undefined : row.detail
  if (project && count !== undefined) info = t(count === 1 ? 'oneSession' : 'sessions', { n: count })
  if (row.kind === 'session') {
    const { unit, n } = relativeTime(row.updatedAt, Date.now())
    info = row.updatedAt ? time('time.' + unit, { n }) : undefined
  }
  return <div role="presentation" className={directory.rowSeat} ref={measure} data-index={index}>
    <Item type={project ? undefined : 'button'} role="option" tabIndex={-1} id={prefix + index} aria-selected={active}
      aria-posinset={index + 1} aria-setsize={total} aria-current={current || undefined} data-index={index} className={active ? menu.item + ' ' + menu.active : menu.item}
      data-reply={row.reply} title={[row.label, row.targetLabel, row.detail, row.path].filter(Boolean).join('\n')}>
      <span className={menu.itemIcon} aria-hidden="true">{row.reply !== 'commentary' && <Icon size={14} />}</span>
      <span className={model.optionCopy}>
        <span className={model.badgedName}>
          <span className={workspace.title} data-search-field="">{row.label}</span>
          {row.reply === 'final' && row.projectLabel &&
            <span className={workspace.meta + ' ' + styles.replyProject}>{row.projectLabel}</span>}
          {current && <Tag className={model.badge} tone="info"><IconCheckOutlineRegular size={12} /> {t('current')}</Tag>}
          {row.archived && <Tag className={model.badge} tone="neutral">{t('archived')}</Tag>}
        </span>
        {project && row.path && <PathLabel path={row.path} data-search-field="" />}
        {subtitle && <span className={workspace.meta} data-search-field="">{subtitle}</span>}
        {row.snippet && <InputSnippet text={row.snippet} query={query} />}
      </span>
      {info && <span className={workspace.meta} data-search-field={!project && row.kind !== 'session' ? '' : undefined}>{info}</span>}
      {row.shortcut?.keys.length > 0 && <ShortcutKeys className={styles.keys} keys={row.shortcut.keys} />}
      {mixed && !row.reply && <Tag tone="quiet">{t(row.kind)}</Tag>}
      {hint && <span className={menu.trailing + ' ' + styles.actions}>
        {project && <Button size="sm" className={reveal.reveal} tabIndex={-1} data-reveal-project=""
          aria-label={t('revealProject')} aria-keyshortcuts="Shift+Enter" title={t('revealProject') + ' (Shift+Enter)'}>
          <RevealIcon />
        </Button>}
        <span className={menu.drill} data-drill="" title={hint}><IconChevronRightOutlineRegular size={12} /></span>
      </span>}
    </Item>
  </div>
})

/** 保持查询框焦点。键盘滚动经过静止的鼠标时，不能把高亮切回鼠标下的结果。 */
export function Results({ ctx, t, prefix, data, view, results, at, scroll, run, drill, revealProject, canExpand, home }) {
  const counts = useMemo(() => {
    if (home) return
    const total = new Map()
    for (const row of data.sessions) total.set(row.project, (total.get(row.project) ?? 0) + 1)
    return total
  }, [data, home])
  const time = ctx.locale.bind('workspace')
  const mixed = !view.parent && view.category === 'all'
  const provider = view.category === 'model' && results.length && results.every(item => item.detail === results[0].detail)
    ? results[0].detail : undefined
  const query = view.query.trim()
  // 只处理虚拟列表挂载的字段。翻页、改词和异步补齐原话都会替换这一批文本。
  useLayoutEffect(() => highlightMatches(scroll.list.current.parentElement, query),
    [scroll.list, scroll.items, results, provider, query])
  function hover(event) {
    const option = event.target.closest('[role="option"]')
    if (option && (event.movementX || event.movementY)) scroll.highlight(Number(option.dataset.index))
  }
  function pick(event) {
    const option = event.target.closest('[role="option"]')
    if (!option) return
    const row = results[Number(option.dataset.index)]
    if (event.target.closest('[data-reveal-project]')) void revealProject(row)
    else if (event.target.closest('[data-drill]')) drill(row)
    else void run(row)
  }
  return <>
    {provider && <div className={menu.groupTitle} data-search-field="">{provider}</div>}
    <div role="listbox" id={prefix + 'results'} aria-label={t('results')} ref={scroll.list}
      onScroll={scroll.refresh} className={menu.viewport + ' ' + model.optionCopy} onMouseMove={hover}
      onMouseDown={event => { if (event.target.closest('[role="option"]')) event.preventDefault() }} onClick={pick}>
      {/* 复用 DSH 轨迹表的上下占位，动态高度仅表示屏幕外条目占用的滚动距离。 */}
      <div aria-hidden="true" className={directory.rowSeat} style={{ height: scroll.before }} />
      {scroll.items.map(({ index, key }) => {
        const row = results[index]
        return <Result key={key} row={row} index={index} prefix={prefix} total={results.length} measure={scroll.measure}
          active={index === at} mixed={mixed} t={t} time={time} count={counts && (counts.get(row.id) ?? 0)} query={row.snippet && query}
          provider={provider} drillable={canExpand(row)}
          current={row.selected || (row.kind === 'session' && row.id === data.current)
            || (row.kind === 'project' && row.id === data.project)} />
      })}
      <div aria-hidden="true" className={directory.rowSeat} style={{ height: scroll.after }} />
    </div>
  </>
}

/** 计数是当前屏幕实际可见的范围，包含边缘半行。短列表无需翻页。 */
export function Paging({ range, total, turn, t, hint, searching }) {
  const { first, last, previous, next } = range
  const paging = previous || next
  return <div className={directory.footerBar + ' ' + styles.footer}>
    <span role="status" className={workspace.meta}>
      {paging ? t('range', { first: first + 1, last: last + 1, total }) : t('count', { total })}
      {searching && ' · ' + t('searchingInputs')}
    </span>
    <span className={directory.footerGap} />
    {hint && <span className={directory.crumbSeat + ' ' + styles.keys}>
      <ShortcutKeys keys={['→']} /><span className={workspace.meta}>{hint}</span>
    </span>}
    {paging && <>
      <Button size="sm" variant="outline" disabled={!previous} aria-label={t('previous')} aria-keyshortcuts="PageUp"
        icon={<IconChevronLeftOutlineRegular size={14} />} onClick={() => turn(-1)}>
        <span className={styles.keys}>{t('previous')} <ShortcutKeys keys={['PgUp']} /></span>
      </Button>
      <Button size="sm" variant="outline" disabled={!next} aria-label={t('next')} aria-keyshortcuts="PageDown"
        onClick={() => turn(1)}>
        <span className={styles.keys}>{t('next')} <ShortcutKeys keys={['PgDn']} /></span><IconChevronRightOutlineRegular size={14} />
      </Button>
    </>}
  </div>
}
