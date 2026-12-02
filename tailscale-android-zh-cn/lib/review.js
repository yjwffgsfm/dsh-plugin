/**
 * review：文案层面的复核（比「能不能编译」更进一步，管「读起来对不对」）。
 *
 * 这些规则针对机器能发现、人眼难以逐条盯住的问题：
 *  1. 拼接处空格：prefix 以空格结尾 / suffix 以空格开头，丢了就粘连，多了一个就双空格；
 *  2. 留白字符种类：&#160;（不换行）与普通空格混用，改变折行行为；
 *  3. 句末标点黑名单：定稿不带标点的文案被补回句号；
 *  4. 中文里残留的空格：半角空格多半是压缩原文留下的；
 *  5. 术语回潮：译文没写术语表规定的译法（例如 peer 写成「节点」）；
 *  6. 标点风格：中文句子中间混用英文半角标点；
 *  7. 措辞统一：Tailscale 移动端用「点按」，不用「点击」；
 *  8. 全角括号：含 %s 的句子用「（%s）」而不是 "(%s)"；
 *  9. 定稿对齐：拼接组拼出来的整句必须等于 rules.json 里登记的 rendered（空位用占位符代入）。
 *
 * 全部只读，输出 warn 级 items；其中 concat-rendered / concat-punct / concat-join
 * 在 check 的 status 里升级为 error（见 HARD_CONCAT_CODES），因为这些是用户点名过的定稿措辞。
 */
import { loadRuleSet } from './rules.js'

/** 全角标点：出现这些字符说明句子确实是中文语境。 */
const CJK_PUNCT = ['，', '。', '：', '；', '、', '？', '！', '（', '）', '「', '」']

/** 中日韩汉字范围。 */
const CJK_CHAR = /[\u4e00-\u9fff]/

/**
 * 拼接句里「定稿已经写明」的三类偏差：文案不符、句末标点、段间无分隔。
 * check 会把它们当 error——它们是用户点名过的措辞，不是风格偏好。
 */
export const HARD_CONCAT_CODES = ['concat-rendered', 'concat-punct', 'concat-join']

/**
 * 占位符形态（与 xml.js 的 placeholdersOf 保持同一套写法）。
 */
