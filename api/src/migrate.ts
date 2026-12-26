// The migration release step (6.6, #42): `npm run migrate` applies the schema migrations, with an account that may
// change the schema (MIGRATION_DATABASE_URL, else DATABASE_URL), before the new API and worker start. They run with
// RUN_MIGRATIONS=false and refuse a schema that is behind. Migrations follow docs/deployment.md, "Migrations".
import 'dotenv/config';
import { configOrExit, connect } from './runtime.js';

export async function migrate(): Promise<void> {
  const config = configOrExit('the migrations');
  const persistence = connect({ ...config, databaseUrl: process.env.MIGRATION_DATABASE_URL?.trim() || config.databaseUrl });
  try {
    await persistence.init();
    const version = await persistence.schemaVersion();
    console.log(`✅ The database schema is at version ${version!.applied}`);
  } catch (error) {
    console.error('❌ The migrations failed:', error);
    process.exitCode = 1;
  } finally {
    await persistence.close();
  }
}

void migrate();
