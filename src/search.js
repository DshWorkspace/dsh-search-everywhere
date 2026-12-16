import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { pinyin } from 'pinyin-pro'

/** 拼音仅作为检索别名。每个索引内的项目名称和重复标题只转写一次。 */
export function createIndex(rows) {
  const cache = new Map()
  function initials(text) {
    if (!text || !/\p{Script=Han}/u.test(text)) return
    if (!cache.has(text)) cache.set(text, pinyin(text, {
      pattern: 'first', toneType: 'none', type: 'array',
    }).join('').replaceAll(/\s/gu, ''))
    return cache.get(text)
  }
  return new TextSearchIndex(rows, row => ({
    fuzzy: [row.label, initials(row.label), ...row.terms ?? []],
    substring: [row.detail, initials(row.detail), row.path],
  }))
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
  return [...new Set([
    ...visited.slice(0, 4),
    ...others.filter(row => row.project === project).slice(0, 4),
    ...visited.map(row => projects.get(row.project)).filter(Boolean).slice(0, 4),
    ...used.map(id => actions.find(row => row.id === id)).filter(Boolean),
    ...actions, ...projects.values(), ...others,
  ])]
}
