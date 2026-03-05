import { useState, useEffect } from 'react';
import { Loader2 } from 'lucide-react';
import { getAuthStatus } from '../services/auth';

export default function AuthGate({ children }) {
  const [auth, setAuth] = useState(null); // null = loading

  // Check auth status on mount
  useEffect(() => {
    getAuthStatus().then(setAuth).catch(() => setAuth({ status: 'no-token' }));
  }, []);

  // Loading
  if (auth === null) {
    return (
      <div className="auth-screen">
        <Loader2 size={24} className="spin" />
      </div>
    );
  }

  // Token configured → render the app
  if (auth.status === 'authenticated') {
    return <>{children}</>;
  }

  // No token → show setup instructions
  return (
    <div className="auth-screen">
      <div className="auth-card">
        <div className="auth-logo">✦</div>
        <h1>Copilot Spark</h1>
        <p className="auth-subtitle">
          Set up your GitHub token to get started
        </p>

        <div className="auth-setup-instructions">
          <p>This app uses the <strong>GitHub Models API</strong> to generate code.</p>
          <ol>
            <li>Create a <a href="https://github.com/settings/tokens" target="_blank" rel="noopener noreferrer">GitHub Personal Access Token</a></li>
            <li>Add it to your <code>.env</code> file:</li>
          </ol>
          <pre className="auth-code-block">GITHUB_TOKEN=ghp_your_token_here</pre>
          <p>Then restart the server.</p>
        </div>
      </div>
    </div>
  );
}
