/**
 * 校验：扫描之后的复查。检查残留英文、中文标点/文风、禁用译法、
 * 危险串是否被误翻、被改动的英文是否仍被测试引用、以及「整文件没有中文」的界面文件。
 */
import { readdir, readFile } from 'node:fs/promises'
import * as path from 'node:path'
import { analyze, positionOf } from './lexer.js'
import { listSourceFiles, scanTree } from './scanner.js'
import { forbiddenHits, looksLikeUtilityList } from './rules.js'

const CJK = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
const HALF_WIDTH_PUNCT_IN_CHINESE = /[\u4e00-\u9fff][,;:?!]|[,;:?!][\u4e00-\u9fff]/
const SPACING_ISSUE = /[\u4e00-\u9fff][A-Za-z0-9]|[A-Za-z0-9][\u4e00-\u9fff]/

/**
 * 逐文件读文本。
 * @param {string} root
 * @param {string} file
 * @returns {Promise<{text:string}|null>}
 */
async function readText(root, file) {
  try {
    const buffer = await readFile(path.join(root, file))
    const text = buffer.toString('utf8')
    if (text.includes('\uFFFD')) return null
    return { text }
  } catch {
    return null
  }
}

/**
 * 收集所有中文文案位置（含 JSX 属性、字符串、模板）。
 * @param {string} text
 * @param {string} file
 * @returns {{line:number, column:number, value:string}[]}
 */
function chineseLiterals(text) {
  const analysis = analyze(text)
  const out = []
  for (const token of analysis.tokens) {
    if (token.kind !== 'string' && token.kind !== 'template') continue
    const value = token.value
    if (!CJK.test(value)) continue
    const pos = positionOf(analysis, token.start)
    out.push({ line: pos.line, column: pos.column, value })
  }
  return out
}

/**
 * 检查残留英文：仍在扫描结果里的 translate 项。
 * @param {object} scan
 * @returns {object}
 */
function checkResidualEnglish(scan) {
  const items = scan.findings
    .filter(finding => finding.category === 'translate' && !looksLikeUtilityList(finding.value))
    .slice(0, 2000)
    .map(finding => ({
      where: `${finding.file}:${finding.line}`,
      value: finding.value,
      note: finding.kind,
    }))
  return {
    id: 'residual-english',
    title: '残留英文（扫描仍判为待翻）',
    passed: items.length === 0,
    items,
  }
}

/**
 * 检查中文文风：半角标点、省略号、中英间距、您。
 * @param {string} root
 * @param {string[]} files
 * @returns {Promise<object>}
 */
async function checkStyle(root, files) {
  const items = []
  for (const file of files) {
    const read = await readText(root, file)
    if (read === null) continue
    for (const literal of chineseLiterals(read.text)) {
      const value = literal.value
      if (HALF_WIDTH_PUNCT_IN_CHINESE.test(value)) {
        items.push({
          where: `${file}:${literal.line}`,
          value,
          note: '中文句子里的标点应为全角：，。：；？！、',
        })
      }
      if (/\.\.\./.test(value)) {
        items.push({ where: `${file}:${literal.line}`, value, note: '省略号应为 ……' })
      }
      if (value.includes('您')) {
        items.push({ where: `${file}:${literal.line}`, value, note: '全站用「你」，不用「您」' })
      }
      if (SPACING_ISSUE.test(value)) {
        items.push({ where: `${file}:${literal.line}`, value, note: '中文与英文/数字之间应留一个半角空格' })
      }
      if (/\u201c|\u201d/.test(value)) {
        items.push({ where: `${file}:${literal.line}`, value, note: '引号应为「」' })
      }
    }
  }
  return {
    id: 'style',
    title: '中文文风（标点、省略号、人称、间距）',
    passed: items.length === 0,
    items,
  }
}

/**
 * 检查禁用译法。
 * @param {string} root
 * @param {string[]} files
 * @param {object} glossary
 * @returns {Promise<object>}
 */
