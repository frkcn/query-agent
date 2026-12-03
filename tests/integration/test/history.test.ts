import {
  type ConversationListItem,
  type MessageDto,
  newId,
  type SearchHit,
  textContent,
} from '@qa/contracts'
import { runs, withTenant } from '@qa/db'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALICE, BOB, DAVE, startRun, waitForRun } from '../src/helpers.ts'
import { type Stack, startStack } from '../src/stack.ts'

let s: Stack
beforeAll(async () => {
  s = await startStack({ agentSpeed: 0 })
})
afterAll(async () => {
  await s.close()
})

async function path(conversationId: string, email = ALICE) {
  const r = await s.call<{ items: MessageDto[] }>(
    email,
    'GET',
    `/api/conversations/${conversationId}/messages`,
  )
  return r.body.items
}

async function page(cursor?: string, limit = 2) {
  const q = new URLSearchParams({ limit: String(limit), ...(cursor ? { cursor } : {}) })
  const r = await s.call<{ items: ConversationListItem[]; nextCursor: string | null }>(
    DAVE,
    'GET',
    `/api/conversations?${q}`,
  )
  return r.body
}

describe('conversation list', () => {
  it('keyset pagination has no duplicates or gaps while a chat is bumped mid-way', async () => {
    const ids: string[] = []
    for (let i = 0; i < 5; i++) {
      const { conversationId, runId } = await startRun(s, `Revenue by month ${i}`, DAVE)
      await waitForRun(s, runId, undefined, 30_000, DAVE)
      ids.push(conversationId)
    }
    const first = await page()
    // Bump the oldest chat to the top after the first page was read.
    const oldest = ids[0] as string
    await s.call(DAVE, 'POST', `/api/conversations/${oldest}/messages`, {
      clientMessageId: newId(),
      text: '#happy again',
    })
    const seen = [...first.items.map((c) => c.id)]
    let cursor = first.nextCursor
    while (cursor) {
      const p = await page(cursor)
      seen.push(...p.items.map((c) => c.id))
      cursor = p.nextCursor
    }
    expect(new Set(seen).size).toBe(seen.length)
    // Every chat except the bumped one is still seen exactly once; the bumped one moved above.
    for (const id of ids.slice(1)) expect(seen).toContain(id)
  })
})

describe('delete and restore', () => {
  it('stops the run, hides the chat everywhere, and can be undone', async () => {
    const { conversationId, runId } = await startRun(s, '#long explain churn')
    const del = await s.call(ALICE, 'DELETE', `/api/conversations/${conversationId}`)
    expect(del.status).toBe(204)
    // The chat is hidden, so is its run endpoint; check the run in the database.
    await expect
      .poll(async () => {
        const [r] = await withTenant(s.db, { orgId: s.seeded.orgs.acme }, (tx) =>
          tx.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)),
        )
        return r?.status
      })
      .toBe('cancelled')
    expect((await s.call(ALICE, 'GET', `/api/conversations/${conversationId}`)).status).toBe(404)
    const list = await s.call<{ items: ConversationListItem[] }>(ALICE, 'GET', '/api/conversations')
    expect(list.body.items.map((c) => c.id)).not.toContain(conversationId)
    const found = await s.call<{ items: SearchHit[] }>(ALICE, 'GET', '/api/search?q=churn')
    expect(found.body.items.map((h) => h.conversationId)).not.toContain(conversationId)

    const restored = await s.call(ALICE, 'POST', `/api/conversations/${conversationId}/restore`)
    expect(restored.status).toBe(200)
    expect((await s.call(ALICE, 'GET', `/api/conversations/${conversationId}`)).status).toBe(200)
  })
})

describe('search', () => {
  it('finds message text with a highlighted snippet, and titles', async () => {
    const { conversationId, runId } = await startRun(s, '#long explain churn')
    await waitForRun(s, runId)
    const byText = await s.call<{ items: SearchHit[] }>(ALICE, 'GET', '/api/search?q=promo%20code')
    const hit = byText.body.items.find((h) => h.conversationId === conversationId)
    expect(hit?.snippet).toMatch(/<mark>promo<\/mark>/i)
    const byTitle = await s.call<{ items: SearchHit[] }>(
      ALICE,
      'GET',
      '/api/search?q=explain%20chu',
    )
    expect(byTitle.body.items.map((h) => h.conversationId)).toContain(conversationId)
  })

  it('never returns another org, or another member’s private chats; shared ones do appear', async () => {
    const { conversationId, runId } = await startRun(s, '#long explain churn', DAVE)
    await waitForRun(s, runId, undefined, 30_000, DAVE)
    const ids = async (email: string) =>
      (await s.call<{ items: SearchHit[] }>(email, 'GET', '/api/search?q=cohort')).body.items.map(
        (h) => h.conversationId,
      )
    expect(await ids(BOB)).toEqual([])
    expect(await ids(ALICE)).not.toContain(conversationId)
    await s.call(DAVE, 'PATCH', `/api/conversations/${conversationId}`, { visibility: 'org' })
    expect(await ids(ALICE)).toContain(conversationId)
  })
})

describe('branching', () => {
  it('regenerate adds a sibling answer; switching back shows the old one', async () => {
    const { conversationId, runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    const before = await path(conversationId)
    const firstAnswer = before.at(-1) as MessageDto

    const regen = await s.call<{ runId: string }>(
      ALICE,
      'POST',
      `/api/messages/${firstAnswer.id}/regenerate`,
      {
        clientRequestId: newId(),
      },
    )
    expect(regen.status).toBe(202)
    await waitForRun(s, regen.body.runId)
    const after = await path(conversationId)
    const second = after.at(-1) as MessageDto
    expect(second.id).not.toBe(firstAnswer.id)
    expect(second.siblingIds).toEqual([firstAnswer.id, second.id])
    expect(after).toHaveLength(2)

    await s.call(ALICE, 'PUT', `/api/conversations/${conversationId}/active-leaf`, {
      messageId: firstAnswer.id,
    })
    expect((await path(conversationId)).at(-1)?.id).toBe(firstAnswer.id)
  })

  it('edit adds a sibling question with its own answer; history follows the branch', async () => {
    const { conversationId, runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    const [question] = await path(conversationId)
    const edit = await s.call<{ runId: string }>(
      ALICE,
      'POST',
      `/api/messages/${question?.id}/edit`,
      {
        clientMessageId: newId(),
        text: '#tenant',
      },
    )
    expect(edit.status).toBe(202)
    await waitForRun(s, edit.body.runId)
    const branch = await path(conversationId)
    expect(branch.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(textContent(branch[0]?.parts ?? [])).toBe('#tenant')
    expect(branch[0]?.siblingIds).toHaveLength(2)
    expect(textContent(branch[1]?.parts ?? [])).toContain('tenant')
  })
})
