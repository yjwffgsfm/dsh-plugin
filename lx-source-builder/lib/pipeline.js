/**
 * 流水线：采集 → 探针 → 测活 → 合成 → 落盘。
 *
 * 串行跑探针（并发会让限流和风控判断失真），测活单独小并发。
 * 每个阶段通过 log 回调往外报一行进度，工具那边直接转给宿主日志。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collect, collectFromCache, DEFAULT_SOURCES } from './collect.js'
import { probeAll, DEFAULT_TRACKS } from './probe.js'
import { inspectAudio } from './health.js'
import { buildSourceFile, buildReportMarkdown, backendsFromProbes } from './render.js'
import { describeError } from './net.js'

/** 随包发布的内置模版。放在 assets 里，所以插件装到哪儿都能自给自足。 */
const BUNDLED_TEMPLATE = fileURLToPath(new URL('../assets/template.js', import.meta.url))

/**
 * 模版从哪来，按这个顺序找：
 *   1. 调用方显式指定的 template 参数
 *   2. 输出目录里的「我的音源.js」（用户自己改过引擎就放这儿，优先级高于内置）
 *   3. 插件自带的 assets/template.js
 *
 * 第三级是兜底：工作目录被清理过、换了台机器、头一次跑，都不会因为「模版不见了」直接失败。
 */
async function resolveTemplate(options, outDir, log) {
  if (options.templatePath) {
    return { text: await readFile(options.templatePath, 'utf8'), from: options.templatePath }
  }
  const local = path.join(outDir, '我的音源.js')
  try {
    const text = await readFile(local, 'utf8')
    return { text, from: `${local}（目录里的自定义模版）` }
  } catch {
    /* 没有就往下走 */
  }
  const text = await readFile(BUNDLED_TEMPLATE, 'utf8')
  log('没找到外部模版，用插件内置的 assets/template.js')
  return { text, from: '插件内置 assets/template.js' }
}

