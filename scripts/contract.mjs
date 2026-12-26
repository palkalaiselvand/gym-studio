#!/usr/bin/env node
// Copies the API contract (contract/api-contract.ts) into the API and the SPA, or checks the copies.
//   node scripts/contract.mjs          write both copies
//   node scripts/contract.mjs --check  exit 1 when a copy is missing or differs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = path.join(ROOT, 'contract', 'api-contract.ts');
export const COPIES = [path.join(ROOT, 'api', 'src', 'contract.ts'), path.join(ROOT, 'ui', 'src', 'types', 'contract.ts')];
const BANNER = '// GENERATED from contract/api-contract.ts by `npm run contract:sync`. Do not edit this copy.\n';

/** The text each copy must have. */
export function expectedCopy() {
  return BANNER + fs.readFileSync(SOURCE, 'utf8');
}

/** The copies (paths relative to the repository root) that are missing or differ from the source. */
export function staleCopies() {
  const expected = expectedCopy();
  return COPIES.filter((copy) => !fs.existsSync(copy) || fs.readFileSync(copy, 'utf8') !== expected)
    .map((copy) => path.relative(ROOT, copy));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleCopies();
    if (stale.length > 0) {
      console.error(`The API contract copies are out of date: ${stale.join(', ')}. Run npm run contract:sync and commit the result.`);
      process.exit(1);
    }
    console.log('The API contract copies match contract/api-contract.ts.');
  } else {
    for (const copy of COPIES) fs.writeFileSync(copy, expectedCopy());
    console.log(`Wrote ${COPIES.map((copy) => path.relative(ROOT, copy)).join(' and ')}.`);
  }
}
