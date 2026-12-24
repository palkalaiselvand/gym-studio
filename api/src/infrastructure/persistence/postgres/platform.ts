// The platform repositories on PostgreSQL. Their tables have no tenant_id and no row-level security; the runtime
// role is granted only the statements used here (migrations 7 and 8).
import type { SessionRecord } from '../../../application/persistence.js';
import type {
  PlatformAuditRepository,
  PlatformSessionRepository,
  PlatformUserRecord,
  PlatformUserRepository
} from '../../../application/platform.js';
import type { PlatformAuditEvent } from '../../../types.js';
import { json, record, records, type Queryable } from './queries.js';

export function platformUserRepository(db: Queryable): PlatformUserRepository {
  return {
    list: () => records<PlatformUserRecord>(db, "SELECT data FROM platform_users ORDER BY data->>'createdAt', id", []),
    findById: (id) => record<PlatformUserRecord>(db, 'SELECT data FROM platform_users WHERE id = $1', [id]),
    findByEmail: (email) => record<PlatformUserRecord>(db, 'SELECT data FROM platform_users WHERE email = $1', [email]),
    async insert(user) { await db.query('INSERT INTO platform_users (data) VALUES ($1::jsonb)', [json(user)]); },
    async save(user) { await db.query('UPDATE platform_users SET data = $2::jsonb WHERE id = $1', [user.id, json(user)]); }
  };
}

export function platformSessionRepository(db: Queryable): PlatformSessionRepository {
  return {
    async insert(session) { await db.query('INSERT INTO platform_sessions (data) VALUES ($1::jsonb)', [json(session)]); },
    findByTokenHash: (tokenHash) => record<SessionRecord>(db, 'SELECT data FROM platform_sessions WHERE token_hash = $1', [tokenHash]),
    async deleteByTokenHash(tokenHash) { await db.query('DELETE FROM platform_sessions WHERE token_hash = $1', [tokenHash]); },
    async deleteForUser(userId) { await db.query('DELETE FROM platform_sessions WHERE user_id = $1', [userId]); },
    async deleteExpiredForUser(userId, now) {
      await db.query(
        "DELETE FROM platform_sessions WHERE user_id = $1 AND (data->>'expiresAt')::timestamptz < $2::timestamptz",
        [userId, now]
      );
    }
  };
}

export function platformAuditRepository(db: Queryable): PlatformAuditRepository {
  return {
    async insert(event) { await db.query('INSERT INTO platform_audit_events (data) VALUES ($1::jsonb)', [json(event)]); },
    list: ({ tenantId, action, before, limit }) => records<PlatformAuditEvent>(db,
      `SELECT data FROM platform_audit_events
       WHERE ($1::text IS NULL OR target_tenant_id = $1)
         AND ($2::text IS NULL OR action = $2)
         AND ($3::text IS NULL OR position < (SELECT position FROM platform_audit_events WHERE id = $3))
       ORDER BY position DESC LIMIT $4`,
      [tenantId ?? null, action ?? null, before ?? null, limit])
  };
}
