import { test, assert } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { readings } from './quota'
test('HTML bridge renders remaining gauges and unified daily bars', () => {
  const html = readFileSync('src/panel.html', 'utf8')
  const nodes: Record<string, any> = { '#range': { value: '7' } }
  const context = {
    document: { querySelector: (k: string) => (nodes[k] ??= {}) },
    window: {
      orca: {
        on() {},
        plugin: { on() {}, request: () => new Promise(() => {}) },
      },
    },
    sample: {
      at: Date.now(),
      daily: {},
      rows: [],
      tracking: [],
      health: {},
      pools: readings({
        series: {
          'local|cursor|default|Cursor Models': { points: [[1, 17, null]] },
          'local|codex|z|weekly': { points: [[1, 95, 2]] },
        },
      }),
    },
  }
  runInNewContext(
    html.split('<script>')[1].split('</script>')[0] + '\nrender(sample)',
    context,
  )
  const output = nodes.main.innerHTML
  assert.ok(output.includes('剩余 83%'))
  assert.ok(output.includes('width:83%'))
  assert.ok(output.includes('窗口已到期'))
  assert.ok(output.includes('待新采样'))
  assert.equal(output.split('class="day"').length - 1, 7)
  assert.equal(output.split('class="bar"').length - 1, 7)
  assert.equal(output.split('<section>').length - 1, 3)
  for (const removed of [
    '模型明细',
    'Cursor 活跃',
    '数据源健康状态',
    '#1',
    '#2',
  ])
    assert.ok(!output.replace(/<[^>]+>/g, '').includes(removed))
  assert.ok(output.includes('<svg'))
  assert.ok(
    runInNewContext(
      'gauge(sample.pools[0],0,[sample.pools[0],{...sample.pools[0],account:2}])',
      context,
    ).includes('账号 1'),
  )
  const manifest = JSON.parse(readFileSync('orca-plugin.json', 'utf8'))
  assert.ok(!('statusBarItems' in manifest.contributes))
  assert.ok(!manifest.contributes.settings.some((x: any) => x.key === 'showStatusBar'))
  const short = runInNewContext(
    'chart([{day:"2026-01-01",total:100,tokens:{Codex:100}},{day:"2026-01-02",total:5,tokens:{Codex:3,Cursor:2}}])',
    context,
  )
  assert.ok(short.includes('border-radius:5px 5px 0 0;height:5%'))
  assert.ok(/border-radius:0;background:[^;]+;height:60%/.test(short))
  assert.ok(/border-radius:5px 5px 0 0;background:[^;]+;height:40%/.test(short))
  const bars = runInNewContext(
    'chart([{day:"2026-01-01",total:20300000,tokens:{Codex:19850000,Cursor:450000}}])',
    context,
  )
  assert.ok(bars.includes('title="Cursor 0.45M"'))
  assert.ok(bars.includes('title="Codex 19.9M / Cursor 0.45M"'))
  assert.ok(bars.includes('#9963ed'))
  assert.equal(runInNewContext('compact(100)', context), '<0.01M')
})
