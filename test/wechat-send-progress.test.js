const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { registerWechatSend, _windowsScripts } = require('../wechat-send')

const report = { shop: { name: '测试店' }, mode: 'weekly', period: { start: '2026-11-16', end: '2026-11-22' } }
const comparison = {
  periods: [{ start: '2026-11-09', end: '2026-11-15' }, { start: '2026-11-16', end: '2026-11-22' }],
  metrics: [{ key: 'exposure', module: '流量数据', label: '曝光人数', unit: '人', values: [100, 200] }]
}

test('wechat send forwards image path and progress announcer to delivery', async () => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wechat-progress-'))
  const settings = new Map()
  const handlers = {}
  const sent = []
  const owner = {
    isDestroyed: () => false,
    webContents: {
      id: 9,
      send: (channel, payload) => sent.push({ channel, payload })
    }
  }
  let delivered = null
  registerWechatSend({
    ipcMain: { handle: (name, fn) => { handlers[name] = fn } },
    BrowserWindow: class {},
    getWindow: () => owner,
    settingService: { get: key => settings.get(key) || '', set: (key, value) => settings.set(key, value) },
    clipboard: { writeText: () => {}, writeImage: () => {} },
    nativeImage: { createFromBuffer: () => ({ isEmpty: () => false }) },
    renderImage: async () => Buffer.from('PNG-DATA'),
    deliver: async payload => { delivered = payload },
    tempDir
  })
  try {
    const result = await handlers['wechat-send-overview'](
      { sender: owner.webContents },
      { shopName: '测试店', groupName: '测试群', report, comparison }
    )
    assert.equal(result.success, true)
    assert.equal(delivered.imagePath, result.filePath)
    assert.equal(typeof delivered.onProgress, 'function')
    assert.ok(result.filePath.endsWith('.png'))

    delivered.onProgress('正在搜索微信群…')
    assert.deepEqual(sent.at(-1), { channel: 'wechat-send-progress', payload: { text: '正在搜索微信群…' } })
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
})

test('windows send script streams stage markers and loads image from local file', () => {
  const script = _windowsScripts.send
  assert.ok(script, 'send script exported')
  for (const marker of ['activate', 'search', 'open-group', 'paste-image', 'send', 'done']) {
    assert.match(script, new RegExp(`Write-Stage '${marker}'`))
  }
  assert.match(script, /@@WECHAT_STAGE:/)
  assert.match(script, /WECHAT_SEND_IMAGE/)
  assert.match(script, /System\.Drawing\.Image\]::FromFile/)
  assert.match(script, /Clipboard\]::SetImage/)
  assert.match(script, /SendWait\('\^v'\)/)
})

test('windows activate and paste scripts remain compatible', () => {
  for (const script of [_windowsScripts.activate, _windowsScripts.paste]) {
    assert.match(script, /Show-WeChat/)
    assert.match(script, /SendWait\('\^v'\)/)
  }
})
