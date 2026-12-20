import { parentPort, workerData } from 'node:worker_threads'
import { mkdirSync, openSync, closeSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const sources = new Map()
let db, find, put, drop
const file = workerData && join(workerData, 'inputs.sqlite')

// 数据库只保存已核实的会话整份文本。临时记录只在此 Worker 的内存中。
function open() {
  mkdirSync(workerData, { recursive: true, mode: 0o700 })
  closeSync(openSync(file, 'a', 0o600))
  db = new DatabaseSync(file)
  db.exec(`PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS inputs (
      source TEXT, id TEXT, version TEXT NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY (source, id)
    ) WITHOUT ROWID`)
  find = db.prepare('SELECT body FROM inputs WHERE source=? AND id=? AND version=?')
  put = db.prepare('INSERT OR REPLACE INTO inputs VALUES (?,?,?,?)')
  drop = db.prepare('DELETE FROM inputs WHERE source=? AND id=?')
}

function offline(error) {
  db?.close()
  db = undefined
  parentPort.postMessage({ warning: error.code ?? 'SQLite' })
}

if (file) {
  try {
    open()
  } catch (error) {
    offline(error)
    // SQLite 的 CORRUPT 和 NOTADB 表示文件本身不可用。只读、忙碌等错误不改动文件。
    if ([11, 26].includes(error.errcode)) {
      try {
        unlinkSync(file)
        open()
      } catch (error) { offline(error) }
    }
  }
}

function prepare(texts) {
  return texts.map(text => ({ text, lower: text.toLowerCase() }))
}

function persist(write) {
  if (!db) return
  try {
    db.exec('BEGIN')
    write()
    db.exec('COMMIT')
  } catch (error) {
    offline(error)
  }
}

function run({ op, source, rows, ids, term, before, after }) {
  if (op === 'release') return sources.delete(source)
  if (!sources.has(source)) sources.set(source, new Map())
  const records = sources.get(source)
  if (op === 'restore') {
    const ready = []
    for (const { id, version, durable } of rows) {
      records.delete(id)
      if (!db || !durable) continue
      try {
        const row = find.get(source, id, version)
        if (row) {
          records.set(id, prepare(JSON.parse(row.body)))
          ready.push(id)
        }
      } catch (error) {
        if (error.errcode) offline(error)
      }
    }
    return ready
  }
  if (op === 'save') {
    for (const { id, texts } of rows) records.set(id, prepare(texts))
    persist(() => {
      for (const { id, version, texts, durable } of rows) {
        if (durable) put.run(source, id, version, JSON.stringify(texts))
        else drop.run(source, id)
      }
    })
    return
  }
  if (op === 'prune') {
    const keep = new Set(ids)
    for (const id of records.keys()) if (!keep.has(id)) records.delete(id)
    persist(() => {
      for (const { id } of db.prepare('SELECT id FROM inputs WHERE source=?').all(source)) {
        if (!keep.has(id)) drop.run(source, id)
      }
    })
    return
  }
  if (op === 'remove') {
    for (const id of ids) records.delete(id)
    persist(() => { for (const id of ids) drop.run(source, id) })
    return
  }
  const matches = []
  for (const id of ids) {
    for (const { text, lower } of records.get(id) ?? []) {
      const at = lower.indexOf(term)
      if (at < 0) continue
      const start = Math.max(0, at - before)
      matches.push({ sessionId: id, snippet: text.slice(start, term.length + (after == null ? start + 110 : at + after)) })
      break
    }
  }
  return matches
}

parentPort.on('message', message => {
  try {
    parentPort.postMessage({ request: message.request, result: run(message) })
  } catch (error) {
    parentPort.postMessage({ request: message.request, error: error.message })
  }
})
