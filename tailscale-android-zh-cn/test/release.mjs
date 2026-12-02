/**
 * 发布链路：write-in-template 的行为、幂等、红线。
 *
 * 与旧版的核心差异：不再往上游 android.yml 里插步骤，而是整份写入
 * .github/workflows/release.yml（模板见 templates/release.yml）。
 * 因此这里断言的是：
 *   - 模板本身必须走 release 变体、不允许 debug/aab、不允许构建后重签
 *   - planReleaseSetup 的三种形态：create / noop / overwrite
 *   - applyReleaseSetup 落盘前备份、幂等
 *   - checkReleasePipeline 能识别 debug 包与签名后重写
 * 全部在临时目录里做，不碰真实仓库。
 */
import { mkdtemp, writeFile, rm, mkdir, readFile } from 'node:fs/promises'
import { existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import assert from 'node:assert/strict'
import {
  readTemplate,
  planReleaseSetup,
  applyReleaseSetup,
  checkReleasePipeline,
  WORKFLOW_REL,
} from '../lib/release.js'

let failed = 0
function test(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log('PASS ' + name))
    .catch(err => {
      failed += 1
      console.log('FAIL ' + name + ' :: ' + err.message)
    })
}

/** 去掉注释行，避免模板里解释性的措辞被当成实际命令。 */
const codeOnly = text =>
  text
    .split(/\r?\n/)
    .filter(line => !line.trim().startsWith('#'))
    .join('\n')

await test('模板：走 release 变体，不出现 debug / aab', () => {
  const tpl = codeOnly(readTemplate())
  assert.match(tpl, /assembleRelease/, '模板必须用 assembleRelease')
  for (const bad of ['tailscale-debug.apk', 'assembleDebug', 'bundleRelease']) {
    assert.ok(!tpl.includes(bad), '模板不应出现 ' + bad)
  }
})

await test('模板：禁止构建后重签', () => {
  const tpl = codeOnly(readTemplate())
  assert.ok(!tpl.includes('zip -d'), '不得出现 zip -d')
  assert.ok(!tpl.includes('jarsigner'), '不得出现 jarsigner')
  assert.match(tpl, /apksigner/, '应有 apksigner 门禁')
})

await test('模板：v* tag 触发 + contents: write + 发布 Release', () => {
  const tpl = readTemplate()
  assert.match(tpl, /tags:[\s\S]*?-\s*"v\*"/, '应有 v* tag 触发')
  assert.match(tpl, /contents:\s*write/, '应有 contents: write')
  assert.match(tpl, /action-gh-release/, '应发布到 Release')
})

await test('模板：只上传附件，不自动写标题/正文', () => {
  // action-gh-release 的语义：
  //   - name 不传时会回退成 tag 名（但仍算「写标题」）
  //   - body 不传才是 undefined
  //   - generate_release_notes 会调用 GitHub 自动生成名称与正文
  // 三者任一出现都会在每次发版时覆盖人工写好的 Release 说明，所以模板里都必须缺席。
  const tpl = readTemplate()
  const pub = tpl.slice(tpl.indexOf('action-gh-release'))
  for (const forbidden of ['generate_release_notes:', 'body:', 'body_path:', 'append_body:']) {
    assert.ok(!pub.includes(forbidden), '发布步骤不应出现 ' + forbidden)
  }
  // name 只允许作为 step 的 name:，不允许是 with 下的字段
  assert.ok(!/^\s{10}name:/m.test(pub), '发布步骤的 with 里不应有 name 字段')
  assert.match(pub, /files:/, '必须上传附件')
})

