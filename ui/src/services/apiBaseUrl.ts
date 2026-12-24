/** Where the API answers. The tenant app (apiService) and the platform console (platformService) share only this. */
export const API_BASE_URL: string = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? 'http://localhost:5000/api' : '/api');
