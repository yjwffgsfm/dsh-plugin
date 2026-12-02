/**
 * 端到端演示：把 values-zh-rCN 改回那次事故的原样，确认 check 会判失败。
 * 只在临时目录里操作，不碰真实仓库。
 */
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const { defineCheckTool } = await import('../lib/tool-check.js')
const tool = defineCheckTool()
const src = 'D:/项目/tailscale-android'
const work = mkdtempSync(path.join(tmpdir(), 'tszh-demo-'))
const res = path.join(work, 'android', 'src', 'main', 'res')

for (const dir of ['values', 'values-zh-rCN', 'xml']) mkdirSync(path.join(res, dir), { recursive: true })
for (const [dir, file] of [
  ['values', 'strings.xml'],
  ['values', 'string-arrays.xml'],
  ['values-zh-rCN', 'strings.xml'],
  ['values-zh-rCN', 'string-arrays.xml'],
  ['xml', 'app_restrictions.xml'],
]) {
  copyFileSync(path.join(src, 'android/src/main/res', dir, file), path.join(res, dir, file))
}
mkdirSync(path.join(work, '.github', 'workflows'), { recursive: true })
copyFileSync(path.join(src, '.github/workflows/android.yml'), path.join(work, '.github/workflows/android.yml'))

const exec = { agent: { session: { header: { cwd: work } } } }

const before = await tool.execute({ action: 'check' }, exec)
console.log('【当前译文】status=' + before.status + ' errors=' + before.counts.errors + ' review=' + before.review.length)
for (const phrase of before.phrases) console.log('   界面显示：' + phrase.rendered)

// 把主界面那句改回当初凭语感写的版本
const zhPath = path.join(res, 'values-zh-rCN', 'strings.xml')
let text = readFileSync(zhPath, 'utf8')
text = text.replace('<string name="connect_to_tailnet_prefix">"点击连接加入 "</string>', '<string name="connect_to_tailnet_prefix">"再次连接以与 "</string>')
text = text.replace('<string name="connect_to_tailnet_suffix"></string>', '<string name="connect_to_tailnet_suffix">"中的其他设备通信。"</string>')
writeFileSync(zhPath, text, 'utf8')

const after = await tool.execute({ action: 'check' }, exec)
console.log('\n【改回事故原样】status=' + after.status + ' errors=' + after.counts.errors)
console.log(after.text)
for (const finding of after.findings) console.log('  - [' + finding.code + '] ' + finding.name + '：' + finding.detail)

rmSync(work, { recursive: true, force: true })
