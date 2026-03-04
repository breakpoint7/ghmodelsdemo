import { useState, useEffect } from 'react';
import { Copy, ExternalLink, Loader2, LogOut, Github } from 'lucide-react';
import { getAuthStatus, startLogin, logout, waitForAuth } from '../services/auth';

export default function AuthGate({ children }) {
  const [auth, setAuth] = useState(null);      // null = loading
  const [flow, setFlow] = useState(null);       // { userCode, verificationUri }
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  // Check auth status on mount
  useEffect(() => {
    getAuthStatus().then(setAuth).catch(() => setAuth({ status: 'signed-out' }));
  }, []);

  const handleLogin = async () => {
    setError('');
    try {
      const data = await startLogin();
      setFlow(data);

      // Poll in background
      const finalStatus = await waitForAuth();
      setAuth(finalStatus);
      setFlow(null);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleLogout = async () => {
    await logout();
    setAuth({ status: 'signed-out' });
    setFlow(null);
  };

  const handleCopy = () => {
    if (flow?.userCode) {
      navigator.clipboard.writeText(flow.userCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  // Loading
  if (auth === null) {
    return (
      <div className="auth-screen">
        <Loader2 size={24} className="spin" />
      </div>
    );
  }

  // Signed in OR using fallback token → render the app
  if (auth.status === 'signed-in' || auth.status === 'fallback') {
    return (
      <>
        {/* Auth bar in the header */}
        <div className="auth-bar">
          {auth.status === 'signed-in' ? (
            <span className="auth-badge auth-badge-ok">
              ✦ Copilot
            </span>
          ) : (
            <button
              className="auth-badge auth-badge-fallback"
              onClick={handleLogin}
              title="Sign in with GitHub for Copilot premium (higher limits, better results)"
            >
              ⚡ Upgrade to Copilot
            </button>
          )}
          {auth.user && (
            <span className="auth-user">
              {auth.user.login}
            </span>
          )}
          {auth.status === 'signed-in' && (
            <button className="auth-logout" onClick={handleLogout} title="Sign out">
              <LogOut size={14} />
            </button>
          )}
        </div>
        {children}

        {/* Device flow modal (shown when upgrading from fallback) */}
        {flow && (
          <div className="modal-overlay" onClick={() => setFlow(null)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <h3>Sign in with GitHub</h3>
              <div className="auth-device-flow">
                <p>Enter this code at GitHub:</p>
                <div className="auth-code-box" onClick={handleCopy}>
                  <span className="auth-code">{flow.userCode}</span>
                  <button className="auth-copy-btn"><Copy size={14} /></button>
                  {copied && <span className="auth-copied">Copied!</span>}
                </div>
                <a
                  href={flow.verificationUri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="auth-verify-link"
                >
                  <ExternalLink size={14} />
                  Open {flow.verificationUri}
                </a>
                <div className="auth-waiting">
                  <Loader2 size={16} className="spin" />
                  Waiting for authorization…
                </div>
              </div>
              {error && <div className="auth-error">{error}</div>}
            </div>
          </div>
        )}
      </>
    );
  }

  // Not signed in → device flow UI
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-logo">✦</div>
        <h1>Copilot Spark</h1>
        <p className="auth-subtitle">
          Sign in with GitHub to use your Copilot subscription
        </p>

        {!flow ? (
          /* Step 1: Sign-in button */
          <>
            <button className="auth-btn-primary" onClick={handleLogin}>
              <Github size={18} />
              Sign in with GitHub
            </button>

            <p className="auth-fallback">
              Or set <code>GITHUB_TOKEN</code> in <code>.env</code> to use
              the GitHub Models API without signing in.
            </p>
          </>
        ) : (
          /* Step 2: Enter code */
          <div className="auth-device-flow">
            <p>Enter this code at GitHub:</p>

            <div className="auth-code-box" onClick={handleCopy}>
              <span className="auth-code">{flow.userCode}</span>
              <button className="auth-copy-btn" title="Copy code">
                <Copy size={14} />
              </button>
              {copied && <span className="auth-copied">Copied!</span>}
            </div>

            <a
              href={flow.verificationUri}
              target="_blank"
              rel="noopener noreferrer"
              className="auth-verify-link"
            >
              <ExternalLink size={14} />
              Open {flow.verificationUri}
            </a>

            <div className="auth-waiting">
              <Loader2 size={16} className="spin" />
              Waiting for authorization…
            </div>
          </div>
        )}

        {error && <div className="auth-error">{error}</div>}
      </div>
    </div>
  );
}
