/** 用户原话需要截取片段，助手回复只在 Worker 保留供匹配的小写文本。 */
export function prepare(texts) {
  const messages = { user: [], final: [], commentary: [] }
  for (const item of texts) {
    if (typeof item === 'string') messages.user.push({ text: item, lower: item.toLowerCase() })
    else messages[item.reply].push(item.text.toLowerCase())
  }
  return messages
}

/** 同一会话只返回最高优先级命中。助手消息不向 Web 传递正文。 */
export function matchMessages(sessionId, messages, term, before, after) {
  for (const { text, lower } of messages.user) {
    const at = lower.indexOf(term)
    if (at < 0) continue
    const start = Math.max(0, at - before)
    return { sessionId, snippet: text.slice(start, term.length + (after == null ? start + 110 : at + after)) }
  }
  for (const text of messages.final) if (text.includes(term)) return { sessionId, reply: 'final' }
  for (const text of messages.commentary) if (text.includes(term)) return { sessionId, reply: 'commentary' }
}
