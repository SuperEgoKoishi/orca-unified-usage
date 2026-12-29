import { Scanner } from './src/data.ts'
const scan = new Scanner()
const run = () =>
  scan.snapshot(
    process.env.APPDATA + '/orca',
    process.env.USERPROFILE + '/.cursor',
  )
const s = await run()
const sum = (a, k) => a.reduce((n, r) => n + r[k], 0)
for (const p of ['Antigravity', 'Codex', 'Claude', 'OpenCode', 'Muse']) {
  const a = s.rows.filter((r) => r.provider === p)
  console.log(
    p,
    Object.fromEntries(
      [
        'turns',
        'inputTokens',
        'cacheReadTokens',
        'outputTokens',
        'totalTokens',
      ].map((k) => [k, sum(a, k)]),
    ),
    { unpriced: a.filter((x) => x.cost === null).length },
  )
}
console.log(
  'Gemini',
  sum(
    s.rows.filter(
      (r) => r.provider === 'Antigravity' && r.model.startsWith('gemini'),
    ),
    'totalTokens',
  ),
)
console.log('Cursor', s.sessions.length, sum(s.tracking, 'count'))
console.log(Object.fromEntries(s.pools.map((p) => [p.label, p.used])))
const first = scan.scans
await run()
console.log('files / rescanned', first, scan.scans - first)
