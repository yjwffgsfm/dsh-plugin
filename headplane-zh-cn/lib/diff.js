/**
 * 版本差异：比较两个目录里的 app/，列出 NEW/MOD/DEL，并对 NEW/MOD 跑扫描。
 * 对齐手册 Step 2 + Step 3，不依赖 git。
 */
import { readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { scanFile } from './scanner.js'

/**
 * 递归列出目录下所有文件（相对路径，`/`）。
 * @param {string} root
 * @param {string} dir
 * @returns {Promise<string[]>}
 */
async function listFiles(root, dir) {
  const out = []
  const walk = async (relative) => {
    let entries
    try {
      entries = await readdir(path.join(root, relative), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const next = `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === '.git') continue
        await walk(next)
        continue
      }
      if (entry.isFile()) out.push(next)
    }
  }
  await walk(dir)
  return out
}

/**
 * 文件内容哈希。
 * @param {string} absolute
 * @returns {Promise<string>}
 */
async function hashOf(absolute) {
  const buffer = await readFile(absolute)
  return createHash('sha256').update(buffer).digest('hex')
}

/**
 * 对比两个 app/ 目录。
 * @param {string} oldRoot
 * @param {string} newRoot
 * @param {object} ruleSet
 * @param {{scan?:boolean}} [options]
 * @returns {Promise<{oldRoot:string, newRoot:string, entries:object[], scan?:object}>}
 */
export async function diffTrees(oldRoot, newRoot, ruleSet, options = {}) {
  const oldFiles = await listFiles(oldRoot, 'app')
  const newFiles = await listFiles(newRoot, 'app')
  const oldSet = new Set(oldFiles)
  const newSet = new Set(newFiles)
  const entries = []

  for (const file of newFiles) {
    if (!oldSet.has(file)) {
      entries.push({ status: 'NEW', file })
      continue
    }
    const [left, right] = await Promise.all([
      hashOf(path.join(oldRoot, file)),
      hashOf(path.join(newRoot, file)),
    ])
    if (left !== right) entries.push({ status: 'MOD', file })
  }
  for (const file of oldFiles) {
    if (!newSet.has(file)) entries.push({ status: 'DEL', file })
  }
  entries.sort((a, b) => a.file.localeCompare(b.file) || a.status.localeCompare(b.status))

  if (options.scan === false) return { oldRoot, newRoot, entries }

  const findings = []
  const skipped = []
  const counts = { translate: 0, hazard: 0, whitelist: 0, chinese: 0, identifier: 0, empty: 0, total: 0 }
  for (const entry of entries) {
    if (entry.status === 'DEL') continue
    const scanned = await scanFile(newRoot, entry.file, ruleSet, {})
    if (scanned.skipped !== undefined) {
      skipped.push({ file: scanned.file, reason: scanned.skipped })
      continue
    }
    findings.push(...scanned.findings)
    for (const [key, value] of Object.entries(scanned.counts)) counts[key] += value
  }
  counts.total = findings.length

  return {
    oldRoot,
    newRoot,
    entries,
    scan: { root: newRoot, files: entries.length, findings, counts, skipped },
  }
}
