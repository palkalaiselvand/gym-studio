// The types the UI shares with the API. They are defined once, in contract/api-contract.d.ts (see the note there on
// changing them). Below are the types only the UI uses.
export type * from '../../../contract/api-contract';

export interface ToastMessage {
  id: string;
  title: string;
  message: string;
  type: 'success' | 'info' | 'warning' | 'error';
}
