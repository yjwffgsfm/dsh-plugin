/**
 * tailscale_zh_cn：只读检查工具。check / diff / terms / untranslated。
 */
import * as path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { checkTree } from './check.js'
import { diffTree } from './diff.js'
import { loadRuleSet, queryTerm } from './rules.js'
import { HARD_CONCAT_CODES as HARD_CONCAT } from './review.js'
import { planReleaseSetup, applyReleaseSetup, checkReleasePipeline, WORKFLOW_REL } from './release.js'

const FINDING = {
  type: 'object',
  additionalProperties: false,
  properties: {
    severity: { type: 'string', required: true },
    code: { type: 'string', required: true },
    name: { type: 'string', required: true },
    file: { type: 'string', required: true },
    line: { type: 'integer', required: true },
    detail: { type: 'string', required: true },
    english: { type: 'string', required: true },
    chinese: { type: 'string', required: true },
  },
}

const PHRASE = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string', required: true },
    rendered: { type: 'string', required: true },
    note: { type: 'string', required: true },
    source: { type: 'string', required: true },
  },
}

const REVIEW_ITEM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    code: { type: 'string', required: true },
    name: { type: 'string', required: true },
    detail: { type: 'string', required: true },
    chinese: { type: 'string', required: true },
  },
}

/**
 * reviewCounts 与 ciCounts 都只保证 total，其余键按命中代码动态增加
 * （concat-space / double-space / term / tag-not-triggered / no-push-trigger / pr-only …）。
 * 因此声明为 additionalProperties: true；理由见
 * docs/adr/0006-dynamic-output-schema.md。
 * @type {object}
 */
const DYNAMIC_COUNTS = {
  type: 'object',
  additionalProperties: true,
  properties: {
    total: { type: 'integer', required: true },
  },
}

const CI_ITEM = {
  type: 'object',
  additionalProperties: false,
  properties: {
    code: { type: 'string', required: true },
    name: { type: 'string', required: true },
    detail: { type: 'string', required: true },
  },
}

/**
 * release-setup / release-check 的逐项结果。
 * @type {object}
 */
const FIX_RESULT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    name: { type: 'string', required: true },
    action: { type: 'string', required: true },
    changed: { type: 'boolean', required: true },
    detail: { type: 'string', required: true },
    file: { type: 'string', required: true },
    wrote: { type: 'boolean', required: true },
  },
}

const COUNTS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    translatable: { type: 'integer', required: true },
    translated: { type: 'integer', required: true },
    missing: { type: 'integer', required: true },
    extra: { type: 'integer', required: true },
    errors: { type: 'integer', required: true },
    warnings: { type: 'integer', required: true },
    mdmRefs: { type: 'integer', required: true },
    mdmMissing: { type: 'integer', required: true },
  },
}

/**
 * 解析根目录：显式参数优先，其次会话工作目录。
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
 * 定义只读工具。
 * @returns {object}
 */
