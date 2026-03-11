const API = '/api';

/* ---- Projects ----------------------------------------------------- */

export async function listProjects() {
  const res = await fetch(`${API}/projects`);
  if (!res.ok) throw new Error('Failed to list projects');
  return res.json();
}

export async function createProject(name) {
  const res = await fetch(`${API}/projects`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  if (!res.ok) throw new Error('Failed to create project');
  return res.json();
}

export async function deleteProject(id) {
  await fetch(`${API}/projects/${id}`, { method: 'DELETE' });
}

export async function getProject(id) {
  const res = await fetch(`${API}/projects/${id}`);
  if (!res.ok) throw new Error('Project not found');
  return res.json();
}

export async function startProject(id) {
  const res = await fetch(`${API}/projects/${id}/start`, { method: 'POST' });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || 'Failed to start project');
  }
  return res.json();
}

export async function activateProject(id) {
  const res = await fetch(`${API}/projects/${id}/activate`, { method: 'POST' });
  if (!res.ok) return { previewUrl: null, active: false };
  return res.json();
}

export async function getProjectFiles(id) {
  const res = await fetch(`${API}/projects/${id}/files`);
  if (!res.ok) throw new Error('Failed to fetch project files');
  return res.json();
}

/* ---- Models ------------------------------------------------------- */

export async function getModels() {
  const res = await fetch(`${API}/auth/models`);
  if (!res.ok) throw new Error('Failed to fetch models');
  return res.json();
}

/* ---- Chat (SSE) --------------------------------------------------- */

/**
 * Send a chat message and process the SSE stream.
 *
 * @param {string}   projectId
 * @param {string}   message
 * @param {Object}   handlers  – { onChunk, onMessage, onStatus, onFiles, onError, onDone }
 */
export async function sendMessage(projectId, message, handlers = {}, { model } = {}) {
  const res = await fetch(`${API}/chat/${projectId}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message, model: model || undefined }),
  });

  if (!res.ok) {
    let errMsg = 'Request failed';
    try {
      const body = await res.json();
      errMsg = body.error || errMsg;
    } catch { /* ignore */ }
    throw new Error(errMsg);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let doneHandled = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });

    // SSE events are separated by double newlines
    const parts = buffer.split('\n\n');
    buffer = parts.pop() || '';

    for (const part of parts) {
      if (!part.trim()) continue;

      const lines = part.split('\n');
      let eventType = null;
      let eventData = null;

      for (const line of lines) {
        if (line.startsWith('event: ')) eventType = line.slice(7).trim();
        else if (line.startsWith('data: ')) eventData = line.slice(6);
      }

      if (!eventType || eventData === null) continue;

      try {
        const data = JSON.parse(eventData);
        switch (eventType) {
          case 'chunk':
            handlers.onChunk?.(data.content);
            break;
          case 'message':
            handlers.onMessage?.(data);
            break;
          case 'status':
            handlers.onStatus?.(data);
            break;
          case 'files':
            handlers.onFiles?.(data);
            break;
          case 'error':
            handlers.onError?.(data);
            break;
          case 'done':
            if (!doneHandled) {
              doneHandled = true;
              handlers.onDone?.();
            }
            return; // stop processing
        }
      } catch {
        /* skip malformed JSON */
      }
    }
  }

  if (!doneHandled) handlers.onDone?.();
}
