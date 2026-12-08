/**
 * 探针：在 vm 沙箱里把音源脚本跑起来，看它注册了什么、向哪里要歌。
 *
 * 这些脚本基本都混淆过（jsjiami / obfuscator.io），静态抠不出后端地址。但它们的接口很窄：
 * 拿到 `globalThis.lx` 之后只会 on('request') 收活、send('inited') 报能力、用 lx.request
 * 发请求。所以把 lx 换成我们自己的一套，脚本照跑，能力清单和它真正请求的 URL 就都录下来了。
 *
 * 隔离程度要说清楚：vm 是「同一进程内的隔离上下文」，不是安全边界（Node 官方文档同样结论）。
 * 这里能做的是把宿主全局收窄到脚本真正需要的几个，断开 `constructor` 原型链，并在跑完后
 * 清掉脚本留下的定时器 —— 挡住误伤，不假装能挡住刻意越狱。真要跑不可信代码得换 worker
 * 加权限模型，那是另一套架构。
 */
import vm from 'node:vm'
import { readFile } from 'node:fs/promises'
import { inflateSync, inflateRawSync, deflateSync, deflateRawSync } from 'node:zlib'
import { createHash, randomBytes, publicEncrypt, createCipheriv, createDecipheriv } from 'node:crypto'
import { httpRequest, describeError } from './net.js'

/**
 * 默认测试曲目。
 *
 * QQ 音乐上有周杰伦《青花瓷》和 S.H.E《热带雨林》的原版；网易云没有这两首的原版
 * （版权原因，搜出来全是翻唱），所以 wy 用的是同名、时长接近原曲的完整录音 ——
 * 测的是「这个后端能不能给出整首歌」，不是「有没有这两首的版权」。
 * 没有曲目的平台（kw / kg / mg）会跳过并在报告里标「未测」。
 */
export const DEFAULT_TRACKS = {
  wy: [
    { songmid: '259138', name: '青花瓷', singer: '刘芳' },
    { songmid: '1929370348', name: '热带雨林', singer: '汤圆圆' },
  ],
  tx: [
    { songmid: '002qU5aY3Qu24y', name: '青花瓷', singer: '周杰伦' },
    { songmid: '003uqixR0MtCUw', name: '热带雨林', singer: 'S.H.E' },
  ],
  kw: [],
  kg: [],
  mg: [],
}

const LX_EVENT_NAMES = { request: 'request', inited: 'inited', updateAlert: 'updateAlert' }

function headersToObject(headers) {
  const out = {}
  if (!headers) return out
  for (const [k, v] of headers.entries()) out[k.toLowerCase()] = v
  return out
}

/** 断开宿主原型链：脚本拿不到 `fn.constructor`，就少了一条直通宿主 Function 的路。 */
function detachPrototype(fn) {
  if (typeof fn !== 'function') return fn
  try { Object.setPrototypeOf(fn, null) } catch { /* 有些内置函数不可改 */ }
  return fn
}

/** LX 的 utils.crypto 里那几个最常被用到的，用 node:crypto 兜住。 */
function cryptoShim() {
  const toBuf = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(String(v)))
  const isEcb = (mode) => String(mode || 'cbc').toLowerCase().includes('ecb')
  // LX 允许 16 / 24 / 32 字节三种密钥，截断成 16 会让 192/256 位的后端全解错
  const algo = (key) => {
    const bits = toBuf(key).length >= 32 ? 256 : toBuf(key).length >= 24 ? 192 : 128
    return `aes-${bits}`
  }
  return {
    md5: detachPrototype((v) => createHash('md5').update(toBuf(v)).digest('hex')),
    sha1: detachPrototype((v) => createHash('sha1').update(toBuf(v)).digest('hex')),
    randomBytes: detachPrototype((n) => randomBytes(n)),
    aesEncrypt: detachPrototype((buffer, mode, key, iv) => {
      const cipher = createCipheriv(algo(key) + (isEcb(mode) ? '-ecb' : '-cbc'), toBuf(key), isEcb(mode) ? null : toBuf(iv).subarray(0, 16))
      return Buffer.concat([cipher.update(toBuf(buffer)), cipher.final()])
    }),
    aesDecrypt: detachPrototype((buffer, mode, key, iv) => {
      const decipher = createDecipheriv(algo(key) + (isEcb(mode) ? '-ecb' : '-cbc'), toBuf(key), isEcb(mode) ? null : toBuf(iv).subarray(0, 16))
      return Buffer.concat([decipher.update(toBuf(buffer)), decipher.final()])
    }),
    rsaEncrypt: detachPrototype((buffer, key) => publicEncrypt(
      { key: String(key).replace(/\\n/g, '\n'), padding: 1 /* RSA_PKCS1_PADDING */ },
      toBuf(buffer),
    )),
  }
}

