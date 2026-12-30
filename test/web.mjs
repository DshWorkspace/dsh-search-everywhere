import { checkAggregate } from './aggregate-web.mjs'
import { DatabaseSync } from 'node:sqlite'
import { checkInputLatency, checkLatency } from './latency-web.mjs'
import { checkMobile } from './mobile-web.mjs'
import { checkResults, highlightedText } from './results-web.mjs'
import { checkSettings } from './settings-web.mjs'
import { checkActions } from './actions-web.mjs'
import { checkReveal, visibleWorkspace } from './reveal-web.mjs'
import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { chromium, devices, firefox } from 'playwright-core'
import { codexFixture, codexThreadId } from './codex.mjs'
import pkg from '../package.json' with { type: 'json' }

const runtime = resolve('.runtime')
await mkdir(runtime, { recursive: true })
// 路径也能匹配「Folder 0」的数字。输入最后一位后列表会重排，命中数不变。
const home = await mkdtemp(join(runtime, 'web-0-'))
process.env.TMPDIR = runtime
const dsh = process.env.DSH_BIN ?? 'dsh'
const errors = []
// 使用隔离的 DSH 和本地假模型，长回复制造足够的真实滚动距离。
const server = createServer(async (req, res) => {
  const body = []
  for await (const piece of req) body.push(piece)
  const { stream } = JSON.parse(Buffer.concat(body).toString() || '{}')
  const message = { id: randomUUID(), type: 'message', role: 'assistant', model: 'deepseek-v4-flash',
    usage: { input_tokens: 1, output_tokens: 2 } }
  if (!stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    ...message, content: [{ type: 'text', text: 'Keyboard fixture' }], stop_reason: 'end_turn',
  }))
  const text = Array.from({ length: 95 }, (_, i) => i === 93 ? 'AssistantOnlyNeedle' : 'Paragraph ' + i).join('\n\n')
  const events = [
    { type: 'message_start', message: { ...message, content: [] } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: message.usage },
    { type: 'message_stop' },
  ]
  res.writeHead(200, { 'content-type': 'text/event-stream' }).end(
    events.map(event => 'event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n').join(''))
})

