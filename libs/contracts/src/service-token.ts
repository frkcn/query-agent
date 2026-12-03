import { jwtVerify, SignJWT } from 'jose'
import { ServiceTokenClaims } from './agent.ts'

/**
 * Short-lived HS256 token on the worker -> agent hop. Node-only helper, exported from
 * `@qa/contracts/service-token` so the browser bundle never pulls in jose.
 */
const ISSUER = 'worker'
const AUDIENCE = 'agent'

function key(secret: string): Uint8Array {
  return new TextEncoder().encode(secret)
}

export async function signServiceToken(
  claims: ServiceTokenClaims,
  secret: string,
  ttlSeconds = 300,
): Promise<string> {
  return new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttlSeconds}s`)
    .sign(key(secret))
}

/** Throws on a bad signature, wrong issuer/audience, expiry, or malformed claims. */
export async function verifyServiceToken(
  token: string,
  secret: string,
): Promise<ServiceTokenClaims> {
  const { payload } = await jwtVerify(token, key(secret), {
    issuer: ISSUER,
    audience: AUDIENCE,
    algorithms: ['HS256'],
  })
  return ServiceTokenClaims.parse(payload)
}
