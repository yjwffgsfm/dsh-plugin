/**
 * `headplane_zh_cn_apply`：写入工具。默认 dry-run，只出 diff。
 * 真正写盘要求 write:true，且逐条通过 patch.js 的安全检查。
 */
import { readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { planEdits, planTestSync, executePlan, restoreJournal } from './patch.js'
import { clip, stamp } from './report.js'

const ROW = {
  type: 'object',
  additionalProperties: false,
  properties: {
    file: { type: 'string', required: true },
    status: { type: 'string', required: true },
    reason: { type: 'string', required: true },
    detail: { type: 'string', required: true },
  },
}

const ENTRY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    file: { type: 'string', required: true, description: '相对仓库根的路径，必须在 app/ 下。' },
    find: { type: 'string', required: true, description: '要被替换的字面文本（不做正则）。' },
    replace: { type: 'string', required: true, description: '替换后的文本。' },
    count: { type: 'integer', description: '期望命中次数，默认 1；实际次数不符会被拒绝。' },
    allowHazard: { type: 'boolean', description: '确认为危险串（哨兵/被断言串）时才给 true。' },
    allowStructuralChange: { type: 'boolean', description: '确认括号平衡变化是预期时才给 true。' },
    note: { type: 'string', description: '这次替换的说明，写进 journal 方便回溯。' },
  },
}

/**
 * 定义写入工具。
 * @param {{getConfig:()=>object, getRuleSet:()=>Promise<object>}} deps
 * @returns {object}
 */
