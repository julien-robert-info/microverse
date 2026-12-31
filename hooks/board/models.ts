// The model families the Board names, and their hues: no engine call and no
// `.tsx` import.
import { PALETTE } from './tokens'

export const MODELS = ['Opus', 'Sonnet', 'Haiku'] as const

// `Other` holds the models none of them names.
export const MODEL_KEYS = [...MODELS, 'Other'] as const

export type ModelKey = (typeof MODEL_KEYS)[number]

export const modelOf = (model: string): ModelKey =>
  MODELS.find(name => new RegExp(name, 'i').test(model)) ?? 'Other'

export const FAMILY_HUE: Record<string, string> = {
  Opus: PALETTE.violet,
  Sonnet: PALETTE.teal,
  Haiku: PALETTE.blue,
}
