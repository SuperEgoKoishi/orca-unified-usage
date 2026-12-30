import { test, assert } from 'orca/testing'
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Scanner, native, hourly, localDay } from './data'
import { readings } from './quota'
test('local hours preserve provider totals and daily-only update time', () => {
  const at = new Date(2026, 11, 30, 18)
  const day = localDay(at)
  const rows = ['Claude', 'OpenCode', 'Muse'].flatMap(provider =>
    native(provider, { dailyAggregates: [
      { day, timestamp: new Date(2026, 11, 30, 9).toISOString(), inputTokens: 7 },
      { day, inputTokens: 3 },
    ] }, at))
  const slots = hourly(rows, at)
  assert.deepEqual(slots.map(x => x.hour), Array.from({ length: 24 }, (_, i) => i))
  assert.equal(slots[9].tokens.Claude, 7)
  assert.equal(slots[18].total, 9)
  assert.equal(slots.reduce((n, x) => n + x.total, 0), rows.reduce((n, x) => n + x.totalTokens, 0))
})

test('metadata, truncated records, cache hits and invalidation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'usage-'))
  try {
    const dir = join(root, 'a/brain/b/.system_generated/logs')
    await mkdir(dir, { recursive: true })
    const file = join(dir, 'transcript.jsonl')
    const line = JSON.stringify({
      source: 'MODEL',
      error: 'skipped',
      error_code: 1,
      type: 'PLANNER_RESPONSE',
      created_at: '2026-01-01T12:00:00Z',
      model: 'unknown',
      input_tokens: 2,
      cache_read_tokens: 10,
      output_tokens: 3,
    })
    await writeFile(file, line + '\nbad\n' + line.slice(0, -1))
    const scanner = new Scanner()
    const a = await scanner.agy(root)
    assert.equal(a.rows[0].hour, new Date('2026-01-01T12:00:00Z').getHours())
    assert.equal(a.rows[0].totalTokens, 15)
    assert.equal(a.rows[0].cost, null)
    await scanner.agy(root)
    assert.equal(scanner.scans, 1)
    await writeFile(file, line + '\n' + line)
    assert.equal((await scanner.agy(root)).rows[0].turns, 2)
    assert.equal(scanner.scans, 2)
    await writeFile(file, line)
    assert.equal((await scanner.agy(root)).rows[0].turns, 1)
    assert.equal(scanner.scans, 3)
    await writeFile(
      file,
      JSON.stringify({
        source: 'SYSTEM',
        type: 'CHECKPOINT',
        created_at: '2026-01-01T00:00:00Z',
        input_tokens: 10,
      }),
    )
    assert.equal((await scanner.agy(root)).rows[0].model, 'checkpoint')
  } finally {
    await rm(root, { recursive: true })
  }
})
test('Cursor session and DB fallback isolated from corrupt quota', async () => {
  const root = await mkdtemp(join(tmpdir(), 'usage-'))
  try {
    await mkdir(join(root, 'acp-sessions/a'), { recursive: true })
    await writeFile(join(root, 'acp-sessions/a/meta.json'), '{}')
    await writeFile(join(root, 'orca-usage-readings.json'), '{')
    await mkdir(join(root, 'ai-tracking'))
    await writeFile(
      join(root, 'ai-tracking/ai-code-tracking.db'),
      'invalid database',
    )
    await writeFile(join(root, 'orca-claude-usage.json'), JSON.stringify({
      dailyAggregates: [{ day: localDay(new Date()), hour: 0, inputTokens: 12 }],
    }))
    const a = await new Scanner(() => { throw Error('agy unavailable') }).snapshot(
      root,
      root,
    )
    assert.ok(a.rows.length > 0)
    assert.deepEqual(a.rows, JSON.parse(JSON.stringify(a.rows)))
    assert.equal(a.sessions.length, 1)
    assert.equal(a.tracking.length, 0)
    assert.ok(a.health['Cursor DB'].includes('降级'))
    assert.equal(a.pools.length, 0)
  } finally {
    await rm(root, { recursive: true })
  }
})
test('native Codex cache is included once', () => {
  const a = native('Codex', {
    dailyAggregates: [
      {
        day: '2026-01-02',
        model: 'gpt-6.3-astra',
        inputTokens: 20,
        cachedInputTokens: 12,
        outputTokens: 5,
      },
    ],
  })[0]
  assert.equal(a.inputTokens, 8)
  assert.equal(a.totalTokens, 25)
  assert.ok(a.cost)
})
test('latest account and remaining quota', () => {
  const pools = readings(
    {
      series: {
        'local|antigravity|old|gemini-weekly': { points: [[1, 99, null]] },
        'local|antigravity|new|gemini-5h': {
          points: [
            [4, 70, 100],
            [2, 0, null],
          ],
        },
      },
    },
    0,
  )
  assert.equal(pools.length, 1)
  assert.equal(pools[0].label, 'Gemini 5h')
  assert.equal(pools[0].remaining, 30)
})

