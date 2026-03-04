/**
 * Copilot OAuth Device Flow Authentication
 *
 * Implements the same auth flow that VS Code uses to authenticate with
 * GitHub Copilot:
 *
 *   1. Request device code from GitHub OAuth (using Copilot's client ID)
 *   2. User visits github.com/login/device and enters the code
 *   3. Poll GitHub for the access token
 *   4. Exchange the GitHub token for a Copilot-specific JWT
 *   5. Use the JWT to call api.githubcopilot.com
 *   6. Auto-refresh when the Copilot JWT expires
 */

// The well-known OAuth client ID used by GitHub Copilot (VS Code extension)
const COPILOT_CLIENT_ID = 'Iv1.b507a08c87ecfe98';

const GITHUB_DEVICE_CODE_URL = 'https://github.com/login/device/code';
const GITHUB_ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';
const COPILOT_TOKEN_URL =
  'https://api.github.com/copilot_internal/v2/token';

class CopilotAuth {
  constructor() {
    this.githubToken = null;     // long-lived GitHub OAuth token
    this.copilotToken = null;    // short-lived Copilot JWT
    this.copilotExpiresAt = 0;   // epoch seconds
    this.user = null;            // { login, avatar_url, ... }
    this.status = 'signed-out';  // signed-out | pending | signed-in | error
    this.error = null;
  }

  /* ---------------------------------------------------------------- */
  /*  Step 1: Request a device code                                   */
  /* ---------------------------------------------------------------- */
  async startDeviceFlow() {
    this.status = 'pending';
    this.error = null;

    const res = await fetch(GITHUB_DEVICE_CODE_URL, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: COPILOT_CLIENT_ID,
        scope: 'read:user',
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Device code request failed: ${res.status} ${text}`);
    }

    const data = await res.json();
    return {
      deviceCode: data.device_code,
      userCode: data.user_code,
      verificationUri: data.verification_uri,
      expiresIn: data.expires_in,
      interval: data.interval || 5,
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Step 2: Poll for the access token                               */
  /* ---------------------------------------------------------------- */
  async pollForToken(deviceCode, interval = 5) {
    console.log(`  ⏳ Polling for GitHub authorization (every ${interval}s)…`);

    const maxAttempts = 60; // 60 × 5s = 5 minutes
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      await new Promise((r) => setTimeout(r, interval * 1000));

      try {
        const res = await fetch(GITHUB_ACCESS_TOKEN_URL, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            client_id: COPILOT_CLIENT_ID,
            device_code: deviceCode,
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
          }),
        });

        const data = await res.json();

        if (data.access_token) {
          console.log('  ✓  GitHub OAuth token received');
          this.githubToken = data.access_token;
          break;
        } else if (data.error === 'authorization_pending') {
          // User hasn't entered the code yet — keep polling
          continue;
        } else if (data.error === 'slow_down') {
          interval += 5;
          console.log(`  ⏳ Slowing down poll interval to ${interval}s`);
          continue;
        } else if (data.error === 'expired_token') {
          throw new Error('Device code expired. Please try signing in again.');
        } else if (data.error === 'access_denied') {
          throw new Error('Access denied by user.');
        } else if (data.error) {
          throw new Error(`OAuth error: ${data.error} — ${data.error_description || ''}`);
        }
      } catch (err) {
        if (err.message.includes('OAuth') || err.message.includes('expired') || err.message.includes('denied')) {
          throw err; // re-throw known errors
        }
        console.warn('  ⚠  Poll fetch error (retrying):', err.message);
        // Network blip — keep trying
        continue;
      }
    }

    if (!this.githubToken) {
      throw new Error('Timed out waiting for authorization. Please try again.');
    }

    // Fetch user info
    try {
      const userRes = await fetch('https://api.github.com/user', {
        headers: { Authorization: `token ${this.githubToken}` },
      });
      if (userRes.ok) {
        this.user = await userRes.json();
      }
    } catch {
      /* non-critical */
    }

    // Exchange for Copilot token
    await this.refreshCopilotToken();

    this.status = 'signed-in';
    console.log(
      `  ✓  Authenticated as ${this.user?.login || 'unknown'} — Copilot token acquired`,
    );
    return true;
  }

  /* ---------------------------------------------------------------- */
  /*  Step 3: Exchange GitHub token for Copilot JWT                   */
  /* ---------------------------------------------------------------- */
  async refreshCopilotToken() {
    if (!this.githubToken) {
      throw new Error('Not authenticated — no GitHub token');
    }

    const res = await fetch(COPILOT_TOKEN_URL, {
      headers: {
        Authorization: `token ${this.githubToken}`,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      const text = await res.text();
      this.status = 'error';
      this.error = `Failed to get Copilot token: ${res.status}`;
      throw new Error(
        `Copilot token exchange failed (${res.status}): ${text}\n` +
          'Make sure your GitHub account has an active Copilot subscription.',
      );
    }

    const data = await res.json();
    this.copilotToken = data.token;
    this.copilotExpiresAt = data.expires_at; // epoch seconds
    console.log(
      `  ✓  Copilot token refreshed — expires at ${new Date(data.expires_at * 1000).toISOString()}`,
    );
  }

  /* ---------------------------------------------------------------- */
  /*  Get a valid Copilot token (auto-refresh if expired)             */
  /* ---------------------------------------------------------------- */
  async getToken() {
    if (!this.githubToken) return null;

    // Refresh if token expires in less than 5 minutes
    const now = Math.floor(Date.now() / 1000);
    if (!this.copilotToken || this.copilotExpiresAt - now < 300) {
      await this.refreshCopilotToken();
    }

    return this.copilotToken;
  }

  /* ---------------------------------------------------------------- */
  /*  Status                                                          */
  /* ---------------------------------------------------------------- */
  getStatus() {
    return {
      status: this.status,
      user: this.user
        ? { login: this.user.login, avatarUrl: this.user.avatar_url }
        : null,
      error: this.error,
    };
  }

  isAuthenticated() {
    return this.status === 'signed-in' && !!this.githubToken;
  }

  signOut() {
    this.githubToken = null;
    this.copilotToken = null;
    this.copilotExpiresAt = 0;
    this.user = null;
    this.status = 'signed-out';
    this.error = null;
  }
}

export const copilotAuth = new CopilotAuth();
