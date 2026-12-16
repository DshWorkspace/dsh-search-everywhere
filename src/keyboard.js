/** 只允许两次独立、完整的 Shift 按下和释放。按住选字、修饰其他键时丢弃整段。 */
export function shiftGesture() {
  let pressed, released
  function reset() {
    pressed = released = undefined
  }
  return {
    down(input, time) {
      if (input.type === 'reset') return reset()
      const { context, gesture: key } = input
      if (pressed || context.modal || context.region === 'terminal' || key.composing || key.defaultPrevented
        || key.repeat || key.alt || key.control || key.meta || !['ShiftLeft', 'ShiftRight'].includes(key.code)) {
        return reset()
      }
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

/** DSH 已在控件处理后标注组字、终端和遮罩状态。仅补充其固定序列未提供的 keyup。 */
export function listenForShift(shortcuts, enabled, open) {
  const gesture = shiftGesture()
  const dispose = shortcuts.observeFixedInput(input => gesture.down(input, performance.now()))
  const release = event => {
    if (gesture.up(event.code, performance.now()) && !event.defaultPrevented && !event.isComposing
      && enabled.getSnapshot()) open()
  }
  window.addEventListener('keyup', release)
  return () => {
    dispose()
    window.removeEventListener('keyup', release)
  }
}
