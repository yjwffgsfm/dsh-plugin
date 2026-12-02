export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

export function failConfig(message: string): never {
  console.error(message)
  process.exit(1)
}

export function validateConfig(config: Record<string, unknown>): void {
  if (typeof config.server !== 'object') {
    failConfig('Invalid configuration: server section is missing')
  }
  if (config.policy !== undefined && typeof config.policy !== 'object') {
    failConfig('Invalid configuration: policy must be an object')
  }
}
