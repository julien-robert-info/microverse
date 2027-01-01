import type { TestBody } from 'claude-code/testing'

type Mount = Parameters<TestBody>[0]['ui']['mount']

// Any mounted drawing: what the tests' reading helpers take. `redraw` is left
// out because its props depend on the component, which ties the type to one.
export type Mounted = Omit<Awaited<ReturnType<Mount>>, 'redraw'>

declare function setTimeout(callback: () => void, ms: number): unknown

// Lets what is under way end: real time, for what no fake clock drives.
export const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// An engine value with only the fields a test needs. A field that does not
// exist, or of the wrong type, is still refused.
export const partial = <T,>(value: Partial<T>): T => value as T

// What a test knows is there: says so plainly when it is not.
export const must = <T,>(value: T | null | undefined): T => {
  if (value === undefined || value === null) {
    throw new Error('the test expected something here')
  }

  return value
}
