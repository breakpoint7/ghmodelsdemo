const API = '/api/auth';

export async function getAuthStatus() {
  // Retry a few times — the server may still be starting when the client loads
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(`${API}/status`);
      if (res.ok) return res.json();
    } catch { /* server not ready */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  // Final attempt — let it throw if it fails
  const res = await fetch(`${API}/status`);
  return res.json();
}
