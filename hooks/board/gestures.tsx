import type { BoardContext, GestureName, OutboxItem } from '../../types/board'
import { Action, roleProps } from './kit'
import { gestureSend } from './outbox'
import { TONE } from './tokens'

// What each button asks the conversation. The Board starts nothing itself: the
// orchestrator applies its usual checks.
export const GESTURE_TEXT: Record<GestureName, string> = {
  launch:
    'Launch the next mission that is ready, with the usual checks (quota, profile, dependencies). ' +
    'If nothing can start, tell me why in one line.',
  pause:
    'Pause launches: start no new agent until I say so. Let the running agents finish and handle ' +
    'their results as usual. This is not a shutdown: keep the conversation going. ' +
    'Write "Launches: paused since <date>" in the state file.',
  resume:
    'Resume launches: remove the "Launches: paused" line from the state file, then go on with the usual checks.',
  report: 'Write the series report now.',
}

const LABEL: Record<GestureName, string> = {
  launch: 'Launch next',
  pause: 'Pause',
  resume: 'Resume',
  report: 'Report',
}

export const instructText = (id: string, text: string) => `About ${id}: ${text.trim()}`

// What follows a press, in place of its button; null once the button is back.
export const followUp = (line: OutboxItem | undefined) =>
  line?.stage === 'queued' ? 'waiting for the current turn' : line?.stage === 'sent' ? 'sent' : null

export const renderGestures = ({ ui, board, actions }: BoardContext) => {
  const { Box, Text } = ui
  const items = board.outbox?.items ?? []
  const isPaused = board.light?.state?.value.isPaused === true
  const names: GestureName[] = isPaused ? ['resume', 'report'] : ['launch', 'pause', 'report']

  return names.map(name => {
    const line = gestureSend(items, name)
    const progress = followUp(line)

    return progress !== null ? (
      <Text key={`gesture:${name}`} {...roleProps(ui, 'secondary')} color={TONE.muted}>
        {`${LABEL[name]}: ${progress}`}
      </Text>
    ) : (
      <Box key={`gesture:row:${name}`} flexDirection="row" alignItems="center" columnGap={1}>
        {Action(ui, { keyName: `gesture:${name}`, label: LABEL[name], onPress: () => actions.sendGesture(name) })}
        {line?.stage === 'unconfirmed' && (
          <Text {...roleProps(ui, 'caption')} color={TONE.muted}>
            not confirmed
          </Text>
        )}
      </Box>
    )
  })
}
