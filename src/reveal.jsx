import { Button, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import { useLayoutEffect, useRef } from 'react'
import css from './reveal.module.css'

export function RevealIcon({ size = 16 }) {
  return <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor"
    strokeWidth="1.35" strokeLinecap="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5" />
    <path d="M8 1v3m0 8v3M1 8h3m8 0h3" />
    <circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none" />
  </svg>
}

/** 原行保留工作区 ID，副本和最近项使用各自的位置 ID。已展开时也要重新滚动和提示。 */
export function showWorkspaceRow(id) {
  const row = document.querySelector('[data-sidebar-list-area] [data-row-key="workspace:' + CSS.escape(id) + '"][aria-expanded="true"]')
  if (!row) return false
  row.scrollIntoView({ block: 'start' })
  const color = 'color-mix(in srgb, var(--dsw-alias-state-business-primary) 20%, transparent)'
  row.animate([{ backgroundColor: color }, { backgroundColor: color, offset: 0.45 }, { backgroundColor: 'transparent' }],
    { duration: 1200, easing: 'ease-out' })
  return true
}

/** 收起的桌面侧栏要等标题栏重新挂载，才能用原生清空按钮退出文本搜索。 */
export function RevealButton({ label, onClick, request, browser }) {
  const button = useRef(null)
  const shortcut = browser.useShortcuts(rows => rows.find(row => row.id === 'searchEverywhere.reveal'))
  useLayoutEffect(() => {
    if (!request) return
    const header = button.current.closest('[data-sidebar-workspace-header]')
    const clear = browser.t('search.clear')
    header.querySelector('button[aria-label="' + CSS.escape(clear) + '"]')?.click()
    if (request.hiddenSection) request.done('hiddenSection')
  }, [request])
  return <Tooltip label={label} shortcutKeys={shortcut?.keys} side="bottom" delayMs={500} portal>
    <Button ref={button} size="sm" className={css.reveal} aria-label={label}
      aria-keyshortcuts={shortcut?.aria} onClick={onClick}>
      <RevealIcon />
    </Button>
  </Tooltip>
}
