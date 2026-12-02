import { createPool, runMigrations, startService } from '@cineseat/service-kit';
import { buildApp } from './app.js';
import { seedCatalog } from './seed.js';

const pool = createPool();
const app = buildApp({ pool });
app.addHook('onClose', () => pool.end());

await runMigrations(pool, new URL('../migrations', import.meta.url).pathname);
await seedCatalog(pool);
await startService(app, 3001);
