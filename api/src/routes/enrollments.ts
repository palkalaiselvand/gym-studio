import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { memberForViewer } from '../application/member-view.js';
import { repositories, unitOfWork } from '../application/persistence.js';
import { claimMember } from '../application/plans.js';
import { newReferral, normalizedCode, referrerFor } from '../application/loyalty.js';
import { createMemberAccount, startSession, tenantContext } from '../auth.js';
import { formatMoney, getBranding } from '../branding.js';
import type { Member, MembershipTier } from '../types.js';
import { respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { ageOn, enrollmentSchema } from '../http/schemas.js';

const router = Router();

const PLANS: Array<{
  id: MembershipTier;
  name: string;
  monthlyPrice: number;
  description: string;
  perks: string[];
}> = [
  { id: 'Basic', name: 'Basic', monthlyPrice: 49, description: 'Essential gym floor access for independent training.', perks: ['Standard gym floor access', 'Locker room and showers', 'Workout tracking app'] },
  { id: 'Silver', name: 'Silver', monthlyPrice: 69, description: 'Floor access plus group classes and weekend sauna.', perks: ['All open-hours gym access', 'Weekend group fitness classes', 'Weekend sauna access', 'Initial fitness appraisal'] },
  { id: 'Gold', name: 'Gold', monthlyPrice: 89, description: 'Full studio access with group classes and sauna.', perks: ['All-hours studio access', 'Unlimited group fitness classes', 'Daily sauna access', 'Quarterly trainer consultation'] },
  { id: 'Platinum', name: 'Platinum', monthlyPrice: 129, description: '24/7 access with recovery, personal training, and guest passes.', perks: ['24/7 facility access', 'Sauna and cold plunge', 'Two monthly trainer sessions', 'Priority class booking', 'Two monthly guest passes'] },
  { id: 'VIP', name: 'VIP', monthlyPrice: 199, description: 'All-inclusive access with private coaching and wellness services.', perks: ['24/7 all-inclusive access', 'Private locker and laundry', 'Weekly personal training', 'Nutrition coaching', 'Unlimited guest passes'] }
];

const EMAIL_TAKEN = 'An account already exists for this email address';
const WAIVER_VERSION = 'demo-v1';
const WAIVER_TEXT =
  'I understand that exercise involves physical exertion and inherent risks. I will use equipment responsibly, follow studio safety instructions, and stop exercising if I experience concerning symptoms. I understand this sample waiver has not been reviewed by legal counsel and is not a substitute for a jurisdiction-specific agreement.';

function addOneMonth(dateText: string): string {
  const date = new Date(`${dateText}T00:00:00.000Z`);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + 1);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

function normalizedName(value: string): string {
  return value.toLocaleLowerCase().replace(/[^a-z0-9]/g, '');
}

function namesAreSimilar(left: string, right: string): boolean {
  const a = normalizedName(left);
  const b = normalizedName(right);
  if (!a || !b) return false;
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 5) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return 1 - previous[b.length] / Math.max(a.length, b.length) >= 0.85;
}

function normalizedPhone(value: string): string {
  return value.replace(/\D/g, '');
}

export function listPlans(_req: Request, res: Response) {
  res.json({ success: true, data: PLANS });
}


export function getWaiver(_req: Request, res: Response) {
  res.json({
    success: true,
    data: { version: WAIVER_VERSION, text: WAIVER_TEXT, legalReviewRequired: true }
  });
}


/** GET /api/public/t/{slug}/referrals/{code}: whether a referral code can be used to join, and nothing about its member. */
export async function checkReferralCode(req: Request, res: Response) {
  try {
    const ctx = tenantContext(req);
    const record = await repositories().referralCodes.findById(ctx, normalizedCode(String(req.params.code)));
    const referrer = record && await repositories().members.findById(ctx, record.memberId);
    res.json({ success: true, data: { valid: referrer?.membership.status === 'active' } });
  } catch (error) {
    respondToError(req, res, error, 'The referral code could not be checked');
  }
}

