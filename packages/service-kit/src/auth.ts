import { createLocalJWKSet, createRemoteJWKSet, jwtVerify } from 'jose';
import type { JSONWebKeySet, JWTVerifyGetKey } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';

export const JWT_ISSUER = 'cineseat-gateway';
export const JWT_AUDIENCE = 'cineseat';

export type Role = 'customer' | 'admin';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export type KeySource = JWTVerifyGetKey;

/** Public keys come from the gateway's JWKS URL, or from a key set given directly in tests. */
export function createKeySource(source: string | JSONWebKeySet): KeySource {
  return typeof source === 'string'
    ? createRemoteJWKSet(new URL(source), { cacheMaxAge: 10 * 60 * 1000, cooldownDuration: 5000 })
    : createLocalJWKSet(source);
}

export async function verifyAccessToken(token: string, keys: KeySource): Promise<AuthUser> {
  const { payload } = await jwtVerify(token, keys, {
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    algorithms: ['RS256'],
  });
  const { sub, email, name, role } = payload;
  if (typeof sub !== 'string' || typeof email !== 'string' || typeof name !== 'string') {
    throw new Error('token is missing required claims');
  }
  if (role !== 'customer' && role !== 'admin') throw new Error('token has an unknown role');
  return { id: sub, email, name, role };
}

/** Fastify preHandler: 401 without a valid token, 403 when a role is required and missing. */
export function authenticate(keys: KeySource, options: { role?: Role } = {}) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'unauthorized', message: 'missing bearer token' });
    }
    try {
      request.user = await verifyAccessToken(header.slice('Bearer '.length), keys);
    } catch {
      return reply.code(401).send({ error: 'unauthorized', message: 'invalid or expired token' });
    }
    if (options.role && request.user.role !== options.role) {
      return reply.code(403).send({ error: 'forbidden' });
    }
  };
}
