// Runs before every UI test file.
import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
  // Tests that move to a studio address (/t/{slug}) start the next test back at /.
  window.history.replaceState(null, '', '/');
});
