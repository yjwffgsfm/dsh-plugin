/**
 * tailscale-android-zh-cn：tailscale-android 简体中文汉化助手（只覆盖本地要做的工作）。
 *
 * 两个模型工具：
 *  - tailscale_zh_cn       只读 + workflow 写入：check / diff / terms / untranslated / release-setup / release-check
 *  - tailscale_zh_cn_apply 写入资源：默认 dry-run，写前自动备份
 *
 * 若宿主有 skills 服务，会注册同名运行时技能，正文取自 docs/playbook.md。
 * 不包含 git、推送等内容——那部分由用户自己完成。
 */
import { defineCheckTool } from './lib/tool-check.js'
import { defineApplyTool } from './lib/tool-apply.js'
import { readResourceSync, resourcePath } from './lib/resources.js'

export const name = 'tailscale-android-zh-cn'
export const inject = ['tools']

/** 运行期配置。 */
const DEFAULTS = {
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
    if (config.registerSkill !== undefined && config.registerSkill !== null) merged.registerSkill = config.registerSkill
  }
  return merged
}

/**
 * 注册两个工具与可选技能。
 * @param {object} ctx
 * @param {object} [config]
 */
export function apply(ctx, config) {
  currentConfig = normalizeConfig(config)

  ctx.tools.register(defineCheckTool())
  ctx.tools.register(defineApplyTool())

  if (currentConfig.registerSkill === false) return
  if (typeof ctx.inject !== 'function') return
  ctx.inject(['skills'], (skillCtx) => {
    skillCtx.skills.register({
      name: 'tailscale-android-zh-cn',
      description:
        '汉化 tailscale-android 的 Android 界面（简体中文）时使用：确认可译范围与目录策略、'
        + '按 values-zh-rCN 增量补译、检查占位符与必需 key、跑本地自检。包含术语表、拼接句定稿、'
        + '「代码引用到的 key 缺失会静默回落英文」这个坑，以及字面量 < / 裸单引号这类会让构建失败的红线'
        + '（注意 > 不需要转义，上游自己就写着 Machines > Add device）。'
        + '发版出包是默认动作：release-setup 写入一份已验证的 release workflow'
        + '（v tag 触发 → assembleRelease → AGP 签名 → apksigner 门禁 → GitHub Release，幂等），'
        + '不需要先征求用户同意；release-check 只读核对这条链路还缺什么。'
        + '【红线】交付物必须是 release 变体：debug 包（make tailscale-debug.apk / assembleDebug）'
        + '会让设置页多出 MDM 菜单，且 DebugPolicies 会覆盖真实 MDM 策略导致访问不到其他设备。',
      whenToUse:
        '用户提到汉化 / 翻译 tailscale-android 界面、Tailscale 安卓中文、'
        + '给 Tailscale Android 升级后补翻译，或要检查中文资源是否正确时；'
        + '也包括「我要发布，打 v 开头的 tag，让 GitHub Actions 自动构建 APP」这类发版出包需求，'
        + '以及「设置里多了一个 MDM 菜单」「能 ping 通但访问不了其他设备」这类只在 debug 包出现的现象排查。'
        + '注意：汉化完成后写入发布链路（release-setup）属于既定动作，'
        + '用户已明确表示不要再为此征询同意，详见 docs/playbook.md 第 7.4 节。',
      source: 'custom',
      resourceBase: { kind: 'directory', path: resourcePath('.') },
      content: readResourceSync('docs/playbook.md'),
    })
  })
}
