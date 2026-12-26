// The query helpers the adapter's repositories share.
import type pg from 'pg';

/** Runs a query: inside the current unit of work, or in a transaction of its own. */
export interface Queryable {
  query<R extends pg.QueryResultRow = any>(sql: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
}

export const json = (value: unknown): string => JSON.stringify(value);

export async function records<T>(db: Queryable, sql: string, params: unknown[]): Promise<T[]> {
  const result = await db.query<{ data: T }>(sql, params);
  return result.rows.map((row) => row.data);
}

export async function record<T>(db: Queryable, sql: string, params: unknown[]): Promise<T | null> {
  const [first] = await records<T>(db, sql, params);
  return first ?? null;
}
