import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { memberForViewer } from '../application/member-view.js';
import { repositories, unitOfWork } from '../application/persistence.js';
import { claimMember } from '../application/plans.js';
import { newReferral, normalizedCode, referrerFor } from '../application/loyalty.js';
import { createMemberAccount, startSession, tenantContext } from '../auth.js';
import { formatMoney, getBranding } from '../branding.js';
import { studioToday } from '../application/clock.js';
import { enrollmentPlans, pricingOf, waiverOf } from '../application/pricing.js';
import type { Branding, EnrollmentPlan, EnrollmentWaiver, Member } from '../types.js';
import { respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { ageOn, enrollmentSchema } from '../http/schemas.js';

const router = Router();

const EMAIL_TAKEN = 'An account already exists for this email address';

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

/** GET /api/public/t/{slug}/enrollments/plans: the plans the studio offers, GST included. */
export async function listPlans(req: Request, res: Response) {
  try {
    res.json({ success: true, data: enrollmentPlans(await pricingOf(tenantContext(req), repositories())) });
  } catch (error) {
    respondToError(req, res, error, 'The membership plans could not be loaded');
  }
}

/** GET /api/public/t/{slug}/enrollments/waiver: the waiver new members accept. */
export async function getWaiver(req: Request, res: Response) {
  try {
    const { version, text, legalReviewRequired }: EnrollmentWaiver = await waiverOf(tenantContext(req), repositories());
    res.json({ success: true, data: { version, text, legalReviewRequired } });
  } catch (error) {
    respondToError(req, res, error, 'The waiver could not be loaded');
  }
}

/** The contract's price sentence, with the GST the price holds when the studio is registered. */
function priceTerms(plan: EnrollmentPlan, branding: Branding): string {
  const price = formatMoney(plan.monthlyPrice, branding);
  return plan.gst
    ? `${price} per month, including ${formatMoney(plan.gst.amount, branding)} GST at ${plan.gst.rate}% (GSTIN ${plan.gst.gstin})`
    : `${price} per month`;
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
    const signer = enrollment.signerName;

    const ctx = tenantContext(req);
    const [pricing, waiver, today] = await Promise.all([pricingOf(ctx, repositories()), waiverOf(ctx, repositories()), studioToday(ctx, repositories())]);
    // The schema checks against UTC; the studio's own date can be a day later (India is 5½ hours ahead).
    if (startDate < today) {
      return res.status(400).json({ success: false, error: 'Select today or a future membership start date' });
    }
    const isMinor = ageOn(enrollment.dateOfBirth, today) < 18;
    const guardian = isMinor ? enrollment.guardianName : null;
    const plan = enrollmentPlans(pricing).find(({ id }) => id === enrollment.planId);
    if (!plan) {
      return res.status(400).json({ success: false, error: 'The studio does not offer that plan; choose another' });
    }
    if (enrollment.waiverVersion !== undefined && enrollment.waiverVersion !== waiver.version) {
      return res.status(409).json({ success: false, error: 'The studio has updated its waiver. Read the new waiver and accept it again.' });
    }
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
    const waiverHash = createHash('sha256').update(`${waiver.version}\n${waiver.text}`).digest('hex');
    const endDate = addOneMonth(startDate);
    const branding = await getBranding(ctx);
    const contractTerms = `You selected the ${plan.name} plan at ${priceTerms(plan, branding)}, beginning ${startDate}. This is a plan selection only. No payment method has been collected, no charge will be made, and your membership will remain pending until payment setup and studio activation are completed.`;
    const contractSnapshot = {
      memberId,
      planId: plan.id,
      monthlyPrice: plan.monthlyPrice,
      gst: plan.gst ?? null,
      startDate,
      endDate,
      waiverVersion: waiver.version,
      waiverContentHash: waiverHash,
      terms: contractTerms,
      signer,
      guardianSigner: guardian,
      signedAt
    };
    const contractHash = createHash('sha256').update(JSON.stringify(contractSnapshot)).digest('hex');
    const waiverSignatureHash = createHash('sha256')
      .update(JSON.stringify({ version: waiver.version, signer, signedAt, contentHash: waiverHash, contractHash }))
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
        notes: '',
        activity: [{ at: signedAt, text: 'Enrollment captured. Payment setup is required before activation or studio access.' }]
      },
      recentVisits: [],
      healthScreening: {
        flagged,
        physicianClearanceRequired: flagged
      },
      duplicateReview: {
        status: duplicateReviewRequired ? 'review_required' : 'unverified',
        candidateMemberIds: possibleDuplicates.map((candidate) => candidate.id)
      },
      contactPreferences: { reminders: true, tips: enrollment.contactPreferences?.tips ?? false, sms: enrollment.contactPreferences?.sms ?? false, updatedAt: signedAt }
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
          version: waiver.version,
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
