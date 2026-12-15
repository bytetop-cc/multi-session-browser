const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = fs.promises
const os = require('node:os')
const path = require('node:path')
const {
  partitionDirName,
  cleanupStalePartitions,
  cleanupLegacyData,
  runCleanup,
  getStorageInfo,
  DEFAULT_KEEP_MS
} = require('../data-cleanup')

const NOW = new Date('2026-12-15T12:00:00+08:00').getTime()
const OLD = new Date('2026-12-10T12:00:00+08:00')
const FRESH = new Date(NOW - 60 * 1000)

async function setTimes(target, time) {
  const st = await fsp.lstat(target)
  if (st.isDirectory()) {
    for (const name of await fsp.readdir(target)) await setTimes(path.join(target, name), time)
  }
  await fsp.utimes(target, time, time)
}

async function writeFile(file, content, mtime) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await fsp.writeFile(file, content)
  if (mtime) await setTimes(file, mtime)
}

async function tempRoot() {
  return fsp.mkdtemp(path.join(os.tmpdir(), 'data-cleanup-'))
}

test('partitionDirName strips the persist prefix', () => {
  assert.equal(partitionDirName('persist:session-1-1795268981271'), 'session-1-1795268981271')
  assert.equal(partitionDirName('session-2-1'), 'session-2-1')
  assert.equal(partitionDirName(''), '')
})

