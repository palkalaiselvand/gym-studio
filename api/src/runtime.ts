// What the API (server.ts), the worker (worker.ts), and the migration step (migrate.ts) share at startup: the checked
// settings and the database connection.
import { setPersistence, type Persistence } from './application/persistence.js';
import { loadConfig, type Config } from './config.js';
import { createPostgresPersistence } from './infrastructure/persistence/postgres/index.js';
import { log } from './logger.js';

/** The checked settings. Nothing starts with wrong ones. */
export function configOrExit(what: string): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    log.error(`Failed to start ${what}: the configuration is not valid`, undefined, { problems: (error as Error).message });
    process.exit(1);
  }
}

/**
 * Composition root: chooses the persistence adapter and registers it. Routes, services, and jobs reach storage only
 * through the ports in application/persistence.ts.
 */
export function connect(config: Config): Persistence {
  const persistence = createPostgresPersistence({ connectionString: config.databaseUrl, schema: config.databaseSchema });
  setPersistence(persistence);
  return persistence;
}
