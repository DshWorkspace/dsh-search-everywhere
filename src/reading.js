/** 只处理主会话中的可见滚动区，右栏、终端和预览保持自己的键盘行为。 */
function viewport() {
  return [...document.querySelectorAll('[data-slot="main"] [data-conversation-scroll]')]
    .find(node => node.getClientRects().length && !node.closest('[hidden], [inert]'))
}

/** 先把焦点交给阅读区域，后续方向、翻页和首尾键仍由浏览器滚动。 */
export function readConversation(action) {
  const area = viewport()
  if (!area) return
  if (!area.hasAttribute('tabindex')) {
    area.tabIndex = -1
    area.addEventListener('blur', () => area.removeAttribute('tabindex'), { once: true })
  }
  area.focus({ preventScroll: true })
  if (action === 'read') return
  if (action === 'bottom') {
    area.scrollTop = area.scrollHeight
    return
  }
  const delta = action === 'pageUp' || action === 'previousTurn' ? -1 : 1
  if (action === 'pageUp' || action === 'pageDown') {
    area.scrollBy(0, delta * Math.round(area.clientHeight * 0.9))
    return
  }
  // 工具记录、过程组和答复共享轮次。只以每轮首个可见节点为锚点。
  const top = area.getBoundingClientRect().top
  const anchors = new Map()
  for (const node of area.querySelectorAll('[data-chat-turn]')) {
    const { chatTurn } = node.dataset
    if (!chatTurn || anchors.has(chatTurn) || !node.getClientRects().length) continue
    anchors.set(chatTurn, node.getBoundingClientRect().top - top)
  }
  const offsets = [...anchors.values()]
  const distance = delta < 0 ? offsets.findLast(y => y < -1) : offsets.find(y => y > 1)
  area.scrollBy(0, distance ?? (delta < 0 ? -area.scrollTop : area.scrollHeight))
}

/** 使用来源自身的编辑器恢复插入位置，不重置内容和附件。 */
export function focusInput(ctx) {
  const id = ctx.uiWorkspace.selection.getSnapshot().sessionId
  const scope = id && ctx.sessions.scope(id)
  if (scope) scope.get('conversation')?.input.for(scope).focus()
}
