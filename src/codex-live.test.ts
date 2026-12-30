import { test, assert } from 'orca/testing'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CodexLive, replaceDays } from './codex-live'
import { hourly, localDay, native } from './data'

test('Codex local days, archived aliases, cumulative deltas and fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codex-test-'))
  const dir = join(root, 'sessions')
  const archive = join(root, 'archived_sessions')
  const event = (day: number, n: number, hour = 0) => ({
    type: 'event_msg', timestamp: new Date(2026, 11, day, hour, 1).toISOString(),
    payload: { type: 'token_count', info: { total_token_usage: {
      input_tokens: 10*n, cached_input_tokens: 6*n, output_tokens: n, total_tokens: 11*n,
    } } },
  })
  const data = [
    { type: 'session_meta', payload: { id: 'one' } },
    { type: 'turn_context', payload: { model: 'gpt-6.3-astra' } },
    event(28, 2), event(28, 2), event(29, 3),
  ].map(x => JSON.stringify(x)).join('\n')
  try {
    await mkdir(dir)
    await mkdir(archive)
    await symlink(dir, join(archive, 'alias'), 'junction')
    await writeFile(join(dir, 'a.jsonl'), data)
    await writeFile(join(archive, 'copy.jsonl'), data)
    const scanner = new CodexLive()
    const scan = async () => native('Codex', { dailyAggregates: await scanner.scan(localDay, root) })
    const rows = await scan()
    assert.deepEqual(await scan(), rows)
    assert.equal(rows.length, 2)
    assert.equal(rows[0].day, '2026-12-28')
    assert.equal(rows[0].turns, 1)
    assert.equal(rows[1].day, '2026-12-29')
    assert.equal(rows[1].inputTokens, 4)
    assert.equal(rows[1].cacheReadTokens, 6)
    assert.equal(rows[1].totalTokens, 11)
    const old = { ...rows[0], day: '2026-12-27' }
    assert.deepEqual(replaceDays([old, {...rows[1], turns: 44}], rows), [old, ...rows])
    await writeFile(join(dir, 'a.jsonl'), data + '\n' + JSON.stringify(event(29, 5, 23)))
    const updated = await scan()
    const slots = hourly(updated, new Date(2026, 11, 29, 23, 59))
    assert.equal(slots.length, 24)
    assert.equal(slots[0].tokens.Codex, 11)
    assert.equal(slots[23].tokens.Codex, 22)
    assert.equal(slots.reduce((n, x) => n + x.total, 0), 33)
    assert.equal(hourly(updated, new Date(2026, 11, 30))[0].total, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
