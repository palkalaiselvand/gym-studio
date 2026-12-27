import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { recordCheckIn } from '../attendance.js';
import { chosenLocation, locationView } from '../application/location-scope.js';
import { awardCheckIn } from '../application/loyalty.js';
import { acceptedWaiver, decide, homeOf, memberRefFor, monthAt, partnerCopy, refusal } from '../application/network.js';
import { hasStudioAccess } from '../membership.js';
import { repositories, type Repositories } from '../application/persistence.js';
import { findWalletPass, REUSE_SECONDS, WALLET_PREFIX } from '../application/wallet/passes.js';
import { systemContext, type TenantContext } from '../application/tenancy.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { HttpError, respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { verifyPassSchema } from '../http/schemas.js';
import type { AccessVerification, NetworkAgreement, NetworkVisit } from '../types.js';
import { studioToday } from '../application/clock.js';

const router = Router();
const PASS_LIFETIME_MS = 30_000;

interface PassPayload {
  memberId: string;
  studioId: string;
  /** The member's studio, so a partner studio's desk can tell which studio's key signed it (#75). */
  tenantId?: string;
  expiresAt: number;
  nonce: string;
}

async function signingSecret(ctx: TenantContext): Promise<Buffer> {
  const { settings } = repositories();
  const existing = await settings.getAccessPassKey(ctx);
  if (existing) return Buffer.from(existing, 'hex');
  const value = randomBytes(32).toString('hex');
  try {
    await settings.insertAccessPassKey(ctx, value);
    return Buffer.from(value, 'hex');
  } catch (error) {
    // A concurrent request may have stored its key first; then both use that one.
    const concurrent = await settings.getAccessPassKey(ctx);
    if (concurrent) return Buffer.from(concurrent, 'hex');
    throw error;
  }
}

function encode(payload: PassPayload): string {
  return Buffer.from(JSON.stringify(payload)).toString('base64url');
}

function signature(payload: string, secret: Buffer): Buffer {
  return createHmac('sha256', secret).update(payload).digest();
}

router.get('/pass', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const ctx = tenantContext(req);
    const { accessPasses, members } = repositories();
    const memberId = req.authUser!.memberId;
    const member = memberId ? await members.findById(ctx, memberId) : null;
    if (!member || !hasStudioAccess(member, await studioToday(ctx, repositories()))) {
      return res.status(403).json({ success: false, error: 'An active, paid membership is required for studio access' });
    }

    const expiresAt = Date.now() + PASS_LIFETIME_MS;
    const payload = encode({
      memberId: member.id,
      studioId: req.authUser!.studioId,
      tenantId: ctx.tenantId,
      expiresAt,
      nonce: randomBytes(16).toString('base64url')
    });
    const secret = await signingSecret(ctx);
    const token = `${payload}.${signature(payload, secret).toString('base64url')}`;
    await accessPasses.issue(ctx, {
      memberId: member.id,
      tokenHash: createHash('sha256').update(token).digest('hex'),
      expiresAt: new Date(expiresAt).toISOString()
    });
    return res.json({
      success: true,
      data: {
        token,
        expiresAt: new Date(expiresAt).toISOString()
      }
    });
  } catch (error) {
    respondToError(req, res, error, 'Access pass could not be issued');
  }
});

/** A pass's parts and claims, or null for one that is not even shaped like a pass. */
function readPass(token: string): { payloadPart: string; signaturePart: string; payload: PassPayload } | null {
  const [payloadPart, signaturePart, extra] = token.split('.');
  if (!payloadPart || !signaturePart || extra !== undefined) return null;
  try {
    return { payloadPart, signaturePart, payload: JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as PassPayload };
  } catch {
    return null;
  }
}

const INVALID = 'Access pass is invalid';

/** Who a pass lets in, the agreement a partner studio's member comes under, and how the pass is used up. */
interface CheckedPass {
  memberId: string;
  homeCtx: TenantContext;
  partnerAgreement: NetworkAgreement | null;
  use: () => Promise<void>;
}

