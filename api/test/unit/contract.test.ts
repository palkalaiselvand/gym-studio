// The API contract (#67): contract/api-contract.ts is the one source, and the API's and the SPA's copies must
// match it exactly. This runs the same check as `npm run contract:check`, so a stale copy fails the tests too.
import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain ES module script outside the API's sources, with no type declarations.
import { COPIES, expectedCopy, staleCopies } from '../../../scripts/contract.mjs';
import { API_CONTRACT_VERSION } from '../../src/contract.js';

describe('the API contract', () => {
  it('has up-to-date copies in the API and the SPA', () => {
    expect(staleCopies()).toEqual([]);
    for (const copy of COPIES as string[]) {
      expect(fs.readFileSync(copy, 'utf8')).toBe(expectedCopy());
      expect(fs.readFileSync(copy, 'utf8')).toMatch(/^\/\/ GENERATED from contract\/api-contract\.ts/);
    }
  });

  it('has a major.minor version', () => {
    expect(API_CONTRACT_VERSION).toMatch(/^\d+\.\d+$/);
  });
});
