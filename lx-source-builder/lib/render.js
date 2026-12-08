/**
 * 合成：把探针测活通过的后端，按「我的音源.js」那套结构拼成一份新音源。
 *
 * 模版的逻辑骨架（缓存 / 竞速 / 降档 / 冷却 / 协议层）一个字都不改，只填四张表：
 * SERVERS / KEYS / BACKENDS / DEFAULT_TIERS。替换按 `const NAME = {` 定位后做括号配平，
 * 所以模版里的表再怎么嵌套、以后引擎自己改了，这里都不用跟着动。
 */

const GROUP_ORDER = { 优质: 0, 良好: 1, 一般: 2, 较差: 3 }

/** LX 只认这五个平台名；脚本里自造的（如 qs）渲染时不收。 */
const LX_PLATFORMS = ['wy', 'tx', 'kw', 'kg', 'mg']

/** 这些 query 参数名通常用来带「音质」。 */
const QUALITY_KEYS = ['level', 'quality', 'br', 'bitrate', 'q', 'soundquality', 'sq', 'rate']
/** 这些通常用来带「歌曲 id」。 */
const ID_KEYS = ['id', 'ids', 'songmid', 'musicid', 'mid', 'rid', 'hash', 'songid', 'sid', 'song_id', 'music_id', 'rid2']
/** 这些通常用来带「卡密 / 授权」。抽到值就挪进 KEYS，URL 里留 <key> 占位。 */
const KEY_KEYS = ['key', 'apikey', 'api_key', 'license', 'token', 'card', 'cardkey', 'auth', 'mkey']
/** 这些通常用来带歌曲本身的信息，可以换成模版变量。 */
const VAR_KEYS = {
  name: '<name>', songname: '<name>', song_name: '<name>', title: '<name>', keyword: '<name>', s: '<name>',
  singer: '<singer>', artist: '<singer>', author: '<singer>',
  album: '<albumName>', albumname: '<albumName>', album_name: '<albumName>',
  interval: '<interval>', duration: '<interval>',
}

/**
 * 判断一个 URL 是不是「音频文件本身」而不是「取链接口」。
 *
 * 有的音源最后会把直链也 GET 一遍（探长度或预热），那个 URL 带 14 位时间戳和签名，
 * 20 分钟就过期，绝不能当成可复用的后端基址写进配置。
 */
const AUDIO_URL = /\.(mp3|flac|m4a|ogg|wav|aac|ape|wma)(\?|$)/i
const TIMESTAMP_PATH = /\/\d{14}\//
const CDN_HOST = /^https?:\/\/(m\d+|car-er|other\d+|isure)\.[^/]*music\.126\.net/i

function isDirectAudio(url) {
  return AUDIO_URL.test(url) || TIMESTAMP_PATH.test(url) || CDN_HOST.test(url)
}

/** 从一次尝试里挑出「带歌曲 id 的那次请求」，那就是真正的取链接口。 */
function pickSourceRequest(attempt, songmid) {
  const list = (attempt.requests || [])
    .filter((r) => r.status && r.status < 400 && !r.error)
    .filter((r) => !isDirectAudio(r.url))
  if (!list.length) return null
  const withId = list.filter((r) => songmid && r.url.includes(songmid))
  if (withId.length) return withId[withId.length - 1]
  return list[list.length - 1]
}

/**
 * 把一条真实请求折成模版要的 { base, path, query, qualityMap }。
 * 挑参数靠的是名字约定 —— 各后端五花八门，但九成会用 id / songmid / level / quality 这些词。
 */
