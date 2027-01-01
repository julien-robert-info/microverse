// A group the pattern always fills: `exec` types every group as maybe absent.
// For a group that is optional, or on one side of an `|`, read `found[n]` and
// handle its absence.
export const group = (found: RegExpExecArray | RegExpMatchArray, index: number) => found[index] as string
