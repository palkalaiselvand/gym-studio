// The repository contract suite on the in-memory adapter: multi-tenant, with transactions.
import { describe } from 'vitest';
import { createMemoryPersistence } from '../../src/infrastructure/persistence/memory/index.js';
import { limitsContract } from './limits-contract.js';
import { templatesContract } from './templates-contract.js';
import { platformContract } from './platform-contract.js';
import { repositoryContract, type ContractAdapter } from './repository-contract.js';

describe('repository contract: in-memory adapter', () => {
  const adapter: ContractAdapter = { create: async () => createMemoryPersistence() };
  repositoryContract(adapter);
  platformContract(adapter);
  limitsContract(adapter);
  templatesContract(adapter);
});
