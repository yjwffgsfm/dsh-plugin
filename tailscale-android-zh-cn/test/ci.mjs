/**
 * CI 触发链路的回归测试（lib/ci.js）。
 *
 * 起因是真实事故：打了一个带 V 的 tag，GitHub Actions 里一片空白、也没报错。
 * 根因是 `push` 触发器只写了 `branches:` 没写 `tags:` —— 这种配置**不会报错**，
 * 只会静默地什么都不跑，所以只能靠工具提前发现。
 *
 * 运行：node test/ci.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import * as path from 'node:path'
import { tmpdir } from 'node:os'

const { parseWorkflowTriggers, tagMatches, checkCiTriggers } = await import('../lib/ci.js')

let failures = 0
const lines = []
async function test(name, fn) {
  try { await fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

/** 造一个带 workflow 的临时仓库。 */
async function repoWith(workflowFiles) {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-ci-'))
  const dir = path.join(work, '.github', 'workflows')
  await mkdir(dir, { recursive: true })
  for (const [name, text] of Object.entries(workflowFiles)) {
    await writeFile(path.join(dir, name), text, 'utf8')
  }
  return work
}

const codes = result => result.items.map(item => item.code)

await test('解析：only branches 的 push 段不产生 tags', async () => {
  const t = parseWorkflowTriggers(`on:
  push:
    branches:
      - main
      - "release-branch/*"
  pull_request:
`)
  assert.equal(t.hasPush, true)
  assert.deepEqual(t.pushBranches, ['main', 'release-branch/*'])
  assert.deepEqual(t.pushTags, [])
})

await test('解析：带 tags 的 push 段能取出 glob', async () => {
  const t = parseWorkflowTriggers(`on:
  push:
    branches:
      - main
    tags:
      - "v*"
`)
  assert.deepEqual(t.pushTags, ['v*'])
})

await test('解析：tags 内联写法', async () => {
  const t = parseWorkflowTriggers(`on:
  push:
    tags: ["v*", "release-*"]
`)
  assert.deepEqual(t.pushTags, ['v*', 'release-*'])
})

await test('解析：顶层内联 on: [push, pull_request]', async () => {
  const t = parseWorkflowTriggers('on: [push, pull_request]\n')
  assert.equal(t.hasPush, true)
  assert.equal(t.hasPullRequest, true)
  assert.deepEqual(t.pushTags, [])
})

await test('解析：workflow_dispatch + schedule 没有 push', async () => {
  const t = parseWorkflowTriggers(`on:
  workflow_dispatch:
  schedule:
    - cron: "13,33,53 7 * * *"
`)
  assert.equal(t.hasPush, false)
})

await test('解析：[ci skip] 的 job 级 if 能被识别', async () => {
  const t = parseWorkflowTriggers(`on:
  push:
    branches: [main]
jobs:
  build:
    if: "!contains(github.event.head_commit.message, '[ci skip]')"
`)
  assert.equal(t.jobIfs.length, 1)
})

await test('tagMatches：v* 命中 v1.104.7，不命中 1.104.7', async () => {
  assert.equal(tagMatches('v*', 'v1.104.7'), true)
  assert.equal(tagMatches('v*', '1.104.7'), false)
  assert.equal(tagMatches('*', 'v1.104.7'), true)
  assert.equal(tagMatches('release-*', 'release-1'), true)
})

await test('核心：push 只有 branches 时报 tag-not-triggered', async () => {
  const work = await repoWith({
    'android.yml': `name: Android CI
on:
  push:
    branches:
      - main
  pull_request:
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - run: make tailscale-debug.apk
`,
  })
  const result = checkCiTriggers(work, { tag: 'v1.104.7' })
  assert.ok(codes(result).includes('tag-not-triggered'), '实际：' + JSON.stringify(codes(result)))
  await rm(work, { recursive: true, force: true })
})

await test('补上 tags: 后不再报 tag-not-triggered', async () => {
  const work = await repoWith({
    'android.yml': `name: Android CI
on:
  push:
    branches:
      - main
    tags:
      - "v*"
  pull_request:
jobs:
  build:
    steps:
      - run: make tailscale-debug.apk
`,
  })
  const result = checkCiTriggers(work, { tag: 'v1.104.7' })
  assert.ok(!codes(result).includes('tag-not-triggered'), '不该再报：' + JSON.stringify(codes(result)))
  await rm(work, { recursive: true, force: true })
})

await test('tags glob 不匹配时报 tag-glob-miss', async () => {
  const work = await repoWith({
    'android.yml': `name: Android CI
on:
  push:
    tags:
      - "android-v*"
jobs:
  build:
    steps:
      - run: make tailscale-debug.apk
`,
  })
  const result = checkCiTriggers(work, { tag: 'v1.104.7' })
  assert.ok(codes(result).includes('tag-glob-miss'), '实际：' + JSON.stringify(codes(result)))
  await rm(work, { recursive: true, force: true })
})

await test('只有 workflow_dispatch 的构建流程会被指出', async () => {
  const work = await repoWith({
    'build.yml': `name: Build
on:
  workflow_dispatch:
jobs:
  b:
    steps:
      - run: ./gradlew assembleDebug
`,
  })
  const result = checkCiTriggers(work, { tag: 'v1' })
  assert.ok(codes(result).includes('no-push-trigger'), '实际：' + JSON.stringify(codes(result)))
  await rm(work, { recursive: true, force: true })
})

await test('没有 .github/workflows 时给出明确提示', async () => {
  const work = await mkdtemp(path.join(tmpdir(), 'tszh-ci-'))
  const result = checkCiTriggers(work, {})
  assert.ok(codes(result).includes('no-workflow-dir'))
  await rm(work, { recursive: true, force: true })
})

console.log(lines.join(String.fromCharCode(10)))
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED')
if (failures > 0) process.exitCode = 1