/**
 * 定时器垫片：记下脚本开过的每一个定时器，探完统一清掉。
 * 音源脚本常留一个心跳 interval，不清理会让宿主进程一直挂着。
 */
function createTimers() {
  const active = new Map()
  let seq = 0
  const set = (repeat) => detachPrototype((callback, ms, ...args) => {
    const id = ++seq
    if (typeof callback !== 'function') return id
    const handle = repeat
      ? setInterval(callback, ms, ...args)
      : setTimeout(() => { active.delete(id); try { callback(...args) } catch { /* 脚本自己的锅 */ } }, ms)
    active.set(id, { repeat, handle })
    return id
  })
  const clear = detachPrototype((id) => {
    const entry = active.get(id)
    if (!entry) return
    active.delete(id)
    if (entry.repeat) clearInterval(entry.handle)
    else clearTimeout(entry.handle)
  })
  return {
    api: { setTimeout: set(false), setInterval: set(true), clearTimeout: clear, clearInterval: clear },
    dispose() {
      for (const entry of active.values()) {
        if (entry.repeat) clearInterval(entry.handle)
        else clearTimeout(entry.handle)
      }
      active.clear()
    },
  }
}

function buildSandbox(record, options, script) {
  // 有的脚本一次取链要先搜索、再换 id、再取直链，40 次不够用
  const requestBudget = options.maxRequests || 60
  let requestCount = 0
  const timers = createTimers()

  const lx = Object.create(null)
  lx.EVENT_NAMES = LX_EVENT_NAMES
  lx.env = 'desktop'
  lx.version = '2.0.0'
  // 新版 LX 会把脚本自己的注释头交给脚本（不少脚本用来拼请求标识）
  const meta = (script && script.meta) || {}
  lx.currentScriptInfo = Object.assign(Object.create(null), {
    name: meta.name || '',
    version: meta.version || '',
    author: meta.author || '',
    description: meta.description || '',
    homepage: meta.homepage || '',
  })
  lx.on = detachPrototype((name, handler) => {
    if (typeof handler === 'function') record.handlers[name] = handler
  })
  lx.send = detachPrototype((name, data) => {
    record.sent.push({ name, data })
    return Promise.resolve()
  })
  lx.request = detachPrototype((url, reqOptions, callback) => {
    const opts = reqOptions || {}
    const entry = { url: String(url), method: (opts.method || 'GET').toUpperCase(), status: 0, error: '' }
    record.requests.push(entry)

    if (requestCount++ >= requestBudget) {
      entry.error = '探针请求数超过上限'
      try { callback(new Error(entry.error)) } catch { /* 脚本自己抛的，忽略 */ }
      return () => {}
    }

    const controller = new AbortController()
    const body = opts.body === undefined ? undefined : (Buffer.isBuffer(opts.body) ? opts.body : String(opts.body))

    httpRequest(entry.url, {
      method: entry.method,
      headers: opts.headers || {},
      body,
      timeout: options.requestTimeout || 12000,
      signal: controller.signal,
    }).then((res) => {
      if (controller.signal.aborted) return
      entry.status = res.status
      const text = res.body.toString('utf8')
      const response = { statusCode: res.status, status: res.status, headers: headersToObject(res.headers), body: text }
      try { callback(null, response, text) } catch (error) { entry.error = '脚本处理响应时抛错：' + ((error && error.message) || error) }
    }).catch((error) => {
      if (controller.signal.aborted) return
      entry.error = describeError(error)
      try { callback(error) } catch { /* 交给脚本自己处理 */ }
    })

    return detachPrototype(() => controller.abort())
  })
  lx.utils = {
    crypto: cryptoShim(),
    buffer: {
      from: detachPrototype((v, enc) => Buffer.from(v, enc)),
      bufToString: detachPrototype((buf, format) => Buffer.from(buf).toString(format || 'utf8')),
    },
    // 解密脚本常自带一段 deflate/base64 解压，这里用 node:zlib 兜住同步版本
    zlib: {
      inflate: detachPrototype((buf) => inflateSync(Buffer.from(buf))),
      inflateRaw: detachPrototype((buf) => inflateRawSync(Buffer.from(buf))),
      deflate: detachPrototype((buf) => deflateSync(Buffer.from(buf))),
      deflateRaw: detachPrototype((buf) => deflateRawSync(Buffer.from(buf))),
    },
  }

  // 混淆脚本会调 console 上任意名字的方法（table / trace / group…），用 Proxy 全接住
  const consoleStub = new Proxy({}, {
    get: (_target, key) => (key === 'then' ? undefined : () => {}),
  })

  // 只放脚本真正会碰的全局。Object / Array / Promise / JSON / Math / Date 这些让 context
  // 用自己的 realm 内建，别把宿主的那份塞进来。
  const sandbox = {
    lx,
    console: consoleStub,
    setTimeout: timers.api.setTimeout,
    clearTimeout: timers.api.clearTimeout,
    setInterval: timers.api.setInterval,
    clearInterval: timers.api.clearInterval,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
  }
  sandbox.globalThis = sandbox
  sandbox.window = sandbox
  sandbox.self = sandbox
  return { context: vm.createContext(sandbox), timers }
}

