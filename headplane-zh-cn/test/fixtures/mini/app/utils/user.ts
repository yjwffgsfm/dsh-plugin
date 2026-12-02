export function isTaggedDevicesUser(user: { name: string }): boolean {
  return user.name === 'tagged-devices'
}

export function getUserDisplayName(user: { name: string }): string {
  if (isTaggedDevicesUser(user)) return 'Tag-owned'
  return user.name
}
