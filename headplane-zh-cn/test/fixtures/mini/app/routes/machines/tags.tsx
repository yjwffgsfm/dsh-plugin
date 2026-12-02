import { Link } from '@tanstack/react-router'
import { Code } from '~/components/code'

export function TagsWarning({ undeclaredTags }: { undeclaredTags: string[] }) {
  if (undeclaredTags.length === 0) return null
  return (
    <p>
      {undeclaredTags.join(', ')} {undeclaredTags.length === 1 ? "isn't" : "aren't"} declared
      under <Code>tagOwners</Code>, so no rule will match{' '}
      {undeclaredTags.length === 1 ? 'it' : 'them'}. Declare{' '}
      {undeclaredTags.length === 1 ? 'it' : 'them'} in <Link to="/acls">Access Control</Link>.
    </p>
  )
}
