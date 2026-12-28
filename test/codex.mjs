import { WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'

export const codexThreadId = randomUUID()
// 定位用例需要把目标放到原生自动展开范围（前 50 个会话）之外。
export const threadCount = process.env.REVEAL_ONLY ? 65 : Number(process.env.BENCH || 1)

/** 与 DSH 原生工作区分离的测试目录。在本地套接字应答，只提供目录、模型和会话摘要。 */
export async function codexFixture(home, env) {
  const cwd = join(home, 'CodexOnly')
  await mkdir(cwd)
  const now = Math.floor(Date.now() / 1000)
  const project = { id: randomUUID(), name: 'CodexOnly', roots: [{ path: cwd }], createdAt: now, updatedAt: now }
  // 让同一来源既能覆盖超长目录名，又能覆盖真实多选项的模型菜单。
  const more = ['CloudSync', '工作区管理', 'InputSystem', 'Docs', '任务调度', 'Workspace Search',
    'Web Preview', '桌面工具', 'Release Tools', 'Search / Directory Browser / Keyboard Navigation / Long Directory Name']
  const projects = [project, ...more.map((name, i) => ({
    ...project, id: randomUUID(), name, roots: [{ path: join(home, 'Projects', name.replaceAll(' / ', '/')) }],
    updatedAt: now - i - 1,
  }))]
  const models = ['local-one', 'local-two', 'local-three', 'local-four', 'local-five', 'local-six',
    'planner', 'reviewer', 'assistant']
  const thread = { id: codexThreadId, projectId: project.id, cwd, name: 'Palette history · 设计游戏管线', preview: 'Palette history',
    createdAt: now, updatedAt: now, model: 'local-one', modelProvider: 'openai', source: 'cli', historyMode: 'paginated', status: { type: 'notLoaded' } }
  // 归档标题可跳字匹配另一条会话的 ID 前缀，验证聚合目录中回车打开的目标。
  const archived = { ...thread, id: randomUUID(), createdAt: now - 3600, updatedAt: now - 3600,
    name: '游戏设计 · Retired example ' + [...codexThreadId.slice(0, 8)].join('-') + ' 显示存储占用 Codex', archived: true }
  const threads = Array.from({ length: threadCount }, (_, i) => i === 0 ? thread : {
    ...thread, id: randomUUID(), name: '项目设置与会话记录检索测试 ' + i, updatedAt: now - i,
  })
  env.CODEX_HOME = home
  env.DSH_CODEX_SOCKET = join(home, 'app.sock')
  const server = createServer()
  const sockets = new WebSocketServer({ server })
  const page = data => ({ data, nextCursor: null })
  const messages = [
    { type: 'agentMessage', id: 'first', phase: 'commentary', text: '显存 助手专用词 仅中途可见' },
    { type: 'agentMessage', id: 'final', phase: 'final_answer', text: '显存 助手专用词' },
    { type: 'userMessage', id: 'followup', content: [{ type: 'text', text: '查询显存占用 Codex' }] },
    { type: 'userMessage', id: 'recent', content: [{ type: 'text', text: '每个游戏自己绘制' }] },
  ]
  // 常规会话来自本机分页投影，归档来自旧版轮次接口。两个路径都要核对存储与展示。
  thread.path = join(home, 'thread.jsonl')
  archived.historyMode = 'legacy'
  archived.path = join(home, 'archive.jsonl')
  await Promise.all([thread, archived].map(t => writeFile(t.path, '')))
  using state = new DatabaseSync(join(home, 'state_5.sqlite'))
  state.exec('CREATE TABLE threads (id TEXT, rollout_path TEXT, source TEXT, history_mode TEXT, archived INTEGER)')
  for (const t of [thread, archived]) {
    state.prepare('INSERT INTO threads VALUES (?,?,?,?,?)').run(t.id, t.path, t.source, t.historyMode, Number(!!t.archived))
  }
  using history = new DatabaseSync(join(home, 'thread_history_1.sqlite'))
  history.exec(`CREATE TABLE thread_history_projection_state (thread_id TEXT, next_rollout_ordinal INTEGER);
    CREATE TABLE thread_items (thread_id TEXT, rollout_ordinal INTEGER, item_type TEXT, item_json TEXT, created_at_ms INTEGER)`)
  history.prepare('INSERT INTO thread_history_projection_state VALUES (?,?)').run(thread.id, messages.length)
  for (const [i, item] of messages.entries()) {
    history.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?)').run(thread.id, i, item.type, JSON.stringify(item), now * 1000)
  }
  sockets.on('connection', socket => socket.on('message', raw => {
    const { method, id, params } = JSON.parse(raw)
    if (id === undefined) return
    const hits = params?.archived || params?.threadId === archived.id
      ? [{ id: 'saved', type: 'userMessage', content: [{ type: 'text', text: '归档用户原话' }] },
        { id: 'older', type: 'userMessage', content: [{ type: 'text', text: '正在制作一个游戏' }] },
        { id: 'process', type: 'agentMessage', phase: 'commentary', text: '助手专用词 归档过程' },
        { id: 'ask', type: 'agentMessage', phase: 'final_answer', delivery: 'async', text: 'Choose a location',
          questions: [{ title: 'Choose a location', options: ['Local', 'Remote'] }] }]
      : messages
    const found = hits.filter(item => (item.text ?? item.content[0].text).includes(params?.searchTerm))
    const result = {
      initialize: { userAgent: 'codex-test', codexHome: home },
      'project/list': page(projects),
      'thread/list': page(params?.parentThreadId ? [] : params?.archived ? [archived] : threads),
      'thread/loaded/list': page([]),
      'thread/search': page(found.length ? [{ thread: { ...(params.archived ? archived : thread), historyMode: 'paginated' }, snippet: messages[0].text }] : []),
      'thread/searchOccurrences': page(found.map(item => ({ turnId: 'turn', itemId: item.id }))),
      'thread/items/list': page([thread.id, archived.id].includes(params?.threadId)
        ? hits.map(item => ({ item, turnId: 'turn' })) : []),
      'thread/items/read': page(hits.filter(item => params?.itemIds?.includes(item.id)).map(item => ({ item, turnId: 'turn' }))),
      'thread/turns/list': page(params?.threadId === archived.id ? [{ id: 'saved-turn', items: hits }] : []),
      'thread/read': { thread: params?.threadId === archived.id
        ? { ...archived, turns: [{ id: 'saved-turn', status: 'completed', items: hits }] }
        : { ...threads.find(item => item.id === params?.threadId), turns: [] } },
      'config/read': { config: { model: 'local-one', model_provider: 'openai' } },
      'permissionProfile/list': page([{ id: ':read-only', allowed: true }]),
      'modelProvider/list': { data: [{ id: 'openai', name: 'Test' }], defaultProviderId: 'openai' },
      'model/list': page(models.map(model => ({ id: model, model, displayName: model,
        defaultReasoningEffort: 'low', supportedReasoningEfforts: ['low', 'high'].map(reasoningEffort => ({ reasoningEffort })),
      }))),
    }[method]
    socket.send(JSON.stringify(result ? { id, result } : { id, error: { code: -32601, message: method } }))
  }))
  server.listen(env.DSH_CODEX_SOCKET)
  await once(server, 'listening')
  return () => {
    for (const socket of sockets.clients) socket.terminate()
    sockets.close()
    server.close()
  }
}
