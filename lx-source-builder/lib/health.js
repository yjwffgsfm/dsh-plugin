/**
 * 测活：一条直链到底是不是「完整的一首歌」。
 *
 * 只拿前 2 KB 就够判断，不下载整首歌：
 *   1. 状态码得像回事（200 / 206 / 302 已跟随）
 *   2. 头几个字节得是音频容器的魔数，不是网页、不是错误 JSON
 *   3. 不能是加密容器（mflac / mgg / kgm / ncm / qmc* / tm*），那种 LX 没中转放不出来
 *   4. 时长要够 —— 这一关专治「几十秒片段」：MP3 按比特率折算，FLAC 直接读 STREAMINFO
 *      里的总采样数，M4A 读 mvhd；都读不出来时用文件大小兜底。
 */
import { httpRequest, describeError } from './net.js'

/** 只看头部这么多字节就够判断容器与时长；服务器忽略 Range 时也不会拖整首歌。 */
const HEAD_BYTES = 2048

const ENCRYPTED_EXT = /\.(mflac|mgg|kgm|kwm|ncm|qmc[0-9]?|tm[0-9]?)(\?|$)/i

const MPEG1_LAYER3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
const MPEG2_LAYER3 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
const SAMPLE_RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

/** 读 Content-Range: bytes 0-2047/12345678 里的总长度。 */
function totalFromContentRange(value) {
  const m = /bytes\s+\d+-\d+\/(\d+)/i.exec(String(value || ''))
  return m ? Number(m[1]) : 0
}

function detectFormat(buf) {
  if (buf.length >= 3 && buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return 'mp3' // ID3
  if (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3' // 帧同步
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'fLaC') return 'flac'
  if (buf.length >= 8 && buf.toString('latin1', 4, 8) === 'ftyp') return 'm4a'
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'OggS') return 'ogg'
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WAVE') return 'wav'
  return ''
}

/** ID3v2 头：'ID3' + 版本 2 + flags 1 + syncsafe 长度 4。 */
function id3Size(buf) {
  if (buf.length < 10) return 0
  if (!(buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33)) return 0
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
  return 10 + size
}

/** 从 MP3 帧头拿比特率（kbps），失败返回 0。 */
function mp3Bitrate(buf, from) {
  for (let i = from; i + 3 < buf.length; i++) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) continue
    const versionBits = (buf[i + 1] >> 3) & 0x03 // 3=MPEG1, 2=MPEG2, 0=MPEG2.5
    const layerBits = (buf[i + 1] >> 1) & 0x03 // 1=Layer3
    const bitrateIndex = (buf[i + 2] >> 4) & 0x0f
    const rateIndex = (buf[i + 2] >> 2) & 0x03
    if (layerBits !== 1) continue // 只认 Layer3
    if (bitrateIndex === 0 || bitrateIndex === 15) continue
    if (rateIndex === 3) continue
    const table = versionBits === 3 ? MPEG1_LAYER3 : MPEG2_LAYER3
    const bitrate = table[bitrateIndex]
    if (bitrate) return bitrate
  }
  return 0
}

/**
 * MP3 时长 = 有效音频字节 × 8 ÷ 比特率。
 * 这是估算，但对「整曲 vs 片段」这个判断足够（误差来自 VBR）。
 */
export function mp3Seconds(buf, totalBytes) {
  const skip = id3Size(buf)
  const bitrate = mp3Bitrate(buf, skip)
  if (!bitrate || !totalBytes) return 0
  return Math.round(((totalBytes - skip) * 8) / (bitrate * 1000))
}