let child, browser, page, exit, closeCodex
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const env = { ...process.env, DSH_HOME: home, HOME: home, XDG_CACHE_HOME: join(home, 'cache'),
    DEEPSEEK_BASE_URL: 'http://127.0.0.1:' + server.address().port, DEEPSEEK_API_KEY: 'fixture' }
  const workspaces = {}
  const createdAt = new Date().toISOString()
  for (const title of ['Alpha', 'Beta', '测试项目', ...Array.from({ length: 97 }, (_, i) => 'Folder ' + i)]) {
    const path = join(home, process.env.REVEAL_ONLY && title === 'Folder 96' ? 'Alpha' : '', title)
    await mkdir(path)
    const name = process.env.REVEAL_ONLY && ['Folder 40', 'Folder 41'].includes(title) ? 'Twins' : title
    workspaces[randomUUID()] = { title: name, path, sessionIds: [], createdAt, updatedAt: createdAt }
  }
  const workspaceIds = Object.keys(workspaces)
  await mkdir(join(home, 'storages'))
  await writeFile(join(home, 'storages/workspace.json'), JSON.stringify({
    unit: { name: 'workspace', version: 2 },
    global: { initialized: true, workspaceIds, defaultWorkspaceId: workspaceIds[0], pinnedSessionIds: [], archivedSessionIds: [] },
    tables: { workspaces },
  }))
  const packages = [resolve('artifacts', pkg.name + '-' + pkg.version + '.tgz')]
  if (process.env.ORDER_PLUGIN) packages.push(resolve(process.env.ORDER_PLUGIN))
  if (process.env.CODEX_PLUGIN) {
    packages.push(resolve(process.env.CODEX_PLUGIN))
    closeCodex = await codexFixture(home, env)
  }
  if (process.env.REVERSE) packages.reverse()
  // 手机和桌面可并行验收。共享存储的硬链接变化会让另一个实例热重载插件，打断搜索。
  await promisify(execFile)(dsh, ['plugin', '--profile', 'web', 'add', ...packages,
    '--store-dir', join(home, 'pnpm-store'), '--ignore-scripts'], { env: { ...env, TMPDIR: home }, cwd: home, timeout: 120000 })
  if (process.env.CODEX_PLUGIN) {
    const folder = join(home, 'AgentOnly')
    await mkdir(folder)
    const dir = join(home, 'profiles/web/dsh-codex')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'acp-settings.json'), JSON.stringify({ revision: 1, agents: [
      { id: 'fresh', name: 'Fresh Agent', command: process.execPath, args: [resolve('test/agent.mjs')] },
      { id: 'mock', name: 'Test Agent', command: process.execPath, args: [resolve('test/agent.mjs'), folder] },
    ] }))
  }
  child = spawn(dsh, ['web', '--no-open', '--host', '127.0.0.1', '--port', '0'],
    { env: { ...env, TMPDIR: home }, cwd: home, stdio: ['ignore', 'pipe', 'inherit'] })
  exit = once(child, 'close')
  let url
  for await (const line of createInterface({ input: child.stdout, signal: AbortSignal.timeout(30000) })) {
    if (line.startsWith('dsh web: ')) { url = line.slice(9); break }
  }
  assert.ok(url)
  if (process.env.TEST_FONT_DIR) {
    await mkdir(join(home, '.local/share'), { recursive: true })
    await symlink(resolve(process.env.TEST_FONT_DIR), join(home, '.local/share/fonts'))
  }
  browser = process.env.FIREFOX_BIN
    ? await firefox.launch({ executablePath: process.env.FIREFOX_BIN, env })
    : await chromium.launch({ executablePath: process.env.CHROMIUM_BIN, env })
  const display = process.env.MOBILE
    ? { viewport: { width: 360, height: 780 }, hasTouch: true, isMobile: !process.env.FIREFOX_BIN,
      userAgent: devices['Pixel 5'].userAgent }
    : { viewport: { width: 1400, height: 900 } }
  page = await browser.newPage({ ...display, locale: 'en-US' })
  page.setDefaultTimeout(6000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', async msg => {
    if (msg.type() === 'error') {
      for (const arg of msg.args()) {
        const detail = await arg.evaluate(e => e?.stack && [e.message, e.stack.replace(/https?:\/\/[^ ]+?\?rev=[^:]+/g, 'bundle').slice(0, 1100)]).catch(() => {})
        if (detail) console.error(detail)
      }
    }
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource:')) errors.push(msg.text())
  })
  await page.route('**/*', route => new URL(route.request().url()).origin === new URL(url).origin ? route.continue() : route.abort())
  if (process.env.WINDOWS) await page.addInitScript(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }))
  await page.goto(url)
  await checkWorkflow(workspaces)
  assert.deepEqual(errors, [])
} catch (error) {
  console.error(errors, (await page?.locator('body').innerText({ timeout: 1000 }).catch(() => ''))?.slice(-800))
  throw error
} finally {
  await browser?.close()
  if (child?.exitCode === null) child.kill()
  await exit
  closeCodex?.()
  server.closeAllConnections()
  server.close()
  await rm(home, { recursive: true, force: true })
}