async function checkForbidden(root, files, glossary) {
  const items = []
  for (const file of files) {
    const read = await readText(root, file)
    if (read === null) continue
    for (const literal of chineseLiterals(read.text)) {
      for (const hit of forbiddenHits(literal.value, glossary)) {
        items.push({
          where: `${file}:${literal.line}`,
          value: `${hit.bad} → ${hit.good}`,
          note: hit.reason,
        })
      }
    }
  }
  return {
    id: 'forbidden-terms',
    title: '术语禁用译法',
    passed: items.length === 0,
    items,
  }
}

/**
 * 检查危险串：sentinel 必须还在；asserted 允许翻但必须同步测试。
 * @param {string} root
 * @param {string} textByFile Map<string,string>
 * @param {object} ruleSet
 * @returns {object}
 */
function checkHazards(root, textByFile, ruleSet) {
  const items = []
  for (const hazard of ruleSet.hazards) {
    const expected = hazard.expectedFiles ?? []
    // 没有登记文件的危险串只在 apply 时拦截，不参与「是否还在」的判定。
    if (expected.length === 0) continue
    // 登记为允许消失的串是显示值，翻掉正是目的，不参与「是否还在」的判定。
    if (hazard.allowGone === true) continue
    const scannedFiles = [...textByFile.entries()]
      .filter(([file]) => expected.some(prefix => file.startsWith(prefix) || file === prefix))
    // 登记文件在这个检出里不存在（上游改过结构）时跳过，不误报。
    if (scannedFiles.length === 0) continue
    const present = scannedFiles.some(([, text]) => (hazard.regex === null
      ? text.includes(hazard.text)
      : (hazard.regex.lastIndex = 0, hazard.regex.test(text))))
    if (present) continue
    if (hazard.kind === 'sentinel') {
      items.push({
        where: expected.join(', '),
        value: hazard.text,
        note: `哨兵已消失：${hazard.reason}`,
      })
    } else {
      items.push({
        where: expected.join(', '),
        value: hazard.text,
        note: `断言串已消失，请同步测试：${expected.join(', ')}`,
      })
    }
  }
  return {
    id: 'hazards',
    title: '危险串（哨兵仍在 / 断言已同步）',
    passed: items.length === 0,
    items,
  }
}

/**
 * 检查测试与截图选择器：源码已翻译、测试却仍按英文原文查找，才是问题。
 * @param {string} root
 * @param {object} rules
 * @param {(needle:string)=>boolean} appHas 源码里是否还出现该英文
 * @returns {Promise<object>}
 */
