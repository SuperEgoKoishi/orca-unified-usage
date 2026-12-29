import type { OrcaWorkerApi } from 'orca/worker'
import type { Snapshot } from './protocol'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { Scanner } from './data'
let stop: () => void
export default function activate(orca: OrcaWorkerApi) {
  const scanner = new Scanner()
  let timer: ReturnType<typeof setTimeout>,
    closed = false,
    current: Snapshot | undefined,
    pending: Promise<Snapshot> | undefined
  stop = () => {
    closed = true
    clearTimeout(timer)
  }
  async function load() {
    const settings: Record<string, unknown> = await orca.settings
      .get()
      .catch(() => ({}))
    const seconds = Math.min(
      86400,
      Math.max(15, Number(settings.pollIntervalSeconds ?? 60) || 15),
    )
    const s = await scanner.snapshot(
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
    )
    if (!closed) {
      current = s
      clearTimeout(timer)
      timer = setTimeout(() => void refresh().catch(() => {}), seconds * 1000)
      timer.unref?.()
      orca.panels.post('usage.updated', s)
    }
    return s
  }
  function refresh() {
    return (pending ??= load().finally(() => {
      pending = undefined
    }))
  }
  orca.panels.handle('usage.get', async () => current ?? refresh())
  orca.panels.handle('usage.refresh', refresh)
  orca.commands.register('unified-usage.refresh', async () => {
    await refresh()
    return '已更新'
  })
  orca.settings.onDidChange(() => {
    void (pending ?? Promise.resolve()).then(() => refresh()).catch(() => {})
  })
  void refresh().catch(() => {})
}
export function deactivate() {
  stop?.()
}
