/**
 * apply：对 values-zh-rCN/strings.xml 做精确编辑。默认 dry-run，只返回计划。
 * 只允许改中文资源目录；英文原文件一律拒写（避免污染默认值）。
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, readdirSync, unlinkSync, statSync } from 'node:fs'
import * as path from 'node:path'
import { locate } from './check.js'
import { escapeXmlText } from './xml.js'
import { scanValueForBuildHazards, checkWellFormed } from './harness.js'

/**
 * 转义 key 里的正则元字符。
 * @param {string} value
 * @returns {string}
 */
function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 把一条 key 的值写进文本：存在则替换，不存在则插入到 </resources> 前。
 * @param {string} text
 * @param {string} name
 * @param {string} value 未转义的译文
 * @param {boolean} translatable
 * @returns {{text:string, mode:string}}
 */
function upsertString(text, name, value, translatable) {
  const attr = translatable ? '' : ' translatable="false"'
  const line = '<string name="' + name + '"' + attr + '>' + escapeXmlText(value) + '</string>'
  const re = new RegExp('<string\\b[^>]*\\bname="' + escapeRe(name) + '"[^>]*>[\\s\\S]*?</string>')
  if (re.test(text)) return { text: text.replace(re, line), mode: 'replace' }
  const close = text.lastIndexOf('</resources>')
  if (close === -1) throw new Error('目标文件缺少 </resources>，不是合法的资源文件')
  const head = text.slice(0, close).replace(/\s*$/, '\n')
  return { text: head + '  ' + line + '\n' + text.slice(close), mode: 'insert' }
}

/**
 * 计划一次编辑。
 * @param {string} root
 * @param {{name:string, value:string, translatable?:boolean}[]} entries
 * @param {{createIfMissing?:boolean}} options
 * @returns {object}
 */
export function planEdits(root, entries, options = {}) {
  const located = locate(root)
  if (!existsSync(located.zhFile) && options.createIfMissing !== true) {
    return { status: 'error', message: '中文资源不存在：' + located.zhFile + '；如要新建请传 createIfMissing=true', target: located.zhFile, plans: [], nextText: '', hazards: [] }
  }
  let text = existsSync(located.zhFile)
    ? readFileSync(located.zhFile, 'utf8')
    : '<?xml version="1.0" encoding="utf-8"?>\n<resources>\n\n</resources>\n'

  // 先扫地雷：译文里有字面量 < / > 或裸单引号时，落盘之后就是一次必然失败的构建。
  // 在 dry-run 阶段就报出来，比等 AAPT2 甩一行 "at line N" 便宜太多。
  const hazards = []
  for (const entry of entries) {
    for (const hazard of scanValueForBuildHazards(entry.value)) {
      hazards.push({ name: entry.name, code: hazard.code, detail: hazard.detail })
    }
  }
  if (hazards.length > 0 && options.allowHazards !== true) {
    const list = hazards.map(item => item.name + '：' + item.detail).join('；')
    return { status: 'error', message: '译文会导致构建失败，已拒绝写入：' + list + '。修正后重试，或传 allowHazards=true 强制写入。', target: located.zhFile, plans: [], nextText: '', hazards }
  }

  const plans = []
  for (const entry of entries) {
    const translatable = entry.translatable !== false
    const before = text
    const result = upsertString(text, entry.name, entry.value, translatable)
    text = result.text
    plans.push({ name: entry.name, mode: result.mode, changed: before !== text, value: entry.value })
  }

  // 落盘前自检：改完之后整份文件必须仍是良构 XML。
  const wellFormed = checkWellFormed(text)
  if (!wellFormed.ok) {
    return { status: 'error', message: '写入后文件不是良构 XML（' + wellFormed.detail + '），已拒绝写入', target: located.zhFile, plans: [], nextText: '', hazards }
  }
  return { status: 'ok', message: '', target: located.zhFile, plans, nextText: text, hazards }
}

/**
 * 找出躺在资源目录里、会让 AAPT2 构建失败的遗留备份。
 *
 * 历史版本把 strings.xml.bak-<时间> 直接写进 res/values-<qualifier>/，
 * AAPT2 会把它们当作资源文件解析，名字不以 .xml 结尾就报
 * "The file name must end with .xml"，packageDebugResources 失败。
 * 这些文件必须从 res/ 里清掉——备份本身该待的地方是 .zh-cn-backup/。
 * @param {string} target 资源文件绝对路径（.../res/values-zh-rCN/strings.xml）
 * @returns {string[]} 遗留备份的绝对路径
 */
export function findStrayBackups(target) {
  const dir = path.dirname(path.resolve(target))
  if (!existsSync(dir)) return []
  const prefix = path.basename(target) + '.bak-'
  return readdirSync(dir)
    .filter(name => name.startsWith(prefix))
    .map(name => path.join(dir, name))
}

