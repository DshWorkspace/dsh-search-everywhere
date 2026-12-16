// 连续列表中同时有单行和双行结果。以实际纵坐标查找边缘，滚动时不遍历整个目录。
function lowerBound(count, matches) {
  let low = 0
  let high = count
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (matches(middle)) high = middle
    else low = middle + 1
  }
  return low
}

/** 首尾均包含实际可见的半行。刚好接触视口边缘的相邻行不计入范围。 */
export function visibleRows({ count, row, top, height }) {
  return {
    first: lowerBound(count, i => row(i).bottom > top),
    last: lowerBound(count, i => row(i).top >= top + height) - 1,
  }
}

/** 从滚动后的真实位置翻屏。边缘未读完整的行留给下一屏，分数像素向重叠方向取整。 */
export function pageOffset(view, direction) {
  const { top, height, max, count, row } = view
  if (!count || !max) return 0
  const { first, last } = visibleRows(view)
  if (last < first) return top
  const down = direction > 0
  const edge = row(down ? last : first)
  const screen = top + direction * height
  const target = down
    ? (edge.bottom > screen ? Math.floor(edge.top) : screen)
    : (edge.top < top ? Math.ceil(edge.bottom - height) : screen)
  // 极矮窗口放不下一整行时仍允许连续阅读这一行的余下部分。
  const next = direction * (target - top) < 1 ? screen : target
  return Math.max(0, Math.min(max, next))
}
