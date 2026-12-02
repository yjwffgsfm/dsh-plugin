/**
 * check：对一份 tailscale-android 检出做汉化体检。全部只读，不写仓库文件。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { parseStringsXml, stringRefs, placeholdersOf } from './xml.js'
import { loadRuleSet, isUntranslatable, forbiddenHits, isWhitespaceSensitive, renderConcatenated } from './rules.js'
import { reviewStrings, HARD_CONCAT_CODES } from './review.js'
import { scanRawForBuildHazards, checkWellFormed } from './harness.js'
import { checkCiTriggers } from './ci.js'

const DEFAULT_RES = 'android/src/main/res'
const BASE_DIR = 'values'
export const ZH_DIR = 'values-zh-rCN'

/**
 * 定位资源目录。
 * @param {string} root
 * @returns {{resDir:string, baseFile:string, zhDir:string, baseDir:string}}
 */
export function locate(root) {
  const resDir = path.join(root, DEFAULT_RES)
  return {
    resDir,
    baseDir: path.join(resDir, BASE_DIR),
    baseFile: path.join(resDir, BASE_DIR, 'strings.xml'),
    zhDir: path.join(resDir, ZH_DIR),
    zhFile: path.join(resDir, ZH_DIR, 'strings.xml'),
  }
}

/**
 * 读文件，不存在返回 null。
 * @param {string} file
 * @returns {string|null}
 */
function readIfExists(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : null
}

/**
 * 解析一个目录下的 strings.xml 与 string-arrays.xml。
 * @param {string} dir
 * @param {string} label
 * @returns {{strings:object[], arrays:object[]}}
 */
export function loadDir(dir, label) {
  const strings = []
  const arrays = []
  for (const fileName of ['strings.xml', 'string-arrays.xml']) {
    const text = readIfExists(path.join(dir, fileName))
    if (text === null) continue
    const parsed = parseStringsXml(text, label + '/' + fileName)
    strings.push(...parsed.strings)
    arrays.push(...parsed.arrays)
  }
  return { strings, arrays }
}

/**
 * 比较占位符。
 * @param {string[]} base
 * @param {string[]} zh
 * @returns {string[]}
 */
function placeholderProblems(base, zh) {
  const problems = []
  const b = [...base].sort().join('|')
  const z = [...zh].sort().join('|')
  if (base.length !== zh.length || b !== z) {
    problems.push('占位符不一致：英文 [' + (base.join(',') || '无') + '] / 中文 [' + (zh.join(',') || '无') + ']')
  }
  return problems
}

/**
 * 首尾空白形态。
 * @param {string} value
 * @returns {string}
 */
function blankShape(value) {
  const left = value.startsWith(' ') ? 'L' : ''
  const right = value.endsWith(' ') ? 'R' : ''
  return left + right === '' ? '-' : left + right
}

/**
 * 跑一次体检。
 * @param {string} root
 * @param {{includeUntranslated?:boolean}} options
 * @returns {object}
 */
