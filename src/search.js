import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { pinyin } from 'pinyin-pro'

/** DSH 给标题前缀额外加分。用只查连续子串的索引恢复同档会话的时间顺序，
 * 仅替换这些会话原来的位置，保留项目、操作及跳字结果的排序。
 */
function rankSessions(matches, query, sessions, continuousNames, cache) {
  const text = query.normalize('NFKC').toLowerCase().trim()
  const terms = text.split(/\s+/u)
  const candidates = []
  const exact = new Set()
  const prefixes = new Set()
  const prefixTerms = new Set()
  for (const row of matches) {
    if (row.kind !== 'session') continue
    // 聚合目录在原始 ID 前附加来源，如 codex: 或 acp:local:。
    const id = row.id.normalize('NFKC').toLowerCase()
    const raw = id.slice(id.lastIndexOf(':') + 1)
    if (terms.includes(id) || terms.includes(raw)) {
      exact.add(row)
      continue
    }
    candidates.push(row)
    for (const term of terms) {
      if (id.startsWith(term) || raw.startsWith(term)) {
        prefixes.add(row)
        prefixTerms.add(term)
      }
    }
  }
  // 组合查询只在各词都连续命中时调整标题顺序，项目名、路径等条件仍由 DSH 匹配。
  const direct = new Set()
  const titles = new Map()
  const eligible = terms.length === 1 || candidates.length < 2
    ? new Set(candidates) : continuousMatches(candidates, query, cache)
  for (const term of terms) {
    const prefix = prefixTerms.has(term)
    if (eligible.size < 2 && !prefix) continue
    for (const row of continuousNames(term)) {
      if (prefix) direct.add(row)
      if (eligible.has(row)) titles.set(row, (titles.get(row) ?? 0) + 1)
    }
  }
  if (titles.size > 1) {
    // 从已按时间排好的会话开始，避免多词查询的遍历顺序影响同分结果。
    const ordered = sessions.filter(row => titles.has(row))
    for (const row of ordered) {
      if (row.label.normalize('NFKC').toLowerCase() === text) titles.set(row, terms.length + 1)
    }
    ordered.sort((a, b) => titles.get(b) - titles.get(a))
    let next = 0
    matches = matches.map(row => titles.has(row) ? ordered[next++] : row)
  }
  if (!exact.size && !prefixes.size) return matches
  const rank = row => exact.has(row) ? 0 : direct.has(row) ? 1 : prefixes.has(row) ? 2 : 3
  return matches.toSorted((a, b) => rank(a) - rank(b))
}

/** 目录打分与连续命中判定共用字段和拼音缓存，避免两次匹配对同一个词给出不同解释。 */
function searchKeys(row, cache) {
  function initials(text) {
    if (!text || !/\p{Script=Han}/u.test(text)) return
    if (!cache.has(text)) cache.set(text, pinyin(text, {
      pattern: 'first', toneType: 'none', type: 'array',
    }).join('').replaceAll(/\s/gu, ''))
    return cache.get(text)
  }
  return {
    fuzzy: [row.label, initials(row.label), ...row.terms ?? []],
    substring: [row.detail, initials(row.detail), row.path, row.kind === 'session' ? row.id : undefined],
  }
}

function continuousKeys({ fuzzy, substring }) {
  return { substring: [...fuzzy, ...substring] }
}

/** DSH 不公开各项分数。正文首次到达时只对目录命中禁用跳字重查，保留多词和字符归一化规则。 */
export function continuousMatches(matches, query, cache) {
  const index = new TextSearchIndex(matches, row => continuousKeys(searchKeys(row, cache)))
  return new Set(index.search(query))
}

// DSH 不返回跳字位置。限制跨度时要从同一个词首起算，不能借用远处的词首匹配单词中间的缩写。
const wordStart = /(?<![\p{L}\p{N}])|(?<=\p{Ll})(?=\p{Lu})|(?=[\p{scx=Han}\p{scx=Hira}\p{scx=Kana}\p{scx=Hang}])/uy

function normalizeForSpan(text) {
  return text.normalize('NFKD').replace(/[\u0300-\u036f]/gu, '').normalize('NFKC')
}

