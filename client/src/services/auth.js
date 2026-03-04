const API = '/api/auth';

export async function getAuthStatus() {
  const res = await fetch(`${API}/status`);
  return res.json();
}

export async function startLogin() {
  const res = await fetch(`${API}/login`, { method: 'POST' });
  if (!res.ok) {
    const data = await res.json();
    throw new Error(data.error || 'Login failed');
  }
  return res.json();
}

export async function logout() {
  await fetch(`${API}/logout`, { method: 'POST' });
}

/**
 * Poll auth status until it reaches a terminal state.
 * 'pending' means still waiting for user → keep polling.
 * Anything else ('signed-in', 'fallback', 'error', 'signed-out') → return.
 */
export async function waitForAuth(intervalMs = 2500, timeoutMs = 300000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, intervalMs));
    try {
      const status = await getAuthStatus();
      if (status.status !== 'pending') return status;
    } catch {
      // Network blip — keep trying
    }
  }
  throw new Error('Authentication timed out. Please try again.');
}
