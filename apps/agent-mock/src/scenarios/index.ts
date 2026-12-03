import * as scripts from './scripts.ts'
import type { Script } from './types.ts'

export const SCENARIOS = {
  happy: scripts.happy,
  long_text: scripts.longText,
  approval: scripts.approval,
  cost: scripts.cost,
  slow: scripts.slow,
  forbidden: scripts.forbidden,
  tenant_probe: scripts.tenantProbe,
  crash: scripts.crash,
  malformed: scripts.malformed,
  timeout: scripts.timeout,
} satisfies Record<string, Script>

export type ScenarioId = keyof typeof SCENARIOS

const TAGS: Record<string, ScenarioId> = {
  '#happy': 'happy',
  '#long': 'long_text',
  '#approval': 'approval',
  '#cost': 'cost',
  '#slow': 'slow',
  '#forbidden': 'forbidden',
  '#tenant': 'tenant_probe',
  '#crash': 'crash',
  '#malformed': 'malformed',
  '#timeout': 'timeout',
}

/** First match wins, so more specific phrases come first. */
const KEYWORDS: [RegExp, ScenarioId][] = [
  [/\bfull scan\b/i, 'slow'],
  [/\ball events\b/i, 'cost'],
  [/\b(e-?mails?|contacts?)\b/i, 'approval'],
  [/\bdrop\b/i, 'forbidden'],
  [/\bexplain\b/i, 'long_text'],
]

/** Depends only on the user's text, so the same prompt behaves the same in tests and demos. */
export function selectScenario(userText: string): ScenarioId {
  for (const [tag, id] of Object.entries(TAGS)) {
    if (userText.toLowerCase().includes(tag)) return id
  }
  for (const [re, id] of KEYWORDS) {
    if (re.test(userText)) return id
  }
  return 'happy'
}
