// Which studio a host serves (#78): the app at a subdomain or a studio's own domain asks which studio to open, and
// the proxy in front asks before it gets a certificate for a host. Public, and they hold no tenant data.
import { Router, type Request, type Response } from 'express';
import { studioForHost, tlsAllowed } from '../application/domains.js';
import { HttpError, respondToError } from '../http/errors.js';
import { publicLimit } from '../http/rate-limit.js';
import type { HostStudio } from '../types.js';

const publicHostsRouter = Router();


// GET /api/public/hosts/:host - The studio a subdomain or verified domain serves, so the app at that host opens it.
publicHostsRouter.get('/hosts/:host', async (req: Request, res: Response) => {
  try {
    if (await publicLimit(req, res)) return;
    const tenant = await studioForHost(String(req.params.host));
    if (!tenant) throw new HttpError(404, 'No studio uses this address');
    const data: HostStudio = { slug: tenant.slug };
    res.json({ success: true, data });
  } catch (error) {
    respondToError(req, res, error, 'The address could not be looked up');
  }
});

// GET /api/public/tls-check?domain= - For the proxy's on-demand certificates: 200 for a host that serves a studio,
// 404 for any other, so nobody can make the proxy request certificates for hosts of their choosing.
publicHostsRouter.get('/tls-check', async (req: Request, res: Response) => {
  try {
    const domain = typeof req.query.domain === 'string' ? req.query.domain : '';
    if (!(await tlsAllowed(domain))) throw new HttpError(404, 'No studio uses this address');
    res.json({ success: true, data: null });
  } catch (error) {
    respondToError(req, res, error, 'The address could not be looked up');
  }
});

export default publicHostsRouter;
