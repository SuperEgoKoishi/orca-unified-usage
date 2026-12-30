import type { OrcaWorkerApi } from 'orca/worker'
import type { Snapshot } from './protocol'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Scanner, localDay } from './data'
import { fetchAgyLivePools, mergeQuotaPools } from './agy-live'
let stop: () => void
export default function activate(orca: OrcaWorkerApi) {
  stop = start(orca)
}

export function start(
  orca: OrcaWorkerApi,
  scanner = new Scanner(),
  fetchLive = fetchAgyLivePools,
  delay = setTimeout,
) {
  let timer: ReturnType<typeof setTimeout>,
    closed = false,
    seconds = 60
  let current: Snapshot | undefined,
    cached: Snapshot['pools'] = []
  let generation = 0
  let local = Promise.resolve()
  let active: Promise<void> | undefined
  let queued: (() => void) | undefined
  let pending: Promise<Snapshot> | undefined

  function publish(s: Snapshot) {
    if (closed) return
    current = s
    try {
      orca.panels.post('usage.updated', s)
    } catch (error) {
      console.error('phase=publish failed', error)
    }
  }
  function schedule(id: number) {
    if (closed || id !== generation) return
    clearTimeout(timer)
    timer = delay(() => void refresh('poll').catch(() => {}), seconds * 1000)
    timer.unref?.()
  }
  async function scan(trigger: string, id: number) {
    const begin = Date.now()
    const settings: Record<string, unknown> = await orca.settings
      .get()
      .catch(() => ({}))
    seconds = Math.min(
      86400,
      Math.max(15, Number(settings.pollIntervalSeconds ?? 60) || 15),
    )
    const base = await scanner.snapshot(
      String(
        settings.orcaRoot ||
          join(
            process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
            'orca',
          ),
      ),
      String(
        settings.cursorRoot ||
          join(process.env.USERPROFILE || homedir(), '.cursor'),
      ),
      true,
    )
    base.language =
      settings.language === 'zh' || settings.language === 'en'
        ? settings.language
        : 'auto'
    console.info(
      'trigger=' + trigger + ' phase=local ms=' + (Date.now() - begin),
    )
    const now = Date.now() / 1000
    const fresh = cached.filter(
      (p) => now - p.sample < 300 && (!p.reset || p.reset > now),
    )
    const fast = {
      ...base,
      refreshingLive: true,
      pools: mergeQuotaPools(base.pools, fresh),
    }
    if (closed || id !== generation) return fast
    publish(fast)
    async function sync() {
      const t = Date.now()
      try {
        const result = await Promise.resolve().then(() => fetchLive()).catch(() => ({
          pools: [],
          error: 'agy usage 失败',
        }))
        const error =
          result.error || (!result.pools.length ? 'agy 无数据' : undefined)
        const log =
          'trigger=' +
          trigger +
          ' phase=agy ms=' +
          (Date.now() - t) +
          ' result='
        if (error) console.warn(log + error)
        else console.info(log + 'ok')
        if (closed || id !== generation) return
        cached = error ? fresh : result.pools.map((p) => ({ ...p, live: true }))
        publish({
          ...base,
          refreshingLive: false,
          ...(error ? { liveError: error } : {}),
          health: { ...base.health, Quota: error || '正常 · agy 实时' },
          pools: mergeQuotaPools(base.pools, cached),
        })
      } finally {
        schedule(id)
      }
    }
    const run = () => {
      active = sync()
        .catch((error) => {
          console.error('phase=agy failed', error)
          if (id === generation) publish({ ...fast, refreshingLive: false, liveError: 'agy usage 失败' })
        })
        .finally(() => {
          active = undefined
          const next = queued
          queued = undefined
          next?.()
        })
    }
    if (active) queued = run
    else run()
    return fast
  }
  function refresh(trigger: 'manual' | 'poll') {
    const id = ++generation
    clearTimeout(timer)
    queued = undefined
    const task = local.then(() => scan(trigger, id)).catch((error) => {
      console.error('trigger=' + trigger + ' phase=local failed', error)
      schedule(id)
      if (!current) throw error
      const fallback = { ...current, refreshingLive: false, scanFailed: true }
      if (id === generation) publish(fallback)
      return fallback
    })
    pending = task
    local = task
      .then(
        () => {},
        () => {},
      )
      .finally(() => {
        if (pending === task) pending = undefined
      })
    return task
  }
  orca.panels.handle(
    'usage.get',
    async () => pending ?? (current && localDay(new Date(current.at)) === localDay(new Date())
      ? current : refresh('poll')),
  )
  orca.panels.handle('usage.refresh', () => refresh('manual'))
  orca.commands.register('unified-usage.refresh', async () => {
    const s = await refresh('manual')
    return s.language === 'zh' ? '额度同步中…' : 'Syncing quotas…'
  })
  orca.settings.onDidChange(() => void refresh('manual').catch(() => {}))
  void refresh('poll').catch(() => {})
  return () => {
    closed = true
    queued = undefined
    clearTimeout(timer)
  }
}
export function deactivate() {
  stop?.()
}
