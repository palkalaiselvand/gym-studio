import { Router, Request, Response } from 'express';
import { repositories } from '../application/persistence.js';
import { evaluateLicense, getLicense, validateLegacyLicense, verifySignedLicense } from '../license.js';
import { requireAuth, requireRoles } from '../auth.js';
import { respondToError } from '../http/errors.js';

const router = Router();

router.get('/', async (req: Request, res: Response) => {
  try {
    const license = await getLicense();
    res.json({ success: true, data: license });
  } catch (error) {
    respondToError(req, res, error, 'License status could not be loaded');
  }
});

router.put('/', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    if (process.env.NODE_ENV === 'production' || process.env.LICENSE_PUBLIC_KEY) {
      return res.status(405).json({ success: false, error: 'Import a vendor-signed license file instead of editing entitlements.' });
    }
    const { value, error } = validateLegacyLicense(req.body);
    if (!value) {
      return res.status(400).json({ success: false, error });
    }

    const normalized = evaluateLicense(value);
    await repositories().license.saveLegacyLicense(normalized);
    res.json({ success: true, data: normalized });
  } catch (error) {
    respondToError(req, res, error, 'License settings could not be updated');
  }
});

router.post('/import', requireAuth, requireRoles('admin'), async (req: Request, res: Response) => {
  try {
    if (!process.env.LICENSE_PUBLIC_KEY) {
      return res.status(503).json({ success: false, error: 'Offline license verification is not configured on this deployment.' });
    }
    let verified: ReturnType<typeof verifySignedLicense>;
    try {
      verified = verifySignedLicense(req.body);
    } catch (error) {
      return res.status(400).json({ success: false, error: (error as Error).message });
    }
    const { file, license } = verified;
    await repositories().license.saveSignedLicense(file, new Date().toISOString());
    res.json({ success: true, data: license });
  } catch (error) {
    respondToError(req, res, error, 'Signed license could not be imported');
  }
});

export default router;