import { mockHost, mountWorker } from 'orca/testing'
import * as main from './worker'
test('worker handles missing roots and manual refresh', async () => {
  const host = mockHost({
    settings: {
      orcaRoot: './missing',
      cursorRoot: './missing',
    },
  })
  const worker = await mountWorker(main, { host })
  try {
    const first = await worker.request('usage.get')
    assert.equal(first.rows.length, 0)
    const s = await worker.request('usage.refresh')
    assert.deepEqual(
      worker.posts.map((p) => p.event),
      ['usage.updated', 'usage.updated'],
    )
    assert.deepEqual(worker.posts[1].payload, s)
    assert.deepEqual(await worker.request('usage.get'), s)
    assert.equal(s.rows.length, 0)
    assert.deepEqual(worker.refusals, [])
  } finally {
    await worker.deactivate()
  }
})

test('expired windows are marked stale', () => {
  const p = readings(
    { series: { 'local|codex|a|session': { points: [[1, 99, 2]] } } },
    3000,
  )
  assert.ok(p[0].stale)
})
test('local calendar across UTC midnight', () => {
  const old = process.env.TZ
  try {
    process.env.TZ = 'Asia/Shanghai'
    for (const t of ['2026-01-01T23:59Z', '2026-01-02T00:01Z'])
      assert.equal(localDay(new Date(t)), '2026-01-02')
  } finally {
    if (old === undefined) delete process.env.TZ
    else process.env.TZ = old
  }
})
test('model suffix preserves display and pricing', () => {
  const model = 'gpt-6.3-astra (fast)'
  const a = native('Codex', {
    dailyAggregates: [{ day: '2026-01-01', model, inputTokens: 100 }],
  })[0]
  assert.equal(a.model, model)
  assert.equal(a.cost, 0.0005)
})
test('live WAL and exclusive lock fallback', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const root = await mkdtemp(join(tmpdir(), 'wal-'))
  await mkdir(join(root, 'ai-tracking'))
  const db = new DatabaseSync(join(root, 'ai-tracking/ai-code-tracking.db'))
  try {
    db.exec(
      "CREATE TABLE ai_code_hashes(timestamp,model); PRAGMA journal_mode=WAL; INSERT INTO ai_code_hashes VALUES(1700000000000,'test')",
    )
    const scanner = new Scanner()
    assert.equal((await scanner.snapshot(root, root)).tracking[0].count, 1)
    db.exec('PRAGMA journal_mode=DELETE;BEGIN EXCLUSIVE')
    const s = await scanner.snapshot(root, root)
    assert.equal(s.health['Cursor DB'], '只读快照 · 未含 WAL')
    assert.equal(s.tracking[0].count, 1)
  } finally {
    db.close()
    await rm(root, { recursive: true })
  }
})

