// A tenant's data as one JSON document (export format version 1): what the studio's admin downloads from
// GET /api/support/export, and what a platform admin downloads while the tenant is offboarding (#28).
import type { Repositories } from './persistence.js';
import { getStudioWithClasses } from './studio.js';
import type { TenantContext } from './tenancy.js';

export async function tenantExport(ctx: TenantContext, repos: Repositories) {
  const [members, studio, classes, bookings, waitlist, enrollments, assets, tickets, users, branding, orientations, locations, rooms, instructors, substitutions] =
    await Promise.all([
      repos.members.list(ctx),
      getStudioWithClasses(ctx, repos),
      repos.classes.list(ctx),
      repos.classBookings.list(ctx),
      repos.classWaitlist.list(ctx),
      repos.enrollments.list(ctx),
      repos.facilityAssets.list(ctx),
      repos.maintenanceTickets.list(ctx),
      repos.users.list(ctx),
      repos.settings.getBranding(ctx),
      repos.orientationRequests.list(ctx),
      repos.locations.list(ctx),
      repos.rooms.list(ctx),
      repos.instructors.list(ctx),
      repos.classSubstitutions.list(ctx)
    ]);

  const userAccounts = users.map((user) => ({
    id: user.id,
    email: user.email,
    role: user.role,
    memberId: user.memberId ?? null,
    studioId: user.studioId,
    active: user.active,
    createdAt: user.createdAt
  }));
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    applicationVersion: process.env.APP_VERSION || '1.0.0',
    data: {
      members,
      // Export format version 1: the studio record, composed of the profile and the main location.
      studios: studio === null ? [] : [studio],
      // Every location, the main one first.
      locations,
      classes,
      rooms,
      instructors,
      classSubstitutions: substitutions,
      classBookings: bookings,
      classWaitlist: waitlist,
      enrollments,
      facilityAssets: assets,
      maintenanceTickets: tickets,
      orientationRequests: orientations,
      userAccounts,
      branding
    },
    excluded: ['password hashes', 'sessions', 'access-pass tokens', 'license signing material']
  };
}
