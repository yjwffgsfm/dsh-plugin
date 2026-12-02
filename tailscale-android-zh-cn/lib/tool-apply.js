/**
 * tailscale_zh_cn_apply：写入工具。默认 dry-run，只返回将要改的行。
 * 只允许改 values-zh-rCN/strings.xml；真正写盘要求 write:true，写前自动备份。
 */
import * as path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { planEdits, writeWithBackup, pruneBackups } from './apply.js'
import { forbiddenHits } from './rules.js'

const ENTRY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true, description: '资源 key，例如 log_in。' },
    value: { type: 'string', required: true, description: '中文译文（未转义的原样文本，& 会自动写成 &amp;）。' },
    translatable: { type: 'boolean', description: '默认 true；只有 app_name 这类需要 translatable="false" 时传 false。' },
  },
}

const PLAN = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    mode: { type: 'string', required: true },
    changed: { type: 'boolean', required: true },
    value: { type: 'string', required: true },
  },
}

/**
 * 解析根目录。
 * @param {string|undefined} requested
 * @param {object} exec
 * @returns {string}
 */
function resolveRoot(requested, exec) {
  if (typeof requested === 'string' && requested.trim() !== '') return path.resolve(requested.trim())
  const cwd = exec?.agent?.session?.header?.cwd
  if (typeof cwd === 'string' && cwd.length > 0) return path.resolve(cwd)
  return path.resolve(process.cwd())
}

/**
 * 定义写入工具。
 * @returns {object}
 */
export function defineApplyTool() {
  return defineTool({
    name: 'tailscale_zh_cn_apply',
    description:
      '把中文译文写进 tailscale-android 的 android/src/main/res/values-zh-rCN/strings.xml，用于本地汉化。'
      + '默认 dry-run：只返回每条 key 是 replace 还是 insert，以及最终行，不改文件；确认后传 write:true 落盘，落盘前自动备份 .bak-<时间>。'
      + '只会写中文资源目录，英文 values/strings.xml 一律拒写（避免覆盖上游默认值）。'
      + '落盘前会拦下会让 AAPT2 构建失败的译文（字面量 < >、裸单引号），并确认写完整份文件仍是良构 XML。'
      + '译文里出现禁用译法会在结果里提示但不阻止。'
      + '它不替你决定译法：先用 tailscale_zh_cn 的 diff/terms 拿到原文与术语，再逐条提交。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['apply'],
        description: '当前只支持 apply。',
      },
      root: {
        type: 'string',
        description: 'tailscale-android 仓库根目录；省略时用当前会话工作目录。',
      },
      entries: {
        type: 'array',
        required: true,
        items: ENTRY,
        description: '要写入的条目；一次建议只提交一个界面的条目。',
      },
      write: {
        type: 'boolean',
        description: '默认 false，只出计划。确认无误后传 true 落盘。',
      },
      createIfMissing: {
        type: 'boolean',
        description: 'values-zh-rCN/strings.xml 不存在时是否新建，默认 true。',
      },
      allowHazards: {
        type: 'boolean',
        description: '默认 false：译文含字面量 < > 或裸单引号时直接拒绝（这些会让 AAPT2 构建失败）。确认要用请传 true。',
      },
      keepBackups: {
        type: 'integer',
        description: '落盘后只保留最近 N 份 .bak-* 备份，默认 3；传 0 表示全删。避免分多次提交时目录里堆满时间戳文件。',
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
          target: { type: 'string', required: true },
          summary: { type: 'string', required: true },
          wrote: { type: 'boolean', required: true },
          backup: { type: 'string', required: true },
          plans: { type: 'array', required: true, items: PLAN },
          text: { type: 'string', required: true },
          warnings: { type: 'array', required: true, items: { type: 'string' } },
        },
      },
      render: (args, value) => {
        const lines = [value.summary]
        if (value.plans.length > 0) {
          lines.push('')
          for (const plan of value.plans) lines.push('- ' + plan.mode + ' ' + plan.name + ' = ' + plan.value)
        }
        if (value.text !== '') lines.push('', value.text)
        if (value.warnings.length > 0) {
          lines.push('', '注意：')
          for (const item of value.warnings) lines.push('- ' + item)
        }
        if (value.backup !== '') lines.push('', '备份：' + value.backup)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const root = resolveRoot(args.root, exec)
      const entries = Array.isArray(args.entries) ? args.entries : []
      if (entries.length === 0) {
        return { status: 'error', action: 'apply', root, target: '', summary: 'entries 为空', wrote: false, backup: '', plans: [], text: '', warnings: [] }
      }
      const warnings = []
      for (const entry of entries) {
        const hits = forbiddenHits(String(entry.value))
        for (const rule of hits) warnings.push(entry.name + ' 出现禁用译法「' + rule.zh + '」：' + rule.why)
      }
      const planned = planEdits(root, entries, {
        createIfMissing: args.createIfMissing !== false,
        allowHazards: args.allowHazards === true,
      })
      if (planned.status !== 'ok') {
        return { status: 'error', action: 'apply', root, target: planned.target, summary: planned.message, wrote: false, backup: '', plans: [], text: '', warnings }
      }
      const rel = path.relative(root, planned.target)
      if (rel.startsWith('..') || !rel.includes('values-zh-rCN')) {
        return { status: 'error', action: 'apply', root, target: planned.target, summary: '目标路径不在 values-zh-rCN 下，拒绝写入', wrote: false, backup: '', plans: [], text: '', warnings }
      }
      if (Array.isArray(planned.hazards) && planned.hazards.length > 0) {
        for (const hazard of planned.hazards) warnings.push(hazard.name + '：' + hazard.detail + '（allowHazards=true 已放行，请自行确认）')
      }
      const changed = planned.plans.filter(plan => plan.changed).length
      let backup = ''
      let wrote = false
      if (args.write === true && changed > 0) {
        backup = writeWithBackup(planned.target, planned.nextText)
        wrote = true
        const keep = Number.isInteger(args.keepBackups) ? args.keepBackups : 3
        const pruned = pruneBackups(planned.target, keep)
        // res/ 里清掉的遗留备份要单独说：它们是构建失败的根因，值得让人看见，
        // 不能和「正常备份按份数裁剪」混成一句「已清理 N 份」。
        if (pruned.strayRemoved.length > 0) {
          warnings.push('已从资源目录清掉 ' + pruned.strayRemoved.length + ' 个遗留备份（res/values-*/ 下不以 .xml 结尾的文件会让 AAPT2 报 "The file name must end with .xml" 并让构建失败）')
        }
        if (pruned.removed.length > 0) {
          warnings.push('已清理 ' + pruned.removed.length + ' 份较旧的备份，保留最近 ' + pruned.kept + ' 份')
        }
      }
      const lines = planned.plans.map(plan => '  ' + plan.mode + '  ' + plan.name + ' → ' + plan.value)
      return {
        status: 'ok',
        action: 'apply',
        root,
        target: planned.target,
        summary: (args.write === true ? '已写入' : '试运行') + '：' + changed + ' 条变更 / 共 ' + planned.plans.length + ' 条',
        wrote,
        backup,
        plans: planned.plans,
        text: lines.length === 0 ? '' : '将写入 ' + rel + '：\n' + lines.join('\n'),
        warnings,
      }
    },
  })
}