export function defineApplyTool(deps) {
  return defineTool({
    name: 'headplane_zh_cn_apply',
    description:
      '把一段段精确替换写进 Headplane 的 app/，用于汉化。默认 dry-run：只返回 unified diff，不改文件。'
      + '每条 entry 都以字面 find/replace 匹配；命中次数必须等于 count（默认 1），'
      + '受保护路径（docs/、cmd/、internal/、tests/、app/server/config/ 等）一律拒写，'
      + '哨兵串与被测试断言的串必须显式 allowHazard，破坏括号平衡必须显式 allowStructuralChange。'
      + '写盘前自动备份并把 sha256 记进 journal；action="restore" 配 journal 路径可完整回滚。'
      + 'action="sync-tests" 按 journal 记录把同样的替换同步进 tests/，范围只到 journal 里出现过的串。'
      + '它不替你决定译法：先用 headplane_zh_cn 的 scan/terms 拿到原文与术语，再逐条提交。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['apply', 'restore', 'sync-tests'],
        description: 'apply=执行替换（默认 dry-run）；restore=按 journal 回滚；sync-tests=把 journal 里的替换同步到 tests/。',
      },
      root: {
        type: 'string',
        description: 'Headplane 仓库根目录；省略时用当前会话工作目录。',
      },
      entries: {
        type: 'array',
        items: ENTRY,
        description: 'apply 要执行的替换列表；一次最好只提交一个模块的条目。',
      },
      write: {
        type: 'boolean',
        description: '默认 false，只返回 diff。确认 diff 后再传 true 落盘。',
      },
      backup: {
        type: 'boolean',
        description: '写盘前是否备份，默认 true；restore 依赖它。',
      },
      journal: {
        type: 'string',
        description: 'restore 与 sync-tests 用的 journal 文件路径（apply 的结果里会给）。',
      },
      force: {
        type: 'boolean',
        description: 'restore 时文件已被改动仍然强制回滚。',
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
          dryRun: { type: 'boolean', required: true },
          summary: { type: 'string', required: true },
          planned: { type: 'integer', required: true },
          refused: { type: 'integer', required: true },
          written: { type: 'integer', required: true },
          alreadyApplied: { type: 'integer', required: true },
          rows: { type: 'array', required: true, items: ROW },
          diffs: { type: 'string', required: true },
          journalPath: { type: 'string', required: true },
          backupDir: { type: 'string', required: true },
        },
      },
      render: (args, value) => {
        const lines = [value.summary]
        if (value.rows.length > 0) {
          lines.push('')
          for (const row of value.rows) {
            const detail = row.detail === '' ? '' : `（${row.detail}）`
            const reason = row.reason === '' ? '' : ` — ${row.reason}`
            lines.push(`- [${row.status}] ${row.file}${detail}${reason}`)
          }
        }
        if (value.diffs !== '') {
          lines.push('', '```diff', value.diffs, '```')
        }
        if (value.journalPath !== '') lines.push('', `journal：${value.journalPath}`)
        if (value.backupDir !== '') lines.push(`备份目录：${value.backupDir}`)
        if (!value.dryRun && value.written > 0) {
          lines.push('', '下一步：跑 pnpm typecheck，再用 headplane_zh_cn(action="verify") 复查。')
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const config = deps.getConfig()
      const action = args.action
      const root = path.resolve(
        typeof args.root === 'string' && args.root.trim() !== ''
          ? args.root.trim()
          : (typeof exec?.agent?.session?.header?.cwd === 'string' && exec.agent.session.header.cwd !== ''
            ? exec.agent.session.header.cwd
            : process.cwd()),
      )
      const reportDir = await deps.resolveReportDir(exec)
      const dryRun = args.write !== true

      if (action === 'restore') {
        if (typeof args.journal !== 'string' || args.journal.trim() === '') {
          return {
            status: 'invalid',
            action,
            root,
            dryRun,
            summary: 'restore 需要 journal 路径',
            planned: 0,
            refused: 0,
            written: 0,
            alreadyApplied: 0,
            rows: [],
            diffs: '',
            journalPath: '',
            backupDir: '',
          }
        }
        const raw = JSON.parse(await readFile(args.journal, 'utf8'))
        const restored = await restoreJournal(raw, { write: !dryRun, force: args.force === true })
        const rows = restored.results.map(item => ({
          file: item.file,
          status: item.status,
          reason: item.reason ?? '',
          detail: '',
        }))
        const okCount = rows.filter(row => row.status === 'restored').length
        return {
          status: 'ok',
          action,
          root: raw.root ?? root,
          dryRun: restored.dryRun,
          summary: restored.dryRun
            ? `将回滚 ${rows.length} 个文件（dry-run）。`
            : `已回滚 ${okCount} / ${rows.length} 个文件。`,
          planned: 0,
          refused: rows.filter(row => row.status === 'refused').length,
          written: okCount,
          alreadyApplied: 0,
          rows,
          diffs: '',
          journalPath: args.journal,
          backupDir: raw.backupDir ?? '',
        }
      }

      if (action === 'sync-tests') {
        if (typeof args.journal !== 'string' || args.journal.trim() === '') {
          return {
            status: 'invalid',
            action,
            root,
            dryRun,
            summary: 'sync-tests 需要 journal 路径：先 apply 一次，再把结果里的 journalPath 传回来。',
            planned: 0,
            refused: 0,
            written: 0,
            alreadyApplied: 0,
            rows: [],
            diffs: '',
            journalPath: '',
            backupDir: '',
          }
        }
        const raw = JSON.parse(await readFile(args.journal, 'utf8'))
        const pairs = (raw.files ?? []).flatMap(file => (file.entries ?? []).map(entry => ({
          find: entry.find,
          replace: entry.replace,
        })))
        const plan = await planTestSync(root, pairs)
        const executed = await executePlan(plan, {
          root,
          write: !dryRun,
          backup: args.backup !== false,
          reportDir,
          stamp: stamp(),
        })
        const rows = plan.actions.map(item => ({
          file: item.file,
          status: item.status,
          reason: item.note ?? '',
          detail: item.summary ?? '',
        }))
        return {
          status: 'ok',
          action,
          root,
          dryRun,
          summary: dryRun
            ? `dry-run：tests/ 下 ${rows.length} 处引用待同步，未改动任何文件。`
            : `已同步 tests/ 下 ${rows.length} 处引用（${executed.written.length} 个文件）。`,
          planned: rows.length,
          refused: 0,
          written: executed.written.length,
          alreadyApplied: 0,
          rows,
          diffs: clip(executed.diffs.map(item => item.diff).join('\n'), 6000).text,
          journalPath: executed.journalPath ?? '',
          backupDir: executed.backupDir ?? '',
        }
      }

      const entries = Array.isArray(args.entries) ? args.entries : []
      if (entries.length === 0) {
        return {
          status: 'invalid',
          action,
          root,
          dryRun,
          summary: 'apply 需要至少一条 entry',
          planned: 0,
          refused: 0,
          written: 0,
          alreadyApplied: 0,
          rows: [],
          diffs: '',
          journalPath: '',
          backupDir: '',
        }
      }

      const ruleSet = await deps.getRuleSet()
      const plan = await planEdits(root, entries, ruleSet, { write: !dryRun })
      const executed = await executePlan(plan, {
        root,
        write: !dryRun,
        backup: args.backup !== false,
        reportDir,
        stamp: stamp(),
      })

      const rows = plan.actions.map(item => ({
        file: item.file,
        status: item.status,
        reason: (item.reason ?? '').slice(0, 500),
        detail: item.summary ?? item.hint ?? '',
      }))
      const planned = plan.actions.filter(item => item.status === 'planned').length
      const refused = plan.actions.filter(item => item.status === 'refused').length
      const alreadyApplied = plan.actions.filter(item => item.status === 'already-applied').length
      const diffText = executed.diffs.map(item => item.diff).join('\n')
      const clipped = clip(diffText, 6000)

      const summaryParts = []
      summaryParts.push(dryRun
        ? `dry-run：${planned} 条准备执行、${refused} 条被拒、${alreadyApplied} 条已是目标形态；未改动任何文件。`
        : `已写入 ${executed.written.length} 个文件（${planned} 条替换），${refused} 条被拒。`)
      if (refused > 0) summaryParts.push('被拒条目不影响其他条目，按 rows 里的 reason 修正后重提。')

      return {
        status: refused > 0 && planned === 0 ? 'invalid' : 'ok',
        action,
        root,
        dryRun,
        summary: summaryParts.join(''),
        planned,
        refused,
        written: executed.written.length,
        alreadyApplied,
        rows,
        diffs: clipped.text,
        journalPath: executed.journalPath ?? '',
        backupDir: executed.backupDir ?? '',
      }
    },
  })
}
