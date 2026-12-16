import { useLayoutEffect, useRef, useState } from 'react'
import { pageOffset, visibleRows } from './paging.js'

// 行坐标和 scrollTop 使用同一个原点。保留浮点精度，避免缩放后漏掉露出半行的结果。
function measure(list) {
  const rect = list.getBoundingClientRect()
  const top = list.scrollTop
  const origin = rect.top - top
  return {
    top, height: rect.height, max: list.scrollHeight - list.clientHeight, count: list.children.length,
    row(index) {
      const box = list.children[index].getBoundingClientRect()
      return { top: box.top - origin, bottom: box.bottom - origin }
    },
  }
}

function readRange(metrics) {
  const { first, last } = visibleRows(metrics)
  const { top, height, row, max } = metrics
  const head = first < last && row(first).top < top - 0.5 ? first + 1 : first
  const tail = head < last && row(last).bottom > top + height + 0.5 ? last - 1 : last
  return { first, last, head, tail, previous: top > 0.5, next: top < max - 0.5 }
}

/** 保持原生连续滚动。滚轮、触控和拖动滚动条只在高亮移出可读范围时调整回车目标。 */
export function useResultScroll(view, setView, at, count) {
  const list = useRef(null)
  const [range, setRange] = useState({ first: 0, last: -1 })
  function highlight(index) {
    setView(old => old.index === index ? old : { ...old, index })
  }

  function refresh() {
    if (!list.current) return
    const next = readRange(measure(list.current))
    setRange(old => Object.keys(next).every(key => old[key] === next[key]) ? old : next)
    if (next.last >= 0) setView(old => {
      const index = Math.max(next.head, Math.min(next.tail, old.index))
      return index === old.index ? old : { ...old, index }
    })
  }

  // 仅在查询或层级变化时回到起点。子菜单返回时同时恢复原来的半行位置。
  useLayoutEffect(() => {
    if (!list.current) return
    list.current.scrollTop = view.offset ?? 0
    refresh()
  }, [view.category, view.query, view.parent, view.editor])

  useLayoutEffect(() => {
    if (!list.current) return
    const observer = new ResizeObserver(refresh)
    observer.observe(list.current)
    refresh()
    return () => observer.disconnect()
  }, [count, view.editor])

  function move(delta) {
    if (!count) return
    const index = (at + delta + count) % count
    list.current.children[index].scrollIntoView({ block: 'nearest' })
    highlight(index)
  }

  function turn(direction) {
    const element = list.current
    if (!count || !element) return
    const before = measure(element)
    const offset = at - readRange(before).head
    element.scrollTop = pageOffset(before, direction)
    // 接近末尾时浏览器会钳制滚动量。用落定后的可见行恢复高亮在屏内的位置。
    const next = readRange(measure(element))
    setRange(next)
    highlight(Math.max(next.head, Math.min(next.tail, next.head + offset)))
  }

  return { list, range, move, turn, highlight, refresh }
}