await test('缺失时 create', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  try {
    const plan = planReleaseSetup(root)
    assert.equal(plan.action, 'create')
    assert.equal(plan.changed, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('写入后文件存在且与模板一致，再次 plan 为 noop', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  try {
    const plan = planReleaseSetup(root)
    const applied = applyReleaseSetup(root, plan)
    assert.equal(applied.wrote, true)
    assert.equal(applied.backup, null, '首次创建无需备份')
    const written = readFileSync(path.join(root, WORKFLOW_REL), 'utf8')
    assert.equal(written.trim(), readTemplate().trim())

    const again = planReleaseSetup(root)
    assert.equal(again.action, 'noop')
    assert.equal(again.changed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('已有完整但措辞不同的 workflow → noop，不覆盖', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  try {
    await mkdir(path.join(root, '.github', 'workflows'), { recursive: true })
    await writeFile(
      path.join(root, WORKFLOW_REL),
      [
        'on:',
        '  push:',
        '    tags:',
        '      - "v*"',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  b:',
        '    runs-on: ubuntu-latest',
        '    steps:',
        '      - run: ./gradlew assembleRelease',
        '      - run: apksigner verify --print-certs out.apk',
        '      - uses: softprops/action-gh-release@v2',
      ].join('\n'),
    )
    const plan = planReleaseSetup(root)
    assert.equal(plan.action, 'noop', '链路完整的自定义 workflow 不该被覆盖')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('已有 debug 包的 workflow → overwrite，且改前备份', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  try {
    await mkdir(path.join(root, '.github', 'workflows'), { recursive: true })
    const target = path.join(root, WORKFLOW_REL)
    await writeFile(target, 'on:\n  push:\n    tags:\n      - "v*"\njobs:\n  b:\n    steps:\n      - run: make tailscale-debug.apk\n')

    const before = checkReleasePipeline(root)
    assert.equal(before.ok, false)
    assert.ok(
      before.findings.some(f => f.code === 'debug-variant-build'),
      '应报 debug-variant-build，实际：' + JSON.stringify(before.findings.map(f => f.code)),
    )

    const plan = planReleaseSetup(root)
    assert.equal(plan.action, 'overwrite')

    const applied = applyReleaseSetup(root, plan)
    assert.equal(applied.wrote, true)
    assert.ok(applied.backup !== null && existsSync(applied.backup), '覆盖前必须备份')

    const after = checkReleasePipeline(root)
    assert.equal(after.ok, true, '覆盖后应 0 error，实际：' + JSON.stringify(after.findings))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('构建后 zip -d 重签会被识别为 error', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  try {
    await mkdir(path.join(root, '.github', 'workflows'), { recursive: true })
    await writeFile(
      path.join(root, WORKFLOW_REL),
      [
        'on:',
        '  push:',
        '    tags:',
        '      - "v*"',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  b:',
        '    steps:',
        '      - run: ./gradlew assembleRelease',
        '      - run: zip -d out.apk META-INF/MANIFEST.MF',
        '      - uses: softprops/action-gh-release@v2',
      ].join('\n'),
    )
    const r = checkReleasePipeline(root)
    assert.equal(r.ok, false)
    assert.ok(r.findings.some(f => f.code === 'forbidden-build-command'), '应报 forbidden-build-command')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('comment 里的 debug 命令不算数（避免模板自伤）', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tszh-'))
  try {
    await mkdir(path.join(root, '.github', 'workflows'), { recursive: true })
    await writeFile(
      path.join(root, WORKFLOW_REL),
      [
        'on:',
        '  push:',
        '    tags:',
        '      - "v*"',
        'permissions:',
        '  contents: write',
        'jobs:',
        '  b:',
        '    steps:',
        '      # 不要用 make tailscale-debug.apk，也不要用 assembleDebug',
        '      - run: ./gradlew assembleRelease',
        '      - uses: softprops/action-gh-release@v2',
      ].join('\n'),
    )
    const r = checkReleasePipeline(root)
    assert.ok(
      !r.findings.some(f => f.code === 'debug-variant-build'),
      '注释里的 debug 命令不应触发 debug-variant-build',
    )
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

if (failed > 0) {
  console.log(failed + ' CASES FAILED')
  process.exitCode = 1
} else {
  console.log('RELEASE TESTS PASS')
}
