import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { pinyin } from 'pinyin-pro'

/** 拼音仅作为检索别名。每个索引内的项目名称和重复标题只转写一次。 */
export async function createIndex(rows, signal, cache = new Map()) {
  function initials(text) {
    if (!text || !/\p{Script=Han}/u.test(text)) return
    if (!cache.has(text)) cache.set(text, pinyin(text, {
      pattern: 'first', toneType: 'none', type: 'array',
    }).join('').replaceAll(/\s/gu, ''))
    return cache.get(text)
  }
  // 让后续按键、切换分类和关闭先得到处理，再继续转写。统一交给 DSH 排序以保留跨批相关性。
  const keys = new Map()
  let start = performance.now()
  for (const row of rows) {
    if (signal?.aborted) return
    keys.set(row, {
      fuzzy: [row.label, initials(row.label), ...row.terms ?? []],
      substring: [row.detail, initials(row.detail), row.path, row.kind === 'session' ? row.id : undefined],
    })
    if (performance.now() - start >= 6) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield()
      else await new Promise(resolve => setTimeout(resolve, 0))
      start = performance.now()
    }
  }
  if (!signal?.aborted) return new TextSearchIndex(rows, row => keys.get(row))
}

/** 访问顺序不受流式回复、标题修改和后台会话活动影响。 */
export function updateRecent(recent, id) {
  if (!id || recent[0] === id) return recent
  return [id, ...recent.filter(key => key !== id)].slice(0, 30)
}

/** 只用本页仍可见的候选恢复访问历史。当前会话不占据快速切回的第一行。 */
export function initialRows(rows, current, project, recent, used = []) {
  const others = rows.filter(row => row.kind === 'session' && row.id !== current && !row.archived)
  const sessions = new Map(others.map(row => [row.id, row]))
  const projects = new Map(rows.filter(row => row.kind === 'project').map(row => [row.id, row]))
  const actions = rows.filter(row => row.kind === 'action')
  const visited = recent.map(id => sessions.get(id)).filter(Boolean)
  const nearby = others.filter(row => row.project === project)
  const latest = [...new Set([...visited, ...nearby, ...others])].slice(0, 4)
  const folders = new Set(visited.map(row => projects.get(row.project)).filter(Boolean))
  const frequent = used.map(id => actions.find(row => row.id === id)).filter(Boolean)
  return [...latest, ...[...folders].slice(0, 3), ...[...new Set([...frequent, ...actions])].slice(0, 4)]
}
