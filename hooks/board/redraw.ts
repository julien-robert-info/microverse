// The app asks for the whole tree again at each step of a scroll, which the Board does not
// depend on: the last tree answers while its key is the same one. The key holds the versions of
// the values the Board reads, since two reads of one value give two objects.
export type Kept<T> = {
  find: (key: string) => T | undefined
  keep: (key: string, tree: T) => T
}

export const keepLast = <T>(): Kept<T> => {
  let last: { key: string; tree: T } | undefined
  return {
    find: key => (last?.key === key ? last.tree : undefined),
    keep: (key, tree) => {
      last = { key, tree }
      return tree
    },
  }
}