export function checkTree(root, options = {}) {
  const located = locate(root)
  const ruleSet = loadRuleSet()
  const baseText = readIfExists(located.baseFile)
  if (baseText === null) {
    return { status: 'error', root, summary: '找不到英文资源：' + DEFAULT_RES + '/values/strings.xml', counts: emptyCounts(), coverage: 0, phrases: [], findings: [], warnings: [] }
  }
  const base = loadDir(located.baseDir, 'values')
  const zh = loadDir(located.zhDir, ZH_DIR)
  const findings = []
  const warnings = []

  const baseByName = new Map(base.strings.map(item => [item.name, item]))
  const zhByName = new Map()
  const seen = new Set()
  for (const item of zh.strings) {
    if (seen.has(item.name)) {
      findings.push({ severity: 'error', code: 'duplicate', name: item.name, file: item.file, line: item.line, detail: '同名条目重复定义，AAPT 会报资源重复', english: '', chinese: item.value })
    }
    seen.add(item.name)
    zhByName.set(item.name, item)
  }

  const translatable = base.strings.filter(item => item.translatable)
  const missing = translatable.filter(item => !zhByName.has(item.name))
  const extras = zh.strings.filter(item => !baseByName.has(item.name))

  for (const item of translatable) {
    const translated = zhByName.get(item.name)
    if (translated === undefined) {
      if (options.includeUntranslated === true) {
        findings.push({ severity: 'info', code: 'missing', name: item.name, file: item.file, line: item.line, detail: '未翻译（会回退英文）', english: item.value, chinese: '' })
      }
      continue
    }
    for (const problem of placeholderProblems(placeholdersOf(item.value), placeholdersOf(translated.value))) {
      findings.push({ severity: 'error', code: 'placeholder', name: item.name, file: translated.file, line: translated.line, detail: problem, english: item.value, chinese: translated.value })
    }
    if (isWhitespaceSensitive(item.name) && blankShape(item.value) !== blankShape(translated.value)) {
      findings.push({ severity: 'error', code: 'whitespace', name: item.name, file: translated.file, line: translated.line, detail: '首尾空格不一致：英文 ' + blankShape(item.value) + ' / 中文 ' + blankShape(translated.value), english: item.value, chinese: translated.value })
    }
    for (const rule of forbiddenHits(translated.value)) {
      findings.push({ severity: 'warn', code: 'forbidden', name: item.name, file: translated.file, line: translated.line, detail: '出现禁用译法「' + rule.zh + '」：' + rule.why, english: item.value, chinese: translated.value })
    }
    // 原文用实体表示的特殊字符（如 & 或 &#160;）如果译文里真的需要，就必须保留实体；
    // 但如果译文本身不含该字符（例如整句重写），就不算问题——所以比较反转义后的文本。
    const specials = ['&', '\u00a0'].filter(ch => item.value.includes(ch))

    if (specials.includes('\u00a0') && !translated.value.includes('\u00a0')) {
      findings.push({ severity: 'warn', code: 'entity', name: item.name, file: translated.file, line: translated.line, detail: '原文含不换行空格 &#160;，译文没有保留（拼接处可能少一个空格）', english: item.raw, chinese: translated.raw })
    }
    // 构建期硬伤：字面量 < / >、未转义 ' 与 &、被 Android 吃掉的裸首尾空格。
    // 这些不在「占位符/空格」逻辑覆盖范围内，但每一条都能让构建直接失败。
    for (const hazard of scanRawForBuildHazards(translated.raw)) {
      // apostrophe / ampersand 下面已有更细的报法，避免同一问题报两遍
      if (hazard.code === 'apostrophe' || hazard.code === 'ampersand') continue
      findings.push({ severity: hazard.severity, code: hazard.code, name: item.name, file: translated.file, line: translated.line, detail: hazard.detail, english: item.raw, chinese: translated.raw })
    }
    // 去掉所有合法实体后再看是否还有裸露的 &（&#160; 这类实体解码后也是 & 开头，必须排除）
    const withoutEntities = translated.raw.replace(/&(?:amp|lt|gt|quot|#\d+);/g, '')
    if (withoutEntities.includes('&')) {
      findings.push({ severity: 'error', code: 'entity', name: item.name, file: translated.file, line: translated.line, detail: '译文含未转义的 &（需写成 &amp;）', english: item.raw, chinese: translated.raw })
    }
    if (/(^|[^\\])'/.test(translated.raw)) {
      findings.push({ severity: 'error', code: 'apostrophe', name: item.name, file: translated.file, line: translated.line, detail: '出现未转义的单引号，Android 资源解析会报错', english: item.raw, chinese: translated.raw })
    }
    if (/&(?!amp;|lt;|gt;|quot;|#\d+;)/.test(translated.raw)) {
      findings.push({ severity: 'error', code: 'ampersand', name: item.name, file: translated.file, line: translated.line, detail: '出现未转义的 &，需写成 &amp;', english: item.raw, chinese: translated.raw })
    }
  }
  for (const item of extras) {
    findings.push({ severity: 'error', code: 'extra', name: item.name, file: item.file, line: item.line, detail: '中文文件里有英文文件不存在的 key', english: '', chinese: item.value })
  }
  for (const item of zh.strings) {
    if (isUntranslatable(item.name) && !translatable.some(t => t.name === item.name)) {
      // app_name 不译：中文目录里不应再放一份内容相同的覆盖文件。
      if (item.name === 'app_name') {
        findings.push({ severity: 'warn', code: 'app_name-override', name: item.name, file: item.file, line: item.line, detail: '应用名不汉化：values-zh-rCN 下不需要 app_name 覆盖文件（values/ 里已标 translatable="false"，会回退默认值 Tailscale）', english: '', chinese: item.value })
        continue
      }
      if (item.name === 'auth_key_placeholder') continue
      findings.push({ severity: 'warn', code: 'untranslatable', name: item.name, file: item.file, line: item.line, detail: '该 key 属于不译清单，中文文件里通常不需要', english: '', chinese: item.value })
    }
  }

  // 代码引用到的 key 必须在中文目录里存在。
  // Android 资源系统在中文缺失时静默回退英文，不报错也不警告，界面变成中英混排。
  // suffix 这类「中文要它存在但值为空」的 key 最容易踩：删掉整条会让英文后缀复活。
  if (existsSync(located.zhDir)) {
    for (const name of ruleSet.requiredKeys ?? []) {
      if (!zhByName.has(name)) {
        findings.push({
          severity: 'error',
          code: 'required-key-missing',
          name,
          file: ZH_DIR + '/strings.xml',
          line: 0,
          detail: '代码引用到了这个 key，中文目录里必须保留该条目（值可以为空串），否则会静默回退英文，界面变成中英混排',
          english: '',
          chinese: '',
        })
      }
    }
    for (const name of ruleSet.requiredKeys ?? []) {
      const item = zhByName.get(name)
      if (item === undefined) continue
      // 空串要求真正为空：' ' 或 &#160; 会被解析成可见空白。
      if (typeof item.value === 'string' && item.value.length > 0 && item.value.trim() === '' && item.value !== '') {
        findings.push({
          severity: 'error',
          code: 'required-key-blank',
          name,
          file: item.file,
          line: item.line,
          detail: '这个 key 在定稿里是空串，但当前值含空白字符（会被解析成可见空档）。写成 <string name="..."></string>',
          english: '',
          chinese: item.value,
        })
      }
    }
  }

  const baseArrayByName = new Map(base.arrays.map(item => [item.name, item]))
  const zhArrayByName = new Map(zh.arrays.map(item => [item.name, item]))
  for (const array of base.arrays) {
    if (!array.translatable) continue
    const translated = zhArrayByName.get(array.name)
    if (translated === undefined) {
      findings.push({ severity: 'warn', code: 'array-missing', name: array.name, file: 'values/string-arrays.xml', line: array.line, detail: '数组未翻译，会回退英文', english: String(array.items.length) + ' 项', chinese: '' })
      continue
    }
    if (array.items.length !== translated.items.length) {
      findings.push({ severity: 'error', code: 'array-length', name: array.name, file: translated.file, line: translated.line, detail: '条目数不同：英文 ' + array.items.length + ' / 中文 ' + translated.items.length, english: '', chinese: '' })
    }
  }
  for (const array of zh.arrays) {
    if (!baseArrayByName.has(array.name)) {
      findings.push({ severity: 'warn', code: 'array-extra', name: array.name, file: array.file, line: array.line, detail: '英文文件里没有这个数组', english: '', chinese: '' })
    }
    // 数组条目走同一套 AAPT2 解析，字面量 < 与裸引号一样会炸
    for (const entry of array.items) {
      for (const hazard of scanRawForBuildHazards(entry.raw)) {
        if (hazard.code === 'apostrophe' || hazard.code === 'ampersand') continue
        findings.push({ severity: hazard.severity, code: hazard.code, name: array.name + '[' + (entry.value || '空') + ']', file: array.file, line: entry.line, detail: hazard.detail, english: '', chinese: entry.raw })
      }
    }
  }

  // 文件级良构性：落盘后如果 XML 本身就坏了，AAPT2 只会甩一行 at line N，定位极慢。
  for (const rel of [ZH_DIR + '/strings.xml', ZH_DIR + '/string-arrays.xml']) {
    const full = path.join(located.zhDir, path.basename(rel))
    const text = readIfExists(full)
    if (text === null) continue
    const wellFormed = checkWellFormed(text)
    if (!wellFormed.ok) {
      findings.push({ severity: 'error', code: 'xml', name: path.basename(rel), file: rel, line: 0, detail: '不是良构 XML：' + wellFormed.detail, english: '', chinese: '' })
    }
  }

  // 资源目录里的非法文件：AAPT2 会扫描 res/values-*/ 下的每个文件，
  // 名字不以 .xml 结尾就报 "The file name must end with .xml"，
  // packageDebugResources 直接失败（典型元凶是写盘工具遗留的 strings.xml.bak-<时间>）。
  // 这一条能在本机就拦住「要推上去构建才发现挂」的情况。
  {
    const resDir = path.join(located.zhDir, '..')
    const stray = []
    const walk = dir => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.isFile() && !entry.name.endsWith('.xml')) stray.push(full)
      }
    }
    if (existsSync(resDir)) walk(path.resolve(resDir))
    // 图片类资源本来就不以 .xml 结尾，只报会出现在 values-* 里、会被当资源解析的那种
    const resourceBinary = /\.(png|jpg|jpeg|webp|gif|9\.png|ttf|otf|xml)$/i
    const suspicious = stray.filter(full => !resourceBinary.test(path.basename(full)))
    for (const full of suspicious) {
      const rel = path.relative(root, full).split(path.sep).join('/')
      findings.push({
        severity: 'error',
        code: 'stray-resource-file',
        name: path.basename(full),
        file: rel,
        line: 0,
        detail: '资源目录里有不以下 .xml 结尾的文件，AAPT2 会报 "The file name must end with .xml" 并让 packageDebugResources 失败；删除它（备份应放在 .zh-cn-backup/ 而不是 res/ 里）',
        english: '',
        chinese: '',
      })
    }
  }

  const mdmFile = path.join(root, ruleSet.mdms.manifest)
  let mdmRefs = 0
  let mdmMissing = 0
  if (existsSync(mdmFile)) {
    const refs = [...new Set(stringRefs(readFileSync(mdmFile, 'utf8')))]
    mdmRefs = refs.length
    for (const name of refs) {
      if (!zhByName.has(name)) {
        mdmMissing += 1
        findings.push({ severity: 'warn', code: 'mdm', name, file: ruleSet.mdms.manifest, line: 0, detail: 'MDM 应用限制界面会显示这条，但中文资源里没有', english: '', chinese: '' })
      }
    }
  } else {
    warnings.push('未找到 ' + ruleSet.mdms.manifest + '，跳过 MDM 覆盖检查')
  }

  if (existsSync(located.resDir)) {
    const others = readdirSync(located.resDir)
      .filter(name => name.startsWith('values') && name !== BASE_DIR && name !== ZH_DIR)
      .filter(name => {
        const full = path.join(located.resDir, name)
        return statSync(full).isDirectory() && existsSync(path.join(full, 'strings.xml'))
      })
    if (others.length > 0) warnings.push('除 ' + ZH_DIR + ' 外还有这些目录带 strings.xml：' + others.join(', ') + '，确认不是误提交的整份默认值')
  }

  // 按规则拼出「界面上实际显示成什么」，方便核对整句语气
  const values = new Map()
  for (const item of zh.strings) values.set(item.name, item.value)
  for (const item of base.strings) if (!values.has(item.name)) values.set(item.name, item.value)
  const phrases = renderConcatenated(values, ruleSet.concatenated)

  // 文案复核：管「读起来对不对」，与上面「能不能编译」互补
  const zhValues = new Map(zh.strings.map(item => [item.name, item.value]))
  const baseValues = new Map(base.strings.map(item => [item.name, item.value]))
  // 原始（未反转义）形态里以 &#160; 收尾的条目：它本身就是末尾留白，
  // 反转义后 trim 会丢掉，所以要从 raw 判断。
  // 注意：解析器已经把 &#160; 反转义成 U+00A0，raw 里看到的是真实不可见字符，
  // 不是实体文本，所以这里要判断 U+00A0 而不是匹配 "&#160;" 字面量。
  const zhNbspTail = new Set()
  for (const item of zh.strings) {
    if (item.raw.endsWith('\u00a0') || /&(?:#160|#xa0|nbsp);$/i.test(item.raw)) zhNbspTail.add(item.name)
  }
  const review = reviewStrings({
    zhValues,
    baseValues,
    zhEndsWithNbsp: name => zhNbspTail.has(name),
  })
  // 定稿类偏差（措辞与登记不符、补回句末标点、段间无分隔）直接算 error：
  // 它们是用户点名过的界面文案，不是风格偏好，check 必须红，不能只当提醒。
  // 其余 review 项（术语、标点、措辞统一…）仍只作提示。
  for (const item of review.items) {
    if (!HARD_CONCAT_CODES.includes(item.code)) continue
    findings.push({
      severity: 'error',
      code: item.code,
      name: item.name,
      file: ZH_DIR + '/strings.xml',
      line: 0,
      detail: item.detail,
      english: '',
      chinese: item.chinese,
    })
  }

  // CI 触发链路：tag 推送能否真的拉起构建。
  // 不参与 status（属发版配置而非汉化正确性），但必须呈现——
  // 触发器缺失时 Actions 完全静默，不会有任何报错提示。
  const ci = checkCiTriggers(root, { tag: options.tag })

  const errors = findings.filter(item => item.severity === 'error')
  const warns = findings.filter(item => item.severity === 'warn')
  const translatedCount = translatable.length - missing.length
  const coverage = translatable.length === 0 ? 100 : Number(((translatedCount / translatable.length) * 100).toFixed(1))
  const parts = [
    '英文可译 ' + translatable.length + ' 条，已译 ' + translatedCount + ' 条（覆盖率 ' + coverage + '%）',
    '错误 ' + errors.length + ' 项，警告 ' + warns.length + ' 项',
  ]
  if (review.items.length > 0) parts.push('文案复核 ' + review.items.length + ' 条')
  if (ci.items.length > 0) parts.push('CI 触发风险 ' + ci.items.length + ' 条')
  if (mdmRefs > 0) parts.push('MDM 引用 ' + mdmRefs + ' 处，缺中文 ' + mdmMissing + ' 处')

  return {
    status: errors.length === 0 ? 'ok' : 'invalid',
    root,
    summary: parts.join('；'),
    counts: {
      translatable: translatable.length,
      translated: translatedCount,
      missing: missing.length,
      extra: extras.length,
      errors: errors.length,
      warnings: warns.length,
      mdmRefs,
      mdmMissing,
    },
    coverage,
    phrases,
    findings,
    warnings,
    review: review.items,
    reviewCounts: review.counts,
    ci: ci.items,
    ciCounts: ci.counts,
  }
}

/**
 * 空计数。
 * @returns {object}
 */
function emptyCounts() {
  return { translatable: 0, translated: 0, missing: 0, extra: 0, errors: 0, warnings: 0, mdmRefs: 0, mdmMissing: 0 }
}
