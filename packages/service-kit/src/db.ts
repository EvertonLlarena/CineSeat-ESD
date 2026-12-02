import pg from 'pg';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable ${name}`);
  return value;
}

export function createPool(
  connectionString = requireEnv('DATABASE_URL'),
  max = 10,
  onIdleError: (error: Error) => void = (error) => console.warn('postgres idle client error', error.message),
): Pool {
  const pool = new pg.Pool({ connectionString, max });
  // Without this listener, a connection the server drops while idle (a restart, for
  // instance) is an unhandled error that crashes the whole service. The pool already
  // discards that client and opens a new one when needed.
  pool.on('error', onIdleError);
  return pool;
}

/** Runs fn inside a transaction, committing on success and rolling back on any error. */
export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
