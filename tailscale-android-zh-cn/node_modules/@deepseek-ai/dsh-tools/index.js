/**
 * 测试替身：模拟 `@deepseek-ai/dsh-tools` 的 `defineTool` 契约。
 *
 * 真实实现会对 author schema 做严格编译（每个节点必须有 |type| 或 oneOf、
 * object 必须显式声明 additionalProperties、required 只允许字面 true、
 * enum 必须是非空数组，参数根是隐式开放对象）。这里复刻这些规则，
 * 让自测在没有 asar 内包解析能力的环境里也能抓出 schema 错误。
 */

const VALUE_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'null', 'array', 'object', 'json'])
const ANNOTATIONS = new Set(['description', 'title', 'default', 'examples'])

/**
 * 校验一个 author schema 节点。
 * @param {any} node
 * @param {string} where
 * @param {boolean} allowRequired
 */
function checkNode(node, where, allowRequired) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    throw new Error(`${where} must be a value schema object`)
  }
  const allowed = new Set([...ANNOTATIONS, ...(allowRequired ? ['required'] : [])])
  if (Object.hasOwn(node, 'oneOf')) {
    for (const key of Object.keys(node)) {
      if (!allowed.has(key) && key !== 'oneOf' && key !== 'type') throw new Error(`${where} has unknown key ${key}`)
    }
    if (!Array.isArray(node.oneOf) || node.oneOf.length < 2) throw new Error(`${where}.oneOf must have >= 2 branches`)
    node.oneOf.forEach((branch, index) => checkNode(branch, `${where}.oneOf[${index}]`, false))
    return
  }
  if (!Object.hasOwn(node, 'type')) throw new Error(`${where} must declare type or oneOf`)
  if (!VALUE_TYPES.has(node.type)) throw new Error(`${where}.type invalid: ${node.type}`)
  for (const key of Object.keys(node)) {
    if (allowed.has(key)) continue
    if (['type', 'enum', 'const', 'items', 'properties', 'additionalProperties'].includes(key)) continue
    throw new Error(`${where} has unknown key ${key}`)
  }
  if (Object.hasOwn(node, 'required') && node.required !== true) {
    throw new Error(`${where}.required must be true when present`)
  }
  if (node.type === 'object') {
    if (typeof node.additionalProperties !== 'boolean') {
      throw new Error(`${where}.additionalProperties must be explicitly true or false`)
    }
    if (node.properties !== undefined) {
      for (const [key, child] of Object.entries(node.properties)) {
        checkNode(child, `${where}.properties.${key}`, true)
      }
    }
  }
  if (node.type === 'array' && node.items !== undefined) checkNode(node.items, `${where}.items`, false)
  if (Object.hasOwn(node, 'enum')) {
    if (!Array.isArray(node.enum) || node.enum.length === 0) throw new Error(`${where}.enum must be a non-empty array`)
  }
}

/**
 * 复刻 defineTool。
 * @param {object} options
 * @returns {object}
 */
export function defineTool(options) {
  if (typeof options?.name !== 'string' || options.name === '') throw new Error('defineTool: name required')
  if (typeof options.description !== 'string' || options.description === '') throw new Error('defineTool: description required')
  if (typeof options.execute !== 'function') throw new Error('defineTool: execute required')
  if (options.output === undefined || typeof options.output.render !== 'function') {
    throw new Error(`tool "${options.name}" must declare output { schema, render }`)
  }
  for (const [key, node] of Object.entries(options.parameters ?? {})) {
    checkNode(node, `parameters.${key}`, true)
  }
  checkNode(options.output.schema, 'schema', false)

  const parameters = {
    type: 'object',
    properties: options.parameters ?? {},
    required: Object.entries(options.parameters ?? {})
      .filter(([, node]) => node.required === true)
      .map(([key]) => key),
  }

  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: options.output.schema,
      render: options.output.render,
      ...(options.output.presentationMeta === undefined ? {} : { presentationMeta: options.output.presentationMeta }),
    },
    execute: options.execute,
  }
}

export default { defineTool }
