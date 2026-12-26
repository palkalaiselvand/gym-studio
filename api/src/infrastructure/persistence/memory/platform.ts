// The platform repositories in memory.
import type { SessionRecord } from '../../../application/persistence.js';
import type {
  PlatformAuditRepository,
  PlatformSessionRepository,
  PlatformUserRecord,
  PlatformUserRepository
} from '../../../application/platform.js';
import type { PlatformAuditEvent } from '../../../types.js';
import type { Journal, Table } from './index.js';

export function platformUserRepository(table: Table<PlatformUserRecord>, journal: Journal): PlatformUserRepository {
  return {
    async list() {
      return table.all().sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    },
    async findById(id) { return table.get(id); },
    async findByEmail(email) { return table.findOne((user) => user.email === email); },
    async insert(user) { table.insert(user.id, user, journal); },
    async save(user) { table.update(user.id, () => user, journal); }
  };
}

export function platformSessionRepository(table: Table<SessionRecord>, journal: Journal): PlatformSessionRepository {
  return {
    async insert(session) { table.insert(session.tokenHash, session, journal); },
    async findByTokenHash(tokenHash) { return table.get(tokenHash); },
    async deleteByTokenHash(tokenHash) { table.delete(tokenHash, journal); },
    async deleteForUser(userId) { table.deleteWhere((session) => session.userId === userId, journal); },
    async deleteExpiredForUser(userId, now) {
      table.deleteWhere((session) => session.userId === userId && session.expiresAt < now, journal);
    }
  };
}

export function platformAuditRepository(table: Table<PlatformAuditEvent>, journal: Journal): PlatformAuditRepository {
  return {
    async insert(event) { table.insert(event.id, event, journal); },
    async list({ tenantId, action, before, limit }) {
      const stored = table.all();
      const older = before === undefined ? stored : stored.slice(0, Math.max(0, stored.findIndex((event) => event.id === before)));
      return older
        .filter((event) => (tenantId === undefined || event.tenantId === tenantId) && (action === undefined || event.action === action))
        .reverse()
        .slice(0, limit);
    }
  };
}
