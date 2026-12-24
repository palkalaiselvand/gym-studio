// The platform's own records and their repositories: the vendor's accounts and sessions, and the audit log
// (Pillar 8 Epic 8.2). They belong to no tenant, so no method takes a TenantContext, and they never hold member
// data. The rules at the top of persistence.ts hold here too.
import { randomUUID } from 'node:crypto';
import type { PlatformAuditAction, PlatformAuditEvent, PlatformUser } from '../types.js';
import type { SessionRecord } from './persistence.js';

/** A vendor employee's account. Platform users belong to no tenant. */
export interface PlatformUserRecord extends PlatformUser {
  passwordHash: string;
}

/** Accounts are disabled, never deleted: audit events name them. */
export interface PlatformUserRepository {
  /** In the order they were created (`createdAt`, then id). */
  list(): Promise<PlatformUserRecord[]>;
  findById(id: string): Promise<PlatformUserRecord | null>;
  /** Emails are stored lower-case; pass a normalized email. */
  findByEmail(email: string): Promise<PlatformUserRecord | null>;
  /** Rejects a second account with the same id or email. */
  insert(user: PlatformUserRecord): Promise<void>;
  /** Replaces the stored account that has the same id; does nothing when there is none. */
  save(user: PlatformUserRecord): Promise<void>;
}

export interface PlatformSessionRepository {
  /** Rejects a second session with the same token hash. */
  insert(session: SessionRecord): Promise<void>;
  findByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  deleteByTokenHash(tokenHash: string): Promise<void>;
  deleteForUser(userId: string): Promise<void>;
  /** Removes the user's sessions that expired before `now` (an ISO timestamp). */
  deleteExpiredForUser(userId: string, now: string): Promise<void>;
}

export interface PlatformAuditFilter {
  tenantId?: string;
  action?: PlatformAuditAction;
  /** Only events stored before the one with this id; none when there is no such event. */
  before?: string;
  limit: number;
}

/**
 * The append-only log of platform actions. There is no way to change or remove an event, and the runtime database
 * role may not either. Events keep the id of a tenant that no longer exists.
 */
export interface PlatformAuditRepository {
  /** Rejects a second event with the same id. */
  insert(event: PlatformAuditEvent): Promise<void>;
  /** Newest first, in the order they were stored. */
  list(filter: PlatformAuditFilter): Promise<PlatformAuditEvent[]>;
}

export type AuditEntry = Pick<PlatformAuditEvent, 'action' | 'outcome' | 'actorPlatformUserId'> & Partial<PlatformAuditEvent>;

/** A complete audit event for `entry`. */
export function auditEvent(entry: AuditEntry): PlatformAuditEvent {
  return {
    id: randomUUID(), occurredAt: new Date().toISOString(), tenantId: null, targetPlatformUserId: null, details: {},
    ...entry
  };
}
