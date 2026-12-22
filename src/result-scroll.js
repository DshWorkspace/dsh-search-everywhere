import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { isMobileDevice } from '@deepseek-ai/dsh-client-ui-primitives'
import { pageOffset, visibleRows } from './paging.js'

// 行坐标和 scrollTop 使用同一个原点。保留浮点精度，避免缩放后漏掉露出半行的结果。
function measure(list, virtual) {
  const rect = list.getBoundingClientRect()
  const top = list.scrollTop
  const origin = rect.top - top
  return {
    top, height: rect.height, max: list.scrollHeight - list.clientHeight, count: virtual.options.count,
    row(index) {
      // 跨越已挂载范围时先用虚拟列表的累计坐标，屏幕边缘的半行仍按真实矩形判定。
      const item = virtual.measurementsCache[index]
      const node = virtual.elementsCache.get(item.key)
      // 重排时元素缓存可能还指向已卸载的行。其零矩形会破坏二分查找要求的坐标顺序。
      if (!node?.isConnected) return { top: item.start, bottom: item.end }
      const box = node.getBoundingClientRect()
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
export function useResultScroll(view, setView, at, results) {
  const list = useRef(null)
  const count = results.length
  const virtual = useVirtualizer({
    count,
    getScrollElement: useCallback(() => list.current, []),
    getItemKey: useCallback(i => results[i].kind + ':' + results[i].id, [results]),
    // 只给尚未挂载的行估高，数值对应原生候选行与附带一行路径的候选行。
    estimateSize: i => {
      const row = results[i]
      if (row.reply) return isMobileDevice() ? 44 : row.reply === 'final' ? 34 : 28
      const twoLines = row.targetLabel || row.kind === 'project' && row.path || row.kind === 'session' && (row.path || row.detail)
      return (twoLines ? 52 : 34) + (row.snippet ? 18 : 0)
    },
    initialRect: { width: 0, height: 600 },
    // 软键盘上方可能只剩两三行，避免为屏幕外的路径和标题批量挂载测量节点。
    overscan: isMobileDevice() ? 3 : 10,
  })
  const items = virtual.getVirtualItems()
  const extent = virtual.getTotalSize()
  const before = items[0]?.start ?? 0
  const after = Math.max(0, extent - (items.at(-1)?.end ?? 0))
  const [range, setRange] = useState({ first: 0, last: -1 })
  function highlight(index) {
    setView(old => old.index === index && old.manual ? old : { ...old, index, manual: true })
  }

  function refresh() {
    if (!list.current) return
    const next = readRange(measure(list.current, virtual))
    setRange(old => Object.keys(next).every(key => old[key] === next[key]) ? old : next)
    if (next.last >= 0) setView(old => {
      const index = Math.max(next.head, Math.min(next.tail, old.index))
      return index === old.index ? old : { ...old, index, manual: true }
    })
  }

  // 默认高亮跟随最新排名。用户已指定目标时，异步重排不能改变回车将打开的条目。
  const previous = useRef()
  useLayoutEffect(() => {
    const last = previous.current
    if (last && (last.category !== view.category || last.query !== view.query || last.parent !== view.parent)) {
      previous.current = undefined
    }
    if (!count) return
    if (view.manual && previous.current && last.results !== results) {
      const index = results.findIndex(row => row.id === last.row.id && row.kind === last.row.kind)
      if (index >= 0 && index !== at) {
        previous.current = { ...last, results }
        virtual.scrollToIndex(index, { align: 'auto' })
        highlight(index)
        return
      }
    }
    previous.current = { category: view.category, query: view.query, parent: view.parent, results, row: results[at] }
  }, [view.category, view.query, view.parent, view.manual, results, at])

  // 索引重建期间空列表会把 scrollTop 截到零。等有结果、占位恢复后再恢复半行位置。
  const populated = count > 0
  useLayoutEffect(() => {
    if (!list.current || !populated) return
    list.current.scrollTop = view.offset ?? 0
    refresh()
  }, [view.category, view.query, view.parent, view.editor, populated])

  useLayoutEffect(() => {
    if (!list.current) return
    const observer = new ResizeObserver(refresh)
    observer.observe(list.current)
    refresh()
    return () => observer.disconnect()
  }, [count, view.editor, extent])

  function move(delta) {
    if (!count) return
    const index = (at + delta + count) % count
    virtual.scrollToIndex(index, { align: 'auto' })
    highlight(index)
  }

  function turn(direction) {
    const element = list.current
    if (!count || !element) return
    const before = measure(element, virtual)
    const offset = at - readRange(before).head
    element.scrollTop = pageOffset(before, direction)
    // 接近末尾时浏览器会钳制滚动量。用落定后的可见行恢复高亮在屏内的位置。
    const next = readRange(measure(element, virtual))
    setRange(next)
    highlight(Math.max(next.head, Math.min(next.tail, next.head + offset)))
  }

  return { list, range, move, turn, highlight, refresh, items, before, after, measure: virtual.measureElement }
}
