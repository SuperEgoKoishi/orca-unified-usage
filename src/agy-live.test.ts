import { test, assert } from 'orca/testing'
import { parseAgyUsage } from './agy-live'
import { mergeQuotaPools, readings } from './quota'

const sampleStdout = JSON.stringify({
  command: {
    name: 'usage',
    data: {
      groups: [
        {
          buckets: [
            {
              id: 'gemini-5h',
              window: '5h',
              remaining_fraction: 0.9868304133415222,
              reset_time: '2026-12-29T10:31:29Z',
            },
            {
              id: 'gemini-weekly',
              window: 'weekly',
              remaining_fraction: 0.95,
              reset_time: '2026-12-30T04:54:47Z',
            },
          ],
        },
        {
          buckets: [
            {
              id: '3p-5h',
              window: '5h',
              remaining_fraction: 1,
            },
          ],
        },
      ],
    },
  },
})

test('agy usage JSON yields fresh Antigravity pools', () => {
  const staleCutoff = Date.parse('2026-12-29T10:31:29Z') + 60_000
  const pools = parseAgyUsage(sampleStdout, staleCutoff)
  const g5 = pools.find((p) => p.label === 'Gemini 5h')
  assert.ok(g5)
  assert.equal(g5!.stale, false)
  assert.ok(g5!.remaining > 98)
})

test('live pools override stale readings for Antigravity', () => {
  const now = Date.parse('2026-12-29T10:31:29Z') + 300_000
  const file = readings(
    {
      series: {
        'local|antigravity|a|gemini-5h': {
          points: [[1, 17, Math.floor(Date.parse('2026-12-29T10:31:29Z') / 1000)]],
        },
        'local|cursor|b|Cursor Models': { points: [[1, 10, null]] },
      },
    },
    now,
  )
  assert.ok(file.find((p) => p.label === 'Gemini 5h')!.stale)
  const live = parseAgyUsage(sampleStdout, now)
  const merged = mergeQuotaPools(file, live)
  assert.equal(merged.find((p) => p.label === 'Gemini 5h')!.stale, false)
  assert.equal(merged.find((p) => p.label === 'Cursor 周')!.remaining, 90)
})