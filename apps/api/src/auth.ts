import { type Db, member, schema } from '@qa/db'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { organization } from 'better-auth/plugins'
import { createAccessControl } from 'better-auth/plugins/access'
import {
  adminAc,
  defaultStatements,
  memberAc,
  ownerAc,
} from 'better-auth/plugins/organization/access'
import { asc, eq } from 'drizzle-orm'

export const ROLES = ['viewer', 'member', 'admin', 'owner'] as const
export type Role = (typeof ROLES)[number]

export function isRole(r: string): r is Role {
  return (ROLES as readonly string[]).includes(r)
}

/** viewer < member < admin < owner. */
export function roleAtLeast(role: Role, min: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(min)
}

const ac = createAccessControl(defaultStatements)
const orgRoles = {
  owner: ac.newRole(ownerAc.statements),
  admin: ac.newRole(adminAc.statements),
  member: ac.newRole(memberAc.statements),
  // Read-only in our app: no organization-management permissions at all.
  viewer: ac.newRole({}),
}

export interface AuthOptions {
  db: Db
  secret: string
  baseURL: string
  trustedOrigins: string[]
  /** Sign-up is off in the app (accounts are seeded); the seed script turns it on. */
  allowSignUp?: boolean
}

export function createAuth(opts: AuthOptions) {
  return betterAuth({
    secret: opts.secret,
    baseURL: opts.baseURL,
    basePath: '/api/auth',
    trustedOrigins: opts.trustedOrigins,
    database: drizzleAdapter(opts.db, { provider: 'pg', schema }),
    emailAndPassword: { enabled: true, disableSignUp: !opts.allowSignUp },
    advanced: { database: { generateId: 'uuid' } },
    plugins: [
      organization({
        ac,
        roles: orgRoles,
        allowUserToCreateOrganization: false,
      }),
    ],
    databaseHooks: {
      session: {
        create: {
          // New sessions start in the user's first organization.
          before: async (session) => {
            const [first] = await opts.db
              .select({ orgId: member.organizationId })
              .from(member)
              .where(eq(member.userId, session.userId))
              .orderBy(asc(member.createdAt))
              .limit(1)
            return { data: { ...session, activeOrganizationId: first?.orgId ?? null } }
          },
        },
      },
    },
  })
}

export type Auth = ReturnType<typeof createAuth>
