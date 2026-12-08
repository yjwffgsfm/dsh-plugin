/**
 * 网络层：统一的超时、中断与限长读取。
 *
 * 链路上有 TLS 检查时（企业代理、安全软件），Node 自带的 Mozilla 根证书不认那张中间人证书，
 * 原生 fetch 会直接 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`；浏览器和 curl 读的是系统证书库，所以不报。
 * 这里在首次请求前把系统 CA 并入 Node 默认库，而不是关掉证书校验。
 */
import tls from 'node:tls'

export const UA = 'lx-source-builder/1.0 (+DSH plugin)'

let caReady = false

export function ensureTrustedCAs() {
  if (caReady) return
  caReady = true
  try {
    if (typeof tls.setDefaultCACertificates !== 'function') return
    if (typeof tls.getCACertificates !== 'function') return
    const system = tls.getCACertificates('system')
    if (!Array.isArray(system) || system.length === 0) return
    tls.setDefaultCACertificates([...tls.rootCertificates, ...system])
  } catch {
    /* 拿不到系统证书就保持默认；真连不上会在请求处报出来 */
  }
}

/** 超时与调用方中断合成一个 signal，省得两套取消逻辑各写一遍。 */
function mergeSignals(timeout, signal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeout)
  const forward = () => controller.abort(signal.reason)
  if (signal) {
    if (signal.aborted) forward()
    else signal.addEventListener('abort', forward, { once: true })
  }
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', forward)
    },
  }
}

/** 读响应体，最多 maxBytes 字节；到量就取消流，不把整首歌拖进内存。 */
async function readBody(res, maxBytes) {
  if (!res.body) return Buffer.alloc(0)
  const reader = res.body.getReader()
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value || value.length === 0) continue
      chunks.push(Buffer.from(value))
      total += value.length
      if (maxBytes && total >= maxBytes) break
    }
  } finally {
    try { await reader.cancel() } catch { /* 流已经结束 */ }
  }
  const buf = Buffer.concat(chunks)
  return maxBytes && buf.length > maxBytes ? buf.subarray(0, maxBytes) : buf
}

/**
 * 发一个请求，返回缓冲区而不是解析好的 JSON —— 音频探测要按字节看。
 * @param {string} url
 * @param {{ method?: string, headers?: Record<string,string>, timeout?: number,
 *   body?: any, signal?: AbortSignal, maxBytes?: number }} [options]
 */
export async function httpRequest(url, options = {}) {
  ensureTrustedCAs()
  const { method = 'GET', headers = {}, timeout = 30000, body, signal, maxBytes = 0 } = options
  const merged = mergeSignals(timeout, signal)
  try {
    const res = await fetch(url, {
      method,
      body,
      redirect: 'follow',
      signal: merged.signal,
      headers: { 'User-Agent': UA, ...headers },
    })
    const buf = await readBody(res, maxBytes)
    return {
      status: res.status,
      ok: res.ok,
      headers: res.headers,
      body: buf,
      url: res.url,
      truncated: Boolean(maxBytes && buf.length >= maxBytes),
    }
  } finally {
    merged.cleanup()
  }
}

function httpError(res, url) {
  let detail = ''
  try {
    const body = JSON.parse(res.body.toString('utf8'))
    detail = (body && (body.message || body.error)) || ''
  } catch {
    /* 不是 JSON，只报状态码 */
  }
  const hint = res.status === 403 && /rate limit/i.test(detail)
    ? '（GitHub API 限速：未认证 60 次/小时）'
    : ''
  return new Error(`HTTP ${res.status}${detail ? '：' + detail : ''}${hint}  ${url}`)
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const RETRY_STATUS = new Set([502, 503, 504])

/** 要 JSON 的请求；5xx 与连接抖动重试一次，限速这类 4xx 不重试。 */
export async function getJson(url, options = {}) {
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(800)
    try {
      const res = await httpRequest(url, {
        ...options,
        headers: { Accept: 'application/vnd.github+json', ...(options.headers || {}) },
      })
      if (!res.ok) {
        const error = httpError(res, url)
        if (RETRY_STATUS.has(res.status) && attempt === 0) { lastError = error; continue }
        throw error
      }
      try {
        return JSON.parse(res.body.toString('utf8'))
      } catch {
        throw new Error(`返回的不是 JSON：${url}`)
      }
    } catch (error) {
      lastError = error
      const retryable = error && /^(ECONNRESET|ETIMEDOUT|EAI_AGAIN)/.test(String(error.cause && error.cause.code || ''))
      if (!retryable || attempt > 0) throw error
    }
  }
  throw lastError || new Error(`请求失败：${url}`)
}

/** 要原始字节的请求（zip、音频前几 KB）。连接抖动重试一次。 */
export async function getBuffer(url, options = {}) {
  let lastError
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await delay(1000)
    try {
      const res = await httpRequest(url, { ...options, headers: { Accept: '*/*', ...(options.headers || {}) } })
      if (!res.ok) throw httpError(res, url)
      return res.body
    } catch (error) {
      lastError = error
    }
  }
  throw lastError || new Error(`请求失败：${url}`)
}

/** 把底层错误翻译成一句人话，报告里要用。 */
export function describeError(error) {
  const code = (error && error.cause && error.cause.code) || (error && error.code) || ''
  if (code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' || code === 'SELF_SIGNED_CERT_IN_CHAIN' || code === 'CERT_HAS_EXPIRED') {
    return `TLS 证书链不被信任（${code}）：本机有 TLS 中间人，系统 CA 没能并入`
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败（ENOTFOUND）'
  if (code === 'ECONNREFUSED') return '连接被拒绝（ECONNREFUSED）'
  if (code === 'ECONNRESET') return '连接被重置（ECONNRESET）'
  if (error && error.name === 'AbortError') return '请求超时或被取消'
  return (error && error.message) || String(error)
}