test('cleanupStalePartitions removes old unused partitions, keeps recent and active ones', async () => {
  const root = await tempRoot()
  try {
    const partitions = path.join(root, 'Partitions')
    const old = path.join(partitions, 'session-1-old')
    const fresh = path.join(partitions, 'session-1-fresh')
    const active = path.join(partitions, 'session-1-active')
    await writeFile(path.join(old, 'nested', 'cache.bin'), Buffer.alloc(2048, 1))
    await setTimes(old, OLD)
    await writeFile(path.join(fresh, 'cache.bin'), Buffer.alloc(512, 2))
    await setTimes(fresh, FRESH)
    await writeFile(path.join(active, 'cache.bin'), Buffer.alloc(1024, 3))
    await setTimes(active, OLD)
    await writeFile(path.join(root, 'app-data.db'), 'db')

    const result = await cleanupStalePartitions(root, {
      keepPartitions: ['persist:session-1-active'],
      now: NOW
    })

    assert.equal(result.freedBytes, 2048)
    assert.equal(fs.existsSync(old), false)
    assert.equal(fs.existsSync(fresh), true)
    assert.equal(fs.existsSync(active), true)
    assert.equal(fs.existsSync(path.join(root, 'app-data.db')), true)
    assert.deepEqual(result.errors, [])
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('cleanupStalePartitions does not follow symlink targets', async () => {
  const root = await tempRoot()
  try {
    const outside = path.join(root, 'outside')
    const partitions = path.join(root, 'Partitions')
    await writeFile(path.join(outside, 'keep.txt'), 'keep', OLD)
    await fsp.mkdir(partitions, { recursive: true })
    await fsp.symlink(outside, path.join(partitions, 'session-link'))

    const result = await cleanupStalePartitions(root, { now: NOW })

    assert.equal(result.freedBytes, 0)
    assert.equal(fs.existsSync(path.join(outside, 'keep.txt')), true)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('cleanupLegacyData prioritizes legacy C-drive cache and keeps database backups', async () => {
  const root = await tempRoot()
  try {
    const currentDir = path.join(root, 'D-drive-data')
    const legacyDir = path.join(root, 'C-legacy-data')
    await writeFile(path.join(currentDir, 'app-data.db'), 'fresh-db')
    await writeFile(path.join(currentDir, 'Partitions', 'session-1-old', 'cache.bin'), Buffer.alloc(1024))
    await setTimes(path.join(currentDir, 'Partitions', 'session-1-old'), OLD)

    await writeFile(path.join(legacyDir, 'app-data.db'), 'legacy-db')
    await writeFile(path.join(legacyDir, 'app-data.db-wal'), 'legacy-wal')
    await writeFile(path.join(legacyDir, 'app-data.db-shm'), 'legacy-shm')
    await writeFile(path.join(legacyDir, 'Partitions', 'session-1-old', 'cache.bin'), Buffer.alloc(4096))
    await setTimes(path.join(legacyDir, 'Partitions', 'session-1-old'), OLD)
    await writeFile(path.join(legacyDir, 'Partitions', 'session-1-fresh', 'cache.bin'), Buffer.alloc(1000))
    await setTimes(path.join(legacyDir, 'Partitions', 'session-1-fresh'), FRESH)
    await writeFile(path.join(legacyDir, 'Cache', 'f_000001'), 'cache-data')

    const result = await runCleanup({ currentDir, legacyDir, now: NOW })

    const cacheBytes = Buffer.byteLength('cache-data')
    assert.equal(result.legacyFreedBytes, 4096 + cacheBytes)
    assert.equal(result.currentFreedBytes, 1024)
    assert.equal(result.freedBytes, 4096 + cacheBytes + 1024)
    assert.equal(fs.existsSync(path.join(legacyDir, 'app-data.db')), true)
    assert.equal(fs.existsSync(path.join(legacyDir, 'app-data.db-wal')), true)
    assert.equal(fs.existsSync(path.join(legacyDir, 'app-data.db-shm')), true)
    assert.equal(fs.existsSync(path.join(legacyDir, 'Cache')), false)
    assert.equal(fs.existsSync(path.join(legacyDir, 'Partitions', 'session-1-old')), false)
    assert.equal(fs.existsSync(path.join(legacyDir, 'Partitions', 'session-1-fresh')), true)
    assert.equal(fs.existsSync(path.join(currentDir, 'app-data.db')), true)
    assert.equal(fs.existsSync(path.join(currentDir, 'Partitions', 'session-1-old')), false)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('legacy cleanup is skipped when current database is missing or directories are the same', async () => {
  const root = await tempRoot()
  try {
    const currentDir = path.join(root, 'current')
    const legacyDir = path.join(root, 'legacy')
    await fsp.mkdir(currentDir, { recursive: true })
    await writeFile(path.join(legacyDir, 'Cache', 'f_000001'), 'cache', OLD)
    await writeFile(path.join(legacyDir, 'app-data.db'), 'legacy')

    const missingDb = await cleanupLegacyData(legacyDir, currentDir, { now: NOW })
    assert.equal(missingDb.skipped, true)
    assert.equal(missingDb.reason, 'current-db-missing')
    assert.equal(fs.existsSync(path.join(legacyDir, 'Cache')), true)

    const emptyDb = path.join(currentDir, 'app-data.db')
    await fsp.writeFile(emptyDb, '')
    const zeroDb = await cleanupLegacyData(legacyDir, currentDir, { now: NOW })
    assert.equal(zeroDb.reason, 'current-db-missing')
    assert.equal(fs.existsSync(path.join(legacyDir, 'Cache')), true)

    await fsp.writeFile(emptyDb, 'fresh')
    const sameDir = await cleanupLegacyData(legacyDir, legacyDir, { now: NOW })
    assert.equal(sameDir.skipped, true)
    assert.equal(sameDir.reason, 'same-dir')

    const noLegacy = await cleanupLegacyData(path.join(root, 'nope'), currentDir, { now: NOW })
    assert.equal(noLegacy.skipped, true)
    assert.equal(noLegacy.reason, 'no-legacy')
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('getStorageInfo reports current and legacy directory sizes', async () => {
  const root = await tempRoot()
  try {
    const currentDir = path.join(root, 'current')
    const legacyDir = path.join(root, 'legacy')
    await writeFile(path.join(currentDir, 'app-data.db'), '12345')
    await writeFile(path.join(legacyDir, 'Cache', 'f1'), '1234567')

    const info = await getStorageInfo({ currentDir, legacyDir })
    assert.equal(info.currentDir, currentDir)
    assert.equal(info.currentSize, 5)
    assert.equal(info.legacyDir, legacyDir)
    assert.equal(info.legacyExists, true)
    assert.equal(info.legacySize, 7)

    const same = await getStorageInfo({ currentDir, legacyDir: currentDir })
    assert.equal(same.legacyDir, '')
    assert.equal(same.legacySize, 0)
    assert.equal(same.legacyExists, false)
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
})

test('DEFAULT_KEEP_MS is one day', () => {
  assert.equal(DEFAULT_KEEP_MS, 24 * 60 * 60 * 1000)
})