/** The app's 30-second pass: signed by the member's studio, partner studios included, and used once. */
async function checkAppPass(req: Request, ctx: TenantContext, repos: Repositories, token: string): Promise<CheckedPass> {
  const pass = readPass(token);
  if (!pass) throw new HttpError(403, INVALID);
  const { payloadPart, signaturePart, payload } = pass;

  // A partner studio's member: only with an agreement both studios still hold.
  const homeTenantId = payload.tenantId === undefined ? ctx.tenantId : payload.tenantId;
  const partnerAgreement = homeTenantId === ctx.tenantId || typeof homeTenantId !== 'string'
    ? null
    : (await repos.networkAgreements.list(ctx)).find((one) => one.partnerTenantId === homeTenantId && one.status === 'active') ?? null;
  if (homeTenantId !== ctx.tenantId && !partnerAgreement) throw new HttpError(403, INVALID);
  const homeCtx = partnerAgreement ? systemContext('network-visit', partnerAgreement.partnerTenantId) : ctx;

  const secret = partnerAgreement ? await repos.settings.getAccessPassKey(homeCtx) : (await signingSecret(ctx)).toString('hex');
  const suppliedSignature = Buffer.from(signaturePart, 'base64url');
  const expectedSignature = secret === null ? Buffer.alloc(0) : signature(payloadPart, Buffer.from(secret, 'hex'));
  if (secret === null || suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) {
    throw new HttpError(403, INVALID);
  }
  if (
    typeof payload.memberId !== 'string' ||
    typeof payload.studioId !== 'string' ||
    typeof payload.nonce !== 'string' ||
    typeof payload.expiresAt !== 'number' ||
    payload.studioId !== req.authUser!.studioId ||
    payload.expiresAt <= Date.now() ||
    payload.expiresAt > Date.now() + PASS_LIFETIME_MS + 5_000
  ) {
    throw new HttpError(403, 'Access pass is expired or belongs to another studio');
  }
  return {
    memberId: payload.memberId, homeCtx, partnerAgreement,
    use: async () => {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const passRecord = await repos.accessPasses.findUnconsumed(homeCtx, payload.memberId, tokenHash);
      if (!passRecord || Date.parse(passRecord.expiresAt) <= Date.now() || !await repos.accessPasses.consume(homeCtx, payload.memberId, tokenHash)) {
        throw new HttpError(409, 'This access pass has already been used');
      }
    }
  };
}

/** A wallet pass (#84): this studio's own members only, checked live, and refused when shown again within a minute. */
async function checkWalletPass(ctx: TenantContext, repos: Repositories, token: string): Promise<CheckedPass> {
  const record = await findWalletPass(ctx, repos, token);
  if (!record) throw new HttpError(403, 'This wallet pass is not valid here. Ask them to add it to their wallet again.');
  const now = Date.now();
  if (record.lastUsedAt !== null && now - Date.parse(record.lastUsedAt) < REUSE_SECONDS * 1000) {
    throw new HttpError(409, 'This wallet pass was used a moment ago');
  }
  return {
    memberId: record.memberId, homeCtx: ctx, partnerAgreement: null,
    use: () => repos.walletPasses.save(ctx, { ...record, lastUsedAt: new Date(now).toISOString() })
  };
}

/**
 * Checks a pass at the desk, and records the visit (#75): a member visiting another of the studio's locations is
 * checked against the studio's roaming rules, and a partner studio's member against the agreement with that studio.
 * The visit is refused before the pass is used, so a member can try again where the visit is allowed.
 */
