/**
 * 集成自测：把插件复制到临时目录，注入 `@deepseek-ai/dsh-tools` 的测试替身
 * （或宿主真实包），再用一个假的 ctx 调 apply()，逐个调用工具，
 * 验证 defineTool 契约、schema 合法性、工具行为与回滚。
 *
 * 运行：test/integration.mjs
 * 可选：HP_USE_REAL_DSH_TOOLS=1 且设置 DSH_INSTALL_DIR 时改用宿主真实包。
 */
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
const FIXTURE = path.join(HERE, 'fixtures', 'mini')
const STUB = path.join(HERE, 'stubs', 'dsh-tools')
const INSTALL = process.env.DSH_INSTALL_DIR
const useReal = process.env.HP_USE_REAL_DSH_TOOLS === '1' && INSTALL !== undefined

const work = path.join(tmpdir(), `headplane-zh-cn-it-${Date.now()}`)
const copy = path.join(work, 'headplane-zh-cn')
await mkdir(work, { recursive: true })
await cp(PLUGIN_ROOT, copy, {
  recursive: true,
  filter: (source) => !source.includes(`${path.sep}.work`) && !source.includes(`${path.sep}node_modules`),
})
const scope = path.join(copy, 'node_modules', '@deepseek-ai')
await mkdir(scope, { recursive: true })
if (useReal) {
  // Desktop 的包在 app.asar 内：目录无法复制，用一个转发到真实模块文件的薄壳。
  const realEntry = pathToFileURL(path.resolve(INSTALL, '..', 'dsh-tools', 'lib', 'index.js')).href
  const shim = path.join(scope, 'dsh-tools')
  await mkdir(shim, { recursive: true })
  await writeFile(path.join(shim, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-tools',
    version: '0.0.0-real-shim',
    type: 'module',
    main: 'index.js',
    exports: { '.': './index.js' },
  }, null, 2), 'utf8')
  await writeFile(path.join(shim, 'index.js'), `export * from '${realEntry}'\n`, 'utf8')
} else {
  await symlink(STUB, path.join(scope, 'dsh-tools'), 'junction')
}

const results = []
let failures = 0

/**
 * 跑一个断言组。
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
async function test(name, fn) {
  try {
    await fn()
    results.push({ name, ok: true })
  } catch (error) {
    failures += 1
    results.push({ name, ok: false, error })
  }
}

// 静态检查：所有 lib 模块与数据文件
await test('所有 lib 模块可导入，所有 JSON 可解析', async () => {
  const modules = [
    'lib/resources.js', 'lib/lexer.js', 'lib/rules.js', 'lib/scanner.js',
    'lib/verify.js', 'lib/diff.js', 'lib/probe.js', 'lib/glossary.js',
    'lib/patch.js', 'lib/report.js', 'lib/tool-read.js', 'lib/tool-apply.js', 'index.js',
  ]
  for (const file of modules) {
    const mod = await import(pathToFileURL(path.join(copy, file)).href)
    assert.ok(mod !== null, `${file} 可导入`)
  }
  for (const file of ['data/rules.json', 'data/glossary.json', 'locale/en.json', 'locale/zh.json', 'package.json']) {
    JSON.parse(await readFile(path.join(copy, file), 'utf8'))
  }
})

await test('icon 与 preview 是合法 SVG，体积在限制内', async () => {
  for (const file of ['icon.svg', 'docs/preview.svg']) {
    const text = await readFile(path.join(copy, file), 'utf8')
    assert.ok(text.trimStart().startsWith('<svg'), `${file} 以 <svg> 开头`)
    assert.ok(text.includes('viewBox'), `${file} 有 viewBox`)
    assert.ok(Buffer.byteLength(text) < 256 * 1024 || file !== 'icon.svg')
    assert.ok(!/<script|<foreignObject|<style/i.test(text), `${file} 不含脚本/样式/foreignObject`)
  }
})

await test('icon 尺寸与 locale 导出齐备', async () => {
  const icon = await readFile(path.join(copy, 'icon.svg'), 'utf8')
  assert.match(icon, /width="36"\s+height="36"/)
  const pkg = JSON.parse(await readFile(path.join(copy, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./icon'], './icon.svg')
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json')
  assert.ok(pkg.files.includes('icon.svg'))
  assert.ok(pkg.files.includes('docs'))
  const zh = JSON.parse(await readFile(path.join(copy, 'locale/zh.json'), 'utf8'))
  assert.ok(zh.meta.title.length > 0)
  assert.ok(zh.meta.description.length > 0)
  assert.equal(zh.meta.detail, 'docs/DETAIL.zh.md')
  for (const doc of ['docs/DETAIL.md', 'docs/DETAIL.zh.md']) {
    const text = await readFile(path.join(copy, doc), 'utf8')
    assert.match(text, /!\[.+\]\(preview\.svg\)/)
  }
})

const plugin = await import(pathToFileURL(path.join(copy, 'index.js')).href)

/** 假 ctx：记录注册的工具与技能。 */
function fakeContext() {
  const tools = new Map()
  const skills = []
  const injected = []
  return {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    inject(names, callback) {
      injected.push(names)
      callback({
        skills: {
          register(skill) {
            skills.push(skill)
            return () => {}
          },
        },
      })
    },
    toolsMap: tools,
    skillsList: skills,
    injected,
  }
}

