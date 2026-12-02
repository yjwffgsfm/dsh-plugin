/**
 * 文案复核（lib/review.js）的回归测试。
 *
 * 这些用例来自真实汉化事故：一次全量汉化里，拼接空格丢失、压缩译文留下的
 * 半角空格、「点击」措辞回潮都是靠人眼看着才发现的。这里把它们钉死成断言。
 *
 * 运行：node test/review.mjs
 */
import assert from 'node:assert/strict'

const { reviewStrings, blankShape } = await import('../lib/review.js')

let failures = 0
const lines = []
const pending = []
/**
 * 跑一个断言块。
 * @param {string} name
 * @param {() => void} fn
 */
function test(name, fn) {
  try { fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

/**
 * 登记一个异步断言块（末尾统一 await）。
 * @param {string} name
 * @param {() => Promise<void>} fn
 */
function testAsync(name, fn) {
  pending.push({ name, fn })
}

/**
 * 构造一次复核。
 * @param {Record<string,string>} zh
 * @param {Record<string,string>} en
 * @param {Record<string,string>} [extra]
 * @returns {object}
 */
function run(zh, en, extra = {}) {
  return reviewStrings({ zhValues: new Map(Object.entries(zh)), baseValues: new Map(Object.entries(en)), ...extra })
}

/** 取某个 code 的命中 key。 */
function keysOf(result, code) {
  return result.items.filter(item => item.code === code).map(item => item.name)
}

test('blankShape 正确识别首尾空格', () => {
  assert.equal(blankShape('在 '), 'R')
  assert.equal(blankShape(' 网络'), 'L')
  assert.equal(blankShape('在'), '-')
})

// 以下三条用**自造规则**（fakeRules）而非磁盘上的真实 rules.json。
// 原因：真实规则会随文案演进（例如 connect_to_tailnet_suffix 去掉「网络」后
// shape 从 L 改为空），若测试绑死真实 key 的 shape，文案一改测试就假红，
// 而这里真正要守的是「shape=R/L 时复核器会报、shape 空时不报」这条逻辑本身。
const fakeRules = {
  whitespaceSensitive: [],
  style: { tapAllowlist: {} },
  concatenated: [
    {
      id: 'test_pair',
      parts: [
        { key: 'test_prefix', shape: 'R' },
        { key: 'test_suffix', shape: 'L' },
      ],
    },
  ],
}

test('拼接 prefix 丢尾部空格会报 concat-space', () => {
  const r = run({ test_prefix: '重新连接即可与', test_suffix: ' 尾' }, {}, { ruleSet: fakeRules })
  assert.deepEqual(keysOf(r, 'concat-space'), ['test_prefix'])
})

test('拼接 suffix 丢首部空格会报 concat-space', () => {
  const r = run({ test_prefix: '加入 ', test_suffix: '尾' }, {}, { ruleSet: fakeRules })
  assert.deepEqual(keysOf(r, 'concat-space'), ['test_suffix'])
})

test('拼接空格齐全时不报', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: ' 尾' }, {}, { ruleSet: fakeRules })
  assert.deepEqual(keysOf(r, 'concat-space'), [])
})

test('shape 为空串时不要求任何空格（去掉「网络」后的 suffix 形态）', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [{ id: 'test_pair', parts: [{ key: 'test_prefix', shape: 'R' }, { key: 'test_suffix', shape: '' }] }],
  }
  // prefix 带尾空格负责分隔，suffix 为空串——应当不报
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-space'), [])
})

// ── 句末标点黑名单（forbidTrailing）──
// 用户点名的定稿措辞：主界面未连接提示不带句号。
// 光靠文档记不住——上游改文案或重新汉化时很容易顺手补上句号，所以直接拦。
const punctRules = {
  whitespaceSensitive: [],
  style: { tapAllowlist: {} },
  concatenated: [
    {
      id: 'test_pair',
      parts: [
        { key: 'test_prefix', shape: 'R' },
        { key: 'test_suffix', shape: '', forbidTrailing: ['。', '.'], forbidTrailingWhy: '定稿不带句末标点' },
      ],
    },
  ],
}

test('suffix 以句号结尾 → 报 trailing-punct', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '。' }, {}, { ruleSet: punctRules })
  assert.deepEqual(keysOf(r, 'trailing-punct'), ['test_suffix'])
})

