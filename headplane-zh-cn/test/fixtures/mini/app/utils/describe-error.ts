export function describeError(error: unknown): { title: string; description: string } {
  if (error instanceof Error && error.message.includes('reach Headscale')) {
    return {
      title: "Can't reach Headscale",
      description: "Check that Headscale is running and that Headplane can connect to it.",
    }
  }
  return {
    title: 'Something went wrong',
    description: 'An unexpected error occurred. Try again later.',
  }
}
