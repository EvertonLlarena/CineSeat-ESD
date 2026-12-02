import { randomUUID } from 'node:crypto';
import pg from 'pg';

/** Addresses of the test infrastructure started by `npm run test:infra:up`. */
export const testInfra = {
  databaseUrl: process.env.TEST_DATABASE_URL ?? 'postgres://cineseat:cineseat@127.0.0.1:55432/postgres',
  redisUrl: process.env.TEST_REDIS_URL ?? 'redis://127.0.0.1:56379',
  rabbitmqUrl: process.env.TEST_RABBITMQ_URL ?? 'amqp://cineseat:cineseat@127.0.0.1:55672',
};

export interface TestDatabase {
  url: string;
  drop(): Promise<void>;
}

/** Creates an empty, uniquely named database so test files never share state. */
export async function createTestDatabase(adminUrl = testInfra.databaseUrl): Promise<TestDatabase> {
  const name = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const client = new pg.Client({ connectionString: adminUrl });
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await client.end();
    },
  };
}
