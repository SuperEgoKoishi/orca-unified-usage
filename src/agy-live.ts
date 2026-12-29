import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { Pool } from './protocol'
import { mergeQuotaPools, poolFromSample } from './quota.ts'

const execFileAsync = promisify(execFile)

const bucketLabels: Record<string, string> = {
  'gemini-5h': 'Gemini 5h',
  'gemini-weekly': 'Gemini 周',
  '3p-5h': '3P 5h',
  '3p-weekly': '3P 周',
}

const windowMinutes: Record<string, number> = {
  '5h': 300,
  weekly: 10080,
}

export function parseAgyUsage(stdout: string, now = Date.now()): Pool[] {
  let root: any
  try {
    root = JSON.parse(stdout)
  } catch {
    return []
  }
  const groups = root?.command?.data?.groups
  if (!Array.isArray(groups)) return []
  const sample = Math.floor(now / 1000)
  const pools: Pool[] = []
  for (const g of groups) {
    for (const b of g?.buckets ?? []) {
      const label = bucketLabels[b?.id]
      const frac = b?.remaining_fraction
      if (!label || typeof frac !== 'number' || frac < 0 || frac > 1) continue
      const used = Math.round((1 - frac) * 1000) / 10
      const remaining = Math.round(frac * 1000) / 10
      let reset: number | null = null
      if (typeof b.reset_time === 'string' && b.reset_time) {
        const t = Date.parse(b.reset_time)
        if (Number.isFinite(t)) reset = Math.floor(t / 1000)
      }
      const win =
        windowMinutes[b.window as string] ??
        (String(b.id).endsWith('weekly') ? 10080 : 300)
      pools.push(
        poolFromSample({
          label,
          account: 1,
          windowMinutes: win,
          sample,
          used,
          remaining,
          reset,
          live: true,
          now,
        }),
      )
    }
  }
  return pools.sort(
    (a, b) =>
      Object.values(bucketLabels).indexOf(a.label) -
      Object.values(bucketLabels).indexOf(b.label),
  )
}

export async function fetchAgyLivePools(now = Date.now()): Promise<{
  pools: Pool[]
  error?: string
}> {
  try {
    const { stdout } = await execFileAsync('agy', ['usage', '--json'], {
      timeout: 25_000,
      maxBuffer: 4_000_000,
      windowsHide: true,
    })
    const pools = parseAgyUsage(stdout, now)
    return pools.length
      ? { pools }
      : { pools: [], error: '降级 · agy usage 无额度数据' }
  } catch (e: any) {
    if (e?.code === 'ENOENT')
      return { pools: [], error: '降级 · 未找到 agy CLI' }
    return {
      pools: [],
      error:
        e?.killed || e?.signal
          ? '降级 · agy usage 超时'
          : '降级 · agy usage 失败',
    }
  }
}

export { mergeQuotaPools }