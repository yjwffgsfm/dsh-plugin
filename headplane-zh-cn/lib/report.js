/**
 * 报告：把扫描/校验/差异结果写成 Markdown 与 JSON，并给模型一段有界摘要。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { homedir, tmpdir } from 'node:os'

const TRUNCATE_PREVIEW = 400

/**
 * 时间戳，用于目录与文件名。
 * @param {Date} [date]
 * @returns {string}
 */
export function stamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

/**
 * 解析报告目录：配置 → 环境变量 → 用户缓存目录。
 * 绝不落在被汉化的仓库里：报告与备份进仓库会弄脏 git status 与 tsc 的输入。
 * @param {object} config
 * @returns {string}
 */
export function resolveReportDir(config) {
  if (typeof config.reportDir === 'string' && config.reportDir.trim() !== '') return config.reportDir
  const fromEnv = process.env.HEADPLANE_ZH_CN_REPORT_DIR
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim()
  return path.join(homedir(), '.dsh', 'headplane-zh-cn')
}

/**
 * 确保目录可写；失败时退到系统临时目录。
 * @param {string} dir
 * @returns {Promise<string>}
 */
export async function ensureWritableDir(dir) {
  try {
    await mkdir(dir, { recursive: true })
    return dir
  } catch {
    const fallback = path.join(tmpdir(), 'headplane-zh-cn')
    await mkdir(fallback, { recursive: true })
    return fallback
  }
}

/**
 * 截断长文本用于内联展示。
 * @param {string} text
 * @param {number} limit
 * @returns {{text:string, truncated:boolean, originalLength:number}}
 */
export function clip(text, limit) {
  if (text.length <= limit) return { text, truncated: false, originalLength: text.length }
  return {
    text: `${text.slice(0, limit)}\n…（共 ${text.length} 字符，已截断，完整内容见报告文件）`,
    truncated: true,
    originalLength: text.length,
  }
}

/**
 * 扫描结果转 Markdown。
 * @param {object} result
 * @returns {string}
 */