router.post('/verify', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const { token, locationId } = readBody(req, verifyPassSchema);
    const ctx = tenantContext(req);
    const repos = repositories();
    const checked = token.startsWith(WALLET_PREFIX) ? await checkWalletPass(ctx, repos, token) : await checkAppPass(req, ctx, repos, token);
    const visitedId = await chosenLocation(ctx, repos, await locationView(ctx, repos, req.authUser!), locationId);
    const visited = (await repos.locations.list(ctx)).find((location) => location.id === visitedId)!;
    const { partnerAgreement, homeCtx } = checked;
    const member = await repos.members.findById(homeCtx, checked.memberId);
    if (!member || !hasStudioAccess(member, await studioToday(homeCtx, repos))) throw new HttpError(403, 'Membership is inactive or unpaid');

    const now = new Date();
    const month = monthAt(now, visited.timezone);
    const tier = member.membership.tier;
    let visit: { record: NetworkVisit; homeRecord?: NetworkVisit; from: string; freeVisitsLeft: number | null } | null = null;
    if (partnerAgreement) {
      const theirs = await partnerCopy(homeCtx, repos, partnerAgreement.pairId);
      if (theirs?.status !== 'active') throw new HttpError(403, INVALID);
      const memberRef = memberRefFor(partnerAgreement.pairId, member.id);
      const used = (await repos.networkVisits.list(ctx))
        .filter((one) => one.kind === 'partner-in' && one.memberRef === memberRef && one.month === month).length;
      const terms = partnerAgreement.ourTerms!;
      const decision = decide(terms, tier, used);
      if (!decision.allowed) throw refusal(decision, terms, visited.name);
      // Before a first visit the member accepts this studio's waiver in their own app (Epic 5.2 item 1).
      if (!await acceptedWaiver(ctx, repos, partnerAgreement.id, memberRef)) {
        const studio = (await repos.tenants.findById(ctx.tenantId))!.name;
        throw new HttpError(403, `First visit: ask them to accept ${studio}'s waiver under Network in their app, then show a new pass`);
      }
      const homeLocation = homeOf(member, await repos.locations.list(homeCtx));
      const shared = { memberRef, agreementId: null, feeCents: decision.feeCents, month, at: now.toISOString() };
      visit = {
        record: { ...shared, id: `NVS-${randomUUID()}`, kind: 'partner-in', memberId: null, homeLocationId: null, visitedLocationId: visited.id, agreementId: partnerAgreement.id, partnerName: partnerAgreement.partnerName },
        homeRecord: { ...shared, id: `NVS-${randomUUID()}`, kind: 'partner-out', memberId: member.id, homeLocationId: homeLocation.id, visitedLocationId: null, agreementId: theirs.id, partnerName: theirs.partnerName },
        from: partnerAgreement.partnerName,
        freeVisitsLeft: decision.freeVisitsLeft
      };
    } else {
      const home = homeOf(member, await repos.locations.list(ctx));
      if (home.id !== visited.id) {
        const rule = (await repos.roamingRules.list(ctx)).find((one) => one.active && one.fromLocationId === home.id && one.toLocationId === visited.id);
        const used = (await repos.networkVisits.list(ctx))
          .filter((one) => one.kind === 'location' && one.memberId === member.id && one.visitedLocationId === visited.id && one.month === month).length;
        const terms = rule ?? { monthlyFreeVisits: null, overQuotaFeeCents: null, tiers: [] };
        const decision = decide(terms, tier, used);
        if (!decision.allowed) throw refusal(decision, terms, visited.name);
        visit = {
          record: {
            id: `NVS-${randomUUID()}`, kind: 'location', memberId: member.id, memberRef: null, homeLocationId: home.id, visitedLocationId: visited.id,
            agreementId: null, partnerName: null, feeCents: decision.feeCents, month, at: now.toISOString()
          },
          from: home.name,
          freeVisitsLeft: decision.freeVisitsLeft
        };
      }
    }

    await checked.use();

    if (visit) {
      await repos.networkVisits.insert(ctx, visit.record);
      if (visit.homeRecord) await repos.networkVisits.insert(homeCtx, visit.homeRecord);
    }
    const roaming = visit && { from: visit.from, feeCents: visit.record.feeCents, freeVisitsLeft: visit.freeVisitsLeft };
    if (partnerAgreement) {
      // The visit earns the member their own studio's check-in points, as a visit at home would.
      await awardCheckIn(homeCtx, repos, member.id, now.toISOString(), `Visit to ${visit!.homeRecord!.partnerName}`);
      const data: AccessVerification = {
        accessGranted: true, memberId: visit!.record.memberRef!, memberName: `Member of ${partnerAgreement.partnerName}`, locationId: visited.id, roaming: roaming!
      };
      return res.json({ success: true, data });
    }
    await repos.members.save(ctx, recordCheckIn(member, 'Verified QR studio access', visited.timezone, now));
    await awardCheckIn(ctx, repos, member.id);
    const data: AccessVerification = { accessGranted: true, memberId: member.id, memberName: member.name, locationId: visited.id, ...(roaming && { roaming }) };
    return res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'Studio access could not be verified');
  }
});

export default router;