import { bucket } from './data'
test('aligned daily providers and positive Cursor deltas through reset', () => {
  const t = new Date(2026, 1, 2, 12).getTime() / 1000
  const day = '2026-02-02'
  const rows = ['Claude', 'Codex'].flatMap((p) =>
    native(p, { dailyAggregates: [{ day, inputTokens: 50, model: 'x' }] }),
  )
  const a = bucket(
    rows,
    [
      [t - 86400, 75, null],
      [t, 90, null],
      [t + 1, 2, null],
      [t + 2, 8, null],
    ],
    [{ day, model: 'ACP', count: 1 }],
    [],
  )[day]
  assert.deepEqual(a.tokens, { Claude: 50, Codex: 50 })
  assert.equal(a.delta, 21)
  assert.equal(a.sessions, 1)
})

test('Cursor byte estimates, weighted dates and cache invalidation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cursor-'))
  const dir = join(root, 'chats', 'workspace', 'thread')
  await mkdir(dir, { recursive: true })
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(join(dir, 'store.db'))
  try {
    db.exec(
      'CREATE TABLE blobs(data); INSERT INTO blobs VALUES(\'{"role":"user","content":"1234567"}\'),(\'{"role":"assistant","content":"1234567"}\')',
    )
    const scanner = new Scanner()
    const run = () =>
      scanner.cursorUsage(
        root,
        new Map([
          [
            'thread',
            new Map([
              ['2026-01-01 09', 1],
              ['2026-01-02 11', 3],
            ]),
          ],
        ]),
      )
    const a = await run()
    assert.deepEqual(
      a.rows.map((x) => x.totalTokens),
      [2, 2],
    )
    assert.deepEqual(a.rows.map(x => x.hour), [9, 11])
    assert.equal(a.rows[0].cost, null)
    await run()
    assert.equal(scanner.storeReads, 1)
    db.exec('insert into blobs select data from blobs')
    await run()
    assert.equal(scanner.storeReads, 2)
  } finally {
    db.close()
    await rm(root, { recursive: true })
  }
})

import { start } from './worker'
test('manual scans during polling queue one live retry and recover from failed scans', async () => {
  const calls: any = {},
    events: any[] = []
  const today = Date.now()
  let scans = 0,
    runs = 0,
    release: any,
    poll: any,
    fail = false
  let language = 'auto',
    changed: any
  const stop = start(
    {
      panels: {
        handle(k: string, f: any) {
          calls[k] = f
        },
        post(_: string, s: any) {
          events.push(s)
        },
      },
      settings: {
        get: async () => ({ language }),
        onDidChange(fn: any) {
          changed = fn
        },
      },
      commands: { register() {} },
    } as any,
    {
      async snapshot() {
        if (fail) throw Error()
        return { at: today + ++scans, pools: [], health: {} }
      },
    } as any,
    async () => {
      runs++
      if (runs === 1) await new Promise((r) => (release = r))
      if (runs > 2) return { pools: readings({
        series: { 'local|antigravity|a|gemini-weekly': { points: [[1, 50, null]] } },
      }) }
      return { pools: [], error: 'timeout' }
    },
    ((fn: any) => {
      poll = fn
      return {}
    }) as any,
  )
  const tick = () => new Promise((r) => setImmediate(r))
  try {
    await tick()
    assert.equal(events[0].refreshingLive, true)
    await calls['usage.refresh']()
    const fast = await calls['usage.refresh']()
    assert.equal(fast.at, today + 3)
    assert.equal(runs, 1)
    release()
    await tick()
    assert.equal(runs, 2)
    assert.equal(events.at(-1).refreshingLive, false)
    assert.equal(events.at(-1).liveError, 'timeout')
    fail = true
    const run = poll
    poll = null
    run()
    await tick()
    assert.equal(events.at(-1).scanFailed, true)
    assert.equal(events.at(-1).at, today + 3)
    fail = false
    poll()
    await tick()
    assert.equal(scans, 4)
    assert.equal(events[0].language, 'auto')
    language = 'en'
    changed()
    await tick()
    assert.equal(events.at(-2).language, 'en')
    assert.equal(events.at(-1).language, 'en')
    const final = await calls['usage.get']()
    assert.ok(final.pools.length)
    // Orca rejects undefined properties even though stringify silently drops them.
    for (const value of [fast, final, ...events])
      assert.deepEqual(value, JSON.parse(JSON.stringify(value)))
  } finally {
    stop()
  }
})
