import test from 'node:test'
import assert from 'node:assert/strict'
import { visibleRows, pageOffset } from '../src/paging.js'

// 在实际行的坐标系中验证滚动目标，不用固定条数推算。
function list(heights, height) {
  let y = 0
  const rows = heights.map(size => {
    const top = y
    y += size
    return { top, bottom: y }
  })
  return top => ({ top, height, max: Math.max(0, y - height), count: rows.length, row: i => rows[i] })
}

test('任意滚动位置按最后可见行翻页，向前翻以第一条可见行结束', () => {
  const view = list(Array(100).fill(40), 400)
  // 第 3 条和第 13 条只显示半行。
  const start = view(100)
  assert.deepEqual(visibleRows(start), { first: 2, last: 12 })
  const next = view(pageOffset(start, 1))
  assert.equal(next.top, 480)
  assert.deepEqual(visibleRows(next), { first: 12, last: 21 })
  assert.equal(pageOffset(next, -1), 80)
  assert.equal(pageOffset(view(0), 1), 400)
  assert.equal(pageOffset(view(400), -1), 0)
  assert.equal(pageOffset(view(120), 1), 520)
  assert.equal(pageOffset(view(520), 1), 920)
})

test('长短行混排、分数像素和不同窗口高度下，每行都能完整看到，双向翻页均可到达边界', () => {
  const heights = Array.from({ length: 100 }, (_, i) => [34, 51.75, 47.5, 35.25][i % 4])
  for (const height of [125, 249, 401, 650]) {
    const view = list(heights, height)
    for (const direction of [1, -1]) {
      let state = view(direction === 1 ? 0 : view(0).max)
      const read = new Set()
      for (let page = 0; page <= heights.length; page++) {
        const { first, last } = visibleRows(state)
        for (let i = first; i <= last; i++) {
          const item = state.row(i)
          if (item.top >= state.top && item.bottom <= state.top + height) read.add(i)
        }
        const next = pageOffset(state, direction)
        if (next === state.top) break
        assert.ok(direction * (next - state.top) > 0)
        state = view(next)
      }
      assert.equal(state.top, direction === 1 ? state.max : 0)
      assert.equal(read.size, heights.length)
    }
  }
})

test('短列表、空列表和不足一行的视口均有确定边界', () => {
  for (const rows of [[], [34], [40, 60]]) {
    const state = list(rows, 100)(0)
    assert.equal(pageOffset(state, 1), 0)
    assert.equal(pageOffset(state, -1), 0)
    assert.deepEqual(visibleRows(state), { first: 0, last: rows.length - 1 })
  }
  const view = list([45, 60], 30)
  assert.ok(pageOffset(view(0), 1) > 0)
  assert.ok(pageOffset(view(75), -1) < 75)
})