/** 从录到的请求里估一个后端基址：origin + 前 1~2 段固定路径。 */
function guessEndpoint(url) {
  try {
    const u = new URL(url)
    const segments = u.pathname.split('/').filter(Boolean)
    const fixed = segments.filter((s) => !/^\d+$/.test(s) && !/^[0-9a-f]{16,}$/i.test(s)).slice(0, 2)
    return u.origin + (fixed.length ? '/' + fixed.join('/') + '/' : '/')
  } catch {
    return ''
  }
}

/**
 * 跑一个脚本。
 * @param {{ path: string, file: string, group?: string, source?: string,
 *   meta?: { name?: string, version?: string, author?: string, description?: string, homepage?: string } }} script
 * @param {{ text?: string, tracks?: Record<string, any[]>, runTimeout?: number,
 *   requestTimeout?: number, handlerTimeout?: number, maxRequests?: number }} options
 */
export async function probeScript(script, options = {}) {
  const text = options.text
  const result = {
    source: script.source || '',
    group: script.group || '',
    file: script.file,
    loaded: false,
    error: '',
    platforms: {},
    attempts: [],
  }
  if (!text) {
    result.error = '没有脚本文本'
    return result
  }

  const record = { handlers: {}, sent: [], requests: [] }
  const tracks = options.tracks || DEFAULT_TRACKS

  const { context, timers } = buildSandbox(record, options, script)
  try {
    vm.runInContext(text, context, { filename: script.file, timeout: options.runTimeout || 15000 })
    result.loaded = true
  } catch (error) {
    result.error = '加载失败：' + ((error && error.message) || error)
    return result
  }

  try {
    return await collectCapabilities(record, result, tracks, options)
  } finally {
    timers.dispose()
  }
}