/**
 * 清理备份，分两类处理，两类语义不同、不要混为一谈：
 *
 *  1. **res/ 里的遗留备份**（历史版本遗留）：一个都不能留。它们会被 AAPT2 当成
 *     资源文件扫描，导致 packageDebugResources 报 "The file name must end with .xml"。
 *     这类删除与 keep 无关，全部清掉。
 *  2. **.zh-cn-backup/ 里的正常备份**：只保留最近 keep 份。按文件名里的时间戳
 *     （ISO 形态，字典序即时间序）排序后删最旧的。
 *
 * 返回值把两类分开回报：strayRemoved 只算第 1 类，removed 只算第 2 类，
 * kept 由备份目录内的实际文件数得出。调用方不得用前缀反推归属，
 * 理由见 docs/adr/0008-backup-prune-separation.md。
 * @param {string} target 被备份的文件路径
 * @param {number} keep 保留份数（只作用于 .zh-cn-backup/）
 * @returns {{removed:string[], strayRemoved:string[], kept:number}}
 */
export function pruneBackups(target, keep) {
  // 1) res/ 里的遗留备份：无条件全清
  const strayRemoved = []
  for (const full of findStrayBackups(target)) {
    try {
      if (statSync(full).isFile()) {
        unlinkSync(full)
        strayRemoved.push(full)
      }
    } catch {
      // 单个文件删不掉不影响主流程
    }
  }

  // 2) .zh-cn-backup/ 里按份数裁剪
  const dir = backupDirFor(target)
  if (!existsSync(dir)) return { removed: [], strayRemoved, kept: 0 }
  const prefix = path.basename(target) + '.bak-'
  const names = readdirSync(dir).filter(name => name.startsWith(prefix)).sort()
  const removed = []
  if (names.length > keep) {
    const drop = keep <= 0 ? names : names.slice(0, names.length - keep)
    for (const name of drop) {
      const full = path.join(dir, name)
      try {
        if (statSync(full).isFile()) {
          unlinkSync(full)
          removed.push(full)
        }
      } catch {
        // 单个文件删不掉不影响主流程
      }
    }
  }
  return { removed, strayRemoved, kept: names.length - removed.length }
}

/**
 * 备份目录：放在 res/ 之外。
 *
 * 原来备份写在 res/values-zh-rCN/strings.xml.bak-<时间>，即资源目录内部。
 * AAPT2 的资源合并器会扫描 res/values-* 下的每一个文件，名字不以 .xml 结尾
 * 就报 "The file name must end with .xml"，packageDebugResources 直接失败：
 *
 *   ERROR: .../res/values-zh-rCN/strings.xml.bak-2026-11-26T10-43-03-537Z:
 *   Resource and asset merger: The file name must end with .xml
 *
 * 而 pruneBackups 默认保留 3 份，等于「每跑一次汉化，仓库里就留下 3 个会让构建失败的文件」。
 * 备份只用于回退，没有任何理由待在 res/ 里，所以改放到仓库根的 .zh-cn-backup/。
 * 该目录不参与 Gradle 资源合并，也不在 values-* 里，因此不会再影响构建。
 * @param {string} target 被备份的资源文件绝对路径
 * @returns {string} 备份目录
 */
export function backupDirFor(target) {
  // target 形如 <repoRoot>/android/src/main/res/values-zh-rCN/strings.xml
  // 往上找到含 `res` 的那一级，再取它的上一级（android/src/main），
  // 但要落在仓库根，避免在 android/ 里新增目录被 Gradle 误扫。
  const parts = path.resolve(target).split(path.sep)
  const resIndex = parts.lastIndexOf('res')
  if (resIndex > 0) {
    // res 之前还有 android/src/main，继续往上直到仓库根（以 android 目录为界）
    const androidIndex = parts.lastIndexOf('android')
    if (androidIndex > 0 && androidIndex < resIndex) {
      return path.join(parts.slice(0, androidIndex).join(path.sep), '.zh-cn-backup')
    }
    return path.join(parts.slice(0, resIndex).join(path.sep), '.zh-cn-backup')
  }
  return path.join(path.dirname(path.resolve(target)), '.zh-cn-backup')
}

/**
 * 落盘（先备份到 res/ 之外的 .zh-cn-backup/）。
 * @param {string} target
 * @param {string} text
 * @returns {string} 备份文件绝对路径
 */
export function writeWithBackup(target, text) {
  mkdirSync(path.dirname(target), { recursive: true })
  const dir = backupDirFor(target)
  mkdirSync(dir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backup = path.join(dir, path.basename(target) + '.bak-' + stamp)
  if (existsSync(target)) copyFileSync(target, backup)
  writeFileSync(target, text, 'utf8')
  return backup
}
