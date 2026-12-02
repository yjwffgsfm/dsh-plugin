export function getTSVersion(machine: { version?: string }): string {
  if (machine.version === undefined || machine.version === '') return 'Unknown'
  return machine.version
}

export function isUpdateAvailable(current: string, latest: string): boolean {
  if (current === 'Unknown') return false
  return current !== latest
}

export function formatOS(os: string): string {
  if (os === '') return 'Unknown'
  return os.toLowerCase() === 'windows' ? 'Windows' : os
}

export function formatRoutes(routes: string[]): string {
  if (routes.length === 0) return 'None'
  return routes.join(', ')
}