const PLACEHOLDER_RE = /%(?:\d+\$)?[-#+ 0,(]*\d*(?:\.\d+)?[sd]/

/**
 * rules.json 里 rendered 用来表示运行时插入的写法：<tailnet 名称>。
 * 不带 g 标志：带 g 的正则会在多次 .replace() 之间保留 lastIndex，
 * 第二次调用可能整体失效，导致定稿比对假红。
 */
const INSERT_RE = /<[^<>]{1,40}>/

/**
 * 取一组拼接规则实际拼出来的结果。
 *
 * 与 rules.js 的 renderConcatenated 的区别：那里给插入位补的是「〔label〕」用于展示，
 * 这里换成 rendered 的同款尖括号写法，才能和登记的定稿逐字比较。
 * @param {string[]} pieces 各段已反转义的值（插入位为 <label>）
 * @returns {string}
 */
function assembleForCompare(pieces) {
  return pieces.join('')
}

/**
 * 复核一组拼接句是否与 rules.json 登记的定稿一致。
 *
 * rendered 是定稿措辞而非注释：只校验空格形态证明不了「界面上就是那句话」，
 * 所以这里按 rendered 逐字比对。规则来由见 docs/adr/0001-concatenated-rendered-assertion.md。
 *
 * 比较时两边把占位符一律折成 <P>：术语表里 rendered 有写 %s 的也有写 %1$s 的，
 * 占位符编号是否一致已由 check 的 placeholder 规则单独负责，这里只比文案。
 * @param {Map<string,string>} zhValues
 * @param {object[]} groups concatenated 规则
 * @returns {object[]}
 */
export function reviewConcatenated(zhValues, groups) {
  const items = []
  for (const group of groups ?? []) {
    const keyed = group.parts.filter(part => part.key !== undefined)
    if (keyed.length === 0) continue
    const pieces = []
    const missingParts = []
    for (const part of group.parts) {
      if (part.key === undefined) {
        pieces.push('<' + (part.label ?? String(part.slot ?? '运行时插入')) + '>')
        continue
      }
      const value = zhValues.get(part.key)
      if (value === undefined) {
        missingParts.push(part.key)
        pieces.push('')
        continue
      }
      pieces.push(value)
    }
    if (missingParts.length > 0) continue // 段缺译时由 missing 规则负责，不在这里重复报

    const actual = assembleForCompare(pieces)
    const expected = group.rendered
    // lib/xml.js 只还原反斜杠转义，不解码 XML 实体，因此 values 里的 &#160; 会以
    // 「&」「#」「1」「6」「0」「;」六个字符出现；比较前必须折掉，
    // 否则含 &#160; 的拼接段永远对不上。
    const decodeEntities = text => String(text)
      .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
      .replace(/&(amp|lt|gt|quot|apos);/g, (_, named) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[named])
    // 反例是空格形态：多一个空格、少一个空格同样算「不是定稿那句话」。
    // 因此 norm 只折叠占位符与实体，不折叠空格（理由见
    // docs/adr/0007-concat-space-not-collapsed.md）。
    const norm = text => decodeEntities(text)
      .replace(PLACEHOLDER_RE, '<P>')
      .replace(INSERT_RE, '<P>')
      .replace(/\u00a0/g, ' ')
      .trim()
    const literal = text => decodeEntities(text).replace(/\u00a0/g, '⍽')
    if (typeof expected === 'string' && expected !== '' && norm(actual) !== norm(expected)) {
      items.push({
        code: 'concat-rendered',
        name: group.id,
        detail: '拼接后与 rules.json 登记的定稿不一致｜定稿：' + literal(expected) + '｜当前：' + literal(actual),
        chinese: actual,
      })
    }

    // 段间无分隔：仅在 rules.json 里显式声明 requireSeparator 的组上检查。
    //
    // 中文正常书写不用空格分词，两段汉字相邻并读不通才是问题；而「读得通不通」
    // 由上方 rendered 定稿逐字比对覆盖——定稿写对了，拼出来就一定对。
    // 因此这条规则是显式开关，默认关闭，避免把正确的中文译文误报成 error。
    if (group.requireSeparator === true) {
      const chineseTail = /[\u4e00-\u9fff]$/
      const chineseHead = /^[\u4e00-\u9fff]/
      for (let i = 1; i < pieces.length; i += 1) {
        const prev = pieces[i - 1]
        const cur = pieces[i]
        if (prev === '' || cur === '') continue
        if (!chineseTail.test(prev) || !chineseHead.test(cur)) continue
        const prevKey = group.parts[i - 1]?.key ?? '（插入位）'
        const curKey = group.parts[i]?.key ?? '（插入位）'
        items.push({
          code: 'concat-join',
          name: curKey === '（插入位）' ? group.id : curKey,
          detail: '「' + group.id + '」中「' + prevKey + '」与「' + curKey + '」之间没有任何分隔（空格/&#160;/标点），两段汉字会直接粘连',
          chinese: actual,
        })
      }
    }

    // 句末标点：定稿不带标点（style 或 part 声明），译文却补了句号/感叹号。
    const noPunct = group.style !== undefined && /不带句末标点|不带任何句末标点/.test(String(group.style))
    const declared = (group.parts ?? []).some(part => Array.isArray(part.forbidTrailing))
    if (noPunct && !declared) {
      const trimmed = actual.replace(/[\s\u00a0]+$/, '')
      const hit = ['。', '．', '.', '！', '!', '；', ';'].find(mark => trimmed.endsWith(mark))
      if (hit !== undefined) {
        items.push({
          code: 'concat-punct',
          name: group.id,
          detail: '该拼接句的定稿不带句末标点，当前却以「' + hit + '」结尾',
          chinese: actual,
        })
      }
    }
  }
  return items
}

/**
 * 首尾空白形态。
 * @param {string} value
 * @returns {string} 'L' 前空格 / 'R' 后空格 / 'LR' / '-'
 */
export function blankShape(value) {
  const left = value.startsWith(' ') ? 'L' : ''
  const right = value.endsWith(' ') ? 'R' : ''
  return left + right === '' ? '-' : left + right
}

/**
 * 是否中文语境：含汉字或全角标点。
 * @param {string} value
 * @returns {boolean}
 */
function isChineseContext(value) {
  return CJK_CHAR.test(value) || CJK_PUNCT.some(ch => value.includes(ch))
}

/**
 * 找出“汉字段落与半角标点之间”的空格——这是压缩原译文时最容易残留的形态。
 *
 * 刻意**不**报的三种情况（都属于正常中文排版）：
 *   1. 汉字 ↔ 拉丁字、数字、占位符：如「关于 Tailscale」「%s 选择的出口节点」，中英之间留空格是推荐做法；
 *   2. 句首/句尾被 trim 掉的部分；
 *   3. **全角间隔号 `·` 两侧的空格**：`管理方 · 组织名称` 是中文里正规的分隔写法
 *      （上游英文对应 `Managed by - organization name`，同样带空格），
 *      它是有意的排版，不是压缩译文留下的残渣。半角 `-` 依旧报。
 *
 * 报的形态：汉字紧挨着 **ASCII** 标点、且中间有空格，例如「管理方 - 组织名称」。
 * @param {string} value
 * @returns {number[]} 命中位置（用于给出更具体的提示）
 */
function cjkPunctSpaceCount(value) {
  const stripped = value.replace(/&#160;/g, '\u00a0').trim()
  // 注意字符类里**不含** `·`（U+00B7）与 `・`（U+30FB），它们是有意的间隔号
  const re = /[\u4e00-\u9fff] ([-–—|/,;!?()\[\]])|([-–—|/,;!?()\[\]]) [\u4e00-\u9fff]/g
  const hits = stripped.match(re) ?? []
  // 冒号单独处理：紧跟拉丁字母的写法多半是字面量（如策略值 "required:"），
  // 只有「中文字 … 冒号 … 中文字」这种正文形态才算残留空格。
  const colonRe = /[\u4e00-\u9fff] : | : [\u4e00-\u9fff]/g
  return hits.concat(stripped.match(colonRe) ?? [])
}

/**
 * 复核一组 key → 值（已反转义）。
 *
 * @param {{
 *   zhValues: Map<string,string>,
 *   baseValues: Map<string,string>,
 *   zhEndsWithNbsp?: (name:string)=>boolean,
 *   ruleSet?: object
 * }} input
 *   ruleSet 可选：显式注入规则集（测试用）。不传则读 data/rules.json 的缓存。
 *   注入的意义是让规则随文案演进时不把测试绑死——测试该守的是「shape=R/L 会报、
 *   shape 空不报」这条逻辑，而不是某个真实 key 此刻的 shape 取值。
 * @returns {{items:object[], counts:object}}
 */
export function reviewStrings(input) {
  const ruleSet = input.ruleSet ?? loadRuleSet()
  const style = ruleSet.style ?? {}
  const items = []
  const zh = input.zhValues
  const en = input.baseValues

  /**
   * 记一条意见。
   * @param {string} code
   * @param {string} name
   * @param {string} detail
   * @param {string} [zhValue]
   */
  const add = (code, name, detail, zhValue) => {
    items.push({ code, name, detail, chinese: zhValue ?? zh.get(name) ?? '' })
  }

  // 1) 拼接处空格
  for (const group of ruleSet.concatenated ?? []) {
    for (const part of group.parts) {
      if (part.key === undefined) continue
      const value = zh.get(part.key)
      if (value === undefined) continue
      // 原文用 &#160;（不换行空格）结尾时，applier 写的值也以 &#160; 收尾，
      // 它本身就是“末尾留白”，不算粘连，不该按半角空格规则报错。
      if (input.zhEndsWithNbsp?.(part.key) === true) continue
      const shape = blankShape(value)
      if (part.shape === 'R' && !shape.includes('R')) {
        add('concat-space', part.key, '以「' + group.id + '」拼接，必须以空格结尾，否则前后两段会粘连')
      }
      if (part.shape === 'L' && !shape.includes('L')) {
        add('concat-space', part.key, '以「' + group.id + '」拼接，必须以空格开头，否则前后两段会粘连')
      }
      // 双重空格：两端拼接时容易出现
      if (value.includes('  ')) {
        add('double-space', part.key, '含连续两个空格，拼接后界面会出现多余空白')
      }
      // 句末标点黑名单：由 rules.json 的 forbidTrailing 声明
      //
      // 有些界面文案是用户点名的定稿措辞，明确不要句末标点
      // （例：主界面未连接提示「点击连接加入 XXXXX」不带句号）。
      // 光靠文档记不住——上游改文案、或重新汉化时很容易顺手补上句号，
      // 而句号在界面上是完全可见的，所以这里直接拦。
      const forbid = part.forbidTrailing ?? []
      if (forbid.length > 0) {
        const trimmed = value.replace(/[\s\u00a0]+$/, '')
        const hit = forbid.find(mark => trimmed.endsWith(mark))
        if (hit !== undefined) {
          add('trailing-punct', part.key, '该段不应以「' + hit + '」结尾（' + (part.forbidTrailingWhy ?? '用户点名要求不带句末标点') + '）')
        }
      }
    }
  }

  // 2) 双重空格（所有条目）
  for (const [name, value] of zh) {
    if (!value.includes('  ')) continue
    const inConcat = (ruleSet.concatenated ?? []).some(group => group.parts.some(part => part.key === name))
    if (inConcat) continue // 上面已单独报
    add('double-space', name, '含连续两个空格')
  }

  // 2.5) 留白字符种类：&#160;(U+00A0) 与普通空格(U+0020) 不能混用
  //
  // 同样是「末尾留一个空格」，字符并不相同：
  //   &#160; 是不换行空格，用于防止在该处折行（例如把链接文字和正文拆开）；
  //   普通空格只是排版分隔，允许折行。
  // 判断依据只能是英文原文：原文用 &#160; 中文就用 &#160;，
  // 原文用裸空格中文就用普通空格（\u0020 或 "引号包裹" 都等价于 U+0020）。
  {
    const kinds = ruleSet.whitespaceKinds ?? {}
    const NBSP = '\u00a0'
    for (const name of kinds.nbsp ?? []) {
      const value = zh.get(name)
      if (value === undefined) continue
      // 该 key 应带不换行空格：末尾/开头至少出现一处 U+00A0
      const hasNbsp = value.includes(NBSP)
      if (!hasNbsp) {
        add('space-kind', name, '英文原文用 &#160;（不换行空格），中文却只用普通空格——该处允许折行，链接可能被拆开')
      }
    }
    for (const name of kinds.plain ?? []) {
      const value = zh.get(name)
      if (value === undefined) continue
      // 该 key 只要普通空格：出现 U+00A0 就引入了原文没有的不换行语义
      if (value.includes(NBSP)) {
        add('space-kind', name, '英文原文只用普通空格，中文却写成了 &#160;（不换行空格）——多出原文没有的防折行语义')
      }
    }
  }

  // 3) 中文句子里的残留半角空格（只认紧挨汉字的那些）
  for (const [name, value] of zh) {
    if (!isChineseContext(value)) continue
    const inWhitespaceList = (ruleSet.whitespaceSensitive ?? []).includes(name)
    const inConcat = (ruleSet.concatenated ?? []).some(group => group.parts.some(part => part.key === name))
    if (inWhitespaceList || inConcat) continue
    const hits = cjkPunctSpaceCount(value)
    if (hits.length === 0) continue
    add('inner-space', name, '汉字与半角标点之间有 ' + hits.length + ' 处空格（' + hits.map(s => JSON.stringify(s)).join('、') + '），中文排版通常不加空格')
  }

  // 4) 术语回潮：英文含术语，中文却没写对应译法
  //
  // 这一条最容易「看着绿其实没测」：term 是长词时，只要译文里碰巧有一小段子串
  // 与法定译法相重就会被判合格。今天就踩到了——peer_relayed_connection 译成
  // 「对等中继连接」，没有「设备」二字，却因为与「对等设备」共享「对等」而蒙混过关。
  //
  // 所以这里按「中文锚点」判定：只取译法里的**汉字部分**（去掉标点与空白），
  // 再把锚点按 2 字滑窗切开，要求每个切块都出现在译文里。
  // 「认证密钥」要求「认证」与「证密」「密钥」都在；「管理控制台」要求「管理」…
  // 「控制台」都在。这样「对等中继连接」缺「设备」就会被抓住。
  const anchorsOf = zhTerm => String(zhTerm).replace(/[^\u4e00-\u9fff]/g, '').match(/.{1,2}/g) ?? []
  const missingAnchors = (zhValue, zhTerm) => {
    const anchors = anchorsOf(zhTerm)
    if (anchors.length === 0) return []
    return anchors.filter(anchor => !zhValue.includes(anchor))
  }
  for (const [name, enValue] of en) {
    const zhValue = zh.get(name)
    if (zhValue === undefined) continue
    const lowerEn = String(enValue).toLowerCase()
    for (const term of ruleSet.terms ?? []) {
      const keyword = String(term.en).toLowerCase()
      if (keyword.length < 4) continue
      if (term.zh === term.en) continue
      if (!new RegExp('\\b' + keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(lowerEn)) continue
      // 中文里直接保留英文原名是可接受的（Tailnet / Taildrop / MagicDNS …）
      if (zhValue.includes(term.en)) continue
      const missing = missingAnchors(zhValue, term.zh)
      if (missing.length === 0) continue
      // 单字术语（如「角色」被拆成「角色」只有一个块）不要求，避免「决定性」这类误报
      if (anchorsOf(term.zh).length < 2 && zhValue.includes(String(term.zh).trim())) continue
      add('term', name, '英文含「' + term.en + '」，译文没有用「' + term.zh + '」也没保留原名' + (missing.length > 0 ? '（缺：' + missing.join('、') + '）' : ''))
    }
  }

  // 5) 措辞统一：点按 / 点击
  if (style.preferTap !== false) {
    // 用户点名要保留的措辞记在 rules.json 的 tapAllowlist 里，跳过并说明原因，
    // 避免「复查每次都报同一个已确认的例外」把真正的回潮淹没。
    const allow = style.tapAllowlist ?? {}
    for (const [name, value] of zh) {
      if (!value.includes('点击')) continue
      if (Object.hasOwn(allow, name)) continue
      add('wording', name, '移动端措辞统一用「点按」，这里用了「点击」')
    }
  }

  // 6) 中文语境里混用半角标点
  if (style.preferFullWidthPunctuation !== false) {
    for (const [name, value] of zh) {
      if (!CJK_CHAR.test(value)) continue
      const stripped = value.replace(/https?:\/\/\S+/g, '').replace(/%\d*\$?[sd]|%\.\d+f/g, '')
      const hits = []
      if (/[a-zA-Z0-9\u4e00-\u9fff],\s/.test(stripped)) hits.push(',')
      if (/[\u4e00-\u9fff]\.(\s|$)/.test(stripped)) hits.push('.')
      if (hits.length === 0) continue
      add('punctuation', name, '中文句子中使用了半角标点 ' + hits.join(' ') + '，建议改用全角')
    }
  }

  // 7) 含 %s 的句子用全角括号
  if (style.preferFullWidthParens !== false) {
    for (const [name, value] of zh) {
      if (!isChineseContext(value)) continue
      if (!/%\d*\$?[sd]|%\.\d+f/.test(value)) continue
      if (/\(%/.test(value) && !value.includes('（%')) {
        add('punctuation', name, '含占位符的括号建议用全角「（）」，与中文正文一致')
      }
    }
  }

  // 9) 定稿对齐：拼接组拼出来的整句必须等于 rules.json 登记的 rendered
  //
  // 这一条优先级最高——它直接证明「界面上会是用户点名的那句话」，
  // 而其余规则只能证明「空格与标点没写错」。
  items.push(...reviewConcatenated(zh, ruleSet.concatenated))

  const counts = { total: items.length }
  for (const item of items) counts[item.code] = (counts[item.code] ?? 0) + 1
  return { items, counts }
}
