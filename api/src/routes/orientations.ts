import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { repositories, unitOfWork } from '../application/persistence.js';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import type { OrientationRequest } from '../types.js';
import { respondToError } from '../http/errors.js';
import { pathId, readBody } from '../http/request.js';
import { orientationSchema, orientationStatusSchema } from '../http/schemas.js';

const router = Router();

router.get('/me', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const requests = await repositories().orientationRequests.listForMember(tenantContext(req), memberId);
    requests.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return res.json({ success: true, data: requests });
  } catch (error) {
    respondToError(req, res, error, 'Orientation requests could not be loaded');
  }
});

router.post('/', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const { preferredDate, preferredTime, notes } = readBody(req, orientationSchema);
    const ctx = tenantContext(req);
    const member = await repositories().members.findById(ctx, memberId);
    if (!member) {
      return res.status(404).json({ success: false, error: 'Member profile was not found' });
    }

    // The unit of work keeps two simultaneous requests from both finding no pending request.
    const orientationRequest = await unitOfWork().run(ctx, async ({ orientationRequests }) => {
      const existing = await orientationRequests.findPendingForMember(ctx, memberId);
      if (existing) return null;
      const now = new Date().toISOString();
      const created: OrientationRequest = {
        id: randomUUID(),
        memberId,
        memberName: member.name,
        memberEmail: member.email,
        preferredDate,
        preferredTime,
        notes,
        status: 'pending',
        createdAt: now,
        updatedAt: now
      };
      await orientationRequests.insert(ctx, created);
      return created;
    });

    if (!orientationRequest) {
      return res.status(409).json({ success: false, error: 'You already have a pending orientation request' });
    }
    return res.status(201).json({ success: true, data: orientationRequest });
  } catch (error) {
    respondToError(req, res, error, 'Orientation request could not be saved');
  }
});

router.delete('/:id', requireAuth, requireRoles('member'), async (req: Request, res: Response) => {
  try {
    const memberId = req.authUser!.memberId;
    if (!memberId) {
      return res.status(403).json({ success: false, error: 'Member account is not linked to a membership' });
    }
    const id = pathId(req);
    const ctx = tenantContext(req);
    const result = await unitOfWork().run(ctx, async ({ orientationRequests }) => {
      const existing = await orientationRequests.findPending(ctx, id, memberId);
      if (!existing) return null;
      const updated: OrientationRequest = { ...existing, status: 'cancelled', updatedAt: new Date().toISOString() };
      await orientationRequests.save(ctx, updated);
      return updated;
    });
    if (!result) {
      return res.status(404).json({ success: false, error: 'Pending orientation request was not found' });
    }
    return res.json({ success: true, data: result });
  } catch (error) {
    respondToError(req, res, error, 'Orientation request could not be cancelled');
  }
});

router.get('/', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const requests = await repositories().orientationRequests.list(tenantContext(req));
    requests.sort((left, right) =>
      Number(right.status === 'pending') - Number(left.status === 'pending') ||
      right.createdAt.localeCompare(left.createdAt)
    );
    return res.json({ success: true, data: requests });
  } catch (error) {
    respondToError(req, res, error, 'Orientation requests could not be loaded');
  }
});

router.patch('/:id/status', requireAuth, requireRoles('admin', 'staff'), async (req: Request, res: Response) => {
  try {
    const id = pathId(req);
    const { status } = readBody(req, orientationStatusSchema);
    const ctx = tenantContext(req);
    const updated = await unitOfWork().run(ctx, async ({ orientationRequests }) => {
      const existing = await orientationRequests.findPending(ctx, id);
      if (!existing) return null;
      const now = new Date().toISOString();
      const request: OrientationRequest = {
        ...existing,
        status,
        updatedAt: now,
        ...(status === 'confirmed' ? { confirmedAt: now, confirmedBy: req.authUser!.id } : {})
      };
      await orientationRequests.save(ctx, request);
      return request;
    });
    if (!updated) {
      return res.status(404).json({ success: false, error: 'Pending orientation request was not found' });
    }
    return res.json({ success: true, data: updated });
  } catch (error) {
    respondToError(req, res, error, 'Orientation request could not be updated');
  }
});

export default router;
