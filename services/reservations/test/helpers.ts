import { randomUUID } from 'node:crypto';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { JWT_AUDIENCE, JWT_ISSUER, createKeySource, createPool, runMigrations, type AuthUser, type KeySource, type Pool } from '@cineseat/service-kit';
import { createTestDatabase, type TestDatabase } from '@cineseat/service-kit/testing';
import type { ChargeResult, PaymentPort, PaymentStatus } from '../src/payment-client.js';
import { seedSeats } from '../src/seed.js';

export const SESSION = 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f601';
export const SESSION_2 = 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f602';
export const SESSION_3 = 'c1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f603';

export async function setupDatabase(): Promise<{ database: TestDatabase; pool: Pool }> {
  const database = await createTestDatabase();
  const pool = createPool(database.url, 30);
  await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
  await seedSeats(pool);
  return { database, pool };
}

/** Signs tokens the way the gateway does, with a key pair made for the test. */
export async function createIdentity(): Promise<{ keys: KeySource; tokenFor(user?: Partial<AuthUser>): Promise<string> }> {
  const { publicKey, privateKey } = await generateKeyPair('RS256', { extractable: true });
  const keys = createKeySource({ keys: [{ ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256' }] });
  return {
    keys,
    tokenFor(user = {}) {
      const id = user.id ?? randomUUID();
      return new SignJWT({ email: user.email ?? `${id}@example.com`, name: user.name ?? 'Test User', role: user.role ?? 'customer' })
        .setProtectedHeader({ alg: 'RS256', kid: 'test' })
        .setSubject(id)
        .setIssuer(JWT_ISSUER)
        .setAudience(JWT_AUDIENCE)
        .setIssuedAt()
        .setExpirationTime('10m')
        .sign(privateKey);
    },
  };
}

/** An in-memory payment provider whose answers each test controls. */
export class FakePayments implements PaymentPort {
  circuitOpen = false;
  retryAfterSeconds = 15;
  get circuitState() {
    return this.circuitOpen ? ('open' as const) : ('closed' as const);
  }
  next: ChargeResult = { outcome: 'approved' };
  lookupFails = false;
  readonly statuses = new Map<string, PaymentStatus>();
  readonly charges: string[] = [];
  readonly voided: string[] = [];

  async charge(reservationId: string): Promise<ChargeResult> {
    this.charges.push(reservationId);
    if (this.next.outcome === 'approved') this.statuses.set(reservationId, 'APPROVED');
    if (this.next.outcome === 'declined') this.statuses.set(reservationId, 'DECLINED');
    return this.next;
  }

  async lookup(reservationId: string): Promise<PaymentStatus | 'NOT_FOUND'> {
    if (this.lookupFails) throw new Error('payment service unreachable');
    return this.statuses.get(reservationId) ?? 'NOT_FOUND';
  }

  async void(reservationId: string): Promise<PaymentStatus> {
    const current = this.statuses.get(reservationId);
    const final: PaymentStatus = current === 'APPROVED' ? 'REFUNDED' : (current ?? 'VOIDED');
    this.statuses.set(reservationId, final);
    this.voided.push(reservationId);
    return final;
  }
}
