import { realpathSync } from 'node:fs'
import { readdir, stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { homedir } from 'node:os'

type Aggregate = {
  day: string, hour: number, model: string, eventCount: number, inputTokens: number,
  cachedInputTokens: number, outputTokens: number, totalTokens: number
}

export function parseRollout(text: string, localDay: (d: Date) => string) {
  let id = '', model = 'unknown'
  let previous = [0, 0, 0, 0]
  const rows = new Map<string, Aggregate>()
  for (const line of text.split('\n')) {
    if (!/session_meta|turn_context|token_count/.test(line.slice(0, 256))) continue
    let e
    try { e = JSON.parse(line) } catch { continue }
    const p = e?.payload
    if (e?.type === 'session_meta' && typeof p?.id === 'string') id = p.id
    if (e?.type === 'turn_context' && typeof p?.model === 'string') model = p.model
    if (e?.type !== 'event_msg' || p?.type !== 'token_count') continue
    const u = p.info?.total_token_usage
    const time = new Date(e.timestamp)
    if (!u || !Number.isFinite(time.getTime())) continue
    const next = [u.input_tokens, u.cached_input_tokens ?? 0, u.output_tokens, u.total_tokens]
    if (!next.every(n => Number.isSafeInteger(n) && n >= 0)) continue
    const [input, cached, output, total] = next.map((n,i) => Math.max(0,n-previous[i]))
    if (!total) continue
    previous = next
    const day = localDay(time)
    const hour = time.getHours()
    const key = day + '|' + hour + '|' + model
    const row = rows.get(key) ?? { day, hour, model, eventCount: 0, inputTokens: 0,
      cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 }
    row.eventCount++
    row.inputTokens += input
    row.cachedInputTokens += Math.min(input,cached)
    row.outputTokens += output
    row.totalTokens += total
    rows.set(key,row)
  }
  return { id, rows: [...rows.values()] }
}

type FileUsage = ReturnType<typeof parseRollout> & { size: number, mtimeMs: number }
export class CodexLive {
  private cache = new Map<string, FileUsage>()
  async scan(localDay: (d: Date) => string, root = join(homedir(), '.codex')) {
    const seen = new Set<string>()
    const sessions = new Map<string, FileUsage>()
    const visit = async (path: string) => {
      const real = realpathSync(path)
      if (seen.has(real)) return
      seen.add(real)
      const info = await stat(real)
      if (info.isDirectory()) {
        for (const entry of await readdir(real, { withFileTypes: true })) {
          if (entry.isDirectory() || entry.isSymbolicLink() || entry.name.endsWith('.jsonl'))
            await visit(join(real,entry.name))
        }
      } else if (real.endsWith('.jsonl')) {
        const { size, mtimeMs } = info
        let item = this.cache.get(real)
        if (!item || item.size !== size || item.mtimeMs !== mtimeMs) {
          item = { size, mtimeMs, ...parseRollout(await readFile(real,'utf8'),localDay) }
          this.cache.set(real,item)
        }
        const id = item.id || real
        const old = sessions.get(id)
        if (!old || old.size < size) sessions.set(id,item)
      }
    }
    for (const dir of ['sessions','archived_sessions']) {
      const path = join(root,dir)
      try { await stat(path) } catch (e: any) {
        if (e.code === 'ENOENT') continue
        throw e
      }
      await visit(path)
    }
    for (const file of this.cache.keys()) if (!seen.has(file)) this.cache.delete(file)
    return [...sessions.values()].flatMap(x => x.rows)
  }
}

export function replaceDays<T extends {day: string}>(cached: T[], live: T[]) {
  const days = new Set(live.map(x => x.day))
  return cached.filter(x => !days.has(x.day)).concat(live)
}