async function checkTestReferences(root, rules, appHas) {
  const items = []
  const testFiles = []
  const walk = async (dir) => {
    let entries
    try {
      entries = await readdir(path.join(root, dir), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const relative = `${dir}/${entry.name}`
      if (entry.isDirectory()) await walk(relative)
      else if (entry.isFile() && /\.(?:ts|tsx|mjs)$/.test(entry.name)) testFiles.push(relative)
    }
  }
  await walk('tests')
  const contents = new Map()
  for (const file of testFiles) {
    const read = await readText(root, file)
    if (read !== null) contents.set(file, read.text)
  }

  for (const entry of rules.assertedInTests ?? []) {
    const text = contents.get(entry.file.replace(/\\/g, '/'))
    if (text === undefined) continue
    if (!text.includes(entry.text)) continue
    if (appHas(entry.text)) continue
    items.push({
      where: entry.file,
      value: entry.text,
      note: '源码已翻译，测试仍断言英文原文：改成对应的中文',
    })
  }
  for (const selector of rules.screenshotSelectors ?? []) {
    const harness = contents.get('tests/harness/screenshots.ts')
    if (harness === undefined) continue
    if (!harness.includes(selector)) continue
    if (appHas(selector)) continue
    items.push({
      where: 'tests/harness/screenshots.ts',
      value: selector,
      note: '界面文案已中文，截图选择器仍找英文：同步文案，或改用 data-testid',
    })
  }
  return {
    id: 'test-references',
    title: '测试断言与截图选择器同步',
    passed: items.length === 0,
    items,
  }
}

/**
 * 检查「整个文件一句中文都没有」的界面文件。
 * @param {string} root
 * @param {object} ruleSet
 * @returns {Promise<object>}
 */
async function checkUntranslatedFiles(root, ruleSet) {
  const scan = ruleSet.rules.scan ?? {}
  const files = await listSourceFiles(root, scan.includeDirs ?? ['app'], scan)
  const skip = (ruleSet.rules.wholeFileNoChineseSkipDirs ?? []).map(dir => dir.replace(/\\/g, '/'))
  const items = []
  for (const file of files) {
    if (skip.some(prefix => file.startsWith(`${prefix}/`) || file === prefix)) continue
    const read = await readText(root, file)
    if (read === null) continue
    if (CJK.test(read.text)) continue
    // 只有可能含文案的文件才值得报：JSX 文件或含字符串属性的文件
    const analysis = analyze(read.text)
    const hasJsx = file.endsWith('.tsx')
    const hasLiteral = analysis.tokens.some(token => token.kind === 'string' && /[A-Za-z]{3,}/.test(token.value))
    if (!hasJsx && !hasLiteral) continue
    items.push({ where: file, value: '（无中文）', note: '界面文件里一句中文都没有，确认是否纯逻辑' })
  }
  return {
    id: 'untranslated-files',
    title: '整文件无中文的界面文件',
    passed: true,
    items,
  }
}

/**
 * 运行全部校验。
 * @param {string} root
 * @param {object} ruleSet
 * @param {{strings?:string[]}} [options]
 * @returns {Promise<{root:string, passed:boolean, checks:object[], scan:object}>}
 */
export async function verifyTree(root, ruleSet, options = {}) {
  const scan = await scanTree(root, ruleSet, {})
  const scanRules = ruleSet.rules.scan ?? {}
  const files = await listSourceFiles(root, scanRules.includeDirs ?? ['app'], scanRules)
  const textByFile = new Map()
  for (const file of files) {
    const read = await readText(root, file)
    if (read !== null) textByFile.set(file, read.text)
  }
  const appTexts = [...textByFile.values()]
  const appHas = (needle) => appTexts.some(text => text.includes(needle))

  const checks = [
    checkResidualEnglish(scan),
    await checkStyle(root, files),
    await checkForbidden(root, files, ruleSet.glossary),
    checkHazards(root, textByFile, ruleSet),
    await checkTestReferences(root, ruleSet.rules, appHas),
    await checkUntranslatedFiles(root, ruleSet),
  ]

  if (Array.isArray(options.strings) && options.strings.length > 0) {
    checks.push(await checkStringUsage(root, options.strings))
  }

  const blocking = checks.filter(check => check.id !== 'untranslated-files')
  return {
    root,
    passed: blocking.every(check => check.passed),
    checks,
    scan,
  }
}

/**
 * 查任意英文原文在仓库里的引用（源码 + 测试），用于「改了这句，还有谁在用」。
 * @param {string} root
 * @param {string[]} strings
 * @returns {Promise<object>}
 */
async function checkStringUsage(root, strings) {
  const items = []
  const targets = ['app', 'tests']
  for (const dir of targets) {
    const files = []
    const walk = async (relative) => {
      let entries
      try {
        entries = await readdir(path.join(root, relative), { withFileTypes: true })
      } catch {
        return
      }
      for (const entry of entries) {
        const next = `${relative}/${entry.name}`
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules') continue
          await walk(next)
        } else if (/\.(?:ts|tsx|mjs)$/.test(entry.name)) {
          files.push(next)
        }
      }
    }
    await walk(dir)
    for (const file of files) {
      const read = await readText(root, file)
      if (read === null) continue
      for (const needle of strings) {
        let index = read.text.indexOf(needle)
        while (index !== -1) {
          const line = read.text.slice(0, index).split(/\r\n|\r|\n/).length
          items.push({ where: `${file}:${line}`, value: needle, note: '' })
          index = read.text.indexOf(needle, index + needle.length)
        }
      }
    }
  }
  return {
    id: 'string-usage',
    title: '英文原文引用位置',
    passed: true,
    items,
  }
}
