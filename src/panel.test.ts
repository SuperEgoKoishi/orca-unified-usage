import { test, assert } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { readings } from './quota'
test('HTML bridge renders remaining gauges and unified daily bars', () => {
  const html = readFileSync('src/panel.html', 'utf8')
  const nodes: Record<string, any> = {
    '#range': { value: '7', options: [{}, {}, {}, {}] },
  }
  const context = {
    setTimeout: () => 1,
    clearTimeout() {},
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: {},
      querySelector: (k: string) => (nodes[k] ??= {}),
    },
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
  assert.ok(
    !manifest.contributes.settings.some((x: any) => x.key === 'showStatusBar'),
  )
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
  Object.assign(context.sample, {
    todayHourly: Array.from({ length: 24 }, (_, hour) => ({
      hour, total: hour === 9 ? 1500000 : 0,
      tokens: hour === 9 ? { Codex: 1000000, Cursor: 500000 } : {},
    })),
  })
  nodes['#range'].value = '1'
  nodes['#range'].onchange()
  const today = nodes.main.innerHTML
  assert.ok(today.includes('今日每小时消耗'))
  assert.equal(today.split('class="bar"').length - 1, 24)
  assert.equal(today.match(/class="axis">[0-9]{2}</g).length, 7)
  assert.equal(today.split('title="09:00–09:59 · 1.50M&#10;Codex 1.00M&#10;Cursor').length - 1, 4)
  Object.assign(context.sample, { language: 'en' })
  nodes['#range'].onchange()
  assert.ok(nodes.main.innerHTML.includes('Hourly Token Trend'))
  nodes['#range'].value = '7'
  nodes['#range'].onchange()
  assert.ok(nodes.main.innerHTML.includes('Daily Token Trend'))
  assert.equal(nodes.main.innerHTML.split('class="bar"').length - 1, 7)
})

test('panel timeout unlocks refresh and titles show source and sample', async () => {
  const nodes: any = { '#range': { value: '7', options: [{}, {}, {}, {}] } }
  let timeout: any, requests = 0
  const context: any = {
    navigator: { language: 'zh-CN' },
    document: {
      documentElement: {},
      querySelector: (k: string) => (nodes[k] ??= {}),
    },
    setTimeout: (fn: any) => (timeout = fn),
    clearTimeout() {},
    window: {
      orca: {
        on() {},
        plugin: {
          on() {},
          request: (name: string) =>
            (++requests, name) === 'usage.get'
              ? Promise.resolve({
                  at: 1,
                  pools: [],
                  rows: [],
                  daily: {},
                  tracking: [],
                })
              : new Promise(() => {}),
        },
      },
    },
  }
  await runInNewContext(
    readFileSync('src/panel.html', 'utf8')
      .split('<script>')[1]
      .split('</script>')[0],
    context,
  )
  const button = nodes['#refresh']
  void button.onclick()
  void button.onclick()
  assert.equal(requests, 2)
  assert.equal(button.textContent, '刷新中…')
  assert.equal(button.disabled, true)
  timeout()
  assert.equal(button.disabled, false)
  assert.equal(button.textContent, '刷新')
  assert.equal(nodes['#time'].textContent, '刷新超时，已保留上次数据')
  const html = runInNewContext(
    "gauge({label:'Gemini 周',sample:1,live:true,remaining:50},0,[])",
    context,
  )
  assert.ok(/agy 实时 · 采样 \d\d\/\d\d \d\d:\d\d:\d\d/.test(html))
})

test('auto follows locale and explicit changes translate the entire panel', () => {
  const nodes: any = { '#range': { value: '7', options: [{}, {}, {}, {}] } }
  const context: any = {
    navigator: { language: 'en-US' },
    document: {
      documentElement: {},
      querySelector: (k: string) => (nodes[k] ??= {}),
    },
    window: {
      orca: {
        on() {},
        plugin: { on() {}, request: () => new Promise(() => {}) },
      },
    },
    setTimeout() {},
    clearTimeout() {},
    sample: {
      at: 1,
      rows: [],
      daily: {},
      pools: [{ label: 'Gemini 周', sample: 1, remaining: 75 }],
      liveError: '降级 · agy usage 超时',
    },
  }
  runInNewContext(
    readFileSync('src/panel.html', 'utf8')
      .split('<script>')[1]
      .split('</script>')[0],
    context,
  )
  for (const [mode, locale, en] of [
    ['auto', 'zh-CN', false],
    ['auto', 'en-US', true],
    ['zh', 'en-US', false],
    ['en', 'zh-CN', true],
  ] as const) {
    context.window.orca.locale = locale
    context.navigator.language = en ? 'zh-CN' : 'en-US'
    context.sample.language = mode
    runInNewContext('update(sample)', context)
    assert.equal(nodes['#refresh'].textContent, en ? 'Refresh' : '刷新')
    assert.equal(
      nodes['#range'].options[1].textContent,
      en ? 'Last 7d' : '近7天',
    )
    for (const word of en
      ? [
          'Live Quota Pools',
          'Daily Token Trend',
          'All Providers',
          'Gemini Weekly',
          'Orca local cache',
          'Sampled',
          'timed out',
          'Provider',
          'Est. USD',
          'Input excludes cache',
          'Cursor estimates',
        ]
      : [
          '实时额度池',
          '每日消耗趋势',
          '全模型',
          'Gemini 周',
          'Orca 本地缓存',
          '采样',
          '超时',
          '来源',
          '估费 USD',
          '输入不含缓存',
          'Cursor 依据',
        ])
      assert.ok(nodes.main.innerHTML.includes(word))
  }
})

