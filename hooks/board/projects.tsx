import type { HubContext, HubProject, PendingQuestion } from '../../types/board'
import { Action, Avatar, Card, Pill, lookFor, roleProps, withLook, type Look } from './kit'
import { parseQuestionSection } from './questions'
import { SPACE, TONE } from './tokens'

// Same window as hub-lib's ACTIVE_WINDOW: a conversation that wrote within it
// is active.
const ACTIVE_MS = 10 * 60_000

// Plain text of the activity column; null for no conversation within the day
// `orch-hub status` reads.
export const activityOf = (lastActivity: number | null, now: number): string => {
  if (lastActivity === null) {
    return 'aucune conversation'
  }
  const age = Math.max(0, now - lastActivity)
  if (age < ACTIVE_MS) {
    return 'active'
  }
  const minutes = Math.floor(age / 60_000)

  return minutes < 60
    ? `au repos depuis ${minutes} min`
    : `au repos depuis ${Math.floor(minutes / 60)} h`
}

// The pending questions of a project: the raw section `orch-hub status` gives,
// read by the same function as the project mode. A project whose profile is
// not approved has no state, hence none.
export const questionsOf = (project: HubProject): PendingQuestion[] =>
  project.state === null ? [] : parseQuestionSection(project.state.questions.split(/\r?\n/)).pending

// An answer sits in the inbox until the project's orchestrator applies it and
// moves the question to Answered, which is when the bullet leaves `pending`.
export const isWaiting = (project: HubProject, id: string): boolean =>
  project.inbox.answers?.includes(id) === true

// Rank 1 goes first; a tie keeps the registry order (the sort is stable).
export const byRank = (projects: HubProject[]): HubProject[] =>
  [...projects].sort((a, b) => a.rank - b.rank)

type ProjectsContext =HubContext & { look?: Look }