/** 短词最多跳过三个字符，长词允许逐字带分隔符。连续命中不走这里，仍由 DSH 统一处理。 */
function nearby({ original, lower }, term) {
  const span = term.length + Math.max(3, term.length - 1)
  for (let start = lower.indexOf(term[0]); start !== -1; start = lower.indexOf(term[0], start + 1)) {
    wordStart.lastIndex = start
    if (!wordStart.test(original)) continue
    // 每个可能的词首各查一个短窗口，前面没有拼成仍可命中标题后部。
    const end = Math.min(lower.length, start + span)
    let matched = 1
    for (let at = start + 1; at < end; at++) {
      if (lower[at] === term[matched]) matched++
      if (matched === term.length) return true
    }
  }
  return false
}

/** 拼音仅作为检索别名。每个索引内的项目名称和重复标题只转写一次。 */
export async function createIndex(rows, signal, cache = new Map()) {
  // 让后续按键、切换分类和关闭先得到处理，再继续转写。统一交给 DSH 排序以保留跨批相关性。
  const keys = new Map()
  const folded = new Map()
  let start = performance.now()
  for (const row of rows) {
    if (signal?.aborted) return
    const fields = searchKeys(row, cache)
    keys.set(row, fields)
    for (const text of fields.fuzzy) {
      if (!text || folded.has(text)) continue
      const original = normalizeForSpan(text)
      folded.set(text, { original, lower: original.toLowerCase() })
    }
    if (performance.now() - start >= 6) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield()
      else await new Promise(resolve => setTimeout(resolve, 0))
      start = performance.now()
    }
  }
  if (signal?.aborted) return
  // DSH 同分保留建索引的顺序。仅重排会话所在的位置，不修改侧栏和空查询共用的目录。
  const sessions = rows.filter(row => row.kind === 'session')
  sessions.sort((a, b) => b.updatedAt - a.updatedAt)
  let next = 0
  const ordered = rows.map(row => row.kind === 'session' ? sessions[next++] : row)
  const direct = new TextSearchIndex(ordered, row => continuousKeys(keys.get(row)))
  const index = new TextSearchIndex(ordered, row => keys.get(row))
  // 长会话标题可能取自整段首条消息。先逐词剔除远距离拼出的结果，避免 DSH 为每个词首计算全段跳字分数。
  function compactMatches(query) {
    let candidates = ordered
    for (const term of query.trim().split(/\s+/u)) {
      const word = normalizeForSpan(term).toLowerCase()
      if (word.length < 2) continue
      const literal = new Set(direct.search(term))
      candidates = candidates.filter(row => literal.has(row)
        || keys.get(row).fuzzy.some(text => text && nearby(folded.get(text), word)))
      if (!candidates.length) return []
    }
    const filtered = candidates.length === ordered.length ? index : index.update(candidates, row => keys.get(row))
    return filtered.search(query)
  }
  // 标题和 ID 前缀排序共用此索引。仅使用 substring 字段，保证开头与中间命中同分。
  let names
  function continuousNames(term) {
    names ??= new TextSearchIndex(ordered, row => ({ substring: keys.get(row).fuzzy }))
    return names.search(term)
  }
  return {
    search(query) {
      if (!query.trim()) return rows
      const matches = compactMatches(query)
      return !sessions.length || matches.length < 2 ? matches : rankSessions(matches, query, sessions, continuousNames, cache)
    },
  }
}

/** 索引刷新期间只保留仍在清单里的命中，菜单和来源的旧回调可能已释放。 */
export function refreshMatches(matches, entries) {
  const key = row => row.kind + ':' + row.id
  const current = new Map()
  for (const row of entries) current.set(key(row), row)
  return matches.map(row => current.get(key(row))).filter((row, i) => {
    const hit = matches[i]
    // 同一个菜单 ID 可能从「标记未读」切换为「标记已读」。检索文本失效时等新索引判定。
    return row === hit || row && row.label === hit.label && row.detail === hit.detail && row.path === hit.path
      && (!hit.terms || hit.terms.every(term => row.terms?.includes(term)))
  })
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
