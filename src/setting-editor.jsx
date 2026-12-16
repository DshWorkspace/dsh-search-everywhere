import { bindSnapshotSelector } from '@deepseek-ai/dsh-client-ui-renderer/src/client/bind.ts'
import { standardHookPropName } from '@deepseek-ai/dsh-client-ui-slots/src/client/renderer.ts'
import {
  Children, Fragment, isValidElement, useEffect, useLayoutEffect, useMemo, useRef,
} from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'

/** 设置行的注入源由 DSH 持有。仅在用户选中已适配的无 store 行时订阅，沿用原有写入和错误状态。 */
function rowProps({ entry, translate }) {
  const { hooks, ...props } = entry.inject()
  for (const [key, store] of Object.entries(hooks ?? {})) {
    props[standardHookPropName(key)] = bindSnapshotSelector(store)
  }
  return { ...props, t: translate }
}

// DSH 一次注册可返回多行。按原生标题或开关的可访问名称选取，避开相邻设置及其副作用。
function contains(node, matches) {
  return isValidElement(node) && (matches(node) || Children.toArray(node.props.children).some(child => contains(child, matches)))
}

function NativeRow({ row, t }) {
  const { entry } = row.editor
  const props = useMemo(() => rowProps(row.editor), [row])
  useEffect(() => { void props.loadModelCatalog?.() }, [props])
  const view = entry.component(props)
  if (view?.type !== Fragment) return view
  const rows = Children.toArray(view.props.children)
  const match = rows.find(item => contains(item, node =>
    node.props.title === row.label || (node.type === Switch && node.props.label === row.label)))
  const error = rows.find(item => item !== match && contains(item, node => node.props.role === 'alert'))
  return <>{match || (!error && <span role="status">{t('wait')}</span>)}{error}</>
}

/** 编辑器只接管进入时的焦点。按键、选项、禁用状态和持久化仍由所属插件的控件处理。 */
export function SettingEditor({ row, t, back, locate }) {
  const root = useRef(null)
  useLayoutEffect(() => {
    const container = root.current
    const observer = new MutationObserver(activate)
    let entered = false
    function activate() {
      const control = container.querySelector('[role="switch"],button[aria-haspopup="menu"]')
      // 加载中、只读或保存中的控件不能获得焦点。将按键留在这一层，
      // 避免 Esc 直接关掉整个面板；可用后不重复开菜单或打断用户的 Tab 导航。
      if (document.activeElement !== document.body && document.activeElement !== container) return
      if (!control || control.disabled) {
        container.focus({ preventScroll: true })
        return
      }
      control.focus({ preventScroll: true })
      if (!entered && control.getAttribute('aria-haspopup') === 'menu') control.click()
      entered = true
    }
    observer.observe(container, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] })
    container.focus({ preventScroll: true })
    activate()
    return () => observer.disconnect()
  }, [])
  return <>
    <Button size="sm" onClick={back}>← {t('back')}</Button>
    <div ref={root} tabIndex={-1} data-settings-editor=""><NativeRow row={row} t={t} /></div>
    <Button size="sm" onClick={locate}>{t('locate')} →</Button>
  </>
}