test('suffix 以半角句点结尾 → 同样报 trailing-punct', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '.' }, {}, { ruleSet: punctRules })
  assert.deepEqual(keysOf(r, 'trailing-punct'), ['test_suffix'])
})

test('suffix 为空串 → 不报 trailing-punct', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '' }, {}, { ruleSet: punctRules })
  assert.deepEqual(keysOf(r, 'trailing-punct'), [])
})

test('句号后面跟空白（含 &#160;）也要能抓到', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '。\u00a0' }, {}, { ruleSet: punctRules })
  assert.deepEqual(keysOf(r, 'trailing-punct'), ['test_suffix'])
})

test('未声明 forbidTrailing 的段不受影响', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '。' }, {}, { ruleSet: fakeRules })
  assert.deepEqual(keysOf(r, 'trailing-punct'), [])
})

test('以 &#160; 收尾的拼接段不算粘连', () => {
  // 这条测的是 concat-space 对 &#160; 的豁免：当 rules 声明某段 shape 为 R（要求尾空格）
  // 而该段实际以 &#160; 收尾时，不该按半角空格缺失报错。
  // 注意：当前 bug_report_hint 的定稿已改为「三段直接相邻、不带 &#160;」（shape: ""），
  // 所以这里用一条临时规则验证机制本身，不再依赖真实定稿形态。
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    whitespaceKinds: {
      nbsp: ['bug_report_instructions_prefix', 'bug_report_instructions_linktext'],
    },
    concatenated: [
      {
        id: 'bug_report_hint',
        parts: [
          { key: 'bug_report_instructions_prefix', shape: 'R' },
          { key: 'bug_report_instructions_linktext', shape: 'R' },
          { key: 'bug_report_instructions_suffix', shape: '' },
        ],
        rendered: '如需报告问题，请 联系我们的支持团队 并提供标识符。',
      },
    ],
  }
  const zh = {
    bug_report_instructions_prefix: '如需报告问题，请\u00a0',
    bug_report_instructions_linktext: '联系我们的支持团队\u00a0',
    bug_report_instructions_suffix: '并提供标识符。',
  }
  const en = { bug_report_instructions_prefix: 'a', bug_report_instructions_linktext: 'b', bug_report_instructions_suffix: 'c' }
  const nbspKeys = new Set(['bug_report_instructions_prefix', 'bug_report_instructions_linktext'])
  const asMap = obj => new Map(Object.entries(obj))

  // 有 &#160; 收尾 → 视为已有末尾留白，不报 concat-space
  const ok = reviewStrings({
    zhValues: asMap(zh),
    baseValues: asMap(en),
    zhEndsWithNbsp: name => nbspKeys.has(name),
    ruleSet: rules,
  })
  assert.deepEqual(keysOf(ok, 'concat-space'), [])

  // 去掉 linktext 的 &#160; 且没有 zhEndsWithNbsp 豁免 → 必须报出来
  const broken = reviewStrings({
    zhValues: asMap({ ...zh, bug_report_instructions_linktext: '联系我们的支持团队' }),
    baseValues: asMap(en),
    zhEndsWithNbsp: name => name === 'bug_report_instructions_prefix',
    ruleSet: rules,
  })
  assert.deepEqual(keysOf(broken, 'concat-space'), ['bug_report_instructions_linktext'])
})

test('连续双空格会报 double-space', () => {
  const r = run({ some_string: '这里  有两个空格' }, { some_string: 'x' })
  assert.deepEqual(keysOf(r, 'double-space'), ['some_string'])
})

// ── 留白字符种类：&#160;(U+00A0) 与普通空格(U+0020) 不能混用 ──
// 依据永远是英文原文：原文用 &#160; 是为了防折行，原文用裸空格只是排版分隔。
// 曾经这两种写法在同一份资源里并存，容易被误判成「风格不统一」而错误统一掉。
const kindRules = {
  whitespaceSensitive: [],
  style: { tapAllowlist: {} },
  whitespaceKinds: {
    nbsp: ['bug_report_instructions_linktext'],
    plain: ['enter_code_to_connect_to_tailnet'],
  },
}

test('原文用 &#160; 而中文只写普通空格 → 报 space-kind', () => {
  const r = run({ bug_report_instructions_linktext: '联系我们的支持团队 ' }, {}, { ruleSet: kindRules })
  assert.deepEqual(keysOf(r, 'space-kind'), ['bug_report_instructions_linktext'])
})

