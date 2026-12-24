// Reading a request at the route edge.
import type { Request } from 'express';

/** The record id the URL names (the route's `:id`). */
export function pathId(req: Request): string {
  return String(req.params.id);
}
