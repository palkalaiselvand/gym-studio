// The only module that touches localStorage. The app keeps no studio or member data in the browser: when the API cannot
// answer, the UI says so instead of showing an old copy (#68). Never store member data here.

/** Earlier versions cached member records and studio details under keys with this prefix. */
const LEGACY_PREFIX = 'apex_gym_';

export const storageService = {
  /** Deletes what earlier versions of the app left in this browser. */
  removeLegacyData(): void {
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(LEGACY_PREFIX)) localStorage.removeItem(key);
      }
    } catch (error) {
      // The browser blocks storage (for example in a private window), so there is nothing to delete.
      console.warn('Browser storage is not available', error);
    }
  }
};
