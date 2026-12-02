/**
 * headplane-zh-cn：Headplane 简体中文汉化助手。
 *
 * 两个模型工具：
 *  - headplane_zh_cn       只读：probe / scan / verify / diff / terms / handbook
 *  - headplane_zh_cn_apply 写入：默认 dry-run，可备份与回滚
 *
 * 另外若宿主有 skills 服务，会注册同名运行时技能，正文取自 docs/playbook.md。
 */
import { loadRuleSet } from './lib/rules.js'
import { defineReadTool } from './lib/tool-read.js'
import { defineApplyTool } from './lib/tool-apply.js'
import { resolveReportDir } from './lib/report.js'
import { readResourceSync, resourcePath } from './lib/resources.js'

export const name = 'headplane-zh-cn'
export const inject = ['tools']

/** 运行期配置。 */
const DEFAULTS = {
  reportDir: '',
  glossaryPath: '',
  userRulesPath: '',
  maxFindings: 500,
  registerSkill: true,
}

let currentConfig = { ...DEFAULTS }

/**
 * 合并用户配置与默认值。
 * @param {object} config
 * @returns {object}
 */
function normalizeConfig(config) {
  const merged = { ...DEFAULTS }
  if (config !== null && typeof config === 'object') {
    for (const key of Object.keys(DEFAULTS)) {
      if (config[key] !== undefined && config[key] !== null) merged[key] = config[key]
    }
  }
  merged.maxFindings = Number.isFinite(Number(merged.maxFindings)) && Number(merged.maxFindings) > 0
    ? Math.floor(Number(merged.maxFindings))
    : DEFAULTS.maxFindings
  return merged
}

let ruleSetPromise = null

/**
 * 按当前配置加载规则集（含用户覆盖）。
 * @returns {Promise<object>}
 */
function getRuleSet() {
  if (ruleSetPromise === null) {
    ruleSetPromise = loadRuleSet({
      userRulesPath: currentConfig.userRulesPath,
      glossaryPath: currentConfig.glossaryPath,
    }).catch((error) => {
      ruleSetPromise = null
      throw error
    })
  }
  return ruleSetPromise
}

/**
 * 注册两个工具与可选技能。
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config) {
  currentConfig = normalizeConfig(config)

  const deps = {
    getConfig: () => currentConfig,
    getRuleSet,
    resolveReportDir: (exec) => resolveReportDir(currentConfig, exec),
  }

  ctx.tools.register(defineReadTool(deps))
  ctx.tools.register(defineApplyTool(deps))

  if (currentConfig.registerSkill === false) return
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['skills'], (skillCtx) => {
    skillCtx.skills.register({
      name: 'headplane-zh-cn',
      description:
        '汉化 Headplane 的 Web 界面（简体中文）时使用：确认检出与版本、扫描界面英文、'
        + '按模块精确替换、复查残留英文与测试断言。包含术语表、危险串清单与完整流程。',
      whenToUse:
        '用户提到汉化 / 翻译 Headplane 界面、Headplane 中文、headplane-zh-cn，'
        + '或要给 Headplane 升级版本后补翻译时。',
      source: 'custom',
      resourceBase: { kind: 'directory', path: resourcePath('.') },
      content: readResourceSync('docs/playbook.md'),
    })
  })
}