export function todayString(now = new Date()) {
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}.${m}.${d}`
}

async function mapLimit(items, limit, worker) {
  const out = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++
      out[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return out
}

/**
 * 有的音源脚本内部 `new Promise(...)` 之后既不等也不 catch，探针让那个 promise 失败了，
 * 就成了进程级的 unhandledRejection —— 默认会把整个宿主带走。这里在跑探针期间挂一层
 * 护盾：收下这些拒绝、记一行日志，跑完再摘掉（延后两秒摘，让排队中的拒绝先落地）。
 */
function installRejectionShield(log) {
  const onRejection = (reason) => {
    const message = reason && reason.message ? reason.message : String(reason)
    log('（已忽略音源脚本内部未处理的 Promise 拒绝：' + message + '）')
  }
  process.on('unhandledRejection', onRejection)
  return () => {
    const timer = setTimeout(() => process.removeListener('unhandledRejection', onRejection), 2000)
    if (typeof timer.unref === 'function') timer.unref()
  }
}

/**
 * @param {{
 *   outDir?: string, templatePath?: string, cacheDir?: string, date?: string,
 *   log?: (msg: string) => void, tracks?: Record<string, any[]>,
 *   limit?: number, only?: string, minSeconds?: number, noFetch?: boolean,
 *   healthConcurrency?: number, handlerTimeout?: number, now?: Date,
 * }} options
 */
export async function build(options = {}) {
  const log = options.log || (() => {})
  const release = installRejectionShield(log)
  try {
    return await buildInner({ ...options, log })
  } finally {
    release()
  }
}

/** 只留下调用方点名要跑的那几个脚本。 */
function selectScripts(scripts, options, log) {
  let list = scripts
  if (options.only) {
    const needle = String(options.only).toLowerCase()
    list = list.filter((s) => s.file.toLowerCase().includes(needle))
    log(`按 only 过滤到 ${list.length} 个脚本`)
  }
  if (options.limit && list.length > options.limit) {
    list = list.slice(0, options.limit)
    log(`按 limit 截到 ${options.limit} 个脚本`)
  }
  return list
}

/** 每条直链都要现场验；单条出错只判它自己死，不中断整批。 */
async function checkCandidates(candidates, options) {
  const minSeconds = options.minSeconds || 120
  return mapLimit(candidates, options.healthConcurrency || 4, async (item) => {
    try {
      const result = await inspectAudio(item.attempt.url, { minSeconds })
      item.attempt.check = result
      if (!result.ok) {
        item.attempt.ok = false
        item.attempt.error = result.error
      } else {
        item.attempt.seconds = result.seconds
        item.attempt.format = result.format
        item.attempt.bytes = result.bytes
      }
    } catch (error) {
      item.attempt.ok = false
      item.attempt.error = describeError(error)
    }
    return item
  })
}

/** 探针结果留档：报告丢了或者想单独重出报告时不用再跑一遍二十分钟的探测。 */
async function archiveProbes(cacheDir, date, probes) {
  const archive = probes.map((p) => ({
    file: p.file,
    group: p.group,
    source: p.source,
    loaded: p.loaded,
    error: p.error,
    platforms: p.platforms,
    attempts: (p.attempts || []).map((a) => ({
      platform: a.platform, quality: a.quality, track: a.track, ok: a.ok,
      skipped: a.skipped, url: a.url, error: a.error,
      requests: (a.requests || []).map((r) => ({ url: r.url, status: r.status, method: r.method })),
    })),
  }))
  try {
    await writeFile(path.join(cacheDir, `probes-${date}.json`), JSON.stringify(archive, null, 2), 'utf8')
  } catch {
    /* 留档失败不影响主流程 */
  }
}

async function buildInner(options) {
  const outDir = options.outDir || process.cwd()
  const { log } = options
  const date = options.date || todayString(options.now)
  const cacheDir = options.cacheDir || path.join(outDir, '_cache')

  const template = await resolveTemplate(options, outDir, log)
  log(`模版：${template.from}`)

  await mkdir(outDir, { recursive: true })
  await mkdir(cacheDir, { recursive: true })

  const collected = options.noFetch
    ? await collectFromCache(cacheDir, log)
    : await collect({ cacheDir, sources: options.sources || DEFAULT_SOURCES, log })

  const scripts = selectScripts(collected.scripts, options, log)
  if (!scripts.length) throw new Error('一个音源脚本都没拿到，检查网络或 _cache 目录')

  const probes = await probeAll(scripts, {
    tracks: options.tracks || DEFAULT_TRACKS,
    handlerTimeout: options.handlerTimeout,
    log,
  })
  await archiveProbes(cacheDir, date, probes)

  // 直链有时效，探完立刻验，别等
  const candidates = []
  for (const probe of probes) {
    for (const attempt of probe.attempts || []) {
      if (attempt.ok && !attempt.skipped && attempt.url) candidates.push({ probe, attempt })
    }
  }
  log(`测活：${candidates.length} 条直链`)

  const checks = await checkCandidates(candidates, options)
  const aliveCount = checks.filter((c) => c.attempt.ok).length
  log(`测活通过 ${aliveCount}/${checks.length}`)

  const backends = backendsFromProbes(probes)
  const outFile = path.join(outDir, `我的音源${date}.js`)
  const reportFile = path.join(outDir, `报告-${date}.md`)

  const report = buildReportMarkdown({
    probes,
    backends,
    date,
    releases: collected.releases,
    failures: collected.failures,
  })
  await writeFile(reportFile, report, 'utf8')

  if (!backends.length) {
    return {
      ok: false,
      date,
      template: template.from,
      outFile: '',
      reportFile,
      total: scripts.length,
      alive: 0,
      platforms: [],
      backends: [],
      message: '没有任何后端通过测活，没有生成音源文件（报告里有每个脚本的死因）',
    }
  }

  const content = buildSourceFile({
    templateText: template.text,
    backends,
    name: '我的音源',
    date,
    releases: collected.releases,
    total: scripts.length,
  })
  await writeFile(outFile, content, 'utf8')

  return {
    ok: true,
    date,
    template: template.from,
    outFile,
    reportFile,
    total: scripts.length,
    alive: backends.length,
    platforms: [...new Set(backends.map((b) => b.platform))],
    backends: backends.map((b) => ({
      id: b.id,
      platform: b.platform,
      quality: b.quality,
      group: b.group,
      label: b.label,
      base: b.base + b.path,
    })),
    message: `生成 ${path.basename(outFile)}：${scripts.length} 个脚本里筛出 ${backends.length} 个可用后端`,
  }
}
