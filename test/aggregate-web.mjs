import assert from 'node:assert/strict'
import { codexThreadId } from './codex.mjs'

/** 模拟原生控制器先就绪。等待真实结果和输入栏回读，不依赖服务器返回速度。 */
export async function checkAggregate(page, project, typeQuery) {
  const dialog = page.getByRole('dialog', { name: 'Search everywhere' })
  const open = () => page.getByRole('button', { name: 'Search everywhere', exact: true }).click()
  const input = dialog.getByRole('searchbox')
  const option = text => dialog.getByRole('option').filter({ hasText: text })
  const main = page.locator('[data-slot="main"] [data-conversation-session]:visible')
  const key = name => page.keyboard.press(name)
  const next = new URL(page.url())
  next.searchParams.set('mode', 'aggregate')
  const gate = Promise.withResolvers()
  const catalog = '**/api/codex/catalog*'
  await page.route(catalog, async route => { await gate.promise; await route.continue() })
  const pin = project('Beta').locator('button[aria-pressed]')
  if (process.env.ORDER_PLUGIN) {
    await project('Beta').hover()
    await pin.click()
    await page.getByRole('button', { name: 'View options', exact: true }).click()
    await page.getByRole('menuitem', { name: 'Manual', exact: true }).last().click()
    assert.equal(await pin.getAttribute('aria-pressed'), 'true')
  }
  await page.goto(next.href)
  await project('Alpha').waitFor()
  if (process.env.ORDER_PLUGIN) {
    await project('Beta').locator('button[aria-pressed="true"]').waitFor()
    await pin.click()
    await page.getByRole('button', { name: 'View options', exact: true }).click()
    const manual = page.getByRole('menuitem', { name: 'Manual', exact: true }).last()
    await manual.locator('[data-icon="dsw-icon-check-outline-regular"]').waitFor()
    await page.getByRole('menuitem', { name: 'Last updated', exact: true }).last().click()
  }
  try {
    await page.getByRole('button', { name: 'Search everywhere', exact: true }).click()
    await input.fill(codexThreadId)
    await dialog.getByText('No results').waitFor()
    await typeQuery('history')
    const selected = dialog.getByRole('option', { selected: true })
    await option('Agent history').waitFor({ timeout: 15000 })
    await key('ArrowDown')
    const before = await selected.getAttribute('title')
    // 最终结果正确也可能在等待下一批目录时短暂清空，逐次检查列表提交。
    const observed = await dialog.getByRole('listbox').evaluateHandle(list => {
      const gaps = []
      const observer = new MutationObserver(() => {
        if (!list.textContent.includes('Agent history')) gaps.push(list.parentElement.innerText)
      })
      observer.observe(list, { childList: true })
      return { gaps, observer }
    })
    gate.resolve()
    await option('Palette history').waitFor({ timeout: 15000 })
    assert.deepEqual(await observed.evaluate(({ gaps, observer }) => {
      observer.disconnect()
      return gaps
    }), [], '补齐来源时不能移除已有的会话')
    assert.equal(await selected.getAttribute('title'), before)
    await input.fill(codexThreadId)
    await selected.filter({ hasText: 'Palette history' }).waitFor()
    await typeQuery(codexThreadId.slice(0, 8))
    await option('Retired example').waitFor()
    await dialog.getByRole('option', { selected: true }).filter({ hasText: 'Palette history' }).waitFor()
    await key('Enter')
    await main.getByText('local-one', { exact: true }).first().waitFor()
  } finally {
    gate.resolve()
    await page.unroute(catalog)
  }

  async function choose(query) {
    await open()
    await input.fill(query)
    await option(query).first().click()
    await dialog.waitFor({ state: 'hidden' })
  }
  await open()
  await typeQuery('Retired example')
  await option('Retired example').getByText('Archived', { exact: true }).waitFor()
  await key('Enter')
  await dialog.waitFor({ state: 'hidden' })
  const saved = main.getByText('归档用户原话', { exact: true }).first()
  await saved.waitFor()
  await open()
  await typeQuery('Retired example')
  await option('Retired example').filter({ hasText: 'Current' }).getByText('Archived', { exact: true }).waitFor()
  await option('Retired example').locator('[data-drill]').click()
  await option('Open session').waitFor()
  await key('Escape')
  await input.fill('Palette history')
  await option('Palette history').click()
  await saved.waitFor({ state: 'hidden' })
  await main.getByText('local-one', { exact: true }).first().waitFor()
  await open()
  await dialog.getByRole('tab', { name: 'Projects' }).click()
  await input.fill('CodexOnly')
  await option('CodexOnly').locator('[data-drill]').click()
  await option('Browse project sessions').click()
  await input.fill('归档用户原话')
  await option('Retired example').getByText('归档用户原话', { exact: true }).click()
  await dialog.waitFor({ state: 'hidden' })
  await saved.waitFor()
  await open()
  // 「游」在标题开头，「存」在末尾。来源连续命中也不能放宽另一个词的跳字跨度。
  await input.fill('游存 Codex')
  await dialog.getByText('No results').waitFor()
  // 两条会话均命中标题和原话。等两段原话都返回后，旧标题的前缀不能抢占首位。
  await input.fill('游戏')
  const recent = option('设计游戏管线').filter({ hasText: '每个游戏自己绘制' })
  const old = option('游戏设计').filter({ hasText: '正在制作一个游戏' })
  await Promise.all([recent.waitFor(), old.waitFor()])
  assert.equal(await recent.getAttribute('aria-posinset'), '1')
  assert.equal(await old.getAttribute('aria-posinset'), '2')
  assert.equal(await recent.getAttribute('aria-selected'), 'true')
  // 同一个查询先只有标题跳字命中，后到的用户原话应升至首位。显式选择后则保留回车目标。
  const endpoint = '**/api/codex/search-inputs'
  const selected = dialog.getByRole('option', { selected: true })
  for (const manual of [true, false]) {
    const messages = Promise.withResolvers()
    await page.route(endpoint, async route => {
      await messages.promise
      await route.continue()
    })
    try {
      await typeQuery('显存占用 Codex')
      await selected.filter({ hasText: 'Retired example' }).waitFor()
      if (manual) await key('ArrowDown')
      messages.resolve()
      const hit = option('Palette history').filter({ hasText: '查询显存占用 Codex' })
      await hit.waitFor()
      assert.equal(await hit.getAttribute('aria-posinset'), '1')
      await selected.filter({ hasText: manual ? 'Retired example' : 'Palette history' }).waitFor()
    } finally {
      messages.resolve()
      await page.unroute(endpoint)
    }
  }
  await key('Escape')
  await open()
  await typeQuery('显存占用 ACP')
  await dialog.getByRole('option', { selected: true }).filter({ hasText: 'Agent history' }).waitFor()
  await key('Enter')
  await main.getByText(/Agent One/).first().waitFor()
  await choose('local-two')
  await main.getByText('local-two', { exact: true }).first().waitFor()
  const draft = await main.getAttribute('data-conversation-session')
  const editor = main.locator('[data-composer-input][contenteditable="true"]:visible')
  await editor.pressSequentially('Keep draft')
  await choose('Agent Two')
  await main.getByText(/Agent Two/).first().waitFor()
  assert.equal(await editor.innerText().then(value => value.trim()), '')
  await choose('local-three')
  await main.getByText('local-three', { exact: true }).first().waitFor()
  assert.equal(await main.getAttribute('data-conversation-session'), draft)
  assert.equal(await editor.innerText(), 'Keep draft')
  await choose('DeepSeek-V4-Pro')
  await main.getByText('DeepSeek-V4-Pro', { exact: true }).first().waitFor()

  await open()
  await input.fill('Start with Fresh Agent')
  await option('Start with Fresh Agent').click()
  await option('Fresh Two').click()
  await main.getByText(/Fresh Two/).first().waitFor()

  await open()
  await dialog.getByRole('tab', { name: 'Projects' }).click()
  await input.fill('gzqgl')
  await option('工作区管理').waitFor()
  await input.fill('Codex')
  assert.equal(await option('CodexOnly').getAttribute('aria-setsize'), '1', '同一来源的其他项目不应命中')
  await typeQuery('Folder 72')
  await option('Folder 72').first().waitFor()
  await key('ArrowRight')
  await dialog.getByText('New session with Codex', { exact: true }).click()
  await main.getByText('local-one', { exact: true }).first().waitFor()
  assert.match(await main.innerText(), /Folder 72/)
  await choose('New session with DeepSeek')
  await main.getByText(/DeepSeek-V4/).first().waitFor()
  assert.match(await main.innerText(), /Folder 72/)
}
