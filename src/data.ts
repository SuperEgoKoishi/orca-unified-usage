import { CodexLive, replaceDays } from './codex-live.ts'
import { readFile, readdir, stat } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { join, basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Usage, Activity, Snapshot } from './protocol'
import { readings } from './quota.ts'
import { fetchAgyLivePools, mergeQuotaPools } from './agy-live.ts'

export function localDay(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-')
}
const count = (n: unknown) =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : 0
const modelName = (s: any) =>
  typeof s === 'string' && /^[\w./:+ ()-]{1,96}$/.test(s) ? s : 'unknown'
// Illustrative USD per million, uncached / cached / generated. No billing claims.
const rates: Record<string, number[]> = {
  'gemini-helium': [2, 0.2, 12],
  'gemini-neon': [2, 0.2, 12],
  'claude-opus': [5, 0.5, 25],
  'gemini-4-neon': [2, 0.2, 12],
  'gemini-2.5-pro': [1.25, 0.125, 10],
  'gemini-2.5-flash': [0.3, 0.03, 2.5],
  'gpt-6.3-astra': [5, 0.5, 30],
  'gpt-6.2-sol': [2, 0.2, 12],
  'claude-sonnet-4': [3, 0.3, 15],
}
function row(
  provider: string,
  day: string,
  name: string,
  turns: number,
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number,
  totalTokens = inputTokens + cacheReadTokens + outputTokens,
  hour?: number,
): Usage {
  const model = modelName(name)
  const base = model.replace(/ (?:\([^()]+\))+$/, '')
  const key = Object.keys(rates).find(
    (k) => base === k || base.startsWith(k + '-'),
  )
  const r = key ? rates[key] : null
  const cost = r
    ? (inputTokens * r[0] + cacheReadTokens * r[1] + outputTokens * r[2]) / 1e6
    : null
  return {
    provider,
    hour,
    day,
    model,
    turns,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    totalTokens,
    cost,
  }
}
function combine(map: Map<string, Usage>, x: Usage) {
  const key = x.day + '|' + x.provider + '|' + x.model + '|' + (x.hour ?? '')
  const old = map.get(key)
  if (!old) {
    map.set(key, { ...x })
    return
  }
  for (const k of [
    'turns',
    'inputTokens',
    'cacheReadTokens',
    'outputTokens',
    'totalTokens',
  ] as const)
    old[k] += x[k]
  if (old.cost !== null && x.cost !== null) old.cost += x.cost
}
function timestamp(value: unknown, fallback: Date) {
  if (typeof value === 'string' && !/\d{2}:\d{2}/.test(value)) return fallback
  if (typeof value !== 'number' && typeof value !== 'string') return fallback
  const time = new Date(typeof value === 'number' && value < 1e11 ? value * 1000 : value)
  return Number.isFinite(+time) ? time : fallback
}

export function hourly(rows: Usage[], at: Date): Snapshot['todayHourly'] {
  // Keep future columns empty even when a source clock runs ahead.
  const day = localDay(at)
  const slots: Snapshot['todayHourly'] = Array.from({ length: 24 }, (_, hour) =>
    ({ hour, tokens: {}, total: 0 }))
  for (const x of rows) {
    if (x.day !== day) continue
    const slot = slots[Math.min(x.hour ?? at.getHours(), at.getHours())]
    slot.tokens[x.provider] = (slot.tokens[x.provider] ?? 0) + x.totalTokens
    slot.total += x.totalTokens
  }
  return slots
}