test('原文用 &#160; 且中文也用 &#160; → 不报', () => {
  const r = run({ bug_report_instructions_linktext: '联系我们的支持团队\u00a0' }, {}, { ruleSet: kindRules })
  assert.deepEqual(keysOf(r, 'space-kind'), [])
})

test('原文只用普通空格而中文写成 &#160; → 报 space-kind（多出不换行语义）', () => {
  const r = run({ enter_code_to_connect_to_tailnet: '把这段代码输入\u00a0' }, {}, { ruleSet: kindRules })
  assert.deepEqual(keysOf(r, 'space-kind'), ['enter_code_to_connect_to_tailnet'])
})

test('原文只用普通空格且中文也用普通空格（\\u0020 等价）→ 不报', () => {
  const r = run({ enter_code_to_connect_to_tailnet: '把这段代码输入\u0020' }, {}, { ruleSet: kindRules })
  assert.deepEqual(keysOf(r, 'space-kind'), [])
})

test('未在 whitespaceKinds 里声明的 key 不受该检查影响', () => {
  const r = run({ some_other_key: '随便\u00a0' }, {}, { ruleSet: kindRules })
  assert.deepEqual(keysOf(r, 'space-kind'), [])
})

test('汉字与半角标点间的空格会报 inner-space', () => {
  const r = run({ managed_by_caption: '管理方 - 说明文字' }, { managed_by_caption: 'Managed by - caption' })
  assert.deepEqual(keysOf(r, 'inner-space'), ['managed_by_caption'])
})

test('全角间隔号 · 两侧的空格是有意排版，不报 inner-space', () => {
  const r = run({ managed_by_caption: '管理方 · 说明文字', managed_by_url: '管理方 · URL' },
    { managed_by_caption: 'Managed by - caption', managed_by_url: 'Managed by - URL' })
  assert.deepEqual(keysOf(r, 'inner-space'), [])
})

test('中英文之间的空格属正常排版，不报 inner-space', () => {
  const r = run({ about_view_header: '关于 Tailscale', deviceKeyExpires: '设备密钥将于 %s 过期' },
    { about_view_header: 'About Tailscale', deviceKeyExpires: 'Device key expires %s' })
  assert.deepEqual(keysOf(r, 'inner-space'), [])
})

test('字面量 required: 后的空格不误报', () => {
  const r = run({ mdm_desc: '策略值以 required: 为前缀' }, { mdm_desc: 'x' })
  assert.deepEqual(keysOf(r, 'inner-space'), [])
})

test('「点击」会报 wording，tapAllowlist 里的 key 跳过', () => {
  // connect_to_tailnet_prefix 已在 rules.json 的 tapAllowlist 里（用户点名的措辞），不报
  const allowed = run({ connect_to_tailnet_prefix: '点击连接加入 ' }, { connect_to_tailnet_prefix: 'a' })
  assert.deepEqual(keysOf(allowed, 'wording'), [])
  // 其他 key 用「点击」仍然要报
  const other = run({ other_hint: '点击这里继续' }, { other_hint: 'a' })
  assert.deepEqual(keysOf(other, 'wording'), ['other_hint'])
})

test('术语回潮：peer 没译成「对等设备」会报 term', () => {
  const r = run({ no_peers_found: '未找到同伴' }, { no_peers_found: 'No peers found' })
  assert.ok(keysOf(r, 'term').includes('no_peers_found'))
})

test('术语只译了一半也要报（peer relayed connection 缺「设备」）', () => {
  // 真实事故：译成「对等中继连接」，与法定译法「对等设备」共享「对等」二字，
  // 早期按 includes 判定时蒙混过关。现在按中文锚点逐块校验。
  const r = run({ peer_relayed_connection: '对等中继连接' }, { peer_relayed_connection: 'Peer relayed connection' })
  assert.ok(keysOf(r, 'term').includes('peer_relayed_connection'))
  const ok = run({ peer_relayed_connection: '对等设备中继连接' }, { peer_relayed_connection: 'Peer relayed connection' })
  assert.deepEqual(keysOf(ok, 'term'), [])
})

test('术语的限定词缺了要报（admin console 只写「控制台」）', () => {
  const r = run({ open_admin_console: '打开控制台' }, { open_admin_console: 'Open admin console' })
  assert.ok(keysOf(r, 'term').includes('open_admin_console'))
})

test('句首大写的术语同样生效', () => {
  const r = run({ some_key: '节点当前离线' }, { some_key: 'Exit node is offline' })
  assert.ok(keysOf(r, 'term').includes('some_key'))
})

