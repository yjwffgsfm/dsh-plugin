/**
 * `headplane_zh_cn`：只读工具。probe / scan / verify / diff / terms / handbook。
 * 所有结果先落盘成 Markdown + JSON 报告，模型侧只拿有界摘要。
 */
import * as path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { scanTree } from './scanner.js'
import { verifyTree } from './verify.js'
import { diffTrees } from './diff.js'
import { probeTree } from './probe.js'
import { suggestGlossaryEdits } from './suggest.js'
import { queryTerm, termIndex, handbookIndex, handbookSection } from './glossary.js'
import {
  renderDiffMarkdown,
  renderScanMarkdown,
  renderVerifyMarkdown,
  stamp,
  writeReports,
} from './report.js'

const FINDING_ITEM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    file: { type: 'string', required: true },
    line: { type: 'integer', required: true },
    column: { type: 'integer', required: true },
    kind: { type: 'string', required: true },
    value: { type: 'string', required: true },
    category: { type: 'string', required: true },
    reason: { type: 'string', required: true },
    hint: { type: 'string', required: true },
  },
}

const MODULE_ITEM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    module: { type: 'string', required: true },
    files: { type: 'integer', required: true },
    findings: { type: 'integer', required: true },
    hazards: { type: 'integer', required: true },
  },
}

const COUNTS = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    translate: { type: 'integer', required: true },
    hazard: { type: 'integer', required: true },
    whitelist: { type: 'integer', required: true },
    chinese: { type: 'integer', required: true },
    identifier: { type: 'integer', required: true },
    total: { type: 'integer', required: true },
  },
}

/**
 * 把内部发现项压成工具输出形状。
 * @param {object} finding
 * @returns {object}
 */
function toRow(finding) {
  const hints = (finding.hints ?? []).map(hint => `${hint.en}→${hint.zh}`).join('；')
  const hazard = finding.hazard
  return {
    file: finding.file,
    line: finding.line ?? 0,
    column: finding.column ?? 0,
    kind: finding.kind ?? 'info',
    value: finding.value ?? '',
    category: finding.category ?? 'info',
    reason: (finding.reason ?? '').slice(0, 400),
    hint: hazard === undefined || hazard === null
      ? hints
      : `${hazard.kind}：${hazard.reason}`.slice(0, 400),
  }
}

/**
 * 解析并校验仓库根。
 * @param {string} requested
 * @param {object} exec
 * @returns {{root:string, error?:string}}
 */
function resolveRoot(requested, exec) {
  if (typeof requested === 'string' && requested.trim() !== '') {
    return { root: path.resolve(requested.trim()) }
  }
  const session = exec?.agent?.session
  const cwd = session?.header?.cwd
  if (typeof cwd === 'string' && cwd.length > 0) return { root: path.resolve(cwd) }
  return { root: path.resolve(process.cwd()) }
}

/**
 * 组装只读工具的初始结果。
 * @param {string} action
 * @param {string} root
 * @returns {object}
 */
function baseResult(action, root) {
  return {
    status: 'ok',
    action,
    root,
    summary: '',
    message: '',
    text: '',
    version: '',
    files: 0,
    counts: { translate: 0, hazard: 0, whitelist: 0, chinese: 0, identifier: 0, total: 0 },
    modules: [],
    findings: [],
    warnings: [],
    reportPath: '',
    reportJsonPath: '',
    truncated: false,
  }
}

/**
 * 定义只读工具。
 * @param {{getConfig:()=>object}} deps
 * @returns {object}
 */
