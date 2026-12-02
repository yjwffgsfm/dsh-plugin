/**
 * 负向测试：故意改坏各类规则，验证 check 全部能抓到。
 *
 * 关键教训（这次修的就是它）：fixture 的 `replace` 必须按**真实文件形态**匹配。
 * 早期版本写的是 `"在 "`（带引号），而 applier 落盘的是
 * `"在管理控制台中管理你的 tailnet 设置 "`，`replace` 静默不生效，
 * `whitespace` 用例其实一直在空转——表面绿，什么也没测。
 * 现在每个 fixture 都用 assert 确认替换真的发生了。
 *
 * 运行：node test/negative.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, copyFile, rm, readFile, writeFile } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = process.env.TSZH_REPO ?? 'D:/项目/tailscale-android'
const res = path.join(ROOT, 'android', 'src', 'main', 'res')
const { checkTree } = await import('../lib/check.js')

const work = await mkdtemp(path.join(tmpdir(), 'tszh-neg-'))
const workRes = path.join(work, 'android', 'src', 'main', 'res')
await mkdir(path.join(workRes, 'values'), { recursive: true })
await mkdir(path.join(workRes, 'values-zh-rCN'), { recursive: true })
await mkdir(path.join(workRes, 'xml'), { recursive: true })
await copyFile(path.join(res, 'values', 'strings.xml'), path.join(workRes, 'values', 'strings.xml'))
await copyFile(path.join(res, 'values-zh-rCN', 'strings.xml'), path.join(workRes, 'values-zh-rCN', 'strings.xml'))
await copyFile(path.join(res, 'xml', 'app_restrictions.xml'), path.join(workRes, 'xml', 'app_restrictions.xml'))

const zhFile = path.join(workRes, 'values-zh-rCN', 'strings.xml')
let text = await readFile(zhFile, 'utf8')

/**
 * 替换并确认真的换掉了——防止 fixture 空转。
 * @param {string} from
 * @param {string} to
 * @param {string} label
 */
function mustReplace(from, to, label) {
  assert.ok(text.includes(from), 'fixture 没匹配上（' + label + '）：' + JSON.stringify(from))
  text = text.replace(from, to)
}

// 1) 改坏占位符
mustReplace('<string name="using_exit_node">正在使用出口节点（%s）</string>',
  '<string name="using_exit_node">正在使用出口节点</string>', 'placeholder')
// 2) 破坏首尾空格：用仍在 whitespaceSensitive 里的 tailnet_lock_explainer
//    （它参与拼接，尾空格有实际分隔作用）。按 key 取当前值再替换，
//    不写死具体译文——译文变了 fixture 也不会静默落空。
const lockMatch = /<string name="tailnet_lock_explainer">[^<]*<\/string>/.exec(text)
assert.ok(lockMatch !== null, 'fixture 没找到 tailnet_lock_explainer')
mustReplace(lockMatch[0], '<string name="tailnet_lock_explainer">Tailnet lock</string>', 'whitespace')
// 3) 加禁用译法
mustReplace('<string name="split_tunneling">应用分流</string>',
  '<string name="split_tunneling">拆分隧道</string>', 'forbidden')
// 4) 删掉一个代码引用到的必需 key（requiredKeys）——会静默回退英文，必须报错
mustReplace('  <string name="connect_to_tailnet_suffix"></string>\n', '', 'required-key-missing')
// 5) 重复 key
mustReplace('</resources>', '  <string name="log_in">重复</string>\n</resources>', 'duplicate')
// 6) 字面量 < —— XML 层面的硬伤（必须是裸的 <，写成 &lt; 反而是合法的）
//
// 按 key 取当前值再插入，不把具体译文写死在 fixture 里：
// 早期这里写死「了解更多」，改成「了解详情」后 fixture 静默落空、整条用例空转。
const learnMoreMatch = /<string name="learn_more">([^<]*)<\/string>/.exec(text)
assert.ok(learnMoreMatch !== null, 'fixture 没找到 learn_more')
mustReplace(learnMoreMatch[0],
  '<string name="learn_more">' + learnMoreMatch[1] + String.fromCharCode(60) + '点按>以外</string>', 'raw-lt')
// 7) 未转义单引号
mustReplace('<string name="copy">复制</string>',
  '<string name="copy">复' + String.fromCharCode(39) + '制</string>', 'apostrophe')

await writeFile(zhFile, text, 'utf8')

const r = checkTree(work)
console.log('status:', r.status)
const codes = {}
for (const f of r.findings) codes[f.code] = (codes[f.code] || 0) + 1
console.log('codes:', JSON.stringify(codes))

const expect = ['placeholder', 'whitespace', 'forbidden', 'required-key-missing', 'duplicate', 'raw-lt', 'apostrophe']
let bad = 0
for (const code of expect) {
  if (codes[code] > 0) console.log('caught:', code)
  else { bad += 1; console.log('MISSED:', code) }
}

// 反向保护：`>` 不该被当成错误（上游自己就这么写）
const gtErrors = r.findings.filter(f => f.code === 'raw-gt' && f.severity === 'error')
assert.equal(gtErrors.length, 0, 'raw-gt 不应作为 error 报出')

await rm(work, { recursive: true, force: true })
if (bad > 0) {
  console.log(bad + ' CASES MISSED')
  process.exitCode = 1
} else {
  console.log('NEGATIVE TESTS PASS')
}
