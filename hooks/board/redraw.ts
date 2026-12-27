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

// The desktop app rebuilds the panel at each answer to `ui.render` and may lose one row doing
// so. It reports that row as a move of the person, whose redraw would lose the next one, and so
// on. It comes right after the draw, and always goes up.
export const ECHO_MS = 250

export type EchoGuard = {
  drawn: (at: number) => void
  isEcho: (by: number, at: number) => boolean
}

// A draw accounts for the first move after it only: a slow scroll of one row at a time goes on.
export const echoGuard = (): EchoGuard => {
  let drawnAt: number | undefined
  return {
    drawn: at => {
      drawnAt = at
    },
    isEcho: (by, at) => {
      const since = drawnAt === undefined ? Infinity : at - drawnAt
      drawnAt = undefined
      return by === -1 && since <= ECHO_MS
    },
  }
}
