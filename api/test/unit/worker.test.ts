// The release step and the worker (#42), each run as its own process in production: here they are imported in this
// Vitest worker, against this file's throwaway schema, as src/server.ts is by the in-process tests.
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runSql } from '../helpers/database.js';
import { silenceConsole } from '../helpers/in-process.js';

const schema = process.env.DATABASE_SCHEMA!;
const settings = { ...process.env };

beforeAll(() => silenceConsole());

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...settings };
  process.exitCode = undefined;
  silenceConsole();
});

/**
 * Runs an entry point: the first time by importing it, which starts its work as `npm run` does, and then by calling
 * its function again (a module runs only once in a test file). Waits for the work to finish.
 */
const imported = new Set<string>();
async function run(entry: 'migrate' | 'worker', until: () => boolean): Promise<void> {
  if (imported.has(entry)) {
    await (entry === 'migrate' ? (await import('../../src/migrate.js')).migrate() : (await import('../../src/worker.js')).startWorker());
  } else {
    imported.add(entry);
    await (entry === 'migrate' ? import('../../src/migrate.js') : import('../../src/worker.js'));
  }
  await vi.waitFor(() => expect(until()).toBe(true), { timeout: 20_000 });
}

const logged = (spy: unknown, text: string | RegExp) =>
  vi.mocked(spy as typeof console.log).mock.calls.some(([first]) => (typeof text === 'string' ? first === text : text.test(String(first))));

describe('the migration step', () => {
  it('migrates the schema and reports its version, with MIGRATION_DATABASE_URL when it is set', async () => {
    process.env.MIGRATION_DATABASE_URL = process.env.DATABASE_URL;
    await run('migrate', () => logged(console.log, /^✅ The database schema is at version \d+$/));
    expect(process.exitCode).toBeUndefined();
    expect((await runSql(schema, 'SELECT count(*)::int AS count FROM schema_migrations'))[0].count).toBeGreaterThan(0);
    // Without it, DATABASE_URL; a second run finds nothing to do.
    delete process.env.MIGRATION_DATABASE_URL;
    vi.mocked(console.log).mockClear();
    await run('migrate', () => logged(console.log, /^✅ The database schema is at version \d+$/));
    expect(process.exitCode).toBeUndefined();
  });

  it('fails with an exit code when the database cannot be reached', async () => {
    process.env.MIGRATION_DATABASE_URL = 'postgresql://nobody@127.0.0.1:1/none';
    await run('migrate', () => logged(console.error, '❌ The migrations failed:'));
    expect(process.exitCode).toBe(1);
  });

  it('does not start with wrong settings', async () => {
    delete process.env.DATABASE_URL;
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => { throw new Error('exited'); }) as never);
    await expect((await import('../../src/migrate.js')).migrate()).rejects.toThrow('exited');
    expect(exit).toHaveBeenCalledWith(1);
    expect(logged(console.error, '❌ Failed to start the migrations:')).toBe(true);
  });
});

describe('the worker', () => {
  it('runs the scheduled jobs at once and every minute, and records each run', async () => {
    const timers = vi.spyOn(globalThis, 'setInterval').mockImplementation((() => 0) as never);
    await run('worker', () => logged(console.log, '⏱️  Worker running: the scheduled jobs run every minute'));
    expect(timers).toHaveBeenCalledWith(expect.any(Function), 60_000);
    const runs = await runSql(schema, "SELECT data->>'name' AS name FROM job_runs ORDER BY 1");
    expect(runs).toEqual([{ name: 'demo-purge' }, { name: 'membership-lifecycle' }]);
    // The minute's callback runs the jobs again.
    (timers.mock.calls[0][0] as () => void)();
  });

  it('stops on a schema the release step has not migrated yet', async () => {
    process.env.DATABASE_SCHEMA = `${schema}_unmigrated`;
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    await run('worker', () => exit.mock.calls.length > 0);
    expect(exit).toHaveBeenCalledWith(1);
    expect(vi.mocked(console.error)).toHaveBeenCalledWith('❌ The worker could not start:', expect.objectContaining({
      message: expect.stringMatching(/^The database schema is at version 0, and this build needs version \d+\. Run the migrations first \(npm run migrate\)\.$/)
    }));
  });
});
