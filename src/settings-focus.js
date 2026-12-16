const controls = 'input:not([type="hidden"]),textarea,select,button,[tabindex="0"]'

/** 优先用显式关联的控件，否则在标题所在行中找第一个可交互控件。 */
function fieldControl(root, label) {
  const named = [...root.querySelectorAll('[aria-label]')].find(el => el.getAttribute('aria-label') === label)
  if (named) return named
  const title = [...root.querySelectorAll('label,div,span,h3,h4')].find(el =>
    el.childElementCount === 0 && el.textContent.trim() === label)
  if (!title) return
  if (title.control) return title.control
  for (let node = title.parentElement; node && node !== root; node = node.parentElement) {
    const control = node.querySelector(controls)
    if (control) return control
  }
  return title
}

/** 异步目录或折叠区域可能晚于弹窗挂载。定位仅限这次跳转，用户继续操作时取消等待。 */
export function focusSetting({ control, slot, fold, label }) {
  const cancel = new AbortController()
  const observer = new MutationObserver(locate)
  const timer = setTimeout(done, 5000)
  function done() {
    clearTimeout(timer)
    observer.disconnect()
    cancel.abort()
  }
  function locate() {
    const root = document.querySelector(control ? '[data-slot="main"]' : '[data-shortcut-modal="settings"]')
    if (!root) return
    const area = slot && root.querySelector('[data-slot="' + CSS.escape(slot) + '"]')
    if (fold) {
      const trigger = [...root.querySelectorAll('button[aria-controls][aria-expanded]')]
        .find(el => el.title === fold || el.getAttribute('aria-label') === fold)
      if (trigger?.getAttribute('aria-expanded') === 'false') {
        trigger.click()
        return
      }
    }
    const target = control ? root.querySelector('#' + CSS.escape(control))
      : area && (label ? fieldControl(area, label) : area.querySelector(controls))
    if (!target?.getClientRects().length) return
    if (target.disabled) {
      target.scrollIntoView({ block: 'nearest' })
      return
    }
    done()
    if (target.tabIndex < 0 && !target.hasAttribute('tabindex')) {
      target.tabIndex = -1
      target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true })
    }
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'center', inline: 'nearest' })
  }
  for (const event of ['keydown', 'pointerdown']) {
    document.addEventListener(event, done, { capture: true, signal: cancel.signal })
  }
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'hidden'] })
  requestAnimationFrame(() => { if (!cancel.signal.aborted) locate() })
}
