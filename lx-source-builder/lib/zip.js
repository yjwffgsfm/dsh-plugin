/**
 * 最小 zip 读取：只认中央目录 + stored/deflate 两种方式，够解 GitHub Release 的包。
 *
 * 不引第三方依赖 —— 插件装进 profile 时不跑任何构建脚本，也不往 node_modules 里塞东西。
 */
import { inflateRawSync } from 'node:zlib'

const SIG_EOCD = 0x06054b50
const SIG_CEN = 0x02014b50
const SIG_LOC = 0x04034b50

/** 单个条目的解压上限，挡住把宿主内存吃掉的压缩炸弹。 */
const MAX_ENTRY_BYTES = 64 * 1024 * 1024

/**
 * 解文件名。
 *
 * GitHub Release 由不同的人在不同系统上打，中文名有两种情况：UTF-8（flag bit 11 置位），
 * 或者 Windows 下用 GBK 字节且根本没置位。后者按 UTF-8 硬解会变成「һ��」这种，所以这里
 * 两种都解一遍，谁解出来的汉字多算谁对。
 */
function decodeEntryName(raw, flag) {
  if (flag & 0x800) return raw.toString('utf8')
  if (!raw.some((b) => b >= 0x80)) return raw.toString('latin1')

  const asUtf8 = raw.toString('utf8')
  let asGbk = ''
  try {
    asGbk = new TextDecoder('gbk').decode(raw)
  } catch {
    return asUtf8
  }
  return cjkCount(asGbk) > cjkCount(asUtf8) ? asGbk : asUtf8
}

function cjkCount(text) {
  let n = 0
  for (const ch of text) {
    const c = ch.codePointAt(0)
    if (c >= 0x4e00 && c <= 0x9fff) n++
  }
  return n
}

/** 中央目录里一条记录的偏移都拿出来，越界就判定档案损坏。 */
function readCentralEntry(buf, offset) {
  if (offset + 46 > buf.length || buf.readUInt32LE(offset) !== SIG_CEN) return null
  return {
    method: buf.readUInt16LE(offset + 10),
    flag: buf.readUInt16LE(offset + 8),
    compSize: buf.readUInt32LE(offset + 20),
    nameLen: buf.readUInt16LE(offset + 28),
    extraLen: buf.readUInt16LE(offset + 30),
    commentLen: buf.readUInt16LE(offset + 32),
    locOff: buf.readUInt32LE(offset + 42),
    nameStart: offset + 46,
  }
}

function extractEntry(buf, entry, name) {
  if (entry.locOff + 30 > buf.length || buf.readUInt32LE(entry.locOff) !== SIG_LOC) {
    throw new Error('本地文件头损坏：' + name)
  }
  const nameLen = buf.readUInt16LE(entry.locOff + 26)
  const extraLen = buf.readUInt16LE(entry.locOff + 28)
  const dataStart = entry.locOff + 30 + nameLen + extraLen
  if (dataStart + entry.compSize > buf.length) throw new Error('条目数据越界：' + name)

  const raw = buf.subarray(dataStart, dataStart + entry.compSize)
  if (entry.method === 0) return Buffer.from(raw)
  if (entry.method !== 8) throw new Error('不支持的压缩方式 ' + entry.method + '：' + name)
  const data = inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES })
  return data
}

/**
 * 读一个 zip 缓冲区。
 * @param {Buffer} buf
 * @returns {{ name: string, data: Buffer }[]}
 */
export function readZip(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('不是有效的 zip：太短')

  // EOCD 在尾部，注释最长 65535 字节，所以最多往回找这么多
  const floor = Math.max(0, buf.length - 65557)
  let eocd = -1
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === SIG_EOCD) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('不是有效的 zip：找不到中央目录结尾')

  const total = buf.readUInt16LE(eocd + 10)
  const cenOff = buf.readUInt32LE(eocd + 16)
  const out = []
  let p = cenOff

  for (let i = 0; i < total; i++) {
    const entry = readCentralEntry(buf, p)
    if (!entry) throw new Error('中央目录损坏，第 ' + (i + 1) + ' 条')
    const name = decodeEntryName(buf.subarray(entry.nameStart, entry.nameStart + entry.nameLen), entry.flag)
    p = entry.nameStart + entry.nameLen + entry.extraLen + entry.commentLen

    if (name.endsWith('/')) continue // 目录条目不落盘
    if (name.includes('..')) continue // 别让奇怪的相对路径跑到缓存目录外面
    out.push({ name, data: extractEntry(buf, entry, name) })
  }

  return out
}
