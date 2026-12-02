import { createPool, runMigrations, startService } from '@cineseat/service-kit';
import { buildApp } from './app.js';
import { faultsFromEnv } from './faults.js';

const pool = createPool();
const app = buildApp({ pool, faults: faultsFromEnv(process.env) });
app.addHook('onClose', () => pool.end());

await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
await startService(app, 3003);
