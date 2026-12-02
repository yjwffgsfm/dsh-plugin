export function UserRow({ user }: { user: User }) {
  const display = getUserDisplayName(user)
  return (
    <tr>
      <td>{display}</td>
      <td>{user.email ?? 'None'}</td>
    </tr>
  )
}
