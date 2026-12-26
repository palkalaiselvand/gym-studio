// The shapes shared with the API come from the API contract (contract/api-contract.ts, copied here as
// ./contract.ts). Change them there, then run `npm run contract:sync`. Only UI-only types belong in this file.
export * from './contract';

export interface ToastMessage {
  id: string;
  title: string;
  message: string;
  type: 'success' | 'info' | 'warning' | 'error';
}
