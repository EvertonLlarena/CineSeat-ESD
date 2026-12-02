import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createPool, runMigrations, type Pool } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

let database: TestDatabase;
let pool: Pool;
let dir: string;

beforeEach(async () => {
  database = await createTestDatabase();
  pool = createPool(database.url);
  dir = await mkdtemp(join(tmpdir(), 'migrations-'));
  await writeFile(join(dir, '001_items.sql'), 'CREATE TABLE items (id int PRIMARY KEY);');
  await writeFile(join(dir, '002_seed.sql'), 'INSERT INTO items VALUES (1), (2);');
});

afterEach(async () => {
  await pool.end();
  await database.drop();
});

describe('runMigrations', () => {
  it('applies files in order and only once', async () => {
    expect(await runMigrations(pool, dir)).toEqual(['001_items.sql', '002_seed.sql']);
    expect(await runMigrations(pool, dir)).toEqual([]);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM items');
    expect(rows[0].n).toBe(2);
  });

  it('lets concurrent replicas start without applying a file twice', async () => {
    const results = await Promise.all([runMigrations(pool, dir), runMigrations(pool, dir), runMigrations(pool, dir)]);
    expect(results.flat().sort()).toEqual(['001_items.sql', '002_seed.sql']);
  });

  it('rolls back a failing file and reports it', async () => {
    await writeFile(join(dir, '003_broken.sql'), 'INSERT INTO items VALUES (3); SELECT * FROM missing_table;');
    await expect(runMigrations(pool, dir)).rejects.toThrow(/003_broken.sql/);
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM items');
    expect(rows[0].n).toBe(2);
  });
});