async function collectCapabilities(record, result, tracks, options) {
  // 能力清单
  const inited = record.sent.filter((s) => s.name === 'inited').pop()
  const sources = (inited && inited.data && inited.data.sources) || {}
  for (const [platform, info] of Object.entries(sources)) {
    if (!info || info.type !== 'music') continue
    result.platforms[platform] = Array.isArray(info.qualitys) ? [...info.qualitys] : []
  }

  const handler = record.handlers[LX_EVENT_NAMES.request]
  if (typeof handler !== 'function') {
    result.error = '没有注册 request 处理器'
    return result
  }

  // 有的脚本不 send('inited')，能力清单是空的，但 request 处理器照样能用。
  // 这种情况退化成按 LX 的五大平台逐个试探，能出链就说明它其实支持。
  if (!Object.keys(result.platforms).length) {
    for (const platform of options.fallbackPlatforms || ['wy', 'tx', 'kw', 'kg', 'mg']) {
      result.platforms[platform] = ['320k']
    }
    result.platformsGuessed = true
  }

  // 每个平台挑最高音质测一次；一百多张网撒下去没必要
  const order = ['flac24bit', 'flac', '320k', '128k']
  for (const [platform, qualities] of Object.entries(result.platforms)) {
    const quality = order.find((q) => qualities.includes(q)) || qualities[0]
    const allTracks = tracks[platform] || []
    // 配了几首就测几首：多首歌投票比单曲更能说明问题
    const list = options.tracksPerPlatform ? allTracks.slice(0, options.tracksPerPlatform) : allTracks
    if (!list.length) {
      result.attempts.push({ platform, quality, ok: false, skipped: true, error: '没有测试曲目' })
      continue
    }
    for (const track of list) {
      const before = record.requests.length
      const attempt = { platform, quality, track: track.songmid, ok: false, url: '', error: '' }
      try {
        const info = {
          type: quality,
          musicInfo: {
            songmid: track.songmid, songId: track.songmid, id: track.songmid, hash: track.songmid,
            name: track.name, singer: track.singer, source: platform,
          },
        }
        // 两个 promise 都要吃掉自己的 rejection：race 输掉的那一个如果没人接，
        // 就是一个 unhandledRejection，会把整个进程带走。
        const handlerPromise = Promise.resolve(handler({ source: platform, action: 'musicUrl', info }))
        handlerPromise.catch(() => {})

        let timer = null
        const timeoutPromise = new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('处理器超时')), options.handlerTimeout || 20000)
        })
        timeoutPromise.catch(() => {})

        let value
        try {
          value = await Promise.race([handlerPromise, timeoutPromise])
        } finally {
          if (timer) clearTimeout(timer)
        }
        const url = typeof value === 'string' ? value : (value && (value.url || value.data)) || ''
        if (/^https?:\/\//i.test(String(url))) {
          attempt.ok = true
          attempt.url = String(url)
        } else {
          attempt.error = '没返回 http 直链：' + JSON.stringify(value).slice(0, 160)
        }
      } catch (error) {
        attempt.error = describeError(error) || '处理器报错'
      }
      attempt.requests = record.requests.slice(before).map((r) => ({ url: r.url, status: r.status, error: r.error }))
      result.attempts.push(attempt)
    }
  }

  return result
}

/** 一串脚本串行跑（并发会让限流和风控判断失真）。单条出错不拖垮整批。 */
export async function probeAll(scripts, options = {}) {
  const out = []
  const log = options.log || (() => {})
  for (let i = 0; i < scripts.length; i++) {
    const script = scripts[i]
    log(`探测 ${i + 1}/${scripts.length}：${script.group ? script.group + '/' : ''}${script.file}`)
    try {
      const text = await readFile(script.path, 'utf8')
      out.push(await probeScript(script, { ...options, text }))
    } catch (error) {
      out.push({
        source: script.source || '',
        group: script.group || '',
        file: script.file,
        loaded: false,
        error: String((error && error.message) || error),
        platforms: {},
        attempts: [],
      })
    }
  }
  return out
}
