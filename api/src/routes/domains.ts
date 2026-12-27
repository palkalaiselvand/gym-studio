// A studio's addresses (#78): admins see where the studio's app can be reached and manage its own domains. The
// public lookups for hosts are in hosts.ts.
import { Router, type Request, type Response } from 'express';
import { requireAuth, requireRoles, tenantContext } from '../auth.js';
import { addDomain, normalizeHost, studioAddress, toStudioDomain, verifyDomain } from '../application/domains.js';
import { repositories, type TenantRecord } from '../application/persistence.js';
import { HttpError, respondToError } from '../http/errors.js';
import { readBody } from '../http/request.js';
import { studioDomainSchema } from '../http/schemas.js';

const studioDomainsRouter = Router();
studioDomainsRouter.use(requireAuth, requireRoles('admin'));

const signedInTenant = async (req: Request): Promise<TenantRecord> => (await repositories().tenants.findById(tenantContext(req).tenantId))!;

/** The studio's own domain the URL names; 404 for another studio's, as for one that does not exist. */
async function ownDomain(req: Request) {
  const record = await repositories().domains.findByDomain(normalizeHost(String(req.params.domain)));
  if (!record || record.tenantId !== tenantContext(req).tenantId) throw new HttpError(404, 'This studio has no such domain');
  return record;
}

// GET /api/studio/domains - Where the studio's app can be reached, and its own domains.
studioDomainsRouter.get('/', async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: await studioAddress(await signedInTenant(req)) });
  } catch (error) {
    respondToError(req, res, error, "The studio's addresses could not be loaded");
  }
});

// POST /api/studio/domains - Adds a domain of the studio's own; it waits for its TXT record.
studioDomainsRouter.post('/', async (req: Request, res: Response) => {
  try {
    const { domain } = readBody(req, studioDomainSchema);
    const tenant = await signedInTenant(req);
    if (tenant.demo) throw new HttpError(409, 'A demo studio cannot use a domain of its own');
    res.status(201).json({ success: true, data: toStudioDomain(await addDomain(tenant, domain, new Date())) });
  } catch (error) {
    respondToError(req, res, error, 'The domain could not be added');
  }
});

// POST /api/studio/domains/:domain/verify - Looks for the domain's TXT record now.
studioDomainsRouter.post('/:domain/verify', async (req: Request, res: Response) => {
  try {
    res.json({ success: true, data: toStudioDomain(await verifyDomain(await ownDomain(req), new Date())) });
  } catch (error) {
    respondToError(req, res, error, 'The domain could not be checked');
  }
});

// DELETE /api/studio/domains/:domain - The studio stops answering at the domain.
studioDomainsRouter.delete('/:domain', async (req: Request, res: Response) => {
  try {
    await repositories().domains.delete((await ownDomain(req)).domain);
    res.json({ success: true, data: null });
  } catch (error) {
    respondToError(req, res, error, 'The domain could not be removed');
  }
});

export default studioDomainsRouter;
