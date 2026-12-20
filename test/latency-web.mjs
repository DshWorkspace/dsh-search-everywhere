import assert from 'node:assert/strict'

// 从第二次 Shift 松开或抽屉按钮收到点击开始计时，排除跨进程自动化往返。
export async function checkLatency(page, dialog, open, project) {
  const url = new URL(page.url())
  url.searchParams.set('mode', 'codex')
  await page.goto(url.href)
  await project('CodexOnly').waitFor({ state: 'attached', timeout: 15000 })
  await page.locator('[data-slot="main"] [data-conversation-session]:visible').first().waitFor()
  await page.waitForFunction(() => !document.querySelector('[aria-modal="true"]'))
  await page.evaluate(() => {
    let start
    window.addEventListener('keyup', e => {
      if (e.key === 'Shift') start = performance.now()
    }, true)
    window.addEventListener('click', e => {
      if (e.target.closest('[data-shortcut-modal="sidebar"] button')) start = performance.now()
    }, true)
    document.addEventListener('focusin', event => {
      if (!event.target.matches('[data-shortcut-modal="searchEverywhere"] input')) return
      const elapsed = () => Math.round((performance.now() - start) * 10) / 10
      const sample = { focusMs: elapsed() }
      window.openSample = new Promise(resolve => requestAnimationFrame(() => {
        sample.rafMs = elapsed()
        sample.rows = document.querySelectorAll('[data-shortcut-modal="searchEverywhere"] [role="option"]').length
        requestAnimationFrame(() => resolve({ ...sample, secondRafMs: elapsed() }))
      }))
    })
  })
  const samples = []
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  }
  for (let i = 0; i < 5; i++) {
    await open()
    samples.push(await page.evaluate(() => window.openSample))
    await close()
  }
  console.table(samples)
  assert.ok(samples.every(item => item.rows > 0 && item.rows <= 11), '空查询不能把完整会话目录挂载到页面上')

  const count = Number(process.env.BENCH)
  const list = dialog.getByRole('listbox')
  const options = list.getByRole('option')
  const query = dialog.getByRole('searchbox')
  const selected = list.getByRole('option', { selected: true })
  await open()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  await dialog.getByRole('status').filter({ hasText: 'of ' + count + ' results' }).waitFor()
  await selected.waitFor()
  console.log('会话分类挂载行数', await options.count())
  assert.ok(await options.count() < 64, '滚动区只需挂载屏幕附近的行')
  await page.keyboard.press('ArrowUp')
  await selected.filter({ hasText: '测试 ' + (count - 1) }).waitFor()
  await page.keyboard.press('ArrowDown')
  await selected.filter({ hasText: 'Palette history' }).waitFor()
  await query.pressSequentially('xmsz')
  await dialog.getByRole('status').filter({ hasText: 'of ' + (count - 1) + ' results' }).waitFor()
  assert.ok(await options.count() < 64)
  await query.pressSequentially(' ' + (count - 1))
  await selected.filter({ hasText: '测试 ' + (count - 1) }).waitFor()
  await close()
  await open()
  await page.keyboard.insertText('xmsz')
  await selected.filter({ hasText: '测试' }).waitFor()
  for (let i = 0; i < 3; i++) await page.keyboard.press('PageDown')
  const offset = await list.evaluate(el => el.scrollTop)
  const previous = await selected.getAttribute('title')
  assert.ok(offset > 0)
  await page.keyboard.press('ArrowRight')
  await dialog.getByText('Open session', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await selected.getAttribute('title'), previous, '从操作菜单返回后应保留搜索目标')
  assert.equal(await list.evaluate(el => el.scrollTop), offset)
  await close()
  await open()
  await page.keyboard.insertText('测试')
  await page.keyboard.press('Tab')
  await query.selectText()
  await query.pressSequentially('CloudSync')
  await selected.filter({ hasText: 'CloudSync' }).waitFor()
  await close()
  await open()
  await page.keyboard.insertText('xmsz')
  await close()
  await open()
  assert.equal(await query.inputValue(), '')
  await close()
}

/** 以输入事件为起点，分别记录首个和所有来源的用户原话出现在结果中的时间。 */
export async function checkInputLatency(dialog, input) {
  const samples = []
  for (let i = 0; i < 20; i++) {
    await input.clear()
    await dialog.getByText(/查询显存占用/).first().waitFor({ state: 'detached' })
    await dialog.evaluate(element => {
      element.addEventListener('input', () => {
        const start = performance.now()
        let first
        const observer = new MutationObserver(() => {
          const text = element.textContent
          const found = ['DSH', 'Codex', 'ACP'].filter(name => text.includes('查询显存占用 ' + name))
          if (found.length) first ??= performance.now() - start
          if (found.length === 3) {
            observer.disconnect()
            element.inputTimes = { first, all: performance.now() - start }
          }
        })
        observer.observe(element, { subtree: true, childList: true, characterData: true })
      }, { capture: true, once: true })
    })
    await input.fill(i % 2 ? '查询显存' : '显存占用')
    for (const source of ['DSH', 'Codex', 'ACP']) {
      await dialog.getByRole('option').filter({ hasText: '查询显存占用 ' + source }).waitFor()
    }
    samples.push(await dialog.evaluate(element => element.inputTimes))
  }
  for (const key of ['first', 'all']) {
    const ms = samples.map(sample => sample[key]).sort((a, b) => a - b)
    console.log('用户发言', key, { p50: ms[9], p95: ms[18] })
  }
}