export function renderScanMarkdown(result) {
  const lines = []
  lines.push(`# Headplane 汉化扫描报告`)
  lines.push('')
  lines.push(`- 生成时间：${new Date().toISOString()}`)
  lines.push(`- 仓库根：\`${result.root}\``)
  lines.push(`- 扫描文件：${result.files} 个`)
  lines.push(`- 待翻条目：${result.counts.translate ?? 0} 条；危险串：${result.counts.hazard ?? 0} 条`)
  lines.push('')
  lines.push(`## 模块分布`)
  lines.push('')
  lines.push('| 模块 | 文件 | 待翻 | 危险串 |')
  lines.push('| --- | ---: | ---: | ---: |')
  for (const item of result.modules) {
    lines.push(`| ${item.module} | ${item.files} | ${item.findings} | ${item.hazards} |`)
  }
  lines.push('')

  if (result.counts.hazard > 0) {
    lines.push(`## 危险串（改之前先看原因）`)
    lines.push('')
    lines.push('| 文件:行 | 原文 | 危险项 | 原因 |')
    lines.push('| --- | --- | --- | --- |')
    for (const finding of result.findings.filter(item => item.category === 'hazard')) {
      const reason = finding.hazard?.reason ?? finding.reason
      lines.push(`| ${finding.file}:${finding.line} | \`${escapeCell(finding.value)}\` | ${finding.hazard?.id ?? '-'} | ${escapeCell(reason)} |`)
    }
    lines.push('')
  }

  const byModule = new Map()
  for (const finding of result.findings) {
    if (finding.category !== 'translate') continue
    const list = byModule.get(finding.module) ?? []
    list.push(finding)
    byModule.set(finding.module, list)
  }

  for (const [module, findings] of byModule) {
    lines.push(`## ${module}（${findings.length} 条）`)
    lines.push('')
    lines.push('| 位置 | 种类 | 原文 | 术语提示 |')
    lines.push('| --- | --- | --- | --- |')
    for (const finding of findings.slice(0, TRUNCATE_PREVIEW)) {
      const hints = (finding.hints ?? []).map(hint => `${hint.en}→${hint.zh}`).join('；')
      lines.push(`| ${finding.file}:${finding.line} | ${finding.kind} | \`${escapeCell(finding.value)}\` | ${escapeCell(hints)} |`)
    }
    if (findings.length > TRUNCATE_PREVIEW) {
      lines.push('')
      lines.push(`> 本模块仅列出前 ${TRUNCATE_PREVIEW} 条，完整清单见 JSON 报告。`)
    }
    lines.push('')
  }

  if (result.skipped.length > 0) {
    lines.push(`## 跳过`)
    lines.push('')
    for (const item of result.skipped) lines.push(`- \`${item.file}\`：${item.reason}`)
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

/**
 * 校验结果转 Markdown。
 * @param {object} result
 * @returns {string}
 */
export function renderVerifyMarkdown(result) {
  const lines = []
  lines.push(`# Headplane 汉化校验报告`)
  lines.push('')
  lines.push(`- 生成时间：${new Date().toISOString()}`)
  lines.push(`- 仓库根：\`${result.root}\``)
  lines.push(`- 结论：${result.passed ? '通过' : '有需要处理的问题'}`)
  lines.push('')
  for (const check of result.checks) {
    lines.push(`## ${check.title}`)
    lines.push('')
    lines.push(`- 结果：${check.passed ? '通过' : `发现 ${check.items.length} 项`}`)
    if (check.items.length > 0) {
      lines.push('')
      lines.push('| 位置 | 内容 | 说明 |')
      lines.push('| --- | --- | --- |')
      for (const item of check.items.slice(0, TRUNCATE_PREVIEW)) {
        lines.push(`| ${item.where} | \`${escapeCell(item.value)}\` | ${escapeCell(item.note ?? '')} |`)
      }
      if (check.items.length > TRUNCATE_PREVIEW) {
        lines.push('')
        lines.push(`> 仅列出前 ${TRUNCATE_PREVIEW} 项，完整清单见 JSON 报告。`)
      }
    }
    lines.push('')
  }
  return `${lines.join('\n')}\n`
}

/**
 * 差异结果转 Markdown。
 * @param {object} result
 * @returns {string}
 */
export function renderDiffMarkdown(result) {
  const lines = []
  lines.push(`# Headplane 版本差异报告`)
  lines.push('')
  lines.push(`- 生成时间：${new Date().toISOString()}`)
  lines.push(`- 旧版本：\`${result.oldRoot}\``)
  lines.push(`- 新版本：\`${result.newRoot}\``)
  lines.push(`- 新增 ${result.entries.filter(item => item.status === 'NEW').length} / 修改 ${result.entries.filter(item => item.status === 'MOD').length} / 删除 ${result.entries.filter(item => item.status === 'DEL').length}`)
  lines.push('')
  lines.push('| 状态 | 文件 |')
  lines.push('| --- | --- |')
  for (const entry of result.entries) lines.push(`| ${entry.status} | \`${entry.file}\` |`)
  if (result.scan !== undefined) {
    lines.push('')
    lines.push(`## 新增/修改文件的待翻条目（${result.scan.counts.translate ?? 0} 条）`)
    lines.push('')
    lines.push('| 位置 | 种类 | 原文 |')
    lines.push('| --- | --- | --- |')
    for (const finding of result.scan.findings) {
      lines.push(`| ${finding.file}:${finding.line} | ${finding.kind} | \`${escapeCell(finding.value)}\` |`)
    }
  }
  return `${lines.join('\n')}\n`
}

/**
 * 写入报告；返回路径。
 * @param {string} dir
 * @param {string} baseName
 * @param {{markdown?:string, json?:unknown}} payload
 * @returns {Promise<{reportPath:string, reportJsonPath:string}>}
 */
export async function writeReports(dir, baseName, payload) {
  const target = await ensureWritableDir(dir)
  const reportPath = path.join(target, `${baseName}.md`)
  const reportJsonPath = path.join(target, `${baseName}.json`)
  if (typeof payload.markdown === 'string') await writeFile(reportPath, `\ufeff${payload.markdown}`, 'utf8')
  if (payload.json !== undefined) await writeFile(reportJsonPath, JSON.stringify(payload.json, null, 2), 'utf8')
  return { reportPath, reportJsonPath }
}

/**
 * 转义 Markdown 表格单元格。
 * @param {string} value
 * @returns {string}
 */
function escapeCell(value) {
  return String(value ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ⏎ ')
}