export function native(provider: string, data: any, modified = new Date()): Usage[] {
  if (!Array.isArray(data.dailyAggregates)) throw Error()
  return data.dailyAggregates.flatMap((a: any) => {
    if (!/^\d{4}-\d\d-\d\d$/.test(a?.day)) return []
    const time = timestamp(a.timestamp ?? a.updatedAt ?? data.updatedAt, modified)
    const hour = Number.isInteger(a.hour) && a.hour >= 0 && a.hour < 24
      ? a.hour : localDay(time) === a.day ? time.getHours() : undefined
    const cached = count(a.cachedInputTokens ?? a.cacheReadTokens),
      input = count(a.inputTokens),
      out = count(a.outputTokens),
      write = count(a.cacheWriteTokens)
    const total = count(a.totalTokens)
    const uncached =
      provider === 'Codex' || (total && total === input + out)
        ? Math.max(0, input - cached)
        : input + write
    return [
      row(
        provider,
        a.day,
        a.model,
        count(a.eventCount),
        uncached,
        cached,
        out,
        total || undefined,
        hour,
      ),
    ]
  })
}

// Only decode the scalar metadata prefix. Skip payload bytes until the next newline.
function parsePrefix(buf: Buffer, modified: Date) {
  const fields: Record<string, any> = Object.create(null)
  let i = 0
  function space() {
    while (i < buf.length && buf[i] <= 32) i++
  }
  function quote() {
    if (buf[i++] !== 34) return false
    while (i < buf.length) {
      const c = buf[i++]
      if (c === 34) return true
      if (c === 92) i++
    }
    return false
  }
  space()
  if (buf[i++] !== 123) return
  while (i < buf.length) {
    space()
    const k = i
    if (!quote()) return
    const key = buf.toString('ascii', k + 1, i - 1)
    if (
      !/^(step_index|source|type|status|error|error_code|created_at|model|input_tokens|cache_read_tokens|output_tokens)$/.test(
        key,
      )
    )
      break
    space()
    if (buf[i++] !== 58) return
    space()
    const start = i
    if (buf[i] === 34) {
      if (!quote()) return
    } else while (i < buf.length && buf[i] !== 44 && buf[i] !== 125) i++
    if (!['error', 'error_code', 'step_index', 'status'].includes(key)) {
      try {
        fields[key] = JSON.parse(buf.toString('utf8', start, i))
      } catch {
        return
      }
    }
    space()
    if (buf[i] === 125) break
    if (buf[i++] !== 44) return
  }
  if (fields.source === 'SYSTEM' && fields.type === 'CHECKPOINT')
    fields.model = 'checkpoint'
  else if (fields.source !== 'MODEL' || !fields.model)
    return
  const d = timestamp(fields.created_at, modified)
  const input = count(fields.input_tokens),
    c = count(fields.cache_read_tokens),
    o = count(fields.output_tokens)
  if (Number.isFinite(+d) && input + c + o)
    return row('Antigravity', localDay(d), fields.model, 1, input, c, o, undefined, d.getHours())
}
async function scanFile(path: string, modified: Date) {
  const rows = new Map<string, Usage>()
  const prefix = Buffer.alloc(2048)
  let length = 0,
    last = 0
  function finish() {
    if (last === 125 && length) {
      const x = parsePrefix(prefix.subarray(0, length), modified)
      if (x) combine(rows, x)
    }
    length = last = 0
  }
  for await (const chunk of createReadStream(path)) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start),
        stop = end < 0 ? chunk.length : end
      length += chunk.copy(
        prefix,
        length,
        start,
        Math.min(stop, start + prefix.length - length),
      )
      let p = stop - 1
      while (p >= start && chunk[p] <= 32) p--
      if (p >= start) last = chunk[p]
      if (end < 0) break
      finish()
      start = end + 1
    }
  }
  finish()
  return [...rows.values()]
}
async function dirs(root: string) {
  return (await readdir(root, { withFileTypes: true }))
    .filter((x) => x.isDirectory())
    .map((x) => join(root, x.name))
}
type Weights = Map<string, Map<string, number>>
export type LiveQuotaFetch = typeof fetchAgyLivePools