export function foldRequest(url, { songmid, quality, method } = {}) {
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }

  // POST 且参数全在 body 里（网易云 eapi 那几个）：body 没记录，折不出可用配置，直接放弃
  const verb = String(method || 'GET').toUpperCase()
  if (verb === 'POST' && !u.search) return null

  const qualityMap = {}
  const query = {}
  let keyParam = ''
  let keyValue = ''
  for (const [k, v] of u.searchParams.entries()) {
    const key = k.toLowerCase()
    if (ID_KEYS.includes(key) && songmid && v === songmid) { query[k] = '<id>'; continue }
    if (QUALITY_KEYS.includes(key) && v) {
      query[k] = '<quality>'
      if (quality) qualityMap[quality] = v
      continue
    }
    if (KEY_KEYS.includes(key) && v && !keyParam) {
      query[k] = '<key>'
      keyParam = k
      keyValue = v
      continue
    }
    if (VAR_KEYS[key]) { query[k] = VAR_KEYS[key]; continue }
    query[k] = v
  }

  let pathname = u.pathname
  if (songmid && pathname.includes(songmid)) pathname = pathname.split(songmid).join('<id>')
  if (quality && pathname.includes('/' + quality)) pathname = pathname.split('/' + quality).join('/<quality>')

  return { base: u.origin, path: pathname, query, qualityMap, keyParam, keyValue, method: verb }
}

/** 一个探测结果里，每个成功的平台各生成一条后端。 */
export function backendsFromProbes(probes) {
  const out = []
  const seen = new Set()

  for (const probe of probes) {
    // 每个平台配了几首、过了几首 —— 单首过和两首过，可信度不一样
    const stat = {}
    for (const a of probe.attempts || []) {
      if (a.skipped) continue
      if (!stat[a.platform]) stat[a.platform] = { passed: 0, total: 0 }
      stat[a.platform].total++
      if (a.ok) stat[a.platform].passed++
    }

    for (const attempt of probe.attempts || []) {
      if (!attempt.ok || attempt.skipped) continue
      if (!LX_PLATFORMS.includes(attempt.platform)) continue
      const sourceRequest = pickSourceRequest(attempt, attempt.track)
      if (!sourceRequest) continue

      const folded = foldRequest(sourceRequest.url, {
        songmid: attempt.track,
        quality: attempt.quality,
        method: sourceRequest.method,
      })
      // 只收 GET：POST 的 body 没记录，折出来的配置发出去大概率是错的
      if (!folded || folded.method !== 'GET') continue

      const key = folded.base + '|' + folded.path + '|' + JSON.stringify(folded.query) + '|' + attempt.platform
      if (seen.has(key)) continue
      seen.add(key)

      out.push({
        id: makeId(folded.base, attempt.platform, out.length),
        label: probe.file,
        group: probe.group || '',
        source: probe.source || '',
        platform: attempt.platform,
        quality: attempt.quality,
        qualityMap: folded.qualityMap,
        base: folded.base,
        path: folded.path,
        query: folded.query,
        keyParam: folded.keyParam || '',
        keyValue: folded.keyValue || '',
        passed: (stat[attempt.platform] || {}).passed || 1,
        total: (stat[attempt.platform] || {}).total || 1,
      })
    }
  }
  return out
}

function makeId(base, platform, index) {
  let host = ''
  try {
    host = new URL(base).hostname.replace(/^www\./, '').replace(/\./g, '_')
  } catch {
    host = 'backend'
  }
  const clean = host.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 22) || 'backend'
  const prefix = /^\d/.test(clean) ? 'b' + clean : clean
  return `${prefix}_${platform}_${index}`
}

const js = (value) => JSON.stringify(value)

function renderServers(backends) {
  const lines = backends.map((b) => `  ${js(b.id)}: ${js(b.base)},`)
  return `{\n${lines.join('\n')}\n}`
}

function renderKeys(backends) {
  const lines = []
  for (const b of backends) {
    if (!b.keyValue) continue
    lines.push(`  // ${b.label}（${b.platform}）${b.keyParam} 的取值，来自脚本里的明文配置`)
    lines.push(`  ${js(b.id)}: ${js(b.keyValue)},`)
  }
  if (!lines.length) {
    return `{\n  // 没从音源脚本里抽到卡密。需要卡密的后端会被模版自动跳过；\n  // 自己有时往这里按后端 id 补一条即可\n}`
  }
  return `{\n${lines.join('\n')}\n}`
}

