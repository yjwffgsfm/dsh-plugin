/**
 * CI 触发链路检查：tag 推送能否把「构建 release APK」的流水线拉起来。
 *
 * 覆盖几条独立的失效原因：
 *
 *   1. GitHub Actions 的 `push` 只写了 `branches:` 而没写 `tags:` 时，
 *      推送 tag 不会触发任何 workflow —— 不报错、不提示，静默跳过。
 *   2. 构建命令打的是 debug 变体（`make tailscale-debug.apk` / `assembleDebug`），
 *      产出的包会带出 MDM 菜单与 DebugPolicies 策略覆盖。
 *   3. 产物没有出口：构建绿了但既没有 Artifacts 也没挂到 Release。
 *
 * 只做只读分析，不联网、不改仓库。
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import * as path from 'node:path'

/**
 * 极简 YAML 读取：只认本插件需要的形态。
 *
 * 不引 js-yaml 是为了保持零依赖（插件其余部分也不依赖任何第三方包）。
 * 够用即可：workflow 文件里我们只关心 `on:` 下的 `push.branches` / `push.tags`，
 * 以及 `jobs.*.if` 里的 `[ci skip]` 跳过条件。
 * @param {string} text
 * @returns {{pushBranches:string[], pushTags:string[], hasPush:boolean, hasPullRequest:boolean, jobIfs:string[]}}
 */