test('术语保留英文原名不算回潮', () => {
  const r = run({ tailnet_lock: 'Tailnet lock' }, { tailnet_lock: 'Tailnet lock' })
  assert.deepEqual(keysOf(r, 'term'), [])
})

test('含占位符用半角括号会报 punctuation', () => {
  const r = run({ using_exit_node: '正在使用出口节点(%s)' }, { using_exit_node: 'Using exit node (%s)' })
  assert.deepEqual(keysOf(r, 'punctuation'), ['using_exit_node'])
})

test('全角括号的占位符不报', () => {
  const r = run({ using_exit_node: '正在使用出口节点（%s）' }, { using_exit_node: 'Using exit node (%s)' })
  assert.deepEqual(keysOf(r, 'punctuation'), [])
})

// ── 定稿对齐（concat-rendered / concat-punct / concat-join）──
// 真实事故：rules.json 里明明登记了 main_view_tailnet_hint 的定稿
// 「点击连接加入 <tailnet 名称>」（style 写明「整句不带句末标点」），
// 但全量汉化时凭语感写成了「再次连接以与 <名字> 中的其他设备通信。」，
// check 依旧 0 错误——因为当时只校验了空格形态，没人比对措辞。
// 下面这些用例把「登记了就必须真的是那句话」钉死。
const renderedRules = {
  whitespaceSensitive: [],
  style: { tapAllowlist: {} },
  concatenated: [
    {
      id: 'test_hint',
      parts: [
        { key: 'test_prefix', shape: 'R' },
        { slot: 'name()', label: 'tailnet 名称' },
        { key: 'test_suffix', shape: '', forbidTrailing: ['。', '.'] },
      ],
      rendered: '点击连接加入 <tailnet 名称>',
      style: '整句不带句末标点：prefix 以空格结尾、suffix 为空串。',
    },
  ],
}

test('拼接结果与登记的 rendered 完全一致 → 不报', () => {
  const r = run({ test_prefix: '点击连接加入 ', test_suffix: '' }, {}, { ruleSet: renderedRules })
  assert.deepEqual(keysOf(r, 'concat-rendered'), [])
})

test('措辞被改成另一句话（事故原样）→ 报 concat-rendered', () => {
  const r = run({ test_prefix: '再次连接以与 ', test_suffix: '中的其他设备通信。' }, {}, { ruleSet: renderedRules })
  const hits = keysOf(r, 'concat-rendered')
  assert.deepEqual(hits, ['test_hint'])
  const detail = r.items.find(item => item.code === 'concat-rendered').detail
  assert.ok(detail.includes('点击连接加入 <tailnet 名称>'), '提示里要给出定稿原文：' + detail)
})

test('多处一个空格也算不符 → 报 concat-rendered', () => {
  const r = run({ test_prefix: '点击连接加入  ', test_suffix: '' }, {}, { ruleSet: renderedRules })
  assert.deepEqual(keysOf(r, 'concat-rendered'), ['test_hint'])
})

test('定稿带句末标点、译文却丢掉了 → 报 concat-rendered', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [{ id: 'b', parts: [{ key: 'p', shape: 'R' }, { key: 's' }], rendered: '要报告问题，请 并提供。' }],
  }
  const r = run({ p: '要报告问题，请 ', s: '并提供' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-rendered'), ['b'])
})

test('rendered 用 %s 而 inserted 用 <名称> 时仍能对上（占位符折叠）', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [
      { id: 'c', parts: [{ key: 'p', shape: 'R' }, { slot: 'x()', label: '设备名' }, { key: 's' }], rendered: '正在使用 %s（已连接）' },
    ],
  }
  const r = run({ p: '正在使用 ', s: '（已连接）' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-rendered'), [])
})

test('style 声明不带句末标点、译文补了句号 → 报 concat-punct', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [
      { id: 'd', parts: [{ key: 'p', shape: 'R' }, { key: 's', shape: '' }], rendered: '点击连接加入 <名称> ', style: '整句不带句末标点：prefix 以空格结尾、suffix 为空串。' },
    ],
  }
  // 故意让 rendered 也对不上——pts 与 rendered 会同时报，这里只关心 punct
  const r = run({ p: '点击连接加入 ', s: '。' }, {}, { ruleSet: rules })
  assert.ok(keysOf(r, 'concat-punct').includes('d'), '应报 concat-punct')
})

