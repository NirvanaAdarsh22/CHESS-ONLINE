// Small fetch wrapper. Relative /api URLs use Vite's dev proxy locally;
// production builds (e.g. Vercel) target VITE_SERVER_URL when configured.
const API_ORIGIN =
  import.meta.env.PROD && import.meta.env.VITE_SERVER_URL
    ? import.meta.env.VITE_SERVER_URL.replace(/\/+$/, '')
    : '';

export function getApiUrl(path) {
  return `${API_ORIGIN}/api${path}`;
}

export async function api(path, options = {}) {
  const token = localStorage.getItem('token');
  const res = await fetch(getApiUrl(path), {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data.error?.message || data.message || `Request failed (${res.status})`;
    const err = new Error(message);
    err.status = res.status;
    err.code = data.error?.code;
    err.details = data.error?.details;
    throw err;
  }
  return data;
}