export class Scanner {
  private codex = new CodexLive()
  private readonly liveQuota: LiveQuotaFetch
  constructor(liveQuota: LiveQuotaFetch = fetchAgyLivePools) {
    this.liveQuota = liveQuota
  }
  stores = new Map<
    string,
    { stamp: string; input: number; output: number; turns: number }
  >()
  storeReads = 0
  async cursorUsage(root: string, weights: Weights) {
    const { DatabaseSync } = await import('node:sqlite')
    const rows: Usage[] = []
    const seen = new Set<string>()
    let errors = 0
    for (const area of ['acp-sessions', 'chats']) {
      const folders = await dirs(join(root, area)).catch((e) => {
        if (e.code !== 'ENOENT') errors++
        return []
      })
      if (area === 'chats')
        for (const parent of [...folders])
          folders.push(
            ...(await dirs(parent).catch(() => {
              errors++
              return []
            })),
          )
      for (const folder of folders) {
        const path = join(folder, 'store.db')
        try {
          const file = await stat(path)
          const wal = await stat(path + '-wal').catch(() => null)
          const stamp = [file.size, file.mtimeMs, wal?.size, wal?.mtimeMs].join(
            ':',
          )
          seen.add(path)
          let item = this.stores.get(path)
          if (!item || item.stamp !== stamp) {
            // Avoid creating SQLite sidecars for closed stores.
            if (wal?.size)
              await stat(path + '-shm').catch(() => {
                throw Error('Missing WAL index')
              })
            const db = new DatabaseSync(
              pathToFileURL(path).href +
                (wal?.size ? '?mode=ro' : '?mode=ro&immutable=1'),
              {
                readOnly: true,
                timeout: 0,
              },
            )
            try {
              // SQLite returns only aggregate sizes. Never fetch message bodies into JS.
              const a = db
                .prepare(
                  `WITH messages AS MATERIALIZED (
 SELECT json_extract(cast(data as text),'$.role') role,
 length(cast(json_extract(cast(data as text),'$.content') as blob)) bytes
 FROM blobs WHERE json_valid(cast(data as text)))
 SELECT sum(case when role='assistant' then bytes else 0 end) generated,
 sum(case when role in ('system','tool','user') then bytes else 0 end) supplied,
 count(case when role='assistant' then 1 end) turns FROM messages`,
                )
                .get()!
              const turns = Number(a.turns),
                output = Math.round(Number(a.generated) / 3.5)
              const supplied = Number(a.supplied) / 3.5
              // Uniform growth across turns, with a 64k context cap per call.
              const input = Math.round(
                Math.min(
                  64000 * turns,
                  (supplied * (turns + 1)) / 2 + (output * (turns - 1)) / 2,
                ),
              )
              item = { stamp, input, output, turns }
              this.stores.set(path, item)
              this.storeReads++
            } finally {
              db.close()
            }
          }
          if (!item.turns) continue
          const modified = new Date(Math.max(file.mtimeMs, wal?.mtimeMs ?? 0))
          const fallback = localDay(modified) + ' ' + modified.getHours()
          const days = weights.get(basename(folder)) ?? new Map([[fallback, 1]])
          const total = [...days.values()].reduce((a, b) => a + b, 0)
          let n = 0
          for (const [key, w] of days) {
            const [day, hour] = key.split(' ')
            const share = (x: number) =>
              Math.round((x * (n + w)) / total) - Math.round((x * n) / total)
            rows.push(
              row(
                'Cursor',
                day,
                'local-estimate',
                share(item.turns),
                share(item.input),
                0,
                share(item.output),
                undefined,
                Number(hour ?? modified.getHours()),
              ),
            )
            n += w
          }
        } catch (e: any) {
          if (e.code !== 'ENOENT') errors++
        }
      }
    }
    for (const path of this.stores.keys())
      if (!seen.has(path)) this.stores.delete(path)
    return { rows, errors }
  }
  cache = new Map<string, { mtime: number; size: number; rows: Usage[] }>()
  scans = 0
  async agy(root: string) {
    const seen = new Set<string>(),
      rows: Usage[] = []
    let errors = 0
    for (const profile of await dirs(root)) {
      const brains = await dirs(join(profile, 'brain')).catch(() => {
        errors++
        return []
      })
      for (const brain of brains) {
        const path = join(
          brain,
          '.system_generated',
          'logs',
          'transcript.jsonl',
        )
        try {
          const { mtimeMs: mtime, size } = await stat(path)
          seen.add(path)
          let item = this.cache.get(path)
          if (!item || item.mtime !== mtime || item.size !== size) {
            item = { mtime, size, rows: await scanFile(path, new Date(mtime)) }
            this.scans++
            this.cache.set(path, item)
          }
          rows.push(...item.rows)
        } catch (e: any) {
          if (e.code !== 'ENOENT') errors++
        }
      }
    }
    for (const key of this.cache.keys())
      if (!seen.has(key)) this.cache.delete(key)
    return { rows, errors }
  }
  async snapshot(
    orca: string,
    cursor: string,
    localOnly = false,
  ): Promise<Snapshot> {
    const health: Record<string, string> = {}
    async function source<T>(
      name: string,
      get: () => Promise<T[]>,
    ): Promise<T[]> {
      try {
        const result = await get()
        if (health[name]?.startsWith('降级')) console.warn('source=' + name, health[name])
        health[name] ??= result.length ? '正常' : '无数据'
        return result
      } catch (e: any) {
        if (e?.code !== 'ENOENT') console.warn('source=' + name, e?.code ?? e?.name ?? 'failed')
        health[name] =
          e?.code === 'ENOENT'
            ? '无数据 · 文件缺失'
            : name === 'Cursor DB'
              ? '降级 · SQLite 不支持、锁定或无法读取'
              : '降级 · 无法读取或格式异常'
        return []
      }
    }
    const json = async (name: string) =>
      JSON.parse(await readFile(join(orca, name), 'utf8'))
    const now = Date.now()
    const liveTask: ReturnType<LiveQuotaFetch> = localOnly
      ? Promise.resolve({ pools: [] })
      : Promise.resolve().then(() => this.liveQuota(now)).catch((error) => {
          console.warn('source=agy', error)
          return { pools: [], error: '降级 · agy usage 失败' }
        })
    const filePools = await source('Quota', async () =>
      readings(await json('orca-usage-readings.json'), now),
    )
    const live = await liveTask
    const pools = mergeQuotaPools(filePools, live.pools)
    if (live.pools.length)
      health.Quota = filePools.length
        ? '正常 · agy 实时'
        : '正常 · agy 实时（无历史落盘）'
    else if (live.error && health.Quota === '正常')
      health.Quota = '正常 · ' + live.error
    else if (live.error && health.Quota) health.Quota += ' · ' + live.error
    const rows = new Map<string, Usage>()
    const timed: Usage[] = []
    function add(x: Usage) {
      timed.push(x)
      const { hour: _hour, ...dailyRow } = x
      combine(rows, dailyRow)
    }
    for (const provider of ['Codex', 'Claude', 'OpenCode', 'Muse']) {
      let records = await source(provider, async () => {
        const name = 'orca-' + provider.toLowerCase() + '-usage.json'
        return native(provider, await json(name), (await stat(join(orca, name))).mtime)
      })
      if (provider === 'Codex') {
        const live = await source('Codex live', async () =>
          native(provider, {
            dailyAggregates: await this.codex.scan(localDay),
          }),
        )
        records = replaceDays(records, live)
      }
      for (const x of records) add(x)
    }
    for (const x of await source('Antigravity', async () => {
      const a = await this.agy(join(orca, 'agy-sessions'))
      if (a.errors) health.Antigravity = '降级 · ' + a.errors + ' 处读取失败'
      return a.rows
    }))
      add(x)
    const sessions = await source('Cursor ACP', async () => {
      const list: Activity[] = []
      for (const dir of await dirs(join(cursor, 'acp-sessions'))) {
        try {
          const meta = await stat(join(dir, 'meta.json'))
          if (meta.isFile())
            list.push({
              day: localDay(
                new Date(Math.max(meta.mtimeMs, (await stat(dir)).mtimeMs)),
              ),
              model: 'ACP',
              count: 1,
            })
        } catch {
          health['Cursor ACP'] = '降级 · 部分元数据缺失'
        }
      }
      return list
    })
    const weights: Weights = new Map()
    const tracking = await source('Cursor DB', async () => {
      const path = join(cursor, 'ai-tracking', 'ai-code-tracking.db')
      await stat(path)
      const { DatabaseSync } = await import('node:sqlite')
      const query = (immutable: boolean) => {
        const db = new DatabaseSync(
          pathToFileURL(path).href +
            '?mode=ro' +
            (immutable ? '&immutable=1' : ''),
          { readOnly: true },
        )
        try {
          try {
            for (const r of db
              .prepare(
                "select id, strftime('%Y-%m-%d %H', ts/1000,'unixepoch','localtime') day, count(*) n from (select conversationId id, min(timestamp) ts from ai_code_hashes where requestId is not null group by conversationId, requestId) group by 1,2 order by 2",
              )
              .all()) {
              if (!r.id || !r.day || !r.n) continue
              const id = String(r.id)
              if (!weights.has(id)) weights.set(id, new Map())
              weights.get(id)!.set(String(r.day), Number(r.n))
            }
          } catch {
            weights.clear()
          }
          return db
            .prepare(
              "SELECT date(timestamp/1000,'unixepoch','localtime') day, model, count(*) n FROM ai_code_hashes GROUP BY 1,2",
            )
            .all()
            .filter((a) => a.day)
            .map((a) => ({
              day: String(a.day),
              model: modelName(a.model),
              count: Number(a.n),
            }))
        } finally {
          db.close()
        }
      }
      return readTracking(query, health)
    })
    for (const x of await source('Cursor 估算', async () => {
      const a = await this.cursorUsage(cursor, weights)
      if (a.errors)
        health['Cursor 估算'] = '降级 · ' + a.errors + ' 个存储读取失败'
      return a.rows
    }))
      add(x)
    const at = new Date()
    return {
      todayHourly: hourly(timed, at),
      daily: bucket(
        [...rows.values()],
        pools.find((p) => p.label === 'Cursor 周')?.points ?? [],
        sessions,
        tracking,
      ),
      at: +at,
      health,
      pools,
      rows: [...rows.values()],
      sessions,
      tracking,
    }
  }
}

export function readTracking<T>(
  query: (immutable: boolean) => T,
  health: Record<string, string>,
) {
  try {
    return query(false)
  } catch (e: any) {
    if (
      ![3, 5, 6, 8, 14, 23].includes(e.errcode & 255) &&
      !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)
    )
      throw e
    const result = query(true)
    health['Cursor DB'] = '只读快照 · 未含 WAL'
    return result
  }
}

export function bucket(
  rows: Usage[],
  points: import('./protocol').Point[],
  sessions: Activity[],
  tracking: Activity[],
) {
  const daily: Snapshot['daily'] = {}
  const get = (day: string) =>
    (daily[day] ??= { tokens: {}, delta: null, sessions: 0, generated: 0 })
  for (const x of rows) {
    const t = get(x.day).tokens
    t[x.provider] = (t[x.provider] ?? 0) + x.totalTokens
  }
  for (const x of sessions) get(x.day).sessions += x.count
  for (const x of tracking) get(x.day).generated += x.count
  points.forEach(([sec, used], i) => {
    const d = get(localDay(new Date(sec * 1000)))
    if (i) d.delta = (d.delta ?? 0) + Math.max(0, used - points[i - 1][1])
  })
  return daily
}
