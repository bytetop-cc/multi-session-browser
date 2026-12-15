const fs = require('fs')
const fsp = fs.promises
const path = require('path')

// 数据库文件永远保留（历史目录里也留作备份，避免误删数据）
const DB_FILES = new Set(['app-data.db', 'app-data.db-wal', 'app-data.db-shm'])
// 默认只清理超过 1 天未修改的会话分区，避免误删同时运行的另一个实例正在使用的分区
const DEFAULT_KEEP_MS = 24 * 60 * 60 * 1000
const IGNORED_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'EBUSY', 'ENOTDIR'])

function partitionDirName(partition) {
  return String(partition || '').replace(/^persist:/, '')
}

// 统计文件/目录占用大小与最新修改时间；不跟随符号链接，容忍缺失与占用错误。
async function scanEntry(target) {
  let st
  try {
    st = await fsp.lstat(target)
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
  if (st.isSymbolicLink()) return { size: 0, newestMtimeMs: st.mtimeMs }
  if (!st.isDirectory()) return { size: st.size, newestMtimeMs: st.mtimeMs }
  let size = 0
  let newestMtimeMs = st.mtimeMs
  let names = []
  try {
    names = await fsp.readdir(target)
  } catch (err) {
    if (IGNORED_CODES.has(err.code)) return { size: 0, newestMtimeMs }
    throw err
  }
  for (const name of names) {
    let child = null
    try {
      child = await scanEntry(path.join(target, name))
    } catch (err) {
      if (IGNORED_CODES.has(err.code)) continue
      throw err
    }
    if (!child) continue
    size += child.size
    if (child.newestMtimeMs > newestMtimeMs) newestMtimeMs = child.newestMtimeMs
  }
  return { size, newestMtimeMs }
}

async function removeEntry(target) {
  let st
  try {
    st = await fsp.lstat(target)
  } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }
  // 符号链接只删除链接本身，不递归进入目标
  if (st.isSymbolicLink() || !st.isDirectory()) {
    await fsp.unlink(target)
    return
  }
  await fsp.rm(target, { recursive: true, force: false, maxRetries: 2, retryDelay: 200 })
}

function keepSetOf(keepPartitions) {
  const keep = new Set()
  for (const part of keepPartitions || []) {
    if (!part) continue
    const raw = String(part)
    keep.add(raw)
    keep.add(partitionDirName(raw))
  }
  return keep
}

// 清理某个数据目录里历史遗留的会话分区（Partitions/<name>）。
async function cleanupStalePartitions(dataDir, { keepPartitions = [], minAgeMs = DEFAULT_KEEP_MS, now = Date.now() } = {}) {
  const result = { freedBytes: 0, removed: [], errors: [] }
  if (!dataDir) return result
  const partitionsDir = path.join(dataDir, 'Partitions')
  let entries
  try {
    entries = await fsp.readdir(partitionsDir, { withFileTypes: true })
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return result
    if (IGNORED_CODES.has(err.code)) {
      result.errors.push({ path: partitionsDir, error: err.message })
      return result
    }
    throw err
  }
  const keep = keepSetOf(keepPartitions)
  for (const entry of entries) {
    if (!entry.isDirectory()) continue // 跳过文件与符号链接
    if (keep.has(entry.name)) continue
    const target = path.join(partitionsDir, entry.name)
    let info
    try {
      info = await scanEntry(target)
    } catch (err) {
      result.errors.push({ path: target, error: err.message })
      continue
    }
    if (!info) continue
    if (minAgeMs > 0 && now - info.newestMtimeMs < minAgeMs) continue
    try {
      await removeEntry(target)
      result.freedBytes += info.size
      result.removed.push(target)
    } catch (err) {
      result.errors.push({ path: target, error: err.message })
    }
  }
  return result
}

