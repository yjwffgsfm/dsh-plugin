import type { ReactNode } from 'react'

export function PageHeader({ title, description }: { title: string; description?: string }) {
  return (
    <header>
      <h1>{title}</h1>
      {description ? <p>{description}</p> : null}
    </header>
  )
}

export function PageError({ page }: { page: string }) {
  return <p>{`Unable to load ${page}`}</p>
}
