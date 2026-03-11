/**
 * Runtime abstraction — selects Docker or ACA Dynamic Sessions based on config.
 *
 * Both services implement the same interface:
 *   init(), startProject(), stopProject(), getStatus(), getPort(),
 *   getPreviewUrl(), waitForReady(), checkForCompileErrors(),
 *   getLogs(), installDependencies()
 *
 * All consumers import `runtimeService` from this module instead of
 * importing docker.js or aca-sessions.js directly.
 */

import config from '../config.js';

let _service = null;

/**
 * Lazily loads and returns the active runtime service.
 * We use lazy loading so the unused runtime's dependencies (e.g. dockerode
 * or @azure/identity) are not imported when they're not needed.
 */
export async function getRuntimeService() {
  if (_service) return _service;

  if (config.runtime === 'aca') {
    const { acaSessionsService } = await import('./aca-sessions.js');
    _service = acaSessionsService;
  } else {
    const { dockerService } = await import('./docker.js');
    _service = dockerService;
  }

  return _service;
}

/**
 * Synchronous getter — only works after getRuntimeService() has been called
 * at least once (i.e. after server boot). Throws if called too early.
 */
export function runtimeService() {
  if (!_service) {
    throw new Error('Runtime service not initialized. Call getRuntimeService() first.');
  }
  return _service;
}
