import type { ConversationDto, ConversationListItem, ProjectDto } from '@qa/contracts'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ALICE, BOB, DAVE, startRun, waitForRun } from '../src/helpers.ts'
import { type Stack, startStack, WEB_ORIGIN } from '../src/stack.ts'

let s: Stack
beforeAll(async () => {
  s = await startStack({ agentSpeed: 0 })
})
afterAll(async () => {
  await s.close()
})

describe('projects and conversation updates', () => {
  it('lists seeded projects, creates and renames one, files a chat into it', async () => {
    const list = await s.call<{ items: ProjectDto[] }>(ALICE, 'GET', '/api/projects')
    expect(list.body.items.map((p) => p.name)).toEqual(['Growth experiments', 'Retention Q4']) // newest first
    const created = await s.call<ProjectDto>(ALICE, 'POST', '/api/projects', { name: 'Pricing' })
    expect(created.status).toBe(201)
    const renamed = await s.call<ProjectDto>(ALICE, 'PATCH', `/api/projects/${created.body.id}`, {
      name: 'Pricing tests',
    })
    expect(renamed.body.name).toBe('Pricing tests')

    const { conversationId, runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    const moved = await s.call<ConversationDto>(
      ALICE,
      'PATCH',
      `/api/conversations/${conversationId}`,
      {
        projectId: created.body.id,
      },
    )
    expect(moved.body.projectId).toBe(created.body.id)
    const chats = await s.call<{ items: ConversationListItem[] }>(
      ALICE,
      'GET',
      '/api/conversations',
    )
    expect(chats.body.items.find((c) => c.id === conversationId)?.projectId).toBe(created.body.id)

    // Someone else's project cannot be used, and is invisible.
    expect(
      (await s.call(DAVE, 'PATCH', `/api/projects/${created.body.id}`, { name: 'x' })).status,
    ).toBe(404)
    expect((await s.call<{ items: ProjectDto[] }>(BOB, 'GET', '/api/projects')).body.items).toEqual(
      [],
    )
  })

  it('rejects a stale If-Match with 412', async () => {
    const { conversationId, runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    const conv = await s.call<ConversationDto>(ALICE, 'GET', `/api/conversations/${conversationId}`)
    const patch = (version: number, title: string) =>
      fetch(`${s.api.url}/api/conversations/${conversationId}`, {
        method: 'PATCH',
        headers: {
          cookie: '',
          origin: WEB_ORIGIN,
          'content-type': 'application/json',
          'if-match': String(version),
        },
        body: JSON.stringify({ title }),
      })
    const cookie = await s.signIn(ALICE)
    const withCookie = async (version: number, title: string) => {
      const res = await fetch(`${s.api.url}/api/conversations/${conversationId}`, {
        method: 'PATCH',
        headers: {
          cookie,
          origin: WEB_ORIGIN,
          'content-type': 'application/json',
          'if-match': String(version),
        },
        body: JSON.stringify({ title }),
      })
      return res.status
    }
    expect((await patch(conv.body.version, 'no cookie')).status).toBe(401)
    expect(await withCookie(conv.body.version, 'First rename')).toBe(200)
    expect(await withCookie(conv.body.version, 'Stale rename')).toBe(412)
  })

  it('shares a chat with the org: members can read it, not write to it', async () => {
    const { conversationId, runId } = await startRun(s, 'Revenue by month')
    await waitForRun(s, runId)
    expect((await s.call(DAVE, 'GET', `/api/conversations/${conversationId}`)).status).toBe(404)
    await s.call(ALICE, 'PATCH', `/api/conversations/${conversationId}`, { visibility: 'org' })
    expect((await s.call(DAVE, 'GET', `/api/conversations/${conversationId}`)).status).toBe(200)
    expect((await s.call(BOB, 'GET', `/api/conversations/${conversationId}`)).status).toBe(404)
    const write = await s.call(DAVE, 'POST', `/api/conversations/${conversationId}/messages`, {
      clientMessageId: crypto.randomUUID(),
      text: 'hi',
    })
    expect(write.status).toBe(403)
  })
})
