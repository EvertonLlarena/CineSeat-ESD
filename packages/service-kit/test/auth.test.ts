import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import type { CryptoKey, JSONWebKeySet } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { JWT_AUDIENCE, JWT_ISSUER, authenticate, createKeySource, createService } from '../src/index.js';

let privateKey: CryptoKey;
let jwks: JSONWebKeySet;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { extractable: true });
  privateKey = pair.privateKey;
  jwks = { keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'RS256' }] };
});

function token(claims: Record<string, unknown>, options: { issuer?: string; expiresIn?: string } = {}) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setSubject('7d1f0a52-3c1b-4f6e-9a2d-5b8c7e6f4a31')
    .setIssuer(options.issuer ?? JWT_ISSUER)
    .setAudience(JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(options.expiresIn ?? '5m')
    .sign(privateKey);
}

function buildApp(role?: 'admin') {
  const app = createService({ name: 'auth-test', logger: false });
  app.get('/me', { preHandler: authenticate(createKeySource(jwks), { role }) }, async (request) => request.user);
  return app;
}

describe('authenticate', () => {
  it('accepts a valid token and exposes the user', async () => {
    const app = buildApp();
    const bearer = await token({ email: 'ana@example.com', name: 'Ana', role: 'customer' });

    const response = await app.inject({ url: '/me', headers: { authorization: `Bearer ${bearer}` } });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ email: 'ana@example.com', role: 'customer' });
  });

  it.each([
    ['no token', undefined],
    ['a malformed token', 'Bearer not-a-jwt'],
  ])('rejects %s with 401', async (_label, authorization) => {
    const response = await buildApp().inject({ url: '/me', headers: authorization ? { authorization } : {} });
    expect(response.statusCode).toBe(401);
  });

  it('rejects a token from another issuer', async () => {
    const bearer = await token({ email: 'a@b.co', name: 'A', role: 'customer' }, { issuer: 'someone-else' });
    const response = await buildApp().inject({ url: '/me', headers: { authorization: `Bearer ${bearer}` } });
    expect(response.statusCode).toBe(401);
  });

  it('rejects an expired token', async () => {
    const bearer = await token({ email: 'a@b.co', name: 'A', role: 'customer' }, { expiresIn: '-1s' });
    const response = await buildApp().inject({ url: '/me', headers: { authorization: `Bearer ${bearer}` } });
    expect(response.statusCode).toBe(401);
  });

  it('answers 403 when the route needs a role the user lacks', async () => {
    const bearer = await token({ email: 'a@b.co', name: 'A', role: 'customer' });
    const response = await buildApp('admin').inject({ url: '/me', headers: { authorization: `Bearer ${bearer}` } });
    expect(response.statusCode).toBe(403);
  });
});
