const API = '/api/auth';

export async function getAuthStatus() {
  const res = await fetch(`${API}/status`);
  return res.json();
}