function renderBackends(backends) {
  const entries = backends.map((b) => {
    const req = { path: b.path, query: b.query }
    if (b.keyValue) req.key = b.id
    const parts = [
      `    id: ${js(b.id)}, adapter: 'template',`,
      `    platforms: [${js(b.platform)}],`,
      `    req: ${js(req)},`,
    ]
    const qmap = Object.entries(b.qualityMap || {})
    if (qmap.length) {
      const pairs = qmap.map(([k, v]) => `${js(k)}: ${js(v)}`).join(', ')
      parts.push(`    quality: { ${pairs} },`)
    }
    parts.push(`    pick: ['url', 'data.url', 'data.0.url', 'data.items.0.url', 'music_url', 'data.music_url'],`)
    parts.push(`    // 来自 ${b.label}（${b.group || b.source}），${b.quality} 档已验证，测试曲目 ${b.passed}/${b.total} 首通过`)
    return `  {\n${parts.join('\n')}\n  },`
  })
  return `[\n${entries.join('\n')}\n]`
}

function renderTiers(backends) {
  const byPlatform = {}
  for (const b of backends) {
    if (!byPlatform[b.platform]) byPlatform[b.platform] = []
    byPlatform[b.platform].push(b)
  }
  const lines = []
  for (const platform of Object.keys(byPlatform)) {
    const list = byPlatform[platform].slice().sort((a, b) => {
      const ga = GROUP_ORDER[a.group] ?? 9
      const gb = GROUP_ORDER[b.group] ?? 9
      return ga - gb || a.id.localeCompare(b.id)
    })
    const tiers = []
    for (let i = 0; i < list.length; i += 4) tiers.push(list.slice(i, i + 4).map((x) => js(x.id)))
    const body = tiers.map((t) => `[${t.join(', ')}]`).join(', ')
    lines.push(`  ${platform}: [${body}],`)
  }
  return `{\n${lines.join('\n')}\n}`
}

function renderHeader({ name, date, releases, alive, total }) {
  const src = Object.entries(releases || {}).map(([k, v]) => `${k}@${v.tag}`).join(' / ') || '未知'
  return `/*!
 * @name ${name}
 * @description 自动合成：从 ${src} 采集 ${total} 个音源脚本，实测筛出 ${alive} 个可用后端；并发竞速 + 音质降档 + 缓存 + 失败冷却
 * @version ${date}
 * @author lx-source-builder
 * @homepage https://lxmusic.toside.cn/desktop/custom-source
 */`
}

/** 跳过字符串字面量，返回收尾引号的下标。 */
function skipString(text, start) {
  const quote = text[start]
  for (let i = start + 1; i < text.length; i++) {
    const ch = text[i]
    if (ch === '\\') { i++; continue }
    if (ch === quote) return i
    if (quote !== '`' && ch === '\n') return i
  }
  return text.length
}

