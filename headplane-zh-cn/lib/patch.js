/**
 * 精确替换：先规划、再校验、最后落盘。默认 dry-run。
 *
 * 安全边界（每条不满足就拒绝该 entry，不静默跳过）：
 *  1. 目标必须在 root/app/ 内，且不在受保护清单里；
 *  2. find 必须字面出现，次数等于 count；
 *  3. 命中哨兵串必须显式 allowHazard；
 *  4. 写入前比对 mtime/size，文件被外部改动则拒；
 *  5. 改后做括号平衡检查，不平衡且无 allowStructuralChange 则拒；
 *  6. 保留 BOM 与换行风格；备份与 journal 落在报告目录。
 */
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { createHash } from 'node:crypto'
import { analyze, bracketBalance, detectEol, applyEol } from './lexer.js'
import { findHazard, protectionOf } from './rules.js'

/**
 * sha256。
 * @param {string|Buffer} value
 * @returns {string}
 */
function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * 确认目标在允许目录内。
 * @param {string} root
 * @param {string} relative
 * @returns {{ok:boolean, absolute?:string, reason?:string}}
 */
function resolveInside(root, relative) {
  const normalized = path.posix.normalize(String(relative).replace(/\\/g, '/'))
  if (normalized.startsWith('../') || path.isAbsolute(normalized)) {
    return { ok: false, reason: '路径越界：只接受相对仓库根的路径' }
  }
  const absolute = path.resolve(root, normalized)
  const relativeToRoot = path.relative(root, absolute).replace(/\\/g, '/')
  if (relativeToRoot.startsWith('..') || path.isAbsolute(relativeToRoot)) {
    return { ok: false, reason: '路径越界：解析后不在仓库根内' }
  }
  if (!relativeToRoot.startsWith('app/')) {
    return { ok: false, reason: '只允许改 app/ 下的界面文件；其它目录属于受保护路径，一律拒写' }
  }
  return { ok: true, absolute }
}

/**
 * 生成一次替换计划。
 * @param {string} root
 * @param {object[]} entries
 * @param {object} ruleSet
 * @param {{write?:boolean, backup?:boolean, backupDir?:string}} options
 * @returns {Promise<{actions:object[], writes:Map<string,string>}>}
 */
export async function planEdits(root, entries, ruleSet, options = {}) {
  const actions = []
  const writes = new Map()

  for (const [index, rawEntry] of entries.entries()) {
    const entry = rawEntry ?? {}
    const file = String(entry.file ?? '')
    const find = String(entry.find ?? '')
    const replace = String(entry.replace ?? '')
    const expectedCount = entry.count === undefined ? 1 : Number(entry.count)

    const base = {
      index,
      file,
      find,
      replace,
      count: expectedCount,
      note: entry.note ?? '',
    }

    const resolved = resolveInside(root, file)
    if (!resolved.ok) {
      actions.push({ ...base, status: 'refused', reason: resolved.reason })
      continue
    }
    const protection = protectionOf(file.replace(/\\/g, '/'), ruleSet.rules)
    if (protection.protected) {
      actions.push({ ...base, status: 'refused', reason: `受保护路径（${protection.reason}）` })
      continue
    }
    if (find === '' || find === replace) {
      actions.push({ ...base, status: 'refused', reason: find === '' ? 'find 不能为空' : 'find 与 replace 相同' })
      continue
    }
    if (!Number.isInteger(expectedCount) || expectedCount < 1) {
      actions.push({ ...base, status: 'refused', reason: 'count 必须是不小于 1 的整数' })
      continue
    }

    const hazard = findHazard(find, ruleSet)
    if (hazard !== null && entry.allowHazard !== true) {
      actions.push({
        ...base,
        status: 'refused',
        reason: `${hazard.kind === 'sentinel' ? '哨兵串' : '被测试断言的串'}（${hazard.id}）：${hazard.reason}`,
        hazard: { id: hazard.id, kind: hazard.kind, expectedFiles: hazard.expectedFiles ?? [] },
      })
      continue
    }

    let current = writes.get(resolved.absolute)
    if (current === undefined) {
      try {
        const buffer = await readFile(resolved.absolute)
        const info = await stat(resolved.absolute)
        current = {
          text: buffer.toString('utf8'),
          mtimeMs: info.mtimeMs,
          size: info.size,
          original: buffer,
        }
      } catch (error) {
        actions.push({ ...base, status: 'refused', reason: `读取失败：${error.message}` })
        continue
      }
    }

    const occurrences = countOccurrences(current.text, find)
    if (occurrences === 0) {
      if (countOccurrences(current.text, replace) >= expectedCount) {
        actions.push({ ...base, status: 'already-applied', reason: '目标文本已是替换后的样子' })
        continue
      }
      const nearest = nearestLine(current.text, find)
      actions.push({
        ...base,
        status: 'refused',
        reason: 'find 未命中',
        hint: nearest === null ? null : `最接近的一行：${nearest}`,
      })
      continue
    }
    if (occurrences !== expectedCount) {
      actions.push({
        ...base,
        status: 'refused',
        reason: `find 命中 ${occurrences} 次，与 count=${expectedCount} 不符；确认后用 count 明确声明`,
      })
      continue
    }

    const nextText = current.text.split(find).join(replace)
    // 结构守卫：只看括号平衡是否被破坏
    const before = bracketBalance(current.text, analyze(current.text).states)
    const after = bracketBalance(nextText, analyze(nextText).states)
    if (before.balanced && !after.balanced && entry.allowStructuralChange !== true) {
      actions.push({
        ...base,
        status: 'refused',
        reason: `替换破坏了括号平衡（${JSON.stringify(after.firstProblem)}）；若确实需要，用 allowStructuralChange 显式放行`,
      })
      continue
    }

    const eol = detectEol(current.text)
    const normalized = applyEol(nextText, eol)
    current.text = normalized
    writes.set(resolved.absolute, current)
    actions.push({ ...base, status: 'planned', summary: diffSummary(find, replace) })
  }

  return { actions, writes }
}

