// Runs jobs one at a time, in the order they were asked for. A job that fails doesn't stop the ones after it.
export function oneAtATime() {
  let last: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const mine = last.then(job)
    last = mine.catch(() => {})
    return mine
  }
}