/** 从 open 处的括号出发找配平的收尾括号；字符串与注释里的括号不算。 */
function findMatchingBrace(text, start, open, close) {
  let depth = 0
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"' || ch === "'" || ch === '`') { i = skipString(text, i); continue }
    if (ch === '/' && text[i + 1] === '/') {
      const lineEnd = text.indexOf('\n', i)
      if (lineEnd < 0) return -1
      i = lineEnd
      continue
    }
    if (ch === '/' && text[i + 1] === '*') {
      const commentEnd = text.indexOf('*/', i + 2)
      if (commentEnd < 0) return -1
      i = commentEnd + 1
      continue
    }
    if (ch === open) depth++
    else if (ch === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

/** 把 `const NAME = { ... }` 整段换成 render() 的结果。 */
function replaceTable(text, name, open, close, render) {
  const head = `const ${name} = `
  const anchor = text.indexOf(head)
  if (anchor < 0) throw new Error(`模版里没找到 ${name}`)
  const bodyStart = anchor + head.length
  if (text[bodyStart] !== open) throw new Error(`模版里 ${name} 的写法不是 ${open} 开头`)
  const end = findMatchingBrace(text, bodyStart, open, close)
  if (end < 0) throw new Error(`模版里 ${name} 的括号不配平`)
  return text.slice(0, bodyStart) + render() + text.slice(end + 1)
}

/**
 * 用模版文本渲染出新音源。
 * @param {{ templateText: string, backends: any[], name: string, date: string,
 *   releases: object, total: number }} options
 */
export function buildSourceFile({ templateText, backends, name, date, releases, total }) {
  let text = String(templateText)

  const header = renderHeader({ name, date, releases, alive: backends.length, total })
  // 不能拿「replace 之后和原来一样」当失败判据：模版本来就是上一次生成的产物时，
  // 这一次的头部可能一字不差，那时替换是成功的，只是内容没变。
  const headerRe = /^\/\*![\s\S]*?\*\//
  if (!headerRe.test(text)) throw new Error('模版里没找到头部注释块（/*! ... */）')
  text = text.replace(headerRe, header)

  text = replaceTable(text, 'SERVERS', '{', '}', () => renderServers(backends))
  text = replaceTable(text, 'KEYS', '{', '}', () => renderKeys(backends))
  text = replaceTable(text, 'BACKENDS', '[', ']', () => renderBackends(backends))
  text = replaceTable(text, 'DEFAULT_TIERS', '{', '}', () => renderTiers(backends))

  return `${text}\n`
}

/** 报告是 Markdown 表格，单元格里的换行和竖线会把表格撑破。 */
const cell = (value, max = 80) => String(value == null ? '' : value)
  .replace(/[\r\n]+/g, ' ')
  .replace(/\|/g, '\\|')
  .trim()
  .slice(0, max)

/** 报告：每个源一条，说明测了什么、死在哪。 */
export function buildReportMarkdown({ probes, backends, date, releases, failures }) {
  const alive = backends.length
  const lines = []
  lines.push(`# 音源合成报告 ${date}`, '')
  lines.push(`- 采集：${Object.entries(releases || {}).map(([k, v]) => `${k}（${v.tag}，${v.count} 个脚本）`).join('；') || '无'}`)
  lines.push(`- 探测：${probes.length} 个脚本，产出可用后端 ${alive} 条`)
  if (failures && failures.length) {
    lines.push(`- 采集失败：${failures.map((f) => `${f.source}（${cell(f.message)}）`).join('；')}`)
  }
  lines.push('')

  lines.push('## 可用后端', '')
  lines.push('| 后端 | 来源 | 分级 | 平台 | 音质 | 曲目 | 接口 |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- |')
  for (const b of backends) {
    lines.push(`| ${cell(b.id)} | ${cell(b.label, 40)} | ${cell(b.group || '-')} | ${cell(b.platform)} | ${cell(b.quality)} | ${b.passed}/${b.total} | ${cell(b.base + b.path, 100)} |`)
  }
  lines.push('')
  lines.push('> 「曲目」列是「测试曲目通过数 / 总数」。1/2 表示这个后端只对其中一首出得了整曲。')
  lines.push('')

  lines.push('## 逐个脚本结果', '')
  lines.push('| 脚本 | 分级 | 加载 | 通过平台 | 失败原因 |')
  lines.push('| --- | --- | --- | --- | --- |')
  for (const p of probes) {
    const okList = (p.attempts || []).filter((a) => a.ok).map((a) => `${a.platform}/${a.quality}`)
    const errList = (p.attempts || []).filter((a) => !a.ok && !a.skipped).map((a) => `${a.platform}：${cell(a.error, 60)}`)
    const skipped = (p.attempts || []).filter((a) => a.skipped).length
    const reason = p.loaded
      ? [...errList.slice(0, 2), skipped ? `另有 ${skipped} 个平台缺测试曲目` : ''].filter(Boolean).join('；')
      : p.error
    lines.push(`| ${cell(p.file, 40)} | ${cell(p.group || '-')} | ${p.loaded ? 'OK' : '失败'} | ${cell(okList.join('、') || '-')} | ${cell(reason, 120) || '-'} |`)
  }
  lines.push('')
  lines.push('> 「缺测试曲目」表示这个平台没有配置测试曲目 id，没测，不代表它坏了。')
  lines.push('')
  return lines.join('\n')
}
