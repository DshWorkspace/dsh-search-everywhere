import { createInterface } from 'node:readline'

// 隔离 ACP 来源只列出一个工作目录并回报会话级模型选择，不会连接外部服务。
const cwd = process.argv[2]
const agent = cwd ? 'Agent' : 'Fresh'
let currentValue = 'first'
function options() {
  return { configOptions: [{ category: 'model', id: 'model', name: 'Model', type: 'select', currentValue,
    options: [{ value: 'first', name: agent + ' One' }, { value: 'second', name: agent + ' Two' }] }] }
}
for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  let result
  if (method === 'initialize') result = { protocolVersion: 1, _meta: { sessionRead: { supported: true } },
    agentCapabilities: { loadSession: true, sessionCapabilities: { list: {}, options: {} } } }
  if (method === '_session/read') {
    for (const [role, text] of [['user', '查询显存占用 ACP'], ['agent', '助手专用词']]) {
      const update = { sessionUpdate: role + '_message_chunk', content: { type: 'text', text } }
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: params.sessionId, update } }) + '\n')
    }
    result = {}
  }
  if (method === 'session/list') result = { sessions: cwd ? [{ sessionId: 'example', cwd, title: 'Agent history', updatedAt: new Date().toISOString() }] : [] }
  if (method === 'session/load' || method === 'session/options') result = options()
  if (method === 'session/new') result = { sessionId: 'draft', ...options() }
  if (method === 'session/set_config_option') {
    currentValue = params.value
    result = options()
  }
  const outcome = result ? { result } : { error: { code: -32601, message: method } }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...outcome }) + '\n')
}
