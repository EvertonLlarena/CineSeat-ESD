import { randomUUID } from 'node:crypto';
import type { AuthUser, Pool, Role } from '@cineseat/service-kit';
import { hashPassword, verifyPassword } from './password.js';

interface UserRow {
  id: string;
  email: string;
  name: string;
  role: Role;
  password_hash: string;
}

export class EmailTakenError extends Error {}

// Compared against when the email is unknown, so both paths take the same time.
const DUMMY_HASH = hashPassword('timing-equalizer');

export async function createUser(pool: Pool, input: { email: string; name: string; password: string; role?: Role }): Promise<AuthUser> {
  const user: AuthUser = { id: randomUUID(), email: input.email.toLowerCase(), name: input.name, role: input.role ?? 'customer' };
  try {
    await pool.query('INSERT INTO users (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, $5)', [
      user.id,
      user.email,
      user.name,
      await hashPassword(input.password),
      user.role,
    ]);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new EmailTakenError(user.email);
    throw error;
  }
  return user;
}

export async function authenticateUser(pool: Pool, email: string, password: string): Promise<AuthUser | undefined> {
  const { rows } = await pool.query<UserRow>('SELECT id, email, name, role, password_hash FROM users WHERE lower(email) = lower($1)', [email]);
  const row = rows[0];
  const valid = await verifyPassword(password, row?.password_hash ?? (await DUMMY_HASH));
  if (!row || !valid) return undefined;
  return { id: row.id, email: row.email, name: row.name, role: row.role };
}

/** Creates the demo administrator on first start; later starts leave it as it is. */
export async function ensureAdmin(pool: Pool, email: string, password: string): Promise<void> {
  const { rowCount } = await pool.query('SELECT 1 FROM users WHERE lower(email) = lower($1)', [email]);
  if (rowCount) return;
  await createUser(pool, { email, name: 'Administrador', password, role: 'admin' }).catch((error: unknown) => {
    if (!(error instanceof EmailTakenError)) throw error;
  });
}