/** FLAC 的 STREAMINFO 里有 exact 总采样数，除采样率就是精确时长。 */
export function flacSeconds(buf) {
  const at = buf.indexOf(Buffer.from('fLaC', 'latin1'))
  if (at < 0) return 0
  const blockStart = at + 4
  if (buf.length < blockStart + 4 + 34) return 0
  const type = buf[blockStart] & 0x7f
  if (type !== 0) return 0
  const p = blockStart + 4
  // 10 字节之后是 8 字节：sampleRate(20) channels(3) bps(5) totalSamples(36)
  const sampleRate = (buf[p + 10] << 12) | (buf[p + 11] << 4) | (buf[p + 12] >> 4)
  const totalSamples = (buf[p + 13] & 0x0f) * 2 ** 32
    + ((buf[p + 14] << 24) >>> 0) + (buf[p + 15] << 16) + (buf[p + 16] << 8) + buf[p + 17]
  if (!sampleRate || !totalSamples) return 0
  return Math.round(totalSamples / sampleRate)
}

/** M4A：在头部找 mvhd，version 0 的时长 = duration / timescale。 */
export function m4aSeconds(buf) {
  const at = buf.indexOf(Buffer.from('mvhd', 'latin1'))
  if (at < 0) return 0
  const p = at + 4
  if (buf.length < p + 20) return 0
  const version = buf[p]
  if (version === 0) {
    const timescale = buf.readUInt32BE(p + 12)
    const duration = buf.readUInt32BE(p + 16)
    if (!timescale) return 0
    return Math.round(duration / timescale)
  }
  return 0
}

/**
 * 检查一条直链。
 * @param {string} url
 * @param {{ minSeconds?: number, timeout?: number }} [options]
 */
export async function inspectAudio(url, options = {}) {
  const minSeconds = options.minSeconds || 120
  const out = {
    url,
    ok: false,
    error: '',
    format: '',
    contentType: '',
    bytes: 0,
    seconds: 0,
    secondsKnown: false,
  }

  if (ENCRYPTED_EXT.test(url)) {
    out.error = '加密音频容器（LX 无中转放不出来）'
    return out
  }

  let res
  try {
    res = await httpRequest(url, {
      headers: { Range: `bytes=0-${HEAD_BYTES - 1}`, Accept: '*/*' },
      timeout: options.timeout || 15000,
      maxBytes: HEAD_BYTES,
    })
  } catch (error) {
    out.error = describeError(error)
    return out
  }

  if (res.status >= 400) {
    out.error = `HTTP ${res.status}`
    return out
  }

  const buf = res.body
  out.contentType = String(res.headers.get('content-type') || '')
  // 206 的 content-length 只是这一段，真实体积在 content-range 的尾部
  out.bytes = Number(res.headers.get('content-length') || 0) || 0
  const total = totalFromContentRange(res.headers.get('content-range'))
  if (total) out.bytes = total

  out.format = detectFormat(buf)
  if (!out.format) {
    out.error = '返回的不是音频（也不是认得的声音容器）：' + (out.contentType || '无 Content-Type')
    return out
  }

  if (out.format === 'mp3') {
    out.seconds = mp3Seconds(buf, out.bytes)
  } else if (out.format === 'flac') {
    out.seconds = flacSeconds(buf)
  } else if (out.format === 'm4a') {
    out.seconds = m4aSeconds(buf)
  }
  out.secondsKnown = out.seconds > 0

  if (out.secondsKnown) {
    if (out.seconds < minSeconds) {
      out.error = `只有 ${out.seconds} 秒，是片段不是整曲（阈值 ${minSeconds} 秒）`
      return out
    }
    out.ok = true
    return out
  }

  // 时长算不出来（OGG/WAV 或 M4A 的 moov 在文件尾）：按体积兜底。
  // 128kbps 的歌 3 分钟也有 2.8 MB，一小段试听通常只有几百 KB。
  if (out.bytes >= (options.minBytes || 1_500_000)) {
    out.ok = true
    out.error = ''
    return out
  }
  out.error = out.bytes
    ? `算不出时长，且体积只有 ${(out.bytes / 1024).toFixed(0)} KB，疑似片段`
    : '算不出时长，也拿不到文件体积'
  return out
}
