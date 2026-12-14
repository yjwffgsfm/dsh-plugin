/**
 * 探测：确认目录像不像 Headplane，读版本与工具链，检查是否已引入 i18n 框架，
 * 并给出基线差异。全部只读。
 */
import { access, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { execFileSync } from 'node:child_process'

/**
 * 检查路径是否存在。
 * @param {string} target
 * @returns {Promise<boolean>}
 */
async function exists(target) {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/**
 * 读取 package.json（缺失或损坏时返回 null）。
 * @param {string} root
 * @returns {Promise<object|null>}
 */
async function readManifest(root) {
  try {
    const raw = await readFile(path.join(root, 'package.json'), 'utf8')
    return JSON.parse(raw)
  } catch {
    return null
  }
}

/**
 * 按应用自身的顺序取版本：git describe → package.json。
 * vite.config.ts 就是这么算的，构建产物里显示的也是这个值。
 * @param {string} root
 * @param {string|null} manifestVersion
 * @returns {{version:string|null, source:string}}
 */
function resolveVersion(root, manifestVersion) {
  try {
    const options = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
    const describe = execFileSync('git', ['describe', '--tags'], options).trim()
    const tag = execFileSync('git', ['describe', '--tags', '--abbrev=0'], options).trim()
    if (describe !== '' && tag !== '') {
      const version = describe === tag
        ? tag.replace(/^v/, '')
        : `${tag.replace(/^v/, '')}-dev+${describe.split('-').pop()}`
      return { version, source: 'git describe' }
    }
  } catch {}
  return { version: manifestVersion, source: 'package.json' }
}

/**
 * 探测检出目录。
 * @param {string} root
 * @param {object} ruleSet
 * @returns {Promise<object>}
 */
export async function probeTree(root, ruleSet) {
  const scanRules = ruleSet.rules.scan ?? {}
  const appDir = path.join(root, (scanRules.includeDirs ?? ['app'])[0])
  const hasApp = await exists(appDir)
  const manifest = await readManifest(root)
  if (!hasApp || manifest === null) {
    return {
      ok: false,
      root,
      reason: hasApp
        ? '找不到 package.json，确认这是 Headplane 仓库根'
        : '找不到 app/ 目录，确认这是 Headplane 仓库根（docs/、cmd/、internal/ 不在扫描范围）',
    }
  }

  const rootTsx = await exists(path.join(appDir, 'root.tsx'))
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies }
  const frameworks = (ruleSet.rules.i18nFrameworks ?? [])
    .filter(name => Object.keys(dependencies).some(id => id === name || id.startsWith(`${name}/`)))

  const dirs = []
  for (const candidate of ['routes', 'layout', 'components', 'utils', 'server']) {
    const dir = path.join(appDir, candidate)
    if (await exists(dir)) dirs.push(`app/${candidate}`)
  }

  const screenshots = await exists(path.join(root, 'tests', 'harness', 'screenshots.ts'))
  let selectorCount = 0
  if (screenshots) {
    const raw = await readFile(path.join(root, 'tests', 'harness', 'screenshots.ts'), 'utf8')
    selectorCount = (raw.match(/getByText|getByRole|getByLabel|getByPlaceholder|hasText/g) ?? []).length
  }

  const baseline = ruleSet.rules.baseline ?? {}
  const resolvedVersion = resolveVersion(root, manifest.version ?? null)
  const warnings = []
  if (frameworks.length > 0) {
    warnings.push(
      `检出里出现 i18n 框架（${frameworks.join('、')}）：改用资源文件方案，不要逐文件改字符串（手册 §9.32）。`,
    )
  }
  if (resolvedVersion.version !== baseline.headplane) {
    warnings.push(
      `版本 ${resolvedVersion.version ?? '未知'}（${resolvedVersion.source}）与基线 ${baseline.headplane} 不一致：先用 diff 看 app/ 变化，再决定翻译范围。`,
    )
  }
  if (resolvedVersion.source === 'package.json' && resolvedVersion.version !== manifest.version) {
    warnings.push('版本来自 package.json，与 git 记录不一致：确认发布 tag 是否已推。')
  }
  if (!rootTsx) warnings.push('未找到 app/root.tsx：确认目录结构，或该版本已改布局入口。')
  const node = manifest.engines?.node
  const baselineNode = String(baseline.node ?? '').replace(/\s+/g, '')
  if (typeof node === 'string' && baselineNode !== '' && node.replace(/\s+/g, '') !== baselineNode) {
    warnings.push(`engines.node 为 ${node}，基线记录为 ${baseline.node}。`)
  }

  return {
    ok: true,
    root,
    version: resolvedVersion.version,
    versionSource: resolvedVersion.source,
    manifestVersion: manifest.version ?? null,
    engines: manifest.engines ?? {},
    hasRootTsx: rootTsx,
    dirs,
    i18nFrameworks: frameworks,
    scripts: Object.keys(manifest.scripts ?? {}),
    harness: screenshots ? { present: true, selectors: selectorCount } : { present: false },
    baseline: {
      headplane: baseline.headplane ?? null,
      checkedAt: baseline.checkedAt ?? null,
      sameAsDetected: resolvedVersion.version === baseline.headplane,
    },
    warnings,
  }
}