test('段间没有任何分隔（汉字直接粘汉字）→ 显式声明 requireSeparator 时报 concat-join', () => {
  // 中文正常书写不用空格分词，所以 concat-join 默认关闭（见 lib/review.js）。
  // 只有组上写了 requireSeparator: true 才检查——用于确实需要分隔的场景。
  // 定稿措辞的正确性由 rendered 逐字比对覆盖，不依赖这条。
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [
      {
        id: 'e',
        parts: [{ key: 'p', shape: 'R' }, { key: 's' }],
        requireSeparator: true,
        rendered: '再次连接以与中的其他设备通信。',
      },
    ],
  }
  const r = run({ p: '再次连接以与', s: '中的其他设备通信。' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-join'), ['s'])
})

test('未声明 requireSeparator 时，段间无分隔不报 concat-join（中文默认形态）', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [
      {
        id: 'e',
        parts: [{ key: 'p', shape: 'R' }, { key: 's' }],
        rendered: '如需报告问题，请联系我们的支持团队',
      },
    ],
  }
  const r = run({ p: '如需报告问题，请', s: '联系我们的支持团队' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-join'), [])
})

test('插入位与汉字之间不算粘连（粗体名后不留空格是正常排版）', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [
      {
        id: 'e2',
        parts: [{ key: 'p', shape: 'R' }, { slot: 'name()', label: 'tailnet 名称' }, { key: 's' }],
        rendered: '再次连接以与 <tailnet 名称>中的其他设备通信。',
      },
    ],
  }
  const r = run({ p: '再次连接以与 ', s: '中的其他设备通信。' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-join'), [])
})

test('段间有空格时不算粘连', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [
      { id: 'f', parts: [{ key: 'p', shape: 'R' }, { key: 's' }], rendered: '管理你的设置，请前往 管理控制台' },
    ],
  }
  const r = run({ p: '管理你的设置，请前往 ', s: '管理控制台' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-join'), [])
})

test('段缺译时不报 concat-rendered（交给 missing 规则）', () => {
  const r = run({ test_prefix: '点击连接加入 ' }, {}, { ruleSet: renderedRules })
  assert.deepEqual(keysOf(r, 'concat-rendered'), [])
})

testAsync('真实 rules.json：当前译文与三处登记定稿一致', async () => {
  // 守住「data/rules.json 与 values-zh-rCN 不脱节」，防止改了一边忘了另一边
  const { reviewConcatenated } = await import('../lib/review.js')
  const { loadRuleSet } = await import('../lib/rules.js')
  const { parseStringsXml } = await import('../lib/xml.js')
  const { readFileSync } = await import('node:fs')
  const zh = new Map(
    parseStringsXml(readFileSync('D:/项目/tailscale-android/android/src/main/res/values-zh-rCN/strings.xml', 'utf8'), 'zh').strings
      .map(item => [item.name, item.value]),
  )
  const items = reviewConcatenated(zh, loadRuleSet().concatenated)
  assert.deepEqual(items.map(item => item.code + ':' + item.name), [])
})

test('未声明 forbidTrailing 的段也不受 concat-punct 影响（未登记 style 的组）', () => {
  const rules = {
    whitespaceSensitive: [],
    style: { tapAllowlist: {} },
    concatenated: [{ id: 'g', parts: [{ key: 'p', shape: 'R' }, { key: 's' }], rendered: '甲 ' }],
  }
  const r = run({ p: '甲 ', s: '。' }, {}, { ruleSet: rules })
  assert.deepEqual(keysOf(r, 'concat-punct'), [])
})

test('计数汇总与命中条数一致', () => {
  const r = run({ managed_by_caption: '管理方 - 说明文字', some_string: '这里  有两个空格' },
    { managed_by_caption: 'x', some_string: 'y' })
  assert.equal(r.counts.total, r.items.length)
  assert.equal((r.counts['inner-space'] ?? 0) + (r.counts['double-space'] ?? 0), r.items.length)
})

for (const { name, fn } of pending) {
  try { await fn(); lines.push('PASS ' + name) }
  catch (error) { failures += 1; lines.push('FAIL ' + name + ' :: ' + (error && error.message)) }
}

console.log(lines.join(String.fromCharCode(10)))
console.log(failures === 0 ? 'ALL PASS' : failures + ' FAILED')
if (failures > 0) process.exitCode = 1