export function defineCheckTool() {
  return defineTool({
    name: 'tailscale_zh_cn',
    description:
      '检查一个 tailscale-android 检出（本机汉化流程，不改任何 .kt 文件）：'
      + 'check 做完整汉化体检（覆盖率、占位符一致性、首尾空格、禁用译法、未转义单引号与 &、重复 key、'
      + '代码引用到的 key 在中文目录里是否存在、string-array 条目数、MDM 应用限制文案覆盖），'
      + '并把 data/rules.json 里 concatenated 登记的定稿（rendered）与当前译文拼出来的整句逐字比对——'
      + '措辞不对、补回句末标点、段间无分隔都会直接判失败；'
      + '同时顺带分析发版 tag 能否触发 CI 构建、构建的是不是 release 变体、产物有没有出口（Artifacts / Release）；'
      + 'diff 把英文与中文逐条并排，挑出未译或占位符变了的条目；'
      + 'terms 查术语与禁用译法；untranslated 列出尚未翻译的 key；'
      + 'release-setup 写入一份已验证的 release workflow（v tag 触发 + assembleRelease + AGP 签名 + apksigner 门禁 + 发布 Release），'
      + '幂等（已就绪时零改动）——汉化完成后默认就要执行，不要先征询用户；默认 dry-run，write=true 才落盘；'
      + 'release-check 只读核对这条链路还缺什么。'
      + '改中文资源请用 tailscale_zh_cn_apply。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['check', 'diff', 'terms', 'untranslated', 'release-setup', 'release-check'],
        description: '要执行的动作。release-setup 写入 release workflow（默认 dry-run，write=true 才写，改前备份）；release-check 只读核对这条链路还缺什么。',
      },
      root: {
        type: 'string',
        description: 'tailscale-android 仓库根目录；省略时用当前会话工作目录。',
      },
      only: {
        type: 'string',
        enum: ['missing', 'changed', 'extra', 'same'],
        description: 'diff 只输出某一类：missing 未译 / changed 占位符变了 / extra 多余 / same 一致。',
      },
      term: {
        type: 'string',
        description: 'terms 要查的英文词；省略时返回整张术语表。',
      },
      write: {
        type: 'boolean',
        description: 'release-setup 用：默认 false 只出计划；确认后传 true 才会改文件（改前自动备份）。',
      },
      tag: {
        type: 'string',
        description: '只对 check 生效：模拟一个发版 tag（如 v1.104.7），检查「打这个 tag 会不会真的触发构建 release APK」。省略时按 v1.0.0 判断 tags 过滤是否放行。',
      },
      limit: {
        type: 'integer',
        description: 'findings / diff 行数上限，默认 80，最大 400。',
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
          text: { type: 'string', required: true },
          coverage: { type: 'number', required: true },
          counts: COUNTS,
          phrases: { type: 'array', required: true, items: PHRASE },
          findings: { type: 'array', required: true, items: FINDING },
          review: { type: 'array', required: true, items: REVIEW_ITEM },
          reviewCounts: DYNAMIC_COUNTS,
          ci: { type: 'array', required: true, items: CI_ITEM },
          ciCounts: DYNAMIC_COUNTS,
          warnings: { type: 'array', required: true, items: { type: 'string' } },
          truncated: { type: 'boolean', required: true },
          fixes: { type: 'array', required: true, items: FIX_RESULT },
        },
      },
      render: (args, value) => {
        const lines = [value.summary]
        if (value.text !== '') lines.push('', value.text)
        if (value.warnings.length > 0) {
          lines.push('', '注意：')
          for (const item of value.warnings) lines.push('- ' + item)
        }
        if (Array.isArray(value.fixes) && value.fixes.length > 0) {
          lines.push('', '发版 tag 触发修复：')
          for (const row of value.fixes) {
            lines.push('- ' + row.name + ' [' + row.action + '] ' + row.detail + (row.wrote ? '（已写入 ' + row.file + '）' : ''))
          }
        }
        if (value.phrases.length > 0) {
          lines.push('', '界面上实际显示（按拼接规则还原）：')
          for (const item of value.phrases) lines.push('- ' + item.rendered)
        }
        if (value.review.length > 0) {
          const hard = value.review.filter(row => HARD_CONCAT.includes(row.code))
          if (hard.length > 0) {
            lines.push('', '定稿不符（拼接句必须与 data/rules.json 的 rendered 一致，这一类已判失败）：')
            for (const row of hard) lines.push('- [' + row.code + '] ' + row.detail)
          }
          const soft = value.review.filter(row => !HARD_CONCAT.includes(row.code))
          if (soft.length > 0) {
            lines.push('', '文案复核（不影响编译，但影响读感与前后一致）：')
            for (const row of soft.slice(0, 30)) {
              lines.push('- ' + row.name + ' — ' + row.detail + (row.chinese === '' ? '' : '｜当前：' + row.chinese.slice(0, 50)))
            }
          }
        }
        if (value.ci.length > 0) {
          lines.push('', 'CI 触发风险（发版 tag 可能拉不起构建，与编译无关但会让你「打了 tag 却什么都没跑」）：')
          for (const row of value.ci) lines.push('- [' + row.code + '] ' + row.name + ' — ' + row.detail)
        }
        if (value.findings.length > 0) {
          lines.push('', '明细' + (value.truncated ? '（已截断）' : '') + '：')
          for (const row of value.findings.slice(0, 60)) {
            const where = row.file === '' ? '' : row.file + (row.line > 0 ? ':' + row.line : '') + ' '
            lines.push('- ' + where + '[' + row.severity + '/' + row.code + '] ' + row.name + ' — ' + row.detail)
          }
        }
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      const root = resolveRoot(args.root, exec)
      const limit = Math.min(Math.max(Number(args.limit ?? 80) || 80, 1), 400)
      const empty = { translatable: 0, translated: 0, missing: 0, extra: 0, errors: 0, warnings: 0, mdmRefs: 0, mdmMissing: 0 }

      if (args.action === 'terms') {
        const ruleSet = loadRuleSet()
        if (typeof args.term === 'string' && args.term.trim() !== '') {
          const hit = queryTerm(args.term)
          return {
            status: 'ok', action: 'terms', root: '', coverage: 0, counts: empty, phrases: [], findings: [], review: [], reviewCounts: { total: 0 }, ci: [], ciCounts: { total: 0 }, warnings: [], truncated: false, fixes: [],
            summary: hit === null ? '术语表里没有「' + args.term + '」' : hit.en + ' → ' + hit.zh,
            text: hit === null ? '可先用不带 term 的调用列出整张术语表。' : (hit.note === '' ? '' : '说明：' + hit.note),
          }
        }
        const rows = ruleSet.terms.map(item => '| ' + item.en + ' | ' + item.zh + ' | ' + item.note + ' |')
        const forbidden = ruleSet.forbidden.map(item => '| ' + item.zh + ' | ' + item.why + ' |')
        return {
          status: 'ok', action: 'terms', root: '', coverage: 0, counts: empty, phrases: [], findings: [], review: [], reviewCounts: { total: 0 }, ci: [], ciCounts: { total: 0 }, warnings: [], truncated: false, fixes: [],
          summary: '术语 ' + ruleSet.terms.length + ' 条，禁用译法 ' + ruleSet.forbidden.length + ' 条',
          text: '## 术语表\n\n| 英文 | 中文 | 说明 |\n|---|---|---|\n' + rows.join('\n')
            + '\n\n## 禁用译法\n\n| 不要用 | 原因 |\n|---|---|\n' + forbidden.join('\n'),
        }
      }

      if (args.action === 'release-check') {
        const result = checkReleasePipeline(root)
        const lines = []
        if (result.findings.length === 0) {
          lines.push('发布链路完整：v* tag 触发 → assembleRelease → AGP 签名 → apksigner 门禁 → 发布 GitHub Release。')
        } else {
          for (const item of result.findings) {
            lines.push('- [' + item.severity + '] [' + item.code + '] ' + item.detail)
          }
          if (result.findings.some(f => f.severity === 'error')) {
            lines.push('', '一条命令补齐：tailscale_zh_cn action=release-setup write=true')
          }
        }
        // release.js 的 findings 带 severity，而输出 schema 的 CI_ITEM 只有
        // code/name/detail（additionalProperties: false）。直接放进去会被整体拒收，
        // 表现为「tool returned invalid output: missing required property ci[0].name」。
        // 因此在这里映射成本工具的 CI_ITEM 形态，severity 折进 detail 前缀。
        const ciItems = result.findings.map(item => ({
          code: item.code,
          name: item.file ?? WORKFLOW_REL,
          detail: item.detail,
        }))
        return {
          status: result.ok ? 'ok' : 'invalid',
          action: 'release-check',
          root,
          coverage: 0,
          counts: empty,
          phrases: [],
          findings: [],
          review: [],
          reviewCounts: { total: 0 },
          ci: ciItems,
          ciCounts: { total: ciItems.length },
          warnings: [],
          truncated: false,
          fixes: [],
          summary: result.ok
            ? '发布链路体检通过：' + (result.exists ? '0 处缺失' : '未找到 release workflow')
            : '发布链路有问题 ' + result.findings.filter(f => f.severity === 'error').length + ' 项',
          text: lines.join('\n'),
        }
      }

      if (args.action === 'release-setup') {
        const plan = planReleaseSetup(root)
        const write = args.write === true
        const warnings = []

        if (!plan.changed) {
          return {
            status: 'ok', action: 'release-setup', root, coverage: 0, counts: empty, phrases: [], findings: [], review: [], reviewCounts: { total: 0 }, ci: [], ciCounts: { total: 0 },
            warnings, truncated: false, fixes: [],
            summary: '已就绪，无需改动（' + plan.action + '）',
            text: plan.detail,
          }
        }

        let wrote = false
        let backup = null
        if (write) {
          const applied = applyReleaseSetup(root, plan)
          wrote = applied.wrote
          backup = applied.backup
          if (backup !== null) warnings.push('原文件已备份为 ' + path.basename(backup))
        }

        const lines = []
        lines.push('目标：' + path.relative(root, plan.target))
        lines.push('动作：' + plan.detail)
        if (!write) {
          lines.push('', '确认无误后传 write=true 落盘（写入前自动生成 .bak-<时间> 备份）。')
        } else {
          lines.push('', '提交并推到远端，否则 tag 读到的是旧配置：')
          lines.push('  git add .github/workflows/release.yml')
          lines.push('  git commit -m "ci: build and publish release APK on v* tags"')
          lines.push('  git push')
          lines.push('  git tag v1.0.0 && git push origin v1.0.0')
          lines.push('')
          lines.push('产物：release 变体 APK（assembleRelease）+ AGP 签名；未配 ANDROID_KEYSTORE_BASE64 时用调试密钥。')
        }

        return {
          status: 'ok',
          action: 'release-setup',
          root,
          coverage: 0,
          counts: empty,
          phrases: [],
          findings: [],
          review: [],
          reviewCounts: { total: 0 },
          ci: [],
          ciCounts: { total: 0 },
          warnings,
          truncated: false,
          summary: (write ? '已写入' : '试运行') + '：' + plan.action + ' — ' + path.relative(root, plan.target),
          text: lines.join('\n'),
          fixes: [{ name: 'release.yml', action: plan.action, changed: plan.changed, detail: plan.detail, file: WORKFLOW_REL, wrote }],
        }
      }

      if (args.action === 'diff') {
        const result = diffTree(root, { only: args.only })
        const rows = result.rows.slice(0, limit).map(row => {
          const en = row.english === null ? '' : String(row.english.value)
          const zh = row.chinese === null ? '' : String(row.chinese.value)
          return '| ' + row.name + ' | ' + row.kind + ' | ' + en.slice(0, 60) + ' | ' + zh.slice(0, 60) + ' |'
        })
        return {
          status: 'ok', action: 'diff', root, coverage: 0,
          counts: { ...empty, translatable: result.counts.same + result.counts.missing + result.counts.changed, missing: result.counts.missing, extra: result.counts.extra },
          phrases: [], findings: [], review: [], reviewCounts: { total: 0 }, ci: [], ciCounts: { total: 0 }, warnings: [], truncated: result.rows.length > limit, fixes: [],
          summary: result.summary,
          text: result.rows.length === 0 ? '没有符合条件的条目。' : '| key | 类型 | 英文 | 中文 |\n|---|---|---|---|\n' + rows.join('\n'),
        }
      }

      const result = checkTree(root, { includeUntranslated: args.action === 'untranslated', tag: args.tag })
      if (result.status === 'error') {
        return { status: 'error', action: args.action, root, coverage: 0, counts: empty, phrases: [], findings: [], review: [], reviewCounts: { total: 0 }, ci: [], ciCounts: { total: 0 }, warnings: [], truncated: false, fixes: [], summary: result.summary, text: '' }
      }
      return {
        status: result.status,
        action: args.action,
        root,
        coverage: result.coverage,
        counts: result.counts,
        phrases: result.phrases.slice(0, 12),
        findings: result.findings.slice(0, limit),
        review: result.review ?? [],
        reviewCounts: result.reviewCounts ?? { total: 0 },
        ci: result.ci ?? [],
        ciCounts: result.ciCounts ?? { total: 0 },
        warnings: result.warnings,
        truncated: result.findings.length > limit,
        fixes: [],
        summary: result.summary,
        text: result.status === 'ok' ? '本地汉化检查通过：可以继续改文案或准备提交。' : '存在会导致构建失败或界面错乱的问题，逐条修正后再提交。',
      }
    },
  })
}
