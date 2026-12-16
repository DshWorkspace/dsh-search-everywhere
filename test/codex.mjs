import { WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/** 与 DSH 原生工作区分离的测试目录。在本地套接字应答，只提供目录、模型和会话摘要。 */
export async function codexFixture(home, env) {
  const cwd = join(home, 'CodexOnly')
  await mkdir(cwd)
  const now = Math.floor(Date.now() / 1000)
  const project = { id: randomUUID(), name: 'CodexOnly', roots: [{ path: cwd }], createdAt: now, updatedAt: now }
  const thread = { id: randomUUID(), projectId: project.id, cwd, name: 'Palette history', preview: 'Palette history',
    createdAt: now, updatedAt: now, model: 'local-one', modelProvider: 'openai', source: 'cli', status: { type: 'notLoaded' } }
  env.CODEX_HOME = home
  env.DSH_CODEX_SOCKET = join(home, 'app.sock')
  const server = createServer()
  const sockets = new WebSocketServer({ server })
  const page = data => ({ data, nextCursor: null })
  sockets.on('connection', socket => socket.on('message', raw => {
    const { method, id, params } = JSON.parse(raw)
    if (id === undefined) return
    const result = {
      initialize: { userAgent: 'codex-test', codexHome: home },
      'project/list': page([project]),
      'thread/list': page(params?.archived || params?.parentThreadId ? [] : [thread]),
      'thread/loaded/list': page([]),
      'thread/read': { thread: { ...thread, turns: [] } },
      'config/read': { config: { model: 'local-one', model_provider: 'openai' } },
      'modelProvider/list': { data: [{ id: 'openai', name: 'Test' }], defaultProviderId: 'openai' },
      'model/list': page(['local-one', 'local-two'].map(model => ({ id: model, model, displayName: model,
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
