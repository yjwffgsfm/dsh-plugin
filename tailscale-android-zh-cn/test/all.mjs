/**
 * 一次跑完全部自测。任一失败则以非零码退出，便于接入 CI 或提交前钩子。
 * 运行：node test/all.mjs
 *
 * 多数套件读取真实仓库（默认 D:/项目/tailscale-android，可用 TSZH_REPO 覆盖）。
 * 它们只在临时副本上改写，不会改动真实仓库。
 */
import { spawnSync } from 'node:child_process'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const suites = [
  ['selftest.mjs', '工具契约 / 真实仓库 / 备份'],
  ['harness.mjs', '构建期风险（含误报回归）'],
  ['review.mjs', '文案复核规则（含拼接句定稿对齐）'],
  ['negative.mjs', '负向：故意改坏能否抓到'],
  ['apply-guard.mjs', '写入闸门 / 备份裁剪'],
  ['ci.mjs', 'CI 触发链路（tag 不触发 / debug 变体）'],
  ['release.mjs', '发布链路：模板写入 / release 变体红线 / 幂等'],
  ['ssot.mjs', '单一事实来源：文档不复述 rules/glossary 清单'],
  ['audit-exports.mjs', '静态分析：无未使用导出'],
  ['whitespace-report.mjs', '核对：首尾空白清单与真实英文文件是否一致'],
  ['rule-reload.mjs', '规则热加载：改 rules.json 不必重启'],
]

let failed = 0
const report = []
for (const [file, label] of suites) {
  const result = spawnSync(process.execPath, [path.join(here, file)], { encoding: 'utf8' })
  const ok = result.status === 0
  if (!ok) failed += 1
  report.push((ok ? 'PASS ' : 'FAIL ') + file.padEnd(24) + label)
  if (!ok) {
    const out = ((result.stdout ?? '') + (result.stderr ?? '')).trim()
    report.push(out.split('\n').filter(line => line.includes('FAIL') || line.includes('MISSED')).map(line => '     ' + line).join('\n'))
  }
}
console.log(report.filter(line => line !== '').join('\n'))
console.log('')
console.log(failed === 0 ? '全部套件通过（' + suites.length + '/' + suites.length + '）' : failed + ' 个套件失败')
if (failed > 0) process.exitCode = 1
