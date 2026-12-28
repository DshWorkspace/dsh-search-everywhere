/** 单按 / 和双击 Shift 共用 DSH 的按键仲裁。任何其他按键都会打断双击。 */
export function keyboardGestures(focusInput) {
  let pressed, released
  function reset() {
    pressed = released = undefined
  }
  return {
    down(input, time) {
      if (input.type === 'reset') return reset()
      const { context, gesture: key } = input
      if (context.modal || context.region === 'terminal' || key.composing || key.defaultPrevented
        || key.repeat || key.alt || key.control || key.meta) return reset()
      if (key.code === 'Slash') {
        reset()
        // DSH 还会把 contenteditable="plaintext-only" 的编辑器归为普通页面。
        if (!key.shift && context.region === 'page' && !context.target?.isContentEditable && focusInput()) input.consume()
        return
      }
      if (pressed || !['ShiftLeft', 'ShiftRight'].includes(key.code)) return reset()
      pressed = { code: key.code, time }
    },
    up(code, time) {
      const valid = pressed?.code === code && time - pressed.time <= 350
      const open = valid && released !== undefined && time - released <= 400
      reset()
      if (valid && !open) released = time
      return open
    },
  }
}

/** 只有双击 Shift 需要额外监听按键释放，并受搜索面板里的开关控制。 */
export function listenForGestures(shortcuts, shiftEnabled, open, focusInput) {
  const gesture = keyboardGestures(focusInput)
  const dispose = shortcuts.observeFixedInput(input => gesture.down(input, performance.now()))
  const release = event => {
    if (gesture.up(event.code, performance.now()) && !event.defaultPrevented && !event.isComposing
      && shiftEnabled.getSnapshot()) open()
  }
  window.addEventListener('keyup', release)
  return () => {
    dispose()
    window.removeEventListener('keyup', release)
  }
}
