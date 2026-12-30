export type Usage = {
  hour?: number
  day: string
  provider: string
  model: string
  turns: number
  inputTokens: number
  cacheReadTokens: number
  outputTokens: number
  totalTokens: number
  cost: number | null
}
export type Point = [number, number, number | null]
export type Pool = {
  live?: boolean
  label: string
  account: number
  windowMinutes: number
  points: Point[]
  used: number
  remaining: number
  sample: number
  reset: number | null
  stale: boolean
  eta: string
}
export type Activity = { day: string; model: string; count: number }
export type Snapshot = {
  todayHourly: { hour: number; tokens: Record<string, number>; total: number }[]
  language?: 'auto' | 'zh' | 'en'
  daily: Record<
    string,
    {
      tokens: Record<string, number>
      delta: number | null
      sessions: number
      generated: number
    }
  >
  scanFailed?: boolean
  refreshingLive?: boolean
  liveError?: string
  at: number
  pools: Pool[]
  rows: Usage[]
  sessions: Activity[]
  tracking: Activity[]
  health: Record<string, string>
}
declare module 'orca' {
  interface PluginRequests {
    'usage.get': { output: Snapshot }
    'usage.refresh': { output: Snapshot }
  }
  interface PluginPanelEvents {
    'usage.updated': Snapshot
  }
}
