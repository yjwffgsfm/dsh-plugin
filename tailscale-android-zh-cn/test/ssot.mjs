/**
 * SSOT 护栏：文档不得复述 data/*.json 里已由机器校验的事实。
 *
 * 这类漂移无法靠人眼发现：rules.json 改了，文档里的清单不会跟着变，
 * 而文档没有测试保护，会静默过期。本套件把它变成「违反即红」。
 *
 * 依据 docs/adr/0004-documentation-and-comment-conventions.md：
 * 术语、空白敏感 key、拼接定稿、必需 key 的唯一来源都是 data/。
 */
import { readFileSync } from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const read = rel => readFileSync(path.join(root, rel), 'utf8')

const rules = JSON.parse(read('data/rules.json'))
const glossary = JSON.parse(read('data/glossary.json'))
const playbook = read('docs/playbook.md')

let failed = 0
function test(name, fn) {
  try {
    fn()
    console.log('PASS ' + name)
  } catch (err) {
    failed += 1
    console.log('FAIL ' + name + ' :: ' + err.message)
  }
}

/** 取 playbook 里以 prefix 开头的那一行。 */
function findLine(text, prefix) {
  return text.split(/\r?\n/).find(line => line.trimStart().startsWith(prefix)) ?? null
}

test('playbook 不复述 whitespaceKinds.plain 的具体 key', () => {
  const line = findLine(playbook, '| `plain`')
  if (line === null) return // 整行删掉也合规
  // 合规写法是「见 data/rules.json 的 ...」，违规写法是直接列出若干个 key 名。
  assert.ok(
    line.includes('data/rules.json'),
    'plain 行应改为指向 data/rules.json，而不是列举具体 key：' + line.trim(),
  )
})

test('playbook 不复述 whitespaceSensitive 的具体条目数', () => {
  // 形如「（当前 8 条）」的硬编码计数会随 rules.json 变化而失效。
  const m = /whitespaceSensitive`（当前\s*\d+\s*条）/.exec(playbook)
  assert.equal(m, null, 'playbook 不应写死 whitespaceSensitive 的条数：' + (m ? m[0] : ''))
})

test('playbook 的术语示例与 glossary 一致', () => {
  // playbook 允许举例，但举出来的译法必须与 glossary 相同。
  for (const term of glossary.terms) {
    const re = new RegExp('\\|\\s*' + term.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\|\\s*([^|]+?)\\s*\\|')
    const m = re.exec(playbook)
    if (m === null) continue
    // 允许「Tailnet（保留英文）」这种带注释的写法
    const docZh = m[1].replace(/（[^）]*）/g, '').trim()
    assert.equal(docZh, term.zh, `术语 ${term.en}：playbook 写「${docZh}」，glossary 是「${term.zh}」`)
  }
})

test('playbook 的禁用译法清单不遗漏 glossary 条目', () => {
  const line = playbook.split(/\r?\n/).find(l => l.includes('禁用译法（'))
  if (line === null) return // 不强制必须列，但列了就不能漏
  const missing = glossary.forbidden
    .map(f => f.zh)
    .filter(zh => !line.includes(zh))
  assert.deepEqual(missing, [], 'playbook 的禁用译法清单漏了：' + missing.join('、'))
})

test('playbook 不写死必需 key 清单', () => {
  // 「目前必须在中文目录保留的四条：...」这类枚举会与 rules.json 脱节。
  const m = /必须在中文目录保留[^\n]*四是?:?\s*`/.exec(playbook)
  assert.equal(m, null, 'playbook 不应枚举 requiredKeys，应指向 data/rules.json')
})

test('rules.json 的必需 key 与实际引用一致', () => {
  // 反向护栏：requiredKeys 里的 key 必须在英文资源里真实存在。
  const en = read('data/../../../../tailscale-android/android/src/main/res/values/strings.xml')
  for (const name of rules.requiredKeys.keys) {
    assert.ok(en.includes(`<string name="${name}"`), 'rules.json 的 requiredKeys 含不存在的 key：' + name)
  }
})

test('拼接定稿在 rules.json 里唯一声明', () => {
  for (const group of rules.concatenated) {
    assert.ok(typeof group.rendered === 'string' && group.rendered.length > 0,
      group.id + ' 缺少 rendered 定稿')
    for (const part of group.parts) {
      if (part.key === undefined) continue
      assert.ok(typeof part.shape === 'string',
        group.id + ' 的 ' + part.key + ' 缺少 shape')
    }
  }
})

if (failed > 0) {
  console.log(failed + ' CASES FAILED')
  process.exitCode = 1
} else {
  console.log('SSOT TESTS PASS')
}
