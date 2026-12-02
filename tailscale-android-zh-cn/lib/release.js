/**
 * 发版链路：把一份已验证的 release workflow 写进仓库，并只读核对它还在不在。
 *
 * 整份写入而不向上游 android.yml 插入步骤，因为构建必须是 release 变体：
 * debug 包会带出 MDM 菜单与 DebugPolicies 策略覆盖，见
 * docs/adr/0003-release-variant-only.md。
 *
 * 签名交给 AGP 的 signingConfig。绝不在这里做 zip -d + jarsigner：
 * 那会删掉 META-INF/MANIFEST.MF，重签失败时安装提示「该安装包未包含任何证书」。
 */
import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs'
import * as path from 'node:path'
import { resourcePath } from './resources.js'

export const WORKFLOW_REL = '.github/workflows/release.yml'

/** 模板里的关键特征，用于判断现有文件是不是「本插件写入的那一份」。 */
const MARKERS = [
  'assembleRelease',
  'softprops/action-gh-release',
  'apksigner verify',
]

/** 出现这些就说明还在打 debug 包 / 走 aab，必须拦下。 */
const BAD_MARKERS = [
  { token: 'tailscale-debug.apk', why: '产出 debug 包（会带出 MDM 菜单与 DebugPolicies 副作用）' },
  { token: 'assembleDebug', why: '产出 debug 包' },
  { token: 'bundleRelease', why: '产出 .aab，不能直接安装' },
  { token: 'zip -d', why: '构建后删签名文件，会导致「该安装包未包含任何证书」' },
  { token: 'jarsigner', why: '构建后重签，应交给 AGP 的 signingConfig' },
]

/**
 * 读模板。
 * @returns {string}
 */
export function readTemplate() {
  return readFileSync(resourcePath('templates/release.yml'), 'utf8')
}

/**
 * 判断文本里是否出现某特征（忽略注释行，避免说明文字误判）。
 * @param {string} text
 * @param {string} token
 * @returns {boolean}
 */
function hasCode(text, token) {
  return String(text)
    .split(/\r?\n/)
    .some(line => {
      const trimmed = line.trim()
      if (trimmed.startsWith('#')) return false
      return trimmed.includes(token)
    })
}

/**
 * 只读核对现有 release workflow。
 * @param {string} root
 * @returns {{exists:boolean, ok:boolean, findings:object[]}}
 */
