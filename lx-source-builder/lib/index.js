/**
 * 插件入口：注册一个工具，让「采集音源 → 探针测活 → 合成合并音源」这条流水线能被 Agent 调用。
 *
 * 只做一个工具、不做界面：用户输入 `/` 选到技能「生成音源」，Agent 按技能里的步骤调这里。
 */
import { defineTool } from '@deepseek-ai/dsh-tools'
import { build } from './pipeline.js'

export const name = 'lx-source-builder'

/** 依赖宿主工具注册表；拿不到它这个插件什么也做不了。 */
export const inject = ['tools']

const LOG_SCOPE = 'lx-source-builder'

/** 宿主给的 logger 是工厂；没有时退化成无操作，绝不因为写日志抛错。 */
function createLogger(ctx) {
  let logger
  try {
    logger = typeof ctx.logger === 'function' ? ctx.logger.call(ctx, LOG_SCOPE) : undefined
  } catch {
    logger = undefined
  }
  const emit = (level, message) => {
    try {
      const fn = logger && logger[level]
      if (typeof fn === 'function') fn.call(logger, message)
    } catch {
      /* 日志失败不影响主流程 */
    }
  }
  return {
    info: (message) => emit('info', message),
    warn: (message) => emit('warn', message),
  }
}

const backendsSchema = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', required: true },
      platform: { type: 'string', required: true },
      quality: { type: 'string', required: true },
      group: { type: 'string', required: true },
      label: { type: 'string', required: true },
      base: { type: 'string', required: true },
    },
  },
}

const emptyResult = (message) => ({
  ok: false,
  message,
  date: '',
  template: '',
  outFile: '',
  reportFile: '',
  total: 0,
  alive: 0,
  platforms: [],
  backends: [],
})

export function apply(ctx) {
  const logger = createLogger(ctx)

  ctx.tools.register(defineTool({
    name: 'lx_source_build',
    description: [
      '生成合并音源：抓取 guoyue2010/lxmusic- 的最新 Release 与 liuyunss/LX-source 的脚本，',
      '在沙箱里跑出各自的后端接口，逐条验证是不是能完整播放的整曲（排除几十秒片段），',
      '再把通过的后端按「我的音源.js」模版拼成 我的音源YYYY.MM.DD.js。',
      '用户说「生成音源 / 更新音源 / 合并音源」时用这个工具。',
    ].join(''),
    parameters: {
      outDir: { type: 'string', description: '输出目录，默认当前会话工作目录。生成的音源、报告、_cache 都落在这里。' },
      template: { type: 'string', description: '模版音源文件路径，默认 <outDir>/我的音源.js，再退到插件内置模版。' },
      only: { type: 'string', description: '只跑文件名包含这段文字的脚本，调试用。' },
      limit: { type: 'integer', description: '最多跑几个脚本，调试用。' },
      minSeconds: { type: 'integer', description: '判定「整曲」的最短时长，默认 120 秒。低于它的算片段。' },
      tracks: {
        type: 'object',
        additionalProperties: { type: 'array' },
        description: '覆盖测试曲目，形如 {"wy":[{"songmid":"347230","name":"海阔天空","singer":"Beyond"}]}。',
      },
      noFetch: { type: 'boolean', description: '跳过网络采集，直接复用 _cache 里已有的脚本。' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          message: { type: 'string', required: true },
          date: { type: 'string', required: true },
          outFile: { type: 'string', required: true },
          reportFile: { type: 'string', required: true },
          total: { type: 'integer', required: true },
          alive: { type: 'integer', required: true },
          template: { type: 'string', required: true },
          platforms: { type: 'array', items: { type: 'string' }, required: true },
          backends: { ...backendsSchema, required: true },
        },
      },
      render: (_args, value) => {
        if (!value.ok) return [{ type: 'text', text: value.message }]
        const platforms = (value.platforms || []).join('、') || '-'
        return [{
          type: 'text',
          text: `${value.message}\n平台：${platforms}\n音源：${value.outFile}\n报告：${value.reportFile}`,
        }]
      },
    },
    execute: async (args = {}) => {
      const started = Date.now()
      try {
        const result = await build({
          outDir: args.outDir || process.cwd(),
          templatePath: args.template || undefined,
          only: args.only || undefined,
          limit: args.limit || undefined,
          minSeconds: args.minSeconds || undefined,
          tracks: args.tracks || undefined,
          noFetch: Boolean(args.noFetch),
          log: (message) => logger.info(message),
        })
        logger.info(`完成，用时 ${((Date.now() - started) / 1000).toFixed(1)}s`)
        return result
      } catch (error) {
        const message = (error && error.message) || String(error)
        logger.warn('失败：' + message)
        return emptyResult('生成失败：' + message)
      }
    },
  }))
}