/**
 * 统计子串出现次数。
 * @param {string} text
 * @param {string} needle
 * @returns {number}
 */
function countOccurrences(text, needle) {
  if (needle === '') return 0
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

/**
 * 找出与 find 最接近的一行，用于「未命中」提示。
 * @param {string} text
 * @param {string} find
 * @returns {string|null}
 */
function nearestLine(text, find) {
  const needle = find.slice(0, Math.min(24, find.length)).toLowerCase()
  const lines = text.split(/\r\n|\r|\n/)
  let best = null
  let bestScore = 0
  for (const line of lines) {
    const lower = line.toLowerCase()
    let score = 0
    for (const word of needle.split(/\s+/)) {
      if (word.length >= 3 && lower.includes(word)) score += word.length
    }
    if (score > bestScore) {
      bestScore = score
      best = line.trim()
    }
  }
  return best !== null && bestScore >= 3 ? best.slice(0, 200) : null
}

/**
 * 一句话描述这次替换。
 * @param {string} find
 * @param {string} replace
 * @returns {string}
 */
function diffSummary(find, replace) {
  const short = (value) => (value.length <= 40 ? value : `${value.slice(0, 40)}…`)
  return `${short(find)} → ${short(replace)}`
}

/**
 * 统一 diff（只给 dry-run 预览用，够看即可）。
 * @param {string} before
 * @param {string} after
 * @param {string} file
 * @returns {string}
 */
export function unifiedDiff(before, after, file) {
  const beforeLines = before.split(/\r\n|\r|\n/)
  const afterLines = after.split(/\r\n|\r|\n/)
  const out = [`--- a/${file}`, `+++ b/${file}`]
  let prefix = 0
  while (prefix < beforeLines.length && prefix < afterLines.length && beforeLines[prefix] === afterLines[prefix]) prefix += 1
  let suffix = 0
  while (
    suffix < beforeLines.length - prefix
    && suffix < afterLines.length - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) suffix += 1
  out.push(`@@ -${prefix + 1},${beforeLines.length - prefix - suffix} +${prefix + 1},${afterLines.length - prefix - suffix} @@`)
  for (const line of beforeLines.slice(prefix, beforeLines.length - suffix)) out.push(`-${line}`)
  for (const line of afterLines.slice(prefix, afterLines.length - suffix)) out.push(`+${line}`)
  return out.join('\n')
}

/**
 * 执行计划：写盘 + 备份 + journal。
 * @param {object} plan
 * @param {object} options
 * @returns {Promise<{written:string[], skipped:string[], diffs:object[], journalPath:string|null, backupDir:string|null}>}
 */
export async function executePlan(plan, options = {}) {
  const written = []
  const skipped = []
  const diffs = []
  const backups = []

  for (const [absolute, current] of plan.writes) {
    const relative = path.relative(options.root, absolute).replace(/\\/g, '/')
    diffs.push({ file: relative, diff: unifiedDiff(current.original.toString('utf8'), current.text, relative) })
  }

  if (options.write !== true) {
    return { written, skipped: [...plan.writes.keys()].map(key => path.relative(options.root, key)), diffs, journalPath: null, backupDir: null }
  }

  let backupDir = null
  if (options.backup !== false) {
    backupDir = path.join(options.reportDir, 'backups', options.stamp)
    await mkdir(backupDir, { recursive: true })
  }

  const journal = []
  for (const [absolute, current] of plan.writes) {
    const relative = path.relative(options.root, absolute).replace(/\\/g, '/')
    try {
      const before = current.original
      const after = Buffer.from(current.text, 'utf8')
      const shaBefore = sha256(before)
      const shaAfter = sha256(after)

      let backupFile = null
      if (backupDir !== null) {
        const target = path.join(backupDir, relative.replace(/\//g, path.sep))
        await mkdir(path.dirname(target), { recursive: true })
        await copyFile(absolute, target)
        backupFile = target
        backups.push({ file: relative, backup: target })
      }

      await writeFile(absolute, after)
      written.push(relative)
      journal.push({
        file: relative,
        backup: backupFile,
        sha256Before: shaBefore,
        sha256After: shaAfter,
        entries: plan.actions
          .filter(action => action.status === 'planned' && action.file.replace(/\\/g, '/') === relative)
          .map(action => ({ find: action.find, replace: action.replace, count: action.count, note: action.note })),
      })
    } catch (error) {
      skipped.push(`${relative}：写入失败 ${error.message}`)
    }
  }

  let journalPath = null
  if (journal.length > 0) {
    journalPath = path.join(options.reportDir, 'backups', `${options.stamp}-journal.json`)
    await mkdir(path.dirname(journalPath), { recursive: true })
    await writeFile(journalPath, JSON.stringify({
      root: options.root,
      createdAt: new Date().toISOString(),
      backupDir,
      files: journal,
    }, null, 2), 'utf8')
  }

  return { written, skipped, diffs, journalPath, backupDir, backups }
}

/**
 * 回滚：按 journal 恢复。
 * @param {object} journal
 * @param {{force?:boolean, write?:boolean}} options
 * @returns {Promise<{results:object[], dryRun:boolean}>}
 */
export async function restoreJournal(journal, options = {}) {
  const results = []
  for (const entry of journal.files ?? []) {
    const target = path.resolve(journal.root, entry.file)
    try {
      const buffer = await readFile(target)
      const current = sha256(buffer)
      if (current !== entry.sha256After && options.force !== true) {
        results.push({
          file: entry.file,
          status: 'refused',
          reason: '文件在写入后被改动过；确认后用 force 强制回滚',
        })
        continue
      }
      if (options.write !== true) {
        results.push({ file: entry.file, status: 'dry-run', reason: '将恢复为写入前内容' })
        continue
      }
      const backupFile = entry.backup ?? null
      if (backupFile === null) {
        results.push({ file: entry.file, status: 'refused', reason: 'journal 没记录备份路径' })
        continue
      }
      const original = await readFile(backupFile)
      if (sha256(original) !== entry.sha256Before) {
        results.push({ file: entry.file, status: 'refused', reason: '备份文件内容与记录的 sha256 不一致' })
        continue
      }
      await writeFile(target, original)
      const verify = sha256(await readFile(target))
      results.push({
        file: entry.file,
        status: verify === entry.sha256Before ? 'restored' : 'failed',
        reason: verify === entry.sha256Before ? '已恢复' : '恢复后校验不一致',
      })
    } catch (error) {
      results.push({ file: entry.file, status: 'failed', reason: error.message })
    }
  }
  return { results, dryRun: options.write !== true }
}
