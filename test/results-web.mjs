import assert from 'node:assert/strict'
import { join } from 'node:path'

/** 读取浏览器实际登记在指定元素里的高亮原文，包括跨越路径分段的命中。 */
export function highlightedText(locator) {
  return locator.evaluate(element => {
    const ranges = CSS.highlights.get('dsh-search-everywhere-match') ?? []
    return [...ranges].filter(range => element.contains(range.startContainer)).map(range =>
      range.startContainer.data.slice(range.startOffset, range.endOffset))
  })
}

/** 从屏幕坐标独立核对实际可读范围。保留半行及变高场景，不能用组件内部的翻页计算作预期。 */
async function range(list) {
  return list.evaluate(element => {
    const { top, bottom } = element.getBoundingClientRect()
    const rows = [...element.querySelectorAll('[role="option"]')].map(node => ({
      index: Number(node.getAttribute('aria-posinset')) - 1, box: node.getBoundingClientRect(),
    }))
    const full = rows.flatMap(({ index, box }) => box.top >= top - 1 && box.bottom <= bottom + 1 ? [index] : [])
    return { full, first: rows.find(row => row.box.bottom > top + 1)?.index, last: rows.findLast(row => row.box.top < bottom - 1)?.index,
      top: element.scrollTop, end: element.scrollTop + element.clientHeight >= element.scrollHeight - 1 }
  })
}

// 只把一屏内完整可读的行计入。仅检验最后一行是否到达会漏掉中间被跳过的结果。
async function checkEveryRow(page, list, direction) {
  const total = Number(await list.getByRole('option').first().getAttribute('aria-setsize'))
  const seen = new Set()
  for (let step = 0; step < total; step++) {
    const visible = await range(list)
    visible.full.forEach(index => seen.add(index))
    if (direction === 'PageDown' ? visible.end : visible.top <= 1) break
    await page.keyboard.press(direction)
    // 等滚动事件提交本屏的虚拟行，再按屏幕矩形统计。
    await page.evaluate(() => new Promise(requestAnimationFrame))
  }
  assert.equal(seen.size, total, direction + ' 翻屏期间漏掉了结果')
}

export async function checkResults(page, dialog, open, runtime) {
  const key = name => page.keyboard.press(name)
  const query = dialog.getByRole('searchbox')
  const list = dialog.getByRole('listbox')
  const next = dialog.getByRole('button', { name: 'Next page' })
  const previous = dialog.getByRole('button', { name: 'Previous page' })
  const selected = list.getByRole('option', { selected: true })
  await open()
  await key('Tab')
  const { width } = await dialog.boundingBox()
  assert.ok(width >= 680, '桌面宽度应容纳项目名和路径，实际 ' + width)
  await list.getByRole('option').last().waitFor()
  await next.waitFor()
  assert.equal(await previous.isDisabled(), true)
  assert.match(await next.innerText(), /Next page.*PgDn/s)
  assert.match(await previous.innerText(), /Previous page.*PgUp/s)
  const count = Number(await selected.getAttribute('aria-setsize'))
  assert.ok(await list.getByRole('option').count() < count, '屏幕外的项目不应全部挂载')
  assert.equal(count, 100)
  if (process.env.SNAPSHOT) {
    await dialog.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished)))
    await dialog.screenshot({ path: join(runtime, 'projects.png') })
  }
  assert.ok(await list.locator('[data-path-label]').first().evaluate(el => {
    const title = el.previousElementSibling.getBoundingClientRect()
    return title.bottom <= el.getBoundingClientRect().top + 1 && !el.hasAttribute('data-path-clipped')
  }), '项目目录应位于名称下方')
  const second = list.getByRole('option').nth(1)
  await second.locator('[data-drill]').click()
  const inset = await dialog.getByRole('button', { name: /Back/ }).evaluate(button => {
    const header = button.closest('header')
    const style = getComputedStyle(header)
    return header.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom
      - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom)
  })
  assert.ok(Math.abs(inset) < 1, '返回行下方不应在页头内边距之外再留白 ' + inset + 'px')
  await key('Escape')
  assert.equal(await second.getAttribute('aria-selected'), 'true')
  await list.hover()
  await page.mouse.wheel(0, 124)
  await page.waitForFunction(() => document.querySelector('[role="dialog"] [role="listbox"]').scrollTop > 0)
  const before = await range(list)
  assert.ok(before.first > 0)
  await dialog.getByRole('status').filter({ hasText: (before.first + 1) + '–' + (before.last + 1) + ' of ' + count }).waitFor()
  const saved = await selected.getAttribute('id')
  await key('ArrowRight')
  await key('Escape')
  assert.equal(await selected.getAttribute('id'), saved)
  assert.equal((await range(list)).top, before.top)
  await key('PageDown')
  const after = await range(list)
  assert.ok(after.top > before.top)
  assert.ok(after.full[0] >= before.full.at(-1) && after.full[0] <= before.full.at(-1) + 1)
  assert.ok(after.full.includes(Number(await selected.getAttribute('aria-posinset')) - 1))
  await previous.click()
  const back = await range(list)
  assert.ok(back.top < after.top && back.full.at(-1) >= after.full[0] - 1)
  assert.ok(await query.evaluate(el => el === document.activeElement))
  await next.click()
  assert.ok((await range(list)).top > back.top)
  await page.setViewportSize({ width: 540, height: 490 })
  await page.waitForFunction(() => document.querySelector('[role="dialog"]').getBoundingClientRect().width < 540)
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1))
  await list.evaluate(el => { el.scrollTop = 0 })
  await list.locator('[aria-posinset="1"]').waitFor()
  await checkEveryRow(page, list, 'PageDown')
  assert.ok(await next.isDisabled())
  await checkEveryRow(page, list, 'PageUp')
  assert.ok(await previous.isDisabled())
  await key('PageDown')
  await query.pressSequentially('Alpha')
  assert.equal(await next.count(), 0)
  assert.ok((await range(list)).top === 0)
  assert.deepEqual(await highlightedText(selected), ['Alpha', 'Alpha'])
  await query.fill('/aLPHa')
  assert.equal((await highlightedText(selected)).join(''), '/Alpha')
  await query.fill(' 测试  项目 ')
  assert.deepEqual(await highlightedText(selected), ['测试', '项目', '测试', '项目'])
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.locator('[data-sidebar-drawer]').waitFor({ state: 'detached' })
  await query.selectText()
  await key('Backspace')
  assert.deepEqual(await highlightedText(list), [])
  await key('Shift+Tab')
  await dialog.getByRole('tab', { name: 'All', selected: true }).waitFor()
  // 首页只列最近使用的少量条目，用宽匹配触发混合行高的长列表。
  await query.pressSequentially('a')
  await next.waitFor()
  await checkEveryRow(page, list, 'PageDown')
  assert.ok((await highlightedText(selected)).length, '翻页后新挂载的结果也应有高亮')
  await checkEveryRow(page, list, 'PageUp')
  await key('Escape')
  assert.equal(await page.evaluate(() => CSS.highlights.has('dsh-search-everywhere-match')), false)
}