const rowOf = (context: ProjectsContext, project: HubProject) => {
  const { ui, now, actions } = context
  const { Box, Text, Button } = ui
  const questions = questionsOf(project)
  const waiting = questions.filter(one => isWaiting(project, one.id)).length

  return (
    <Box key={`project:${project.name}`} flexDirection="column" minWidth={0}>
      {Card(ui, {
        hue: project.paused ? TONE.muted : TONE.success,
        children: (
          <Box flexDirection="column" minWidth={0}>
            <Box flexDirection="row" gap={1} minWidth={0}>
              <Box flexShrink={0}>
                <Text {...roleProps(ui, 'id')} weight="semibold">{`${project.rank}.`}</Text>
              </Box>
              <Box flexGrow={1} flexShrink={1} minWidth={0}>
                <Text weight="semibold" wrap="wrap">{project.name}</Text>
              </Box>
              {project.paused && (
                <Box flexShrink={0}>{Pill(ui, { label: 'en pause', hue: TONE.muted })}</Box>
              )}
            </Box>
            <Text {...roleProps(ui, 'caption')} wrap="wrap">
              {`${activityOf(project.lastActivity, now)} · ${project.agents} ${project.agents > 1 ? 'agents' : 'agent'}`}
            </Text>
            {project.trust !== 'approved' && (
              <Text dimColor wrap="wrap">{`profil non approuvé (${project.trust}) : aucune question lue`}</Text>
            )}
            <Box flexDirection="row" flexWrap="wrap" gap={1} paddingTop={SPACE.section}>
              {/* Rank 1 goes first and ties are allowed: up stops at 1. */}
              {project.rank > 1 &&
                Action(ui, {
                  keyName: `rank:up:${project.name}`,
                  label: 'Monter',
                  onPress: () => actions.setRank(project.name, project.rank - 1),
                })}
              {Action(ui, {
                keyName: `rank:down:${project.name}`,
                label: 'Descendre',
                onPress: () => actions.setRank(project.name, project.rank + 1),
              })}
              {Action(ui, {
                keyName: `pause:${project.name}`,
                label: project.paused ? 'Reprendre' : 'Mettre en pause',
                onPress: () => actions.setPaused(project.name, !project.paused),
              })}
            </Box>
            {questions.length > 0 && (
              <Box flexDirection="column" minWidth={0} paddingTop={SPACE.section}>
                <Text weight="semibold">
                  {`${questions.length} ${questions.length > 1 ? 'questions' : 'question'}${waiting > 0 ? ` dont ${waiting} en attente d'application` : ''}`}
                </Text>
                {questions.map(question => (
                  <Box key={`question:${project.name}:${question.id}`} flexDirection="row" gap={1} minWidth={0}>
                    <Box flexShrink={0}>
                      <Button
                        key={`open:question:${project.name}:${question.id}`}
                        plain
                        onPress={() => actions.openQuestion(project.name, question.id)}
                      >
                        <Text {...roleProps(ui, 'id')} color="warning" weight="semibold">{question.id}</Text>
                      </Button>
                    </Box>
                    <Box flexGrow={1} flexShrink={1} minWidth={0}>
                      <Text wrap="wrap">{question.title}</Text>
                    </Box>
                    {isWaiting(project, question.id) && (
                      <Box flexShrink={0} alignSelf="flex-start">
                        {Pill(ui, { label: "en attente d'application", hue: TONE.info })}
                      </Box>
                    )}
                  </Box>
                ))}
              </Box>
            )}
          </Box>
        ),
      })}
    </Box>
  )
}

const detailOf = (context: ProjectsContext) => {
  const { ui, hub, actions } = context
  const { Box, Text, Input } = ui
  const open = hub.open
  const project = hub.status?.projects.find(one => one.name === open?.name)
  const question = project === undefined ? undefined : questionsOf(project).find(one => one.id === open?.id)
  const back = Action(ui, { keyName: 'detail:back', label: 'Retour', onPress: () => actions.closeQuestion() })
  if (open === null || project === undefined || question === undefined) {
    return (
      <Box flexDirection="column" gap={SPACE.section}>
        {back}
        <Text dimColor>Cette question n'attend plus de réponse.</Text>
      </Box>
    )
  }
  const entry = hub.blocks[`${open.name}:${open.id}`]
  const block = entry?.block ?? null
  const isSent = isWaiting(project, question.id)
  const paragraphs = (block?.context ?? '').split('\n\n').filter(one => one !== '')

  return (
    <Box flexDirection="column" gap={SPACE.section}>
      {back}
      <Box flexDirection="row" gap={1} minWidth={0}>
        <Box flexGrow={1} flexShrink={1} minWidth={0}>
          <Text {...roleProps(ui, 'title')} wrap="wrap">
            {`${project.name} · ${question.id} ${block?.title ?? question.title}`}
          </Text>
        </Box>
        {isSent && (
          <Box flexShrink={0} alignSelf="flex-start">
            {Pill(ui, { label: "en attente d'application", hue: TONE.info })}
          </Box>
        )}
      </Box>
      {block?.waits != null && (
        <Text {...roleProps(ui, 'caption')} wrap="wrap">{`Attend : ${block.waits}`}</Text>
      )}
      {block === null ? (
        <Box flexDirection="column" minWidth={0}>
          <Text wrap="wrap">{question.title}</Text>
          <Text dimColor wrap="wrap">
            {entry?.error != null
              ? `Bloc illisible (${entry.error}) : répondez avec vos mots.`
              : 'Lecture du bloc en cours, ou aucun bloc : répondez avec vos mots.'}
          </Text>
        </Box>
      ) : (
        <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
          {paragraphs.length > 0 &&
            Card(ui, {
              children: (
                <Box flexDirection="column" minWidth={0}>
                  <Text weight="semibold">Pourquoi cette question</Text>
                  {paragraphs.map((paragraph, at) => (
                    <Text key={`context:${at}`} wrap="wrap">{paragraph}</Text>
                  ))}
                </Box>
              ),
            })}
          {block.options.map(option => {
            const isRecommended = block.recommended === option.letter

            return (
              <Box key={`option:${option.letter}`} flexDirection="column" minWidth={0}>
                {Card(ui, {
                  inner: true,
                  children: (
                    <Box flexDirection="column" minWidth={0}>
                      <Box flexDirection="row" gap={1} minWidth={0}>
                        {Avatar(ui, { letter: option.letter, hue: isRecommended ? TONE.success : TONE.muted })}
                        <Box flexDirection="column" flexGrow={1} flexShrink={1} minWidth={0}>
                          <Box flexDirection="row" gap={1} minWidth={0}>
                            <Box flexShrink={1} minWidth={0}>
                              <Text weight="semibold" wrap="wrap">{option.title}</Text>
                            </Box>
                            {isRecommended && (
                              <Box flexShrink={0}>{Pill(ui, { label: 'recommandée', hue: TONE.success })}</Box>
                            )}
                          </Box>
                          {option.effect !== '' && <Text dimColor wrap="wrap">{option.effect}</Text>}
                        </Box>
                      </Box>
                      {!isSent && (
                        <Box minWidth={0} paddingTop={SPACE.section}>
                          {Action(ui, {
                            keyName: `answer:${open.name}:${question.id}:${option.letter}`,
                            label: `Répondre ${option.letter}`,
                            primary: isRecommended,
                            onPress: () => actions.answerOption(open.name, question.id, option.letter),
                          })}
                        </Box>
                      )}
                    </Box>
                  ),
                })}
              </Box>
            )
          })}
        </Box>
      )}
      {Input !== undefined && !isSent &&
        Card(ui, {
          children: (
            <Input
              key={`free:${open.name}:${question.id}`}
              label="Votre réponse"
              placeholder="avec vos mots"
              submitLabel="envoyer"
              onSubmit={(text: string) => actions.answerFree(open.name, question.id, text)}
            />
          ),
        })}
    </Box>
  )
}

// The hub's Board: every project, sorted by rank, and one question at a time
// when a detail is open. Missions, agents and notes stay in each project's own
// conversation.
export const renderProjects = (context: ProjectsContext) => {
  const ui = withLook(context.ui, context.look ?? lookFor('terminal', null))
  const shown = { ...context, ui }
  const { Box, Text } = ui
  const { hub, actions } = shown
  const projects = byRank(hub.status?.projects ?? [])

  return (
    <Box flexDirection="column" gap={SPACE.section}>
      {hub.open !== null ? (
        detailOf(shown)
      ) : (
        <Box flexDirection="column" gap={SPACE.section} minWidth={0}>
          <Text {...roleProps(ui, 'title')}>Projets</Text>
          {hub.status === null && hub.error === null && <Text dimColor>Lecture des projets…</Text>}
          {hub.status !== null && projects.length === 0 && (
            <Text dimColor>Aucun projet enregistré : orch-hub add &lt;dossier&gt;.</Text>
          )}
          {projects.map(project => rowOf(shown, project))}
          {(hub.status?.warnings ?? []).map((warning, at) => (
            <Text key={`warning:${at}`} dimColor wrap="wrap">{warning}</Text>
          ))}
        </Box>
      )}
      {hub.refusal !== null && <Text color="error" wrap="wrap">{hub.refusal}</Text>}
      {hub.error !== null && <Text color="error" wrap="wrap">{hub.error}</Text>}
      {hub.open === null &&
        Action(ui, { keyName: 'refresh', label: 'Actualiser', onPress: () => actions.refresh() })}
    </Box>
  )
}
