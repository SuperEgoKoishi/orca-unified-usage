import type { Point, Pool } from './protocol'
const names = [
  'gemini-5h',
  'gemini-weekly',
  '3p-5h',
  '3p-weekly',
  'Cursor Models',
  'Other Models',
  'session',
  'weekly',
]
const labels = [
  'Gemini 5h',
  'Gemini 周',
  '3P 5h',
  '3P 周',
  'Cursor 周',
  'Other 月',
  'Codex 5h',
  'Codex 周',
]
export const antigravityLabels = [
  'Gemini 5h',
  'Gemini 周',
  '3P 5h',
  '3P 周',
] as const

export function eta(reset: number | null, now: number) {
  if (!reset) return '--'
  const m = Math.ceil((reset - now / 1000) / 60)
  return m <= 0
    ? '待采样'
    : m >= 1440
      ? Math.floor(m / 1440) + 'd' + Math.floor((m % 1440) / 60) + 'h'
      : Math.floor(m / 60) + 'h' + (m % 60) + 'm'
}

export function poolFromSample(o: {
  label: string
  account: number
  windowMinutes: number
  sample: number
  used: number
  remaining: number
  reset: number | null
  live?: boolean
  now?: number
}): Pool {
  const now = o.now ?? Date.now()
  const point: Point = [o.sample, o.used, o.reset]
  return {
    label: o.label,
    account: o.account,
    windowMinutes: o.windowMinutes,
    points: [point],
    used: o.used,
    remaining: o.remaining,
    sample: o.sample,
    reset: o.reset,
    stale: o.live ? false : o.reset !== null && o.reset * 1000 < now,
    eta: eta(o.reset, now),
  }
}

/** Prefer Antigravity pools from `agy usage --json`; keep Cursor/Codex from readings. */
export function mergeQuotaPools(filePools: Pool[], livePools: Pool[]): Pool[] {
  const live = new Map(livePools.map((p) => [p.label, p]))
  const file = new Map(filePools.map((p) => [p.label, p]))
  const out: Pool[] = []
  for (const label of labels) {
    if ((antigravityLabels as readonly string[]).includes(label)) {
      const p = live.get(label) ?? file.get(label)
      if (p) out.push(p)
    } else {
      const p = file.get(label)
      if (p) out.push(p)
    }
  }
  return out
}

export function readings(data: any, now = Date.now()): Pool[] {
  const accounts = new Map<
    string,
    Map<string, { last: number; pools: Pool[] }>
  >()
  for (const [key, v] of Object.entries<any>(data.series).sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const [scope, provider, id, name] = key.split('|'),
      i = names.indexOf(name)
    if (
      scope !== 'local' ||
      !id ||
      i < 0 ||
      provider !== (i < 4 ? 'antigravity' : i < 6 ? 'cursor' : 'codex') ||
      !Array.isArray(v?.points)
    )
      continue
    const points: Point[] = v.points
      .filter(
        (p: any) =>
          Array.isArray(p) &&
          Number.isFinite(p[0]) &&
          Number.isFinite(p[1]) &&
          p[1] >= 0 &&
          p[1] <= 100 &&
          (p[2] === null || Number.isFinite(p[2])),
      )
      .sort((a: Point, b: Point) => a[0] - b[0])
    if (!points.length) continue
    const [sample, used, reset] = points.at(-1)!
    if (!accounts.has(provider)) accounts.set(provider, new Map())
    const group = accounts.get(provider)!
    if (!group.has(id)) group.set(id, { last: 0, pools: [] })
    const a = group.get(id)!
    a.last = Math.max(a.last, sample)
    a.pools.push({
      label: labels[i],
      account: [...group.keys()].indexOf(id) + 1,
      windowMinutes: Number(v.windowMinutes) || 0,
      points,
      used,
      remaining: 100 - used,
      sample,
      reset,
      stale: reset !== null && reset * 1000 < now,
      eta: eta(reset, now),
    })
  }
  return [...accounts.values()]
    .flatMap((g) => [...g.values()].sort((a, b) => b.last - a.last)[0].pools)
    .sort((a, b) => labels.indexOf(a.label) - labels.indexOf(b.label))
}
