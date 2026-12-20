import { array, string } from 'zod/mini'

function parameter(name, schema) {
  const codec = { mode: 'strict', typeSymbol: 'dsh-search-everywhere#' + name, create: () => schema }
  return { name, wire: name, source: 'json', codec }
}

/** Host 与 Web 共用的只读查询。每帧仅包含一批已授权的会话 ID 和用户原话片段。 */
export const inputSearchApi = {
  package: 'dsh-search-everywhere',
  descriptors: [{
    id: 'dsh-search-everywhere#searchEverywhereInputs/search',
    namespace: 'searchEverywhereInputs', service: 'searchEverywhereInputs', method: 'search',
    invocation: { kind: 'direct' }, mode: 'stream',
    parameters: [parameter('query', string()), parameter('sessionIds', array(string()))],
    cancellation: { parameter: 'signal' }, result: { mode: 'src-json' },
  }],
}