for (const language of ['zh', 'en']) {
  for (const mode of ['reject', 'timeout']) {
    test(language + ' cold start and refresh recovery: ' + mode, async () => {
      const nodes: any = { '#range': { value: '7', options: [{}] } }
      const sample = { at: Date.now(), pools: [], rows: [], daily: {} }
      let timeout: any, succeed = false, saved = ''
      const context: any = {
        navigator: { language },
        document: {
          documentElement: {},
          querySelector: (key: string) => (nodes[key] ??= {}),
        },
        setTimeout: (fn: any) => (timeout = fn),
        clearTimeout() {},
        localStorage: {
          getItem: () => saved,
          setItem: (_: string, value: string) => (saved = value),
        },
        window: {
          orca: {
            plugin: {
              on() {},
              request() {
                if (succeed) return Promise.resolve(sample)
                if (mode === 'reject') throw Object.assign(Error('non-JSON value'), { code: 'action_failed' })
                return new Promise(() => {})
              },
            },
          },
        },
      }
      const script = readFileSync('src/panel.html', 'utf8')
        .split('<script>')[1].split('</script>')[0]
      const zh = language === 'zh'
      const reason = mode === 'reject'
        ? zh ? '刷新失败' : 'Refresh failed'
        : zh ? '刷新超时' : 'Refresh timed out'
      runInNewContext(script, context)
      if (mode === 'timeout') {
        assert.equal(nodes.main.innerHTML.split('<section>').length, 4)
        timeout()
      }
      if (!zh) assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(nodes)))
      assert.ok(nodes.main.innerHTML.includes(reason))
      assert.ok(nodes.main.innerHTML.includes(zh ? '重试' : 'Retry'))
      assert.equal(nodes['#refresh'].disabled, false)
      succeed = true
      await nodes['#retry'].onclick()
      const output = nodes.main.innerHTML
      assert.equal(output.split('<section>').length, 4)
      assert.equal(JSON.parse(saved).at, sample.at)
      succeed = false
      void nodes['#refresh'].onclick()
      if (mode === 'timeout') timeout()
      assert.equal(nodes.main.innerHTML, output)
      assert.equal(nodes['#refresh'].disabled, false)
      assert.equal(nodes['#time'].textContent,
        reason + (mode === 'reject' ? ' \u00b7 action_failed' : '') + (zh ? '，已保留上次数据' : ' · showing last data'))
      nodes.main.innerHTML = ''
      runInNewContext(script, { ...context, window: {} })
      assert.equal(nodes.main.innerHTML, output)
      assert.equal(nodes['#refresh'].disabled, false)
    })
  }
}

test('frame settings override stale snapshots across ranges and hourly titles', async () => {
  const nodes: any = { '#range': { value: '7', options: [{}, {}, {}, {}] } }
  const providers = ['Antigravity', 'Codex', 'Claude', 'OpenCode', 'Muse', 'Cursor']
  const tokens = Object.fromEntries(providers.map((name, i) => [name, (i + 1) * 1e6]))
  const sample = {
    at: new Date(2026, 11, 30, 12).getTime(),
    language: 'zh',
    pools: ['Gemini 5h', 'Gemini 周', '3P 5h', '3P 周', 'Cursor 周', 'Other 月',
      'Codex 5h', 'Codex 周'].map((label, i) => ({
      label, remaining: 50, sample: 1, reset: i ? 1234 : null,
      eta: i === 1 ? '待采样' : '1d2h', stale: i === 2,
    })),
    liveError: '降级 · agy usage 超时',
    daily: { '2026-12-30': { tokens } },
    rows: providers.map(provider => ({ provider, day: '2026-12-30', cost: null })),
    todayHourly: Array.from({ length: 24 }, (_, hour) => ({
      hour, tokens: hour === 9 ? tokens : {}, total: hour === 9 ? 21e6 : 0,
    })),
  }
  let mode = 'auto', change: any
  const orca = {
    locale: 'en-US',
    settings: {
      get: async (key: string) => key === 'language' ? mode : undefined,
      onDidChange(fn: any) { change = fn },
    },
    plugin: { on() {}, request: async () => sample },
  }
  const context = {
    navigator: { language: 'zh-CN' }, window: { orca },
    localStorage: { getItem: () => JSON.stringify(sample), setItem() {} },
    document: { documentElement: {}, querySelector: (k: string) => (nodes[k] ??= {}) },
    setTimeout() {}, clearTimeout() {},
  }
  await runInNewContext(readFileSync('src/panel.html', 'utf8')
    .split('<script>')[1].split('</script>')[0], context)
  for (const range of ['7', '1']) {
    nodes['#range'].value = range
    nodes['#range'].onchange()
    assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(nodes)))
    for (const word of ['Weekly', 'Monthly', 'Unknown', 'Expired', '1d2h', 'Unpriced'])
      assert.ok(nodes.main.innerHTML.includes(word))
  }
  const html = nodes.main.innerHTML
  const tip = '09:00–09:59 · 21.0M&#10;Antigravity 1.00M&#10;Codex 2.00M&#10;' +
    'Claude 3.00M&#10;OpenCode 4.00M&#10;Muse 5.00M&#10;Cursor (est.) 6.00M'
  for (const tag of ['div class="day"', 'div class="bar"', 'i'])
    assert.equal(html.split('<' + tag + ' title="' + tip + '"').length - 1, tag === 'i' ? 6 : 1)
  assert.ok(html.includes('title="11:00–11:59 · 0.00M"'))
  mode = 'zh'
  await change()
  assert.ok(nodes.main.innerHTML.includes('今日每小时消耗'))
  orca.locale = 'zh-CN'
  mode = 'en'
  await change()
  assert.ok(!/[\u4e00-\u9fff]/.test(JSON.stringify(nodes)))
})