await test('apply 注册两个工具与一个技能', async () => {
  assert.equal(plugin.name, 'headplane-zh-cn')
  assert.deepEqual(plugin.inject, ['tools'])
  const ctx = fakeContext()
  plugin.apply(ctx, {})
  assert.deepEqual([...ctx.toolsMap.keys()].sort(), ['headplane_zh_cn', 'headplane_zh_cn_apply'])
  assert.equal(ctx.skillsList.length, 1)
  const skill = ctx.skillsList[0]
  assert.equal(skill.name, 'headplane-zh-cn')
  assert.ok(skill.content.length > 1000)
  assert.equal(skill.resourceBase.kind, 'directory')
  assert.deepEqual(ctx.injected, [['skills']])
})

await test('工具定义符合 defineTool 契约（参数/输出 schema 可用）', async () => {
  const ctx = fakeContext()
  plugin.apply(ctx, {})
  const read = ctx.toolsMap.get('headplane_zh_cn')
  const apply = ctx.toolsMap.get('headplane_zh_cn_apply')
  for (const tool of [read, apply]) {
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.ok(tool.parameters.properties !== undefined)
  }
  assert.ok(read.parameters.required.includes('action'))
  assert.ok(apply.parameters.required.includes('action'))
})

const ctx = fakeContext()
plugin.apply(ctx, { reportDir: path.join(work, 'reports') })
const readTool = ctx.toolsMap.get('headplane_zh_cn')
const applyTool = ctx.toolsMap.get('headplane_zh_cn_apply')
const exec = { agent: { session: { header: { cwd: work } } } }

await test('probe 通过 defineTool 校验并返回摘要', async () => {
  const value = await readTool.execute({ action: 'probe', root: FIXTURE }, exec)
  assert.equal(value.status, 'ok')
  assert.equal(value.version, '0.8.2')
  assert.ok(value.summary.includes('0.8.2'))
})

await test('scan 输出可被 render 正常渲染', async () => {
  const value = await readTool.execute({ action: 'scan', root: FIXTURE, mode: 'full' }, exec)
  assert.equal(value.status, 'ok')
  assert.ok(value.counts.translate > 0)
  assert.ok(value.findings.length > 0)
  const blocks = readTool.output.render({ action: 'scan', root: FIXTURE }, value)
  assert.equal(blocks[0].type, 'text')
  assert.ok(blocks[0].text.includes('扫描'))
  assert.ok(blocks[0].text.length < 20000)
})