export function parseWorkflowTriggers(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const result = { pushBranches: [], pushTags: [], hasPush: false, hasPullRequest: false, jobIfs: [] }
  let inOn = false
  let onIndent = -1
  let inPush = false
  let pushIndent = -1
  let listTarget = null
  let listIndent = -1

  /**
   * 缩进层级（空格数）。
   * @param {string} line
   * @returns {number}
   */
  const indentOf = line => line.length - line.replace(/^ +/, '').length

  for (const raw of lines) {
    if (raw.trim() === '' || raw.trim().startsWith('#')) continue
    const indent = indentOf(raw)
    const line = raw.trim()
    // 捕获 job 级 if：[ci skip]
    if (/^if:\s*/.test(line) && /ci skip/.test(line)) result.jobIfs.push(line)

    if (/^on:\s*$/.test(line)) {
      inOn = true
      onIndent = indent
      inPush = false
      continue
    }
    if (/^on:\s*\S/.test(line)) {
      // 形如 `on: [push, pull_request]` 或 `on: push`
      if (/push/.test(line)) result.hasPush = true
      if (/pull_request/.test(line)) result.hasPullRequest = true
      inOn = false
      continue
    }
    if (!inOn) continue
    // 回到 on: 的同级或更外层，说明 on 段结束
    if (indent <= onIndent) {
      inOn = false
      inPush = false
      continue
    }

    const pushMatch = /^push:\s*(.*)$/.exec(line)
    if (pushMatch !== null && indent === onIndent + 2) {
      result.hasPush = true
      inPush = true
      pushIndent = indent
      listTarget = null
      const inline = pushMatch[1].replace(/^\[|\]$/g, '')
      if (inline.trim() !== '') {
        // on: push: [tags] 之类，粗略记录
        if (/\btags\b/.test(inline)) listTarget = 'tags'
      }
      continue
    }
    if (/^pull_request:\s*$/.test(line) && indent === onIndent + 2) {
      result.hasPullRequest = true
      inPush = false
      continue
    }
    if (inPush && indent > pushIndent) {
      const keyMatch = /^(branches|tags):\s*(.*)$/.exec(line)
      if (keyMatch !== null) {
        listTarget = keyMatch[1]
        listIndent = indent
        const inlineItems = keyMatch[2]
        if (inlineItems !== '') {
          for (const item of inlineItems.replace(/^\[|\]$/g, '').split(',')) {
            const value = item.trim().replace(/^["']|["']$/g, '')
            if (value !== '') result[listTarget === 'tags' ? 'pushTags' : 'pushBranches'].push(value)
          }
          listTarget = null
        }
        continue
      }
      if (listTarget !== null && indent > listIndent) {
        const itemMatch = /^-\s*(.+)$/.exec(line)
        if (itemMatch !== null) {
          const value = itemMatch[1].trim().replace(/^["']|["']$/g, '')
          // 排除 `- cron: ...` 这类非法列表项
          if (value !== '' && !value.includes(':')) {
            result[listTarget === 'tags' ? 'pushTags' : 'pushBranches'].push(value)
          }
        }
      }
    }
  }
  return result
}

/**
 * 判断一个 tag 名（如 v1.104.7）是否命中某个 glob（如 v*）。
 * 只实现 workflow 里常见的 `*` 与 `**` 语义，足够覆盖 `v*`、`release-*` 这类写法。
 * @param {string} pattern
 * @param {string} tag
 * @returns {boolean}
 */
export function tagMatches(pattern, tag) {
  const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const regex = new RegExp('^' + escape(pattern).replace(/\\\*\\\*/g, '.*').replace(/\\\*/g, '[^/]*') + '$')
  return regex.test(tag)
}

/**
 * 判断一个 workflow 是否真的会构建 APK。
 *
 * 判据必须偏向「宁可不改，也不要改错」：只认**执行动作**（run: 行里的构建命令、
 * 或构建类 action）。仅在注释、文件名列表、字符串里出现 gradlew 不算——否则
 * `integration-test.yml` 里一行检测 PR 改动路径的 `"android/gradlew"` 就会让
 * 修复工具给整套集成测试加上 tag 触发。
 * @param {string} name 文件名
 * @param {string} text 文件内容
 * @returns {boolean}
 */
export function looksLikeBuildWorkflow(name, text) {
  // 文件名直接点名的，可信
  if (/android|build|apk|aab|assemble/i.test(name)) return true
  const lines = String(text ?? '').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    // 注释行一律不看：里面常有“这里会跑 gradlew”之类的说明
    if (trimmed.startsWith('#')) continue
    // 只认 run: 后面的真实命令，或 uses: 里的构建类 action。
    // YAML 里通常写作 `- run: xxx`（列表项），需先剥掉开头的 "- "
    const body = trimmed.replace(/^-\s+/, '')
    const runMatch = /^run:\s*[|>]?\s*(.*)$/.exec(body)
    if (runMatch !== null) {
      const cmd = runMatch[1]
      // gradlew 前后要有路径或调用形态，排除把它当普通字符串列举的场合
      if (/(^|[\s(&|;])(\.\/)?android\/gradlew\s+\S/.test(cmd)) return true
      if (/(^|[\s(&|;])gradlew\s+\S/.test(cmd)) return true
      if (/\bassemble[A-Z]\w*/.test(cmd)) return true
      if (/\bmake\s+\S*apk\b/i.test(cmd)) return true
      if (/\bgradle\s+\S*(assemble|bundle)/.test(cmd)) return true
      continue
    }
    if (/^uses:\s*\S+gradle\S*/i.test(body) && /gradle-build-action|gradle\/actions|gradle-command-action/i.test(body)) return true
  }
  return false
}

/**
 * 找出一个仓库里“负责构建”的 workflow。
 * 也供 lib/release.js 复用：发布链路只该动会构建 APK 的 workflow。
 * @param {string} dir
 * @returns {object[]}
 */
export function loadBuildWorkflows(dir) {
  if (!existsSync(dir)) return []
  const out = []
  for (const name of readdirSync(dir).sort()) {
    if (!/\.ya?ml$/i.test(name)) continue
    const full = path.join(dir, name)
    const text = readFileSync(full, 'utf8')
    const triggers = parseWorkflowTriggers(text)
    out.push({ name, full, text, triggers, looksLikeBuild: looksLikeBuildWorkflow(name, text) })
  }
  return out
}

/**
 * 分析「发版 tag 能不能拉起构建」这条链路。
 * @param {string} root
 * @param {{tag?:string}} options
 * @returns {{items:object[], counts:object}}
 */
export function checkCiTriggers(root, options = {}) {
  const workflowDir = path.join(root, '.github', 'workflows')
  const tag = typeof options.tag === 'string' && options.tag.trim() !== '' ? options.tag.trim() : 'v1.0.0'
  const items = []
  const add = (code, name, detail) => items.push({ code, name, detail })

  if (!existsSync(workflowDir)) {
    add('no-workflow-dir', '.github/workflows', '仓库里没有 .github/workflows 目录，Actions 无从触发')
    return { items, counts: summarize(items) }
  }

  const workflows = loadBuildWorkflows(workflowDir)
  const buildWorkflows = workflows.filter(item => item.looksLikeBuild)
  if (buildWorkflows.length === 0) {
    add('no-build-workflow', '.github/workflows', '没找到看起来会构建 APK 的 workflow（文件名或内容不含 android/build/apk/assemble/gradle）')
    return { items, counts: summarize(items) }
  }

  // 产物出口：触发器修好也可能「绿了但没有包」。
  // 这一段与 lib/release.js 的 checkReleasePipeline 同源判据，放在这里是为了让
  // 普通 check 就能提出来，不必专门跑 release-check 才发现。
  for (const workflow of buildWorkflows) {
    // 最高优先级：构建的是不是 release 变体。
    // debug 包会带出两个用户可见缺陷（见 data/rules.json 的 release.why），
    // 所以这里判 error，不是风格建议。
    const debugToken = ['tailscale-debug.apk', 'assembleDebug'].find(token => codeHas(workflow.text, token))
    if (debugToken !== undefined) {
      add('debug-variant-build', workflow.name,
        '构建命令是「' + debugToken + '」，产出 debug 包。debug 包会有两个问题：'
        + '① 设置页多出一个只在 debug 出现的 MDM 菜单（SettingsView: if (state.isDebugBuild)）；'
        + '② android/src/debug/DebugPolicies.kt 会读取打进 APK 的 debug_policies.json，'
        + '命中即整体替换真实 MDM 策略，改变组网行为。交付必须走 release 变体：'
        + 'make gradle-dependencies 后执行 (cd android && ./gradlew assembleRelease)。')
    } else if (!codeHas(workflow.text, 'assembleRelease')) {
      add('not-release-variant', workflow.name,
        '没有找到 assembleRelease 构建命令。release 变体会启用 R8/proguard 与 shrinkResources，'
        + '且 android/src/release 的 DebugPolicies 桩会屏蔽开发策略覆盖。')
    }
    if (codeHas(workflow.text, 'bundleRelease')) {
      add('aab-not-installable', workflow.name,
        'bundleRelease 产出的是 .aab（Play 上架格式），不能直接安装到手机。改 assembleRelease。')
    }
    if (!/actions\/upload-artifact@/.test(workflow.text)) {
      add('no-artifact-upload', workflow.name, '构建产物没有出口：run 绿色但页面上没有 Artifacts 可下载')
    }
    if (!/action-gh-release@/.test(workflow.text)) {
      add('no-release-upload', workflow.name, '没有把 APK 附到 GitHub Release 的步骤，Releases 页面会一直空着')
    }
    if (!/(^|\n)\s*contents:\s*write/.test(workflow.text)) {
      add('no-contents-write', workflow.name, '缺 permissions.contents: write，创建 Release 会被 403（Resource not accessible by integration）')
    }
  }
  const missingPublish = items.filter(item => item.code === 'tag-not-triggered' || item.code === 'no-artifact-upload' || item.code === 'no-release-upload' || item.code === 'no-contents-write')
  if (missingPublish.length > 0) {
    add('release-setup-available', '.github/workflows', '以上 ' + missingPublish.length + ' 项可用一条命令补齐：tailscale_zh_cn action=release-setup write=true（打 v tag 自动构建并发布 release 包）')
  }

  for (const workflow of buildWorkflows) {
    const triggers = workflow.triggers
    if (!triggers.hasPush) {
      add('no-push-trigger', workflow.name, '没有 push 触发器，推送 tag 或分支都不会跑它')
      continue
    }
    // 核心判定：push 段里没有 tags:，则 tag push 不会触发
    if (triggers.pushTags.length === 0) {
      add('tag-not-triggered', workflow.name,
        'push 触发器只写了 branches:（' + (triggers.pushBranches.join(', ') || '空') + '），没有 tags: —— GitHub Actions 的规则是：'
        + 'push 只列 branches 时，推送 tag **不会触发任何 workflow**，而且不报错、不提示，表现为「Actions 里什么都没跑」。'
        + '补一个 tags 列表即可，例如：tags: ["v*"]')
      continue
    }
    const matched = triggers.pushTags.some(pattern => tagMatches(pattern, tag))
    if (!matched) {
      add('tag-glob-miss', workflow.name, 'tags 过滤为 [' + triggers.pushTags.join(', ') + ']，tag「' + tag + '」不匹配，不会触发')
    }
    if (triggers.jobIfs.some(text => text.includes('[ci skip]'))) {
      add('ci-skip-guard', workflow.name, 'job 里有 [ci skip] 跳过条件：提交信息里带 [ci skip] 时整体不跑（打 tag 前留意提交信息）')
    }
  }

  // 顺带提示：只在 PR 上跑、或只有 workflow_dispatch/schedule 的构建流程，同样不会被 tag 拉起
  for (const workflow of buildWorkflows) {
    const triggers = workflow.triggers
    if (!triggers.hasPush && triggers.hasPullRequest) {
      add('pr-only', workflow.name, '只在 pull_request 上触发；合并到 main 之后不会再跑，tag 也不会')
    }
  }

  return { items, counts: summarize(items) }
}

/**
 * 在 workflow 文本里查某个命令片段，忽略注释行。
 *
 * 本插件写入的模板里就有大段注释解释「为什么不能用 tailscale-debug.apk」，
 * 直接 includes 会让模板自己命中自己，所以必须跳过 # 开头的行。
 * @param {string} text
 * @param {string} token
 * @returns {boolean}
 */
function codeHas(text, token) {
  return String(text)
    .split(/\r?\n/)
    .some(line => {
      const trimmed = line.trim()
      if (trimmed.startsWith('#')) return false
      return trimmed.includes(token)
    })
}

/**
 * 统计。
 * @param {object[]} items
 * @returns {object}
 */
function summarize(items) {
  const counts = { total: items.length }
  for (const item of items) counts[item.code] = (counts[item.code] ?? 0) + 1
  return counts
}