// 清理旧版 C 盘数据目录：仅在当前数据目录的数据库已存在且非空时才动手。
// 保留数据库文件（含 WAL/SHM）作为备份，其余缓存、会话分区等全部清理；
// 其中 Partitions 仍按未修改时间保留最近仍在写入的分区，避免误删同时运行的旧版实例。
async function cleanupLegacyData(legacyDir, currentDir, { keepPartitions = [], minAgeMs = DEFAULT_KEEP_MS, now = Date.now() } = {}) {
  const result = { skipped: false, reason: '', freedBytes: 0, removed: [], errors: [] }
  if (!legacyDir || !currentDir) {
    result.skipped = true
    result.reason = 'missing-dir'
    return result
  }
  if (path.resolve(legacyDir) === path.resolve(currentDir)) {
    result.skipped = true
    result.reason = 'same-dir'
    return result
  }
  let legacyStat
  try {
    legacyStat = await fsp.stat(legacyDir)
  } catch (err) {
    if (err.code === 'ENOENT') {
      result.skipped = true
      result.reason = 'no-legacy'
      return result
    }
    result.skipped = true
    result.reason = 'legacy-unavailable'
    result.errors.push({ path: legacyDir, error: err.message })
    return result
  }
  if (!legacyStat.isDirectory()) {
    result.skipped = true
    result.reason = 'no-legacy'
    return result
  }
  const currentDb = path.join(currentDir, 'app-data.db')
  try {
    const dbStat = await fsp.stat(currentDb)
    if (!dbStat.isFile() || dbStat.size <= 0) {
      result.skipped = true
      result.reason = 'current-db-missing'
      return result
    }
  } catch (err) {
    result.skipped = true
    result.reason = 'current-db-missing'
    return result
  }
  let names
  try {
    names = await fsp.readdir(legacyDir)
  } catch (err) {
    result.skipped = true
    result.reason = 'legacy-unreadable'
    result.errors.push({ path: legacyDir, error: err.message })
    return result
  }
  for (const name of names) {
    if (DB_FILES.has(name)) continue
    const target = path.join(legacyDir, name)
    if (name === 'Partitions') {
      const partitions = await cleanupStalePartitions(legacyDir, { keepPartitions, minAgeMs, now })
      result.freedBytes += partitions.freedBytes
      result.removed.push(...partitions.removed)
      result.errors.push(...partitions.errors)
      // 分区都删完后移除空的 Partitions 目录，避免残留
      try {
        await fsp.rmdir(path.join(legacyDir, 'Partitions'))
      } catch (_) {}
      continue
    }
    let info
    try {
      info = await scanEntry(target)
    } catch (err) {
      result.errors.push({ path: target, error: err.message })
      continue
    }
    if (!info) continue
    try {
      await removeEntry(target)
      result.freedBytes += info.size
      result.removed.push(target)
    } catch (err) {
      result.errors.push({ path: target, error: err.message })
    }
  }
  return result
}

// 统一入口：优先清理历史 C 盘目录，再清理当前（最新）数据目录里未使用的分区。
async function runCleanup({ currentDir, legacyDir, keepPartitions = [], minAgeMs = DEFAULT_KEEP_MS, now = Date.now() } = {}) {
  const legacy = await cleanupLegacyData(legacyDir, currentDir, { keepPartitions, minAgeMs, now })
  const current = await cleanupStalePartitions(currentDir, { keepPartitions, minAgeMs, now })
  return {
    freedBytes: (legacy.freedBytes || 0) + (current.freedBytes || 0),
    legacyFreedBytes: legacy.freedBytes || 0,
    currentFreedBytes: current.freedBytes || 0,
    legacySkipped: legacy.skipped,
    legacyReason: legacy.reason,
    removed: [...legacy.removed, ...current.removed],
    errors: [...legacy.errors, ...current.errors]
  }
}

async function getStorageInfo({ currentDir, legacyDir } = {}) {
  const current = currentDir ? await scanEntry(currentDir).catch(() => null) : null
  const sameDir = !legacyDir || !currentDir || path.resolve(legacyDir) === path.resolve(currentDir)
  let legacy = null
  if (!sameDir) {
    try {
      const st = await fsp.stat(legacyDir)
      if (st.isDirectory()) legacy = await scanEntry(legacyDir)
    } catch (_) {}
  }
  return {
    currentDir: currentDir || '',
    currentSize: current?.size || 0,
    legacyDir: sameDir ? '' : legacyDir,
    legacySize: legacy?.size || 0,
    legacyExists: !!legacy
  }
}

module.exports = {
  partitionDirName,
  cleanupStalePartitions,
  cleanupLegacyData,
  runCleanup,
  getStorageInfo,
  DEFAULT_KEEP_MS
}
