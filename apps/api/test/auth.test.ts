import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PASSWORD, setupApp, signIn, WEB_ORIGIN } from './helpers.ts'

let t: Awaited<ReturnType<typeof setupApp>>
beforeAll(async () => {
  t = await setupApp()
})
afterAll(async () => {
  await t.close()
})

describe('auth and org context', () => {
  it('sign-in sets an HttpOnly, SameSite=Lax session cookie', async () => {
    const res = await request(t.app)
      .post('/api/auth/sign-in/email')
      .set('origin', WEB_ORIGIN)
      .send({ email: 'alice@acme.test', password: PASSWORD })
    expect(res.status).toBe(200)
    const cookie = (res.headers['set-cookie'] as unknown as string[]).join('\n')
    expect(cookie).toMatch(/HttpOnly/i)
    expect(cookie).toMatch(/SameSite=Lax/i)
  })

  it('rejects a wrong password', async () => {
    const res = await request(t.app)
      .post('/api/auth/sign-in/email')
      .set('origin', WEB_ORIGIN)
      .send({ email: 'alice@acme.test', password: 'wrong-password' })
    expect(res.status).toBe(401)
  })

  it('has sign-up disabled', async () => {
    const res = await request(t.app)
      .post('/api/auth/sign-up/email')
      .set('origin', WEB_ORIGIN)
      .send({ email: 'eve@evil.test', password: 'whatever-123', name: 'Eve' })
    expect(res.status).toBeGreaterThanOrEqual(400)
  })

  it('/api/me without a session is 401', async () => {
    const res = await request(t.app).get('/api/me')
    expect(res.status).toBe(401)
    expect(res.body.error.code).toBe('unauthorized')
  })

  it('/api/me returns the active org and role', async () => {
    const alice = await signIn(t.app, 'alice@acme.test')
    const res = await request(t.app).get('/api/me').set('cookie', alice)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      user: { email: 'alice@acme.test' },
      org: { slug: 'acme' },
      role: 'owner',
    })

    const carol = await signIn(t.app, 'carol@acme.test')
    const c = await request(t.app).get('/api/me').set('cookie', carol)
    expect(c.body).toMatchObject({ org: { slug: 'acme' }, role: 'viewer' })

    const bob = await signIn(t.app, 'bob@globex.test')
    const b = await request(t.app).get('/api/me').set('cookie', bob)
    expect(b.body).toMatchObject({ org: { slug: 'globex' }, role: 'owner' })
    expect(b.body.orgs).toHaveLength(1)
  })

  it('refuses state-changing requests from a foreign origin', async () => {
    const alice = await signIn(t.app, 'alice@acme.test')
    const res = await request(t.app)
      .post('/api/me')
      .set('cookie', alice)
      .set('origin', 'https://evil.example')
      .send({})
    expect(res.status).toBe(403)
  })
})
