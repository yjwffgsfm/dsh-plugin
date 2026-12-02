/**
 * 演示：在临时副本里用真实 dsh-tools 载入插件，对 fixture 跑一次完整流程，
 * 并把渲染文本与报告路径打印出来（用于交付时肉眼确认）。
 *
 * 运行：test/demo.mjs
 */
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(HERE, '..')
const FIXTURE = path.join(HERE, 'fixtures', 'mini')
const INSTALL = process.env.DSH_INSTALL_DIR ?? ''
const REPORT_DIR = path.join(HERE, 'demo-report')

const work = path.join(tmpdir(), `headplane-zh-cn-demo-${Date.now()}`)
const copy = path.join(work, 'headplane-zh-cn')
await mkdir(work, { recursive: true })
await cp(PLUGIN_ROOT, copy, {
  recursive: true,
  filter: (source) => !source.includes(`${path.sep}.work`)
    && !source.includes(`${path.sep}node_modules`)
    && !source.includes(`${path.sep}demo-report`),
})

const scope = path.join(copy, 'node_modules', '@deepseek-ai', 'dsh-tools')
await mkdir(scope, { recursive: true })
if (INSTALL !== '') {
  const realEntry = pathToFileURL(path.resolve(INSTALL, '..', 'dsh-tools', 'lib', 'index.js')).href
  await writeFile(path.join(scope, 'package.json'), JSON.stringify({
    name: '@deepseek-ai/dsh-tools',
    version: '0.0.0-real-shim',
    type: 'module',
    main: 'index.js',
    exports: { '.': './index.js' },
  }, null, 2), 'utf8')
  await writeFile(path.join(scope, 'index.js'), `export * from '${realEntry}'\n`, 'utf8')
} else {
  await cp(path.join(HERE, 'stubs', 'dsh-tools'), scope, { recursive: true })
}

const plugin = await import(pathToFileURL(path.join(copy, 'index.js')).href)
const tools = new Map()
const ctx = {
  tools: { register(definition) { tools.set(definition.name, definition); return () => {} } },
  inject() {},
}
plugin.apply(ctx, { reportDir: REPORT_DIR })

const exec = { agent: { session: { header: { cwd: path.dirname(PLUGIN_ROOT) } } } }
const read = tools.get('headplane_zh_cn')
const apply = tools.get('headplane_zh_cn_apply')

/**
 * 调工具并打印渲染结果。
 * @param {object} tool
 * @param {object} args
 */
async function run(tool, args) {
  const value = await tool.execute(args, exec)
  console.log(tool.output.render(args, value)[0].text)
  console.log('')
  return value
}

console.log('=== probe ===')
await run(read, { action: 'probe', root: FIXTURE })

console.log('=== scan（hotspots）===')
const scan = await run(read, { action: 'scan', root: FIXTURE, mode: 'hotspots' })
console.log(`report: ${scan.reportPath}`)
console.log(`reportJson: ${scan.reportJsonPath}`)
console.log('')

console.log('=== terms ===')
await run(read, { action: 'terms', term: 'Auth key', context: 'app/routes/settings' })

console.log('=== apply（dry-run）===')
const dry = await run(apply, {
  action: 'apply',
  root: FIXTURE,
  entries: [
    { file: 'app/routes/machines/device-status.tsx', find: 'title="Last seen"', replace: 'title="最后在线"' },
  ],
})
console.log('')

console.log('=== verify（fixture 尚未翻译，预期有阻塞项）===')
const verified = await run(read, { action: 'verify', root: FIXTURE })
console.log(`report: ${verified.reportPath}`)
console.log(`dry-run 未改任何文件：${dry.dryRun === true}`)
console.log(`fixture 是否被改动：${(await readFile(path.join(FIXTURE, 'app/routes/machines/device-status.tsx'), 'utf8')).includes('Last seen')}`)

await rm(work, { recursive: true, force: true })