await test('terms 与 handbook 走工具路径', async () => {
  const term = await readTool.execute({ action: 'terms', term: 'Auth key' }, exec)
  assert.ok(term.summary.includes('认证密钥'))
  const index = await readTool.execute({ action: 'terms' }, exec)
  assert.ok(index.findings.length > 100)
  const section = await readTool.execute({ action: 'handbook', section: '06' }, exec)
  assert.ok(section.text.includes('哨兵'))
  const bad = await readTool.execute({ action: 'handbook', section: '99' }, exec)
  assert.equal(bad.status, 'invalid')
})

await test('verify 与 diff 走工具路径并落盘报告', async () => {
  const verify = await readTool.execute({ action: 'verify', root: FIXTURE }, exec)
  assert.equal(verify.status, 'ok')
  assert.ok(verify.reportPath.endsWith('.md'))
  const diff = await readTool.execute({
    action: 'diff',
    oldRoot: path.join(HERE, 'fixtures', 'mini-old'),
    newRoot: FIXTURE,
  }, exec)
  assert.ok(diff.summary.includes('NEW'))
})

await test('apply dry-run 返回 diff 且不改文件，write 后 restore 能回滚', async () => {
  const target = path.join(work, 'repo')
  await cp(FIXTURE, target, { recursive: true })
  const file = path.join(target, 'app/routes/machines/device-status.tsx')
  const before = await readFile(file, 'utf8')

  const dry = await applyTool.execute({
    action: 'apply',
    root: target,
    entries: [{ file: 'app/routes/machines/device-status.tsx', find: 'title="Last seen"', replace: 'title="最后在线"' }],
  }, exec)
  assert.equal(dry.dryRun, true)
  assert.equal(dry.planned, 1)
  assert.ok(dry.diffs.includes('-') && dry.diffs.includes('+'))
  assert.equal(await readFile(file, 'utf8'), before)
  const dryBlocks = applyTool.output.render({ action: 'apply' }, dry)
  assert.ok(dryBlocks[0].text.includes('dry-run'))

  const written = await applyTool.execute({
    action: 'apply',
    root: target,
    write: true,
    entries: [{ file: 'app/routes/machines/device-status.tsx', find: 'title="Last seen"', replace: 'title="最后在线"' }],
  }, exec)
  assert.equal(written.written, 1)
  assert.ok(written.journalPath.length > 0)
  assert.ok((await readFile(file, 'utf8')).includes('最后在线'))

  const restored = await applyTool.execute({ action: 'restore', journal: written.journalPath, write: true }, exec)
  assert.equal(restored.written, 1)
  assert.equal(await readFile(file, 'utf8'), before)
})

await test('apply 拒绝危险串与受保护路径（工具层）', async () => {
  const target = path.join(work, 'repo2')
  await cp(FIXTURE, target, { recursive: true })
  const value = await applyTool.execute({
    action: 'apply',
    root: target,
    entries: [
      { file: 'docs/index.md', find: 'a', replace: 'b' },
      { file: 'app/utils/user.ts', find: "'tagged-devices'", replace: "'标签设备'" },
    ],
  }, exec)
  assert.equal(value.refused, 2)
  assert.equal(value.status, 'invalid')
  const text = applyTool.output.render({ action: 'apply' }, value)[0].text
  assert.ok(text.includes('受保护') || text.includes('app/'))
})

await rm(work, { recursive: true, force: true })

const passed = results.filter(item => item.ok).length
console.log('')
for (const item of results) {
  if (item.ok) console.log(`  ok  ${item.name}`)
  else {
    console.log(`  FAIL  ${item.name}`)
    console.log(`        ${item.error?.message ?? item.error}`)
  }
}
console.log('')
console.log(`${passed}/${results.length} passed${failures > 0 ? `, ${failures} failed` : ''}`)
process.exit(failures > 0 ? 1 : 0)