export function defineReadTool(deps) {
  return defineTool({
    name: 'headplane_zh_cn',
    description:
      '只读检查一个 Headplane 检出，为简体中文汉化做准备：'
      + 'probe 确认目录/版本/是否已引入 i18n 框架；'
      + 'scan 列出会出现在界面上的英文（区分待翻/白名单/危险串）并按模块分组；'
      + 'verify 复查残留英文、中文标点与文风、术语禁用译法、危险串是否被误翻、测试断言与截图选择器是否同步；'
      + 'suggest 按术语表生成可直接提交给 apply 的条目（只处理加引号的字面量）；'
      + 'diff 比较两个版本的 app/ 并直接扫描改动文件；'
      + 'terms 查术语与禁用译法；handbook 读汉化手册的某一节。'
      + '不修改任何文件，明细写入 Markdown/JSON 报告。要改文件请用 headplane_zh_cn_apply。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['probe', 'scan', 'verify', 'diff', 'terms', 'handbook', 'suggest'],
        description: '要执行的动作。',
      },
      root: {
        type: 'string',
        description: 'Headplane 仓库根目录；省略时用当前会话工作目录。',
      },
      mode: {
        type: 'string',
        enum: ['hotspots', 'full'],
        description: 'scan 的扫描范围：hotspots 只看 app/routes、app/layout、app/components；full 扫整个 app/。默认 full。',
      },
      paths: {
        type: 'array',
        items: { type: 'string' },
        description: 'scan 的路径前缀过滤（相对仓库根），例如 ["app/routes/machines"]。',
      },
      includeWhitelisted: {
        type: 'boolean',
        description: 'scan 时把白名单条目也列入 findings（默认只给待翻与危险串）。',
      },
      limit: {
        type: 'integer',
        description: 'suggest 最多生成多少条条目，默认 300。',
      },
      strings: {
        type: 'array',
        items: { type: 'string' },
        description: 'verify 时额外查这些英文原文在 app/ 与 tests/ 里的引用位置。',
      },
      oldRoot: {
        type: 'string',
        description: 'diff 的旧版本根目录（含 app/）。',
      },
      newRoot: {
        type: 'string',
        description: 'diff 的新版本根目录（含 app/）。',
      },
      term: {
        type: 'string',
        description: 'terms 要查的英文词；省略时返回术语目录。',
      },
      context: {
        type: 'string',
        description: 'terms 的语境提示（文件路径或句子），用于命中语境覆盖，例如 "app/routes/acls"。',
      },
      section: {
        type: 'string',
        description: 'handbook 的章节 id，例如 "06"；省略时返回章节目录。',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: { type: 'string', required: true },
          action: { type: 'string', required: true },
          root: { type: 'string', required: true },
          summary: { type: 'string', required: true },
          message: { type: 'string', required: true },
          text: { type: 'string', required: true },
          version: { type: 'string', required: true },
          files: { type: 'integer', required: true },
          counts: COUNTS,
          modules: { type: 'array', required: true, items: MODULE_ITEM },
          findings: { type: 'array', required: true, items: FINDING_ITEM },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
          reportPath: { type: 'string', required: true },
          reportJsonPath: { type: 'string', required: true },
          truncated: { type: 'boolean', required: true },
        },
      },
      render: (args, value) => {
        const lines = [value.summary]
        if (value.text !== '') lines.push('', value.text)
        if (value.warnings.length > 0) {
          lines.push('', '注意：')
          for (const warning of value.warnings) lines.push(`- ${warning}`)
        }
        if (value.findings.length > 0) {
          lines.push('', `共 ${value.findings.length} 行明细${value.truncated ? '（已截断）' : ''}：`)
          for (const row of value.findings.slice(0, 40)) {
            const where = row.file === '' ? '' : `${row.file}:${row.line} `
            lines.push(`- ${where}[${row.kind}] ${row.value}${row.reason === '' ? '' : ` — ${row.reason}`}`)
          }
          if (value.findings.length > 40) lines.push(`- ……其余 ${value.findings.length - 40} 行见报告`)
        }
        if (value.message !== '') lines.push('', value.message)
        if (value.reportPath !== '') lines.push('', `报告：${value.reportPath}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const config = deps.getConfig()
      const result = baseResult(args.action, '')
      const resolved = resolveRoot(args.root, exec)
      result.root = resolved.root
      const maxFindings = Number(config.maxFindings ?? 500)

      if (args.action === 'terms') {
        const { glossary } = await deps.getRuleSet()
        if (typeof args.term === 'string' && args.term.trim() !== '') {
          const answer = queryTerm(args.term, glossary, args.context ?? '')
          result.summary = answer.found
            ? `${answer.en} → ${answer.zh}${answer.note ? `（${answer.note}）` : ''}`
            : `术语表里没有「${args.term.trim()}」`
          result.findings = [
            ...(answer.found ? [] : (answer.hints ?? []).map(item => ({
              file: '', line: 0, column: 0, kind: 'suggest', value: item.en,
              category: 'info', reason: item.zh, hint: item.context ?? '',
            }))),
          ]
          if (!answer.found && (answer.hints ?? []).length === 0) {
            result.message = answer.note ?? ''
          }
          if (!answer.found) result.truncated = false
          return result
        }
        const index = termIndex(glossary)
        result.summary = `术语表共 ${index.count} 条，保留英文专名 ${index.keepEnglish.length} 个，禁用译法 ${index.forbiddenTranslations.length} 条。`
        result.findings = index.groups.flatMap(group => group.terms.map(item => ({
          file: '', line: 0, column: 0, kind: 'term', value: item.en,
          category: 'info', reason: item.zh, hint: `${group.context}${item.note ? `；${item.note}` : ''}`,
        })))
        result.truncated = result.findings.length > maxFindings
        if (result.truncated) result.findings = result.findings.slice(0, maxFindings)
        result.message = '查单个词请传 term；语境覆盖示例：context="app/routes/acls"。'
        return result
      }

      if (args.action === 'handbook') {
        if (typeof args.section === 'string' && args.section.trim() !== '') {
          const section = await handbookSection(args.section.trim())
          if (section === null) {
            const index = await handbookIndex()
            result.status = 'invalid'
            result.summary = `没有章节「${args.section}」`
            result.findings = index.sections.map(item => ({
              file: '', line: 0, column: 0, kind: 'section', value: item.id,
              category: 'info', reason: item.title, hint: `${item.lines} 行`,
            }))
            return result
          }
          result.summary = section.title
          result.text = section.body
          result.truncated = section.truncated
          return result
        }
        const index = await handbookIndex()
        result.summary = `汉化手册共 ${index.total} 节。`
        result.findings = index.sections.map(item => ({
          file: '', line: 0, column: 0, kind: 'section', value: item.id,
          category: 'info', reason: item.title, hint: `${item.lines} 行`,
        }))
        return result
      }

      const ruleSet = await deps.getRuleSet()

      if (args.action === 'probe') {
        const probe = await probeTree(resolved.root, ruleSet)
        if (!probe.ok) {
          result.status = 'invalid'
          result.summary = '这不是一个可识别的 Headplane 检出'
          result.message = probe.reason
          return result
        }
        result.version = probe.version ?? ''
        result.warnings = probe.warnings
        result.summary = `Headplane ${probe.version ?? '（版本未知）'}；app/ 目录：${probe.dirs.join('、') || '（无）'}；快捷键：${probe.scripts.length} 个。`
        result.text = [
          `- app/root.tsx：${probe.hasRootTsx ? '存在' : '缺失'}`,
          `- 版本来源：${probe.versionSource}（package.json 记录 ${probe.manifestVersion ?? '无'}）`,
          `- engines.node：${probe.engines.node ?? '未声明'}`,
          `- i18n 框架：${probe.i18nFrameworks.length === 0 ? '未发现（继续逐文件改）' : probe.i18nFrameworks.join('、')}`,
          `- 截图脚本：${probe.harness.present ? `存在，${probe.harness.selectors} 个文本选择器` : '不存在'}`,
          `- 基线：${probe.baseline.headplane ?? '未登记'}（${probe.baseline.sameAsDetected ? '与检出一致' : '与检出不同'}）`,
          `- 下一步：headplane_zh_cn(action="scan", mode="hotspots")`,
        ].join('\n')
        return result
      }

      if (args.action === 'diff') {
        if (typeof args.oldRoot !== 'string' || typeof args.newRoot !== 'string') {
          result.status = 'invalid'
          result.summary = 'diff 需要 oldRoot 与 newRoot'
          result.message = '两个目录都要包含 app/ 子目录。'
          return result
        }
        const diff = await diffTrees(path.resolve(args.oldRoot), path.resolve(args.newRoot), ruleSet, { scan: true })
        const counts = { NEW: 0, MOD: 0, DEL: 0 }
        for (const entry of diff.entries) counts[entry.status] += 1
        result.summary = `NEW ${counts.NEW} / MOD ${counts.MOD} / DEL ${counts.DEL}；改动文件的待翻条目 ${diff.scan?.counts.translate ?? 0} 条。`
        result.files = diff.entries.length
        result.counts = {
          translate: diff.scan?.counts.translate ?? 0,
          hazard: diff.scan?.counts.hazard ?? 0,
          whitelist: diff.scan?.counts.whitelist ?? 0,
          chinese: diff.scan?.counts.chinese ?? 0,
          identifier: diff.scan?.counts.identifier ?? 0,
          total: diff.scan?.findings.length ?? 0,
        }
        const rows = diff.entries.map(entry => ({
          file: entry.file,
          line: 0,
          column: 0,
          kind: entry.status,
          value: entry.file,
          category: 'info',
          reason: entry.status === 'DEL' ? '已删除' : entry.status === 'NEW' ? '新增文件' : '内容变化',
          hint: '',
        }))
        const findingRows = (diff.scan?.findings ?? []).map(toRow)
        result.findings = [...rows, ...findingRows]
        result.truncated = result.findings.length > maxFindings
        if (result.truncated) result.findings = result.findings.slice(0, maxFindings)
        const reportDir = await deps.resolveReportDir(exec)
        const paths = await writeReports(reportDir, `headplane-zh-cn-diff-${stamp()}`, {
          markdown: renderDiffMarkdown({ ...diff, oldRoot: args.oldRoot, newRoot: args.newRoot }),
          json: diff,
        })
        result.reportPath = paths.reportPath
        result.reportJsonPath = paths.reportJsonPath
        return result
      }

      if (args.action === 'verify') {
        const verified = await verifyTree(resolved.root, ruleSet, { strings: args.strings })
        const failed = verified.checks.filter(check => !check.passed)
        result.summary = verified.passed
          ? `校验通过：${verified.checks.length} 项检查无阻塞问题。`
          : `校验发现 ${failed.length} 项需要处理：${failed.map(check => check.title).join('、')}`
        result.counts = {
          translate: verified.scan.counts.translate ?? 0,
          hazard: verified.scan.counts.hazard ?? 0,
          whitelist: verified.scan.counts.whitelist ?? 0,
          chinese: verified.scan.counts.chinese ?? 0,
          identifier: verified.scan.counts.identifier ?? 0,
          total: verified.scan.findings.length,
        }
        result.modules = verified.scan.modules
        result.findings = verified.checks.flatMap(check => check.items.map(item => ({
          file: item.where,
          line: 0,
          column: 0,
          kind: `${check.id}${check.passed ? '' : '!'}`,
          value: item.value,
          category: check.passed ? 'pass' : 'fail',
          reason: check.title,
          hint: item.note ?? '',
        })))
        result.truncated = result.findings.length > maxFindings
        if (result.truncated) result.findings = result.findings.slice(0, maxFindings)
        const reportDir = await deps.resolveReportDir(exec)
        const paths = await writeReports(reportDir, `headplane-zh-cn-verify-${stamp()}`, {
          markdown: renderVerifyMarkdown({ root: resolved.root, ...verified }),
          json: verified,
        })
        result.reportPath = paths.reportPath
        result.reportJsonPath = paths.reportJsonPath
        return result
      }

      // scan
      if (args.action === 'suggest') {
        const scan = await scanTree(resolved.root, ruleSet, {
          mode: args.mode === 'hotspots' ? 'hotspots' : 'full',
          paths: args.paths,
        })
        const suggested = await suggestGlossaryEdits(resolved.root, scan, ruleSet.glossary, {
          limit: args.limit,
        })
        result.files = scan.files
        result.summary = `按术语表生成 ${suggested.entries.length} 条条目`
          + `（${suggested.skipped.length} 条属于裸文本或变体，需要手写）。`
        result.modules = scan.modules
        result.findings = suggested.entries.map(entry => ({
          file: entry.file,
          line: 0,
          column: 0,
          kind: 'suggest',
          value: `${entry.find} → ${entry.replace}`,
          category: 'info',
          reason: `命中 ${entry.count} 次`,
          hint: '',
        }))
        result.truncated = suggested.entries.length >= (Number.isInteger(args.limit) ? args.limit : 300)
        result.text = clip(JSON.stringify(suggested.entries, null, 2), 4000).text
        result.message = '直接把这些 entries 交给 headplane_zh_cn_apply（先 dry-run 看 diff）；'
          + '裸文本与需要保留原缩进的跨行条目仍要手写。'
        if (suggested.skipped.length > 0) {
          result.warnings = [
            `跳过 ${suggested.skipped.length} 条：`
            + suggested.skipped.slice(0, 5).map(item => `${item.file}（${item.reason}）`).join('、'),
          ]
        }
        return result
      }

      const scan = await scanTree(resolved.root, ruleSet, {
        mode: args.mode === 'hotspots' ? 'hotspots' : 'full',
        paths: args.paths,
        includeWhitelisted: args.includeWhitelisted === true,
      })
      result.summary = `扫描 ${scan.files} 个文件：待翻 ${scan.counts.translate ?? 0} 条，危险串 ${scan.counts.hazard ?? 0} 条，已含中文 ${scan.counts.chinese ?? 0} 条。`
      result.files = scan.files
      result.counts = {
        translate: scan.counts.translate ?? 0,
        hazard: scan.counts.hazard ?? 0,
        whitelist: scan.counts.whitelist ?? 0,
        chinese: scan.counts.chinese ?? 0,
        identifier: scan.counts.identifier ?? 0,
        total: scan.findings.length,
      }
      result.modules = scan.modules
      result.findings = scan.findings.map(toRow)
      result.truncated = result.findings.length > maxFindings
      if (result.truncated) result.findings = result.findings.slice(0, maxFindings)
      if (scan.skipped.length > 0) {
        result.message = `跳过 ${scan.skipped.length} 个文件：${scan.skipped.slice(0, 5).map(item => `${item.file}（${item.reason}）`).join('；')}`
      }
      const reportDir = await deps.resolveReportDir(exec)
      const paths = await writeReports(reportDir, `headplane-zh-cn-scan-${stamp()}`, {
        markdown: renderScanMarkdown(scan),
        json: scan,
      })
      result.reportPath = paths.reportPath
      result.reportJsonPath = paths.reportJsonPath
      return result
    },
  })
}