export async function enroll(req: Request, res: Response) {
  try {
    if (req.authUser && req.authUser.role !== 'admin' && req.authUser.role !== 'staff') {
      return res.status(403).json({ success: false, error: 'Only staff can create an enrollment for another person' });
    }
    const enrollment = readBody(req, enrollmentSchema);
    const { name, phone, password, startDate, channel, parqResponses } = enrollment;
    const plan = PLANS.find(({ id }) => id === enrollment.planId)!;
    const signer = enrollment.signerName;
    const isMinor = ageOn(enrollment.dateOfBirth, new Date().toISOString().slice(0, 10)) < 18;
    const guardian = isMinor ? enrollment.guardianName : null;

    const ctx = tenantContext(req);
    const normalizedEmail = enrollment.email;
    const existingMembers: Member[] = await repositories().members.list(ctx);
    if (existingMembers.some((member) => member.email.trim().toLocaleLowerCase() === normalizedEmail)) {
      return res.status(409).json({ success: false, error: 'This email address is already registered' });
    }
    if (await repositories().users.findByEmail(ctx, normalizedEmail)) {
      return res.status(409).json({ success: false, error: EMAIL_TAKEN });
    }
    const referrerId = enrollment.referralCode ? await referrerFor(ctx, repositories(), enrollment.referralCode, { email: normalizedEmail, phone }) : null;

    const matchingPhone = normalizedPhone(phone);
    const possibleDuplicates = existingMembers.filter((member) =>
      matchingPhone.length >= 7 &&
      normalizedPhone(member.phone) === matchingPhone &&
      namesAreSimilar(member.name, name)
    );
    const duplicateReviewRequired = possibleDuplicates.length > 0;

    const id = randomUUID();
    const memberId = `MEM-${randomUUID().slice(0, 8).toUpperCase()}`;
    const signedAt = new Date().toISOString();
    const flagged = Object.values(parqResponses).includes(true);
    const waiverHash = createHash('sha256').update(`${WAIVER_VERSION}\n${WAIVER_TEXT}`).digest('hex');
    const endDate = addOneMonth(startDate);
    const branding = await getBranding(ctx);
    const contractTerms = `You selected the ${plan.name} plan at ${formatMoney(plan.monthlyPrice, branding)} per month, beginning ${startDate}. This is a plan selection only. No payment method has been collected, no charge will be made, and your membership will remain pending until payment setup and studio activation are completed.`;
    const contractSnapshot = {
      memberId,
      planId: plan.id,
      monthlyPrice: plan.monthlyPrice,
      startDate,
      endDate,
      waiverVersion: WAIVER_VERSION,
      waiverContentHash: waiverHash,
      terms: contractTerms,
      signer,
      guardianSigner: guardian,
      signedAt
    };
    const contractHash = createHash('sha256').update(JSON.stringify(contractSnapshot)).digest('hex');
    const waiverSignatureHash = createHash('sha256')
      .update(JSON.stringify({ version: WAIVER_VERSION, signer, signedAt, contentHash: waiverHash, contractHash }))
      .digest('hex');

    const member: Member = {
      id: memberId,
      name,
      email: normalizedEmail,
      phone,
      avatar: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=200&q=80',
      joinDate: startDate,
      emergencyContact: { name: '', phone: '', relation: '' },
      attendanceStreak: 0,
      totalCheckIns: 0,
      membership: {
        id: `MS-${randomUUID().slice(0, 8).toUpperCase()}`,
        tier: plan.id,
        status: 'pending',
        startDate,
        endDate,
        pricePerMonth: plan.monthlyPrice,
        paymentStatus: 'pending',
        autoRenew: false,
        perks: plan.perks,
        notes: 'Enrollment captured. Payment setup is required before activation or studio access.'
      },
      recentVisits: [],
      healthScreening: {
        flagged,
        physicianClearanceRequired: flagged
      },
      duplicateReview: {
        status: duplicateReviewRequired ? 'review_required' : 'unverified',
        candidateMemberIds: possibleDuplicates.map((candidate) => candidate.id)
      }
    };

    // The account, member, and enrollment are written in one transaction: a failure stores none of them.
    const userId = await unitOfWork().run(ctx, async (repos) => {
      await claimMember(ctx, repos);
      const createdUserId = await createMemberAccount(ctx, repos.users, normalizedEmail, password, memberId);
      await repos.members.insert(ctx, member);
      if (referrerId) await repos.referrals.insert(ctx, newReferral(referrerId, memberId, signedAt));
      await repos.enrollments.insert(ctx, {
        id,
        memberId,
        studioId: process.env.STUDIO_ID || 'apex-main',
        channel,
        planId: plan.id,
        status: 'PENDING_PAYMENT',
        waiver: {
          version: WAIVER_VERSION,
          signedAt,
          signer,
          contentHash: waiverHash,
          signatureHash: waiverSignatureHash
        },
        healthScreening: { flagged, physicianClearanceRequired: flagged, completedAt: signedAt },
        identityReview: {
          status: duplicateReviewRequired ? 'REVIEW_REQUIRED' : 'UNVERIFIED',
          duplicateCandidateMemberIds: possibleDuplicates.map((candidate) => candidate.id)
        },
        contract: {
          signedAt,
          signer,
          snapshot: contractSnapshot,
          contentHash: contractHash,
          guardian: guardian !== null
            ? {
                signer: guardian,
                signedAt,
                signatureHash: createHash('sha256').update(`${guardian}\n${signedAt}\n${contractHash}`).digest('hex')
              }
            : null
        },
        payment: { status: 'NOT_CONFIGURED' },
        walletPass: { status: 'NOT_PROVISIONED' },
        createdAt: signedAt
      });
      return createdUserId;
    });

    const csrfToken = req.authUser
      ? req.authSession!.csrfToken
      : await startSession(ctx, userId, res);
    return res.status(201).json({
      success: true,
      data: {
        enrollmentId: id,
        memberId,
        status: 'PENDING_PAYMENT',
        member: memberForViewer(req.authUser?.role, member),
        paymentStatus: 'NOT_CONFIGURED',
        walletPassStatus: 'NOT_PROVISIONED',
        identityReviewRequired: duplicateReviewRequired,
        csrfToken,
        user: {
          id: userId,
          email: normalizedEmail,
          role: 'member',
          memberId,
          studioId: process.env.STUDIO_ID || 'apex-main'
        }
      }
    });
  } catch (error) {
    respondToError(req, res, error, 'Enrollment could not be saved', EMAIL_TAKEN);
  }
}


export default router;
