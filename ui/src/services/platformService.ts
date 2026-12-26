// The platform console's only way to the network (/api/platform/...). It is apart from apiService on purpose: the
// vendor's accounts have their own cookie and CSRF token, and neither side may use the other's. Every failure is an
// Error whose message is fit to show.
import type {
  CreatedTenant,
  DemoAccess,
  DemoCreate,
  DemoTemplateSummary,
  NewTenantRequest,
  Plan,
  PlanCode,
  PlanOverrides,
  PlanUpdate,
  PlatformAuditPage,
  PlatformAuditQuery,
  PlatformDiagnostics,
  PlatformRole,
  PlatformSession,
  PlatformTenant,
  PlatformUser,
  PlatformUserCredentials,
  TenantMetrics
} from '../types';
import { API_BASE_URL } from './apiBaseUrl';

/** The lifecycle changes, each a POST to /tenants/{id}/{change}. */
export type TenantStatusChange = 'suspend' | 'reactivate' | 'offboard' | 'delete';

/** Set while signed in. */
let csrfToken: string | null = null;
let handleSessionEnd: (() => void) | null = null;

interface Answer {
  status: number;
  ok: boolean;
  envelope: { success: boolean; data?: unknown; error?: string } | null;
}

async function send(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<Answer> {
  const headers = new Headers();
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (csrfToken && method !== 'GET') headers.set('X-CSRF-Token', csrfToken);
  try {
    const response = await fetch(`${API_BASE_URL}/platform${path}`, {
      method, headers, body: JSON.stringify(body), credentials: 'include', signal: AbortSignal.timeout(10_000)
    });
    return { status: response.status, ok: response.ok, envelope: await response.json().catch(() => null) };
  } catch (error) {
    throw new Error(
      (error as Error).name === 'TimeoutError'
        ? 'The platform did not answer in time. Please try again.'
        : 'The platform could not be reached. Check your connection and try again.',
      { cause: error }
    );
  }
}

/** The answer's data. A refused session signs the console out: it expired, or the account was changed or disabled. */
function read<T>({ status, ok, envelope }: Answer): T {
  if (ok && envelope?.success) return envelope.data as T;
  if (status === 401 && csrfToken) {
    csrfToken = null;
    handleSessionEnd?.();
  }
  throw new Error(envelope?.error || `The request failed (${status}).`);
}

const get = async <T>(path: string): Promise<T> => read<T>(await send(path, 'GET'));
const post = async <T>(path: string, body?: unknown): Promise<T> => read<T>(await send(path, 'POST', body));
const put = async <T>(path: string, body: unknown): Promise<T> => read<T>(await send(path, 'PUT', body));
const remove = async (path: string): Promise<void> => { read<null>(await send(path, 'DELETE')); };

function start(session: PlatformSession): PlatformUser {
  csrfToken = session.csrfToken;
  return session.user;
}

const id = encodeURIComponent;

export const platformService = {
  /** Calls `handler` when a request finds that the session has ended; null stops that. */
  onSessionEnd(handler: (() => void) | null): void {
    handleSessionEnd = handler;
  },

  /** The signed-in account, or null when nobody is signed in. */
  async getCurrentUser(): Promise<PlatformUser | null> {
    const answer = await send('/auth/me', 'GET');
    return answer.status === 401 ? null : start(read<PlatformSession>(answer));
  },

  async signIn(email: string, password: string): Promise<PlatformUser> {
    // A token left from an earlier session must not turn a wrong password into "your session ended".
    csrfToken = null;
    return start(await post<PlatformSession>('/auth/login', { email, password }));
  },

  async signOut(): Promise<void> {
    await post('/auth/logout');
    csrfToken = null;
  },

  /** Ends the account's other sessions too. */
  async changePassword(currentPassword: string, newPassword: string): Promise<PlatformUser> {
    return start(await post<PlatformSession>('/auth/password', { currentPassword, newPassword }));
  },

  /** Every tenant; for platform sales, the demo tenants. */
  getTenants: () => get<PlatformTenant[]>('/tenants'),
  getTenant: (tenantId: string) => get<PlatformTenant>(`/tenants/${id(tenantId)}`),
  changeTenantPlan: (tenantId: string, planCode: PlanCode) => put<PlatformTenant>(`/tenants/${id(tenantId)}/plan`, { planCode }),
  changeTenantLimits: (tenantId: string, overrides: PlanOverrides) => put<PlatformTenant>(`/tenants/${id(tenantId)}/limits`, overrides),
  /** Changes a tenant's lifecycle status (#27, #28). */
  changeTenantStatus: (tenantId: string, change: TenantStatusChange) => post<PlatformTenant>(`/tenants/${id(tenantId)}/${change}`),
  /** An offboarding tenant's final export: its data as one JSON document. */
  getTenantExport: (tenantId: string) => get<unknown>(`/tenants/${id(tenantId)}/export`),
  /** A tenant's requests and server errors per hour for the last 24 hours (#38). */
  getTenantMetrics: (tenantId: string) => get<TenantMetrics>(`/tenants/${id(tenantId)}/metrics`),
  /** Onboards a studio; the answer holds its first admin's invitation link, this once. */
  createTenant: (tenant: NewTenantRequest) => post<CreatedTenant>('/tenants', tenant),

  /** Demo tenants (milestone 6.5). */
  getDemoTemplates: () => get<DemoTemplateSummary[]>('/demos/templates'),
  getDemos: () => get<PlatformTenant[]>('/demos'),
  /** The answer holds the demo's sign-ins, this once. */
  createDemo: (demo: DemoCreate) => post<DemoAccess>('/demos', demo),
  extendDemo: (tenantId: string) => post<Pick<DemoAccess, 'tenant'>>(`/demos/${id(tenantId)}/extend`),
  resetDemo: (tenantId: string) => post<Pick<DemoAccess, 'tenant'>>(`/demos/${id(tenantId)}/reset`),
  regenerateDemoCredentials: (tenantId: string) => post<DemoAccess>(`/demos/${id(tenantId)}/credentials`),
  deleteDemo: (tenantId: string) => remove(`/demos/${id(tenantId)}`),

  getPlans: () => get<Plan[]>('/plans'),
  savePlan: (code: PlanCode, plan: PlanUpdate) => put<Plan>(`/plans/${id(code)}`, plan),

  getUsers: () => get<PlatformUser[]>('/users'),
  createUser: (email: string, role: PlatformRole) => post<PlatformUserCredentials>('/users', { email, role }),
  enableUser: (userId: string) => post<PlatformUser>(`/users/${id(userId)}/enable`),
  disableUser: (userId: string) => post<PlatformUser>(`/users/${id(userId)}/disable`),
  changeUserRole: (userId: string, role: PlatformRole) => put<PlatformUser>(`/users/${id(userId)}/role`, { role }),
  resetUserPassword: (userId: string) => post<PlatformUserCredentials>(`/users/${id(userId)}/reset-password`),

  /** The service as a whole: version, database, scheduled jobs, tenant counts (#45). */
  getDiagnostics: () => get<PlatformDiagnostics>('/diagnostics'),

  getAuditLog(query: PlatformAuditQuery): Promise<PlatformAuditPage> {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) params.set(name, String(value));
    }
    return get<PlatformAuditPage>(`/audit?${params}`);
  }
};