async function checkWorkflow(workspaces) {
  const button = name => page.getByRole('button', { name, exact: true })
  await button('Continue').waitFor()
  await page.keyboard.press('Shift')
  await page.keyboard.press('Shift')
  assert.equal(await page.getByRole('searchbox').count(), 0)
  await button('Continue').click()
  const project = label => page.locator('[data-row-key^="workspace:"]').filter({ has: page.getByText(label, { exact: true }) })
  await project('Beta').waitFor({ state: 'attached' })
  if (process.env.MOBILE) return checkMobile(page, project)
  const dialog = page.getByRole('dialog', { name: 'Search everywhere' })
  const input = dialog.getByRole('searchbox')
  const selected = dialog.locator('[role="option"][aria-selected="true"]')
  const key = name => page.keyboard.press(name)
  async function open() {
    await key('Shift')
    await key('Shift')
    await input.waitFor()
    assert.equal(await input.evaluate(el => el === document.activeElement ? 'input' : document.activeElement?.outerHTML.slice(0, 200)), 'input')
  }
  async function choose(query) {
    await open()
    await input.pressSequentially(query)
    await selected.waitFor()
    await key('Enter')
    await dialog.waitFor({ state: 'detached' })
  }
  if (process.env.AGGREGATE_ONLY) return checkAggregate(page, project, typeQuery)
  if (process.env.REVEAL_ONLY) return checkReveal(page, project, choose, open, workspaces)
  if (process.env.BENCH) return checkLatency(page, dialog, open, project)
  const main = page.locator('[data-slot="main"] [data-conversation-session]:visible')
  const editor = main.locator('[data-composer-input][contenteditable="true"]:visible')
  // 浏览器可能在下一帧之后才发出 selectionchange。等编辑器收到两次左移的最终选区再打开搜索。
  async function moveLeft(gesture) {
    const movement = await editor.evaluateHandle(el => {
      const target = getSelection().focusOffset - 2
      const state = { ready: false }
      function changed() {
        const { focusNode, focusOffset } = getSelection()
        if (!el.contains(focusNode) || focusOffset !== target) return
        document.removeEventListener('selectionchange', changed)
        state.ready = true
      }
      document.addEventListener('selectionchange', changed)
      return state
    })
    await key(gesture)
    await key(gesture)
    await page.waitForFunction(state => state.ready, movement)
    await movement.dispose()
  }
  async function checkDraftCaret() {
    await editor.pressSequentially('Draft txt')
    await moveLeft('ArrowLeft')
    await open()
    await key('Escape')
    await key('e')
    assert.equal(await editor.innerText(), 'Draft text', '退出搜索后应在草稿中间的原光标处继续输入')
    // 点击空白处后焦点通常落在 body，无需先执行「进入会话阅读区」。
    await editor.blur()
    assert.equal(await page.evaluate(() => document.activeElement === document.body), true)
    await key('Slash')
    assert.equal(await editor.evaluate(el => el === document.activeElement), true)
    assert.equal(await editor.innerText(), 'Draft text')
  }
  // Firefox 的 fill 会触发没有 keyup 的组字结束事件，后续导航键会被组字保护拦下。
  async function typeQuery(value) {
    await input.selectText()
    await input.pressSequentially(value)
  }
  await editor.click()
  const reserved = await page.evaluate(() => {
    const claimed = []
    for (const key of ['k', 'l', 't', 'p', 'n', 'f', 'w', '1', 'Tab']) {
      const code = key === 'Tab' ? key : key === '1' ? 'Digit1' : 'Key' + key.toUpperCase()
      const e = new KeyboardEvent('keydown', { code, key, ctrlKey: true, bubbles: true, cancelable: true })
      if (!document.body.dispatchEvent(e)) claimed.push(key)
    }
    return claimed
  })
  assert.deepEqual(reserved, [])
  await key(process.env.WINDOWS ? 'Control+Alt+s' : 'Control+Shift+Comma')
  await input.waitFor()
  await input.pressSequentially('Beta')
  await input.dispatchEvent('compositionstart')
  await page.keyboard.down('Enter')
  await input.dispatchEvent('compositionend')
  await page.keyboard.up('Enter')
  assert.equal(await dialog.isVisible(), true)
  await dialog.getByRole('switch').click()
  await dialog.locator('[role="switch"][aria-checked="false"]').waitFor()
  await key('Escape')
  await dialog.waitFor({ state: 'detached' })
  await key('Shift')
  await key('Shift')
  assert.equal(await dialog.count(), 0)
  await button('Search everywhere').click()
  await dialog.getByRole('switch').click()
  await dialog.locator('[role="switch"][aria-checked="true"]').waitFor()
  await key('Escape')
  await editor.click()
  await key('Shift+A')
  await key('Shift')
  assert.equal(await dialog.count(), 0)
  await key('Backspace')
  await checkDraftCaret()

  await moveLeft('Shift+ArrowLeft')
  await open()
  await input.pressSequentially('Beta')
  // 输入栏在解锁时会尝试重新聚焦编辑器。搜索处于最上层时键盘仍应留在查询框。
  await editor.evaluate(el => el.focus({ preventScroll: true }))
  assert.equal(await input.evaluate(el => el === document.activeElement), true, '后台输入栏不能抢走搜索焦点')
  if (process.env.SNAPSHOT) {
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    await dialog.screenshot({ path: join(runtime, 'panel.png') })
  }
  await key('Escape')
  assert.equal(await editor.evaluate(el => el === document.activeElement), true)
  assert.equal(await page.evaluate(() => window.getSelection().toString()), 'te')
  await page.keyboard.type('te')
  assert.equal(await editor.innerText(), 'Draft text')
  await button('Search everywhere').click()
  await input.waitFor()
  await key('Escape')
  await open()
  await input.pressSequentially('csxm')
  assert.match(await selected.innerText(), /测试项目/)
  assert.deepEqual(await highlightedText(selected), [], '拼音命中不应猜测汉字位置')
  await key('Tab')
  assert.match(await selected.innerText(), /测试项目/)
  await key('ArrowRight')
  await dialog.getByText('New session here').waitFor()
  await key('Escape')
  assert.equal(await input.inputValue(), 'csxm')
  await key('Escape')
  await dialog.waitFor({ state: 'detached' })
  await checkResults(page, dialog, open, runtime)
  await open()
  await typeQuery('rename')
  await selected.filter({ hasText: 'Rename current project' }).waitFor()
  assert.equal(await dialog.getByText('Rename current session').count(), 0, '空白草稿不能改名')
  await key('Escape')
  await choose('expand all projects')
  await page.waitForFunction(() => !document.querySelector('[data-row-key^="workspace:"][aria-expanded="false"]'))
  await choose('collapse all projects')
  await page.waitForFunction(() => !document.querySelector('[data-row-key^="workspace:"][aria-expanded="true"]'))
  await open()
  await key('Shift+Tab')
  await selected.waitFor()
  const activeModel = main.locator('[data-slot="conversation.input.model"] button[aria-haspopup="menu"]')
  const original = await activeModel.innerText()
  const currentModel = dialog.getByRole('option').filter({ hasText: 'Current' })
  await currentModel.waitFor()
  await key('ArrowDown')
  assert.equal(await currentModel.getAttribute('aria-selected'), 'false')
  assert.equal(await selected.count(), 1)
  if (process.env.SNAPSHOT) await dialog.screenshot({ path: join(runtime, 'models.png') })
  await key('Enter')
  await dialog.waitFor({ state: 'detached' })
  assert.notEqual(await activeModel.innerText(), original)
  assert.equal(await editor.innerText(), 'Draft text')
  await choose('focus message input')
  assert.equal(await editor.evaluate(el => el === document.activeElement), true)
  await button('Send message').click()
  await main.getByText('Paragraph 94', { exact: true }).waitFor()
  const history = main.locator('[data-conversation-scroll]')
  // 单击历史正文后，焦点可能落在消息列表内部，而不是阅读命令聚焦的滚动容器。
  await editor.click()
  await history.getByText('Paragraph 94', { exact: true }).click()
  assert.equal(await editor.evaluate(el => el === document.activeElement), false)
  await key('Slash')
  assert.equal(await editor.evaluate(el => el === document.activeElement), true, '单击历史正文后按 / 应回到输入框')
  assert.equal((await editor.innerText()).trim(), '')
  await choose('page up')
  assert.equal(await history.evaluate(el => el === document.activeElement && el.scrollTop + el.clientHeight < el.scrollHeight - 100), true)
  const position = await history.evaluate(el => el.scrollTop)
  await key('Slash')
  assert.equal(await editor.evaluate(el => el === document.activeElement), true, '阅读时单按 / 应聚焦当前会话')
  assert.equal((await editor.innerText()).trim(), '', '聚焦用的 / 不写入草稿')
  await key('Slash')
  assert.equal((await editor.innerText()).trim(), '/', '输入框内的 / 保留给原生命令')
  await page.locator('[data-trigger-menu] [role="option"]').first().waitFor()
  await key('Backspace')
  await open()
  await key('Slash')
  assert.equal(await input.inputValue(), '/', '搜索框内正常输入 /')
  await key('Escape')
  await dialog.waitFor({ state: 'detached' })
  const current = await main.getAttribute('data-conversation-session')
  await choose('Select In')
  await page.locator('[data-row-key="session:' + current + '"][aria-selected="true"]').waitFor()
  await open()
  await input.pressSequentially('Folder 64')
  await selected.locator('[data-reveal-project]').waitFor()
  await key('Shift+Enter')
  await visibleWorkspace(project('Folder 64'))
  assert.equal(await main.getAttribute('data-conversation-session'), current)
  assert.equal(await history.evaluate(el => el.scrollTop), position)
  await choose('scroll to bottom')
  assert.equal(await history.evaluate(el => el.scrollTop + el.clientHeight >= el.scrollHeight - 2), true)
  await editor.pressSequentially('Second trn')
  await moveLeft('ArrowLeft')
  await choose('focus conversation')
  assert.equal(await history.evaluate(el => el === document.activeElement), true)
  await key('Slash')
  await key('u')
  assert.equal(await editor.innerText(), 'Second turn', '从阅读区返回后应在原光标位置继续输入')
  await key('End')
  await editor.pressSequentially(' 查询显存占用 DSH，剩余显存 4GB')
  await button('Send message').click()
  await main.getByText('Paragraph 94', { exact: true }).nth(1).waitFor()
  await choose('previous turn')
  const secondTurn = await history.evaluate(el => el.scrollTop)
  await choose('previous turn')
  assert.ok(await history.evaluate(el => el.scrollTop) < secondTurn)
  await choose('next turn')
  assert.ok(Math.abs(await history.evaluate(el => el.scrollTop) - secondTurn) < 3)
  const first = await main.getAttribute('data-conversation-session')
  await open()
  await input.fill('显存')
  await selected.filter({ hasText: 'Second turn 查询显存占用 DSH' }).waitFor()
  assert.deepEqual(await highlightedText(selected), ['显存', '显存'])
  if (process.env.SNAPSHOT) {
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)))
    await dialog.screenshot({ path: join(runtime, 'matches.png') })
  }
  await input.fill('paragraph ALPHA')
  await selected.filter({ hasText: 'Paragraph 0' }).waitFor()
  assert.deepEqual(await highlightedText(selected), ['Paragraph', 'Alpha'])
  // 原生回复只能带回会话，不能把助手正文或检索片段放入结果。
  await typeQuery('AssistantOnlyNeedle')
  await selected.getByText('Alpha', { exact: true }).waitFor()
  assert.equal(await selected.getAttribute('data-reply'), 'final')
  assert.equal((await selected.boundingBox()).height, 34)
  assert.doesNotMatch(await selected.innerText(), /AssistantOnlyNeedle/)
  await key('Escape')
  await choose('Beta')
  await page.waitForFunction(id => [...document.querySelectorAll('[data-slot="main"] [data-conversation-session]')].some(el =>
    el.getClientRects().length && el.dataset.conversationSession !== id), first)
  await editor.pressSequentially('Another project')
  await button('Send message').click()
  await main.getByText('Paragraph 94', { exact: true }).waitFor()
  const second = await main.getAttribute('data-conversation-session')
  await editor.pressSequentially('Draft text')
  await moveLeft('Shift+ArrowLeft')
  await open()
  await dialog.getByRole('option').filter({ hasText: 'Alpha' }).locator('[data-reveal-project]').click()
  await visibleWorkspace(project('Alpha'))
  await page.locator('[data-row-key="session:' + first + '"]').waitFor()
  assert.equal(await main.getAttribute('data-conversation-session'), second)
  assert.equal(await editor.innerText(), 'Draft text')
  assert.equal(await page.evaluate(() => getSelection().toString()), 'xt')
  await editor.selectText()
  await key('Backspace')
  await open()
  assert.match(await selected.innerText(), /Alpha/)
  await key('Shift+Enter')
  assert.equal(await input.isVisible(), true, '选中会话时 Shift+Enter 不执行项目定位或打开会话')
  await key('ArrowRight')
  await dialog.getByText('Pin session').waitFor()
  await key('ArrowLeft')
  await key('Enter')
  await page.waitForFunction(id => document.querySelector('[data-slot="main"] [data-conversation-session]')?.dataset.conversationSession === id, first)
  await choose('next project')
  await page.waitForFunction(id => document.querySelector('[data-slot="main"] [data-conversation-session]')?.dataset.conversationSession !== id, first)
  await open()
  await typeQuery(first)
  await selected.filter({ hasText: 'Alpha' }).waitFor()
  assert.ok(!(await selected.innerText()).includes(first))
  assert.ok(!(await selected.getAttribute('title')).includes(first))
  await key('Tab')
  await typeQuery('Alpha')
  await selected.filter({ hasText: 'Alpha' }).waitFor()
  await key('ArrowRight')
  await dialog.getByText('Browse project sessions', { exact: true }).click()
  await input.fill('Another project')
  await dialog.getByText('No results', { exact: true }).waitFor()
  await input.fill('SECOND TURN')
  await selected.filter({ hasText: 'Second turn 查询显存占用 DSH' }).waitFor()
  assert.deepEqual(await highlightedText(selected), ['Second turn'], '原话应按整句高亮并保留原文大小写')
  await typeQuery(second)
  await dialog.getByText('No results', { exact: true }).waitFor()
  await typeQuery(first)
  await selected.filter({ hasText: 'Alpha' }).waitFor()
  await key('Escape')
  await key('Escape')
  await key('Tab')
  await typeQuery(first.slice(-8).toUpperCase())
  await selected.filter({ hasText: 'Alpha' }).waitFor()
  await key('Enter')
  await dialog.waitFor({ state: 'detached' })
  await page.waitForFunction(id => document.querySelector('[data-slot="main"] [data-conversation-session]')?.dataset.conversationSession === id, first)
  // 前面显式折叠了全部项目，按 ID 切回会话不会改动已保存的折叠状态。
  await choose('expand current project')
  await checkActions(page, open, first, second)
  await choose('Beta')
  await main.getByText('Beta', { exact: true }).first().waitFor()
  assert.notEqual(await main.getAttribute('data-conversation-session'), second, '项目回车应进入新会话')
  assert.equal(await main.getByText('Paragraph 94', { exact: true }).count(), 0)
  await open()
  await typeQuery('Beta')
  await selected.getByText('Projects', { exact: true }).waitFor()
  await key('ArrowRight')
  await dialog.getByText('Switch to project', { exact: true }).click()
  await page.waitForFunction(id => document.querySelector('[data-slot="main"] [data-conversation-session]')?.dataset.conversationSession === id, second)
  await checkSettings(page, open, 'dsh')
  await choose('Alpha')
  await main.waitFor()
  await choose('keyboard shortcuts')
  await page.getByRole('dialog').getByText('Search everywhere', { exact: true }).first().waitFor()
  await key('Escape')
  if (process.env.CODEX_PLUGIN) {
    await checkAggregate(page, project, typeQuery)
    for (const mode of ['aggregate', 'codex', 'acp:mock']) {
      const next = new URL(page.url())
      next.searchParams.set('mode', mode)
      await page.goto(next.href)
      await project(mode === 'acp:mock' ? 'AgentOnly' : 'CodexOnly').waitFor({ timeout: 15000 })
      assert.equal(await page.evaluate(() => globalThis.__DSH_CODEX_WEB_MODE__.mode), mode)
      await button('Search everywhere').click()
      const title = mode === 'acp:mock' ? 'Agent history' : 'Palette history'
      const streams = new Set()
      const record = response => {
        if (response.headers()['content-type']?.startsWith('text/event-stream')) streams.add(new URL(response.url()).pathname)
      }
      page.on('response', record)
      await input.fill('显存')
      const messages = mode === 'aggregate' ? ['Codex', 'ACP', 'DSH'] : [mode === 'codex' ? 'Codex' : 'ACP']
      for (const source of messages) {
        const result = dialog.getByRole('option').filter({ hasText: '查询显存占用 ' + source })
        await result.waitFor()
        assert.deepEqual(await highlightedText(result), source === 'DSH' ? ['显存', '显存'] : ['显存'])
      }
      page.off('response', record)
      if (mode === 'aggregate' && process.env.INPUT_BENCH) await checkInputLatency(dialog, input)
      if (process.env.CHECK_INDEX) {
        for (const [source, path] of [['Codex', '/api/codex/search-inputs'], ['ACP', '/api/acp/action']]) {
          if (messages.includes(source)) assert.ok(streams.has(path), source + ' 应使用索引流')
        }
      }
      if (process.env.CHECK_INDEX) {
        await input.fill('助手专用词')
        const final = dialog.locator('[data-reply="final"]')
        const processRow = dialog.locator('[data-reply="commentary"]')
        for (const name of mode === 'aggregate' ? ['Palette history', 'Agent history'] : [title]) {
          const row = final.filter({ hasText: name })
          await row.waitFor()
          assert.equal((await row.boundingBox()).height, 34)
          assert.match(await row.innerText(), name === 'Agent history' ? /AgentOnly/ : /CodexOnly/)
        }
        assert.doesNotMatch(await dialog.getByRole('listbox').innerText(), /助手专用词/)
        if (mode === 'aggregate') {
          await processRow.filter({ hasText: 'Retired example' }).waitFor()
          assert.equal(await final.count(), 2)
          assert.equal(await processRow.getAttribute('aria-posinset'), '3')
          assert.doesNotMatch(await processRow.innerText(), /CodexOnly/)
          const measure = () => processRow.evaluate(el => ({
            height: el.getBoundingClientRect().height, color: getComputedStyle(el.querySelector('[data-search-field]')).color,
          }))
          const inactive = await measure()
          assert.equal(inactive.height, 28)
          await key('ArrowDown')
          await key('ArrowDown')
          await selected.filter({ hasText: 'Retired example' }).waitFor()
          const active = await measure()
          assert.equal(active.height, inactive.height)
          assert.notEqual(active.color, inactive.color)
          const viewport = page.viewportSize()
          await page.setViewportSize({ width: 390, height: 780 })
          assert.ok((await measure()).height >= 44)
          assert.ok((await final.first().boundingBox()).height >= 44)
          await page.setViewportSize(viewport)
        } else if (mode === 'codex') {
          await input.fill('仅中途可见')
          await processRow.filter({ hasText: 'Palette history' }).waitFor()
          assert.equal((await processRow.boundingBox()).height, 28)
        }
      }
      if (mode === 'aggregate') {
        await input.fill('归档用户原话')
        await selected.filter({ hasText: 'Retired example' }).getByText('Archived', { exact: true }).waitFor()
        if (process.env.CHECK_INDEX) {
          using db = new DatabaseSync(join(home, 'profiles/web/dsh-search-everywhere/inputs.sqlite'), { readOnly: true })
          const rows = db.prepare('SELECT source, body FROM inputs').all()
          for (const [source, term] of [['codex', '查询显存占用 Codex'], ['codex', '归档用户原话'], ['acp', '查询显存占用 ACP']]) {
            assert.ok(rows.some(row => row.source.startsWith(source + ':') && JSON.parse(row.body).includes(term)), term)
          }
          for (const source of ['codex', 'acp']) {
            assert.ok(rows.some(row => row.source.startsWith(source + ':') &&
              JSON.parse(row.body).some(item => item.reply === 'final' && item.text.includes('助手专用词'))))
          }
        }
      }
      await input.clear()
      if (mode !== 'acp:mock') {
        await typeQuery(codexThreadId)
        await selected.filter({ hasText: title }).waitFor()
        await input.clear()
      }
      await input.pressSequentially(title)
      assert.ok((await selected.innerText()).includes(title))
      await input.selectText()
      await input.pressSequentially('Beta')
      // 同名项目也能匹配路径和组内会话，只核对目标项目是否出现。
      await key('Tab')
      const beta = dialog.getByRole('option').filter({ has: page.getByText('Beta', { exact: true }) })
      assert.equal(await beta.count(), mode === 'aggregate' ? 1 : 0)
      await key('Escape')
      if (mode === 'aggregate') {
        await open()
        await typeQuery('Agent history')
        await selected.filter({ hasText: 'Agent history' }).waitFor()
        await key('ArrowRight')
        await dialog.getByText('Copy Session ID', { exact: true }).waitFor()
        assert.equal(await dialog.getByText(/Rename|Fork session/).count(), 0, '聚合页应沿用 Agent 的会话权限')
        await key('Escape')
        await key('Escape')
        await button('View options').click()
        await page.getByText('Codex', { exact: true }).last().click()
        await project('CodexOnly').waitFor({ state: 'detached' })
        await key('Escape')
        await page.getByText('Agents', { exact: true }).waitFor({ state: 'hidden' })
        await open()
        await input.pressSequentially('Palette history')
        await selected.filter({ hasText: 'Palette history' }).waitFor()
        await typeQuery(codexThreadId)
        await selected.filter({ hasText: 'Palette history' }).waitFor()
        await key('Escape')
        await choose('toggle left sidebar')
        await project('Beta').waitFor({ state: 'detached' })
        await open()
        await input.pressSequentially('Palette history')
        await selected.filter({ hasText: 'Palette history' }).waitFor()
        await key('Escape')
        await choose('toggle left sidebar')
      } else if (mode === 'codex') {
        await open()
        await input.pressSequentially('CodexOnly')
        await selected.filter({ hasText: 'CodexOnly' }).getByText('Projects', { exact: true }).waitFor()
        await key('ArrowRight')
        await dialog.getByText('New session here').click()
        await main.getByText('local-one', { exact: true }).first().waitFor()
        await checkDraftCaret()
        await choose('local-two')
        await main.getByText('local-two', { exact: true }).first().waitFor()
        await checkSettings(page, open, mode)
      } else {
        await choose(title)
        await main.getByText(/Agent One/).first().waitFor()
        await open()
        await typeQuery('session')
        await dialog.getByRole('option').filter({ hasText: 'Copy current session ID' }).getByText(title).waitFor()
        assert.equal(await dialog.getByText(/Rename current session|Fork current session/).count(), 0)
        await key('Escape')
        await checkDraftCaret()
        await choose('Agent Two')
        await main.getByText(/Agent Two/).first().waitFor()
        // ACP 独立页没有聚合目录，归档后仍应能从会话菜单回到原目标。
        const id = await main.getAttribute('data-conversation-session')
        const history = page.locator('[data-slot="main"] [data-conversation-session="' + id + '"]')
        await choose('AgentOnly')
        await history.waitFor({ state: 'hidden' })
        await open()
        await typeQuery(title)
        await selected.filter({ hasText: title }).waitFor()
        await key('ArrowRight')
        await dialog.getByText('Archive session', { exact: true }).click()
        await dialog.waitFor({ state: 'hidden' })
        await button('View options').click()
        await page.getByText('All conversations (show archived)', { exact: true }).click()
        await open()
        await typeQuery(title)
        await selected.getByText('Archived', { exact: true }).waitFor()
        await key('ArrowRight')
        await dialog.getByText('Open session', { exact: true }).click()
        await history.waitFor()
        assert.equal(await editor.innerText(), 'Draft text')
      }
    }
  }
  if (!process.env.CODEX_PLUGIN) {
    await button('Plugins').click()
    // 两代宿主都在详情页提供开关，列表行在新版中只负责打开详情。
    await page.locator('[data-plugin-package="' + pkg.name + '"]').getByRole('button', { name: pkg.name }).click()
    const toggle = page.getByRole('switch', { name: 'Enable ' + pkg.name, exact: true })
    await toggle.click()
    await button('Search everywhere').waitFor({ state: 'detached' })
    await button('Reveal current session in sidebar').waitFor({ state: 'detached' })
    await key('Shift')
    await key('Shift')
    assert.equal(await dialog.count(), 0)
    await toggle.click()
    await button('Search everywhere').click()
    await input.waitFor()
    await key('Escape')
  }
  console.log('通过 DSH Web 键盘验收')
}