export function checkReleasePipeline(root) {
  const file = path.join(root, WORKFLOW_REL)
  if (!existsSync(file)) {
    return {
      exists: false,
      ok: false,
      findings: [
        {
          code: 'no-release-workflow',
          severity: 'error',
          detail: `缺少 ${WORKFLOW_REL}：推 v* tag 不会触发任何构建。用 release-setup 写入模板即可。`,
        },
      ],
    }
  }

  const text = readFileSync(file, 'utf8')
  const findings = []

  if (!/^on:/m.test(text)) {
    findings.push({ code: 'no-trigger', severity: 'error', detail: 'workflow 没有 on: 触发器' })
  }
  if (!/tags:\s*[\r\n]*\s*-/m.test(text) && !/tags:\s*\[/m.test(text)) {
    findings.push({
      code: 'tag-not-triggered',
      severity: 'error',
      detail: 'push 触发器里没有 tags:，推 tag 不会触发构建',
    })
  }
  if (!hasCode(text, 'assembleRelease')) {
    findings.push({
      code: 'not-release-variant',
      severity: 'error',
      detail: '构建命令里没有 assembleRelease，产出不是 release 包',
    })
  }
  // debug 变体单独报一条：这是两个真实用户可见缺陷的根源，值得一个专属 code。
  const debugToken = ['tailscale-debug.apk', 'assembleDebug'].find(token => hasCode(text, token))
  if (debugToken !== undefined) {
    findings.push({
      code: 'debug-variant-build',
      severity: 'error',
      detail:
        `构建命令是「${debugToken}」，产出 debug 包。debug 包会带出两个缺陷：` +
        '① 设置页多出只在 debug 出现的 MDM 菜单；' +
        '② DebugPolicies.kt 读取 debug_policies.json 并整体替换真实 MDM 策略，改变组网行为。' +
        '必须改用 assembleRelease。',
    })
  }
  for (const bad of BAD_MARKERS) {
    // debug 变体已由上面那条专门报出，这里跳过，避免同一件事报两遍。
    if (bad.token === 'tailscale-debug.apk' || bad.token === 'assembleDebug') continue
    if (hasCode(text, bad.token)) {
      findings.push({
        code: 'forbidden-build-command',
        severity: 'error',
        detail: `workflow 里出现「${bad.token}」：${bad.why}`,
      })
    }
  }
  if (!/permissions:/.test(text) || !/contents:\s*write/.test(text)) {
    findings.push({
      code: 'no-contents-write',
      severity: 'error',
      detail: '缺少 permissions: contents: write，创建 Release 会被 403 拒绝',
    })
  }
  if (!hasCode(text, 'apksigner')) {
    findings.push({
      code: 'no-signature-gate',
      severity: 'warning',
      detail: '没有 apksigner verify 门禁：签名不合法的 APK 可能被直接发布出去',
    })
  }
  const missingMarkers = MARKERS.filter(marker => !hasCode(text, marker))
  if (missingMarkers.length > 0) {
    findings.push({
      code: 'not-plugin-template',
      severity: 'info',
      detail: `现有 workflow 与插件模板不同（缺少：${missingMarkers.join(', ')}）；功能可能仍可用，如需对齐可 release-setup 覆盖`,
    })
  }

  return { exists: true, ok: findings.every(f => f.severity !== 'error'), findings }
}

/**
 * 生成写入计划（不落盘）。
 * @param {string} root
 * @returns {{changed:boolean, action:string, detail:string, target:string}}
 */
export function planReleaseSetup(root) {
  const target = path.join(root, WORKFLOW_REL)
  const template = readTemplate()

  if (!existsSync(target)) {
    return {
      changed: true,
      action: 'create',
      detail: `写入 ${WORKFLOW_REL}（release 变体 + AGP 签名 + apksigner 门禁 + Release 发布）`,
      target,
    }
  }

  const current = readFileSync(target, 'utf8')
  const check = checkReleasePipeline(root)
  const hasError = check.findings.some(f => f.severity === 'error')

  if (!hasError && current.trim() === template.trim()) {
    return { changed: false, action: 'noop', detail: '已存在且与模板一致，无需改动', target }
  }
  if (!hasError) {
    return {
      changed: false,
      action: 'noop',
      detail: '已存在且链路完整（与模板措辞不同但功能等价），保持不变',
      target,
    }
  }
  return {
    changed: true,
    action: 'overwrite',
    detail: `覆盖 ${WORKFLOW_REL}（现有内容存在问题：${check.findings
      .filter(f => f.severity === 'error')
      .map(f => f.code)
      .join(', ')}）`,
    target,
  }
}

/**
 * 执行落盘（改前备份）。
 * @param {string} root
 * @param {object} plan planReleaseSetup 的结果
 * @returns {{wrote:boolean, backup:string|null, target:string}}
 */
export function applyReleaseSetup(root, plan) {
  if (!plan.changed) return { wrote: false, backup: null, target: plan.target }

  const dir = path.dirname(plan.target)
  mkdirSync(dir, { recursive: true })

  let backup = null
  if (existsSync(plan.target)) {
    backup = plan.target + '.bak-' + stamp()
    copyFileSync(plan.target, backup)
  }
  writeFileSync(plan.target, readTemplate(), 'utf8')
  return { wrote: true, backup, target: plan.target }
}

/**
 * 时间戳后缀。
 * @returns {string}
 */
function stamp() {
  const d = new Date()
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}
