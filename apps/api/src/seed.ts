import { newId } from '@qa/contracts'
import {
  createDb,
  type Db,
  dataSources,
  member,
  organization,
  projects,
  session,
  user,
  withTenant,
} from '@qa/db'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { createAuth, type Role } from './auth.ts'

export const SEED_ORGS = [
  { slug: 'acme', name: 'Acme', chUser: 'tenant_acme' },
  { slug: 'globex', name: 'Globex', chUser: 'tenant_globex' },
] as const

export const SEED_USERS: { email: string; name: string; org: 'acme' | 'globex'; role: Role }[] = [
  { email: 'alice@acme.test', name: 'Alice Owner', org: 'acme', role: 'owner' },
  { email: 'dave@acme.test', name: 'Dave Member', org: 'acme', role: 'member' },
  { email: 'carol@acme.test', name: 'Carol Viewer', org: 'acme', role: 'viewer' },
  { email: 'bob@globex.test', name: 'Bob Owner', org: 'globex', role: 'owner' },
]

export interface SeedResult {
  orgs: Record<'acme' | 'globex', string>
  users: Record<string, string>
}

/**
 * Idempotent demo seed: orgs, users (through better-auth so passwords are hashed its way),
 * memberships and one ClickHouse data source per org. Accounts are seeded only; the app itself
 * has sign-up disabled.
 */
export async function seed(db: Db, password: string): Promise<SeedResult> {
  const auth = createAuth({
    db,
    secret: 'seed-only-secret-seed-only-secret!!',
    baseURL: 'http://localhost',
    trustedOrigins: [],
    allowSignUp: true,
  })

  const orgs = {} as SeedResult['orgs']
  for (const o of SEED_ORGS) {
    await db.insert(organization).values({ name: o.name, slug: o.slug }).onConflictDoNothing()
    const [row] = await db.select().from(organization).where(eq(organization.slug, o.slug))
    if (!row) throw new Error(`org ${o.slug} missing`)
    orgs[o.slug] = row.id

    await withTenant(db, { orgId: row.id }, (tx) =>
      tx
        .insert(dataSources)
        .values({
          id: newId(),
          orgId: row.id,
          name: 'Production warehouse',
          config: {
            database: 'analytics',
            user: o.chUser,
            secretEnv: `CH_${o.chUser.toUpperCase()}_PASSWORD`,
          },
          tableAllowlist: [
            'analytics.orders',
            'analytics.customers',
            'analytics.events',
            'analytics.products',
          ],
          maskedColumns: ['customers.email', 'customers.phone'],
          // A full scan of analytics.events (~7M rows for acme) needs approval.
          approvalRowThreshold: 5_000_000,
        })
        .onConflictDoUpdate({
          target: [dataSources.orgId, dataSources.name],
          set: {
            tableAllowlist: sql`excluded.table_allowlist`,
            maskedColumns: sql`excluded.masked_columns`,
            approvalRowThreshold: sql`excluded.approval_row_threshold`,
          },
        }),
    )
  }

  const users: SeedResult['users'] = {}
  for (const u of SEED_USERS) {
    let [row] = await db.select().from(user).where(eq(user.email, u.email))
    if (!row) {
      await auth.api.signUpEmail({ body: { email: u.email, password, name: u.name } })
      ;[row] = await db.select().from(user).where(eq(user.email, u.email))
    }
    if (!row) throw new Error(`user ${u.email} missing`)
    users[u.email] = row.id
    await db
      .insert(member)
      .values({ organizationId: orgs[u.org], userId: row.id, role: u.role })
      .onConflictDoNothing()
  }
  // Sidebar folders for the demo user.
  const alice = users['alice@acme.test']
  if (alice) {
    await withTenant(db, { orgId: orgs.acme }, async (tx) => {
      for (const name of ['Retention Q4', 'Growth experiments']) {
        const [exists] = await tx
          .select({ id: projects.id })
          .from(projects)
          .where(and(eq(projects.ownerUserId, alice), eq(projects.name, name)))
        if (!exists) {
          await tx
            .insert(projects)
            .values({ id: newId(), orgId: orgs.acme, ownerUserId: alice, name })
        }
      }
    })
  }
  // Sign-up creates a session for each new user; drop those so nothing stale lingers.
  await db.delete(session).where(inArray(session.userId, Object.values(users)))
  return { orgs, users }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const url = process.env.DATABASE_URL_APP
  const password = process.env.SEED_PASSWORD
  if (!url || !password) throw new Error('DATABASE_URL_APP and SEED_PASSWORD must be set')
  const h = createDb(url, { max: 2 })
  const r = await seed(h.db, password)
  await h.close()
  console.log('seeded', r)
}
