import { useState, useEffect } from 'react';
import { RefreshCw, ExternalLink, Monitor, Play } from 'lucide-react';

export default function PreviewPanel({ url, isLoading, refreshSignal, onStartPreview, hasProject }) {
  const [refreshKey, setRefreshKey] = useState(0);

  // Force-reload the iframe whenever the parent signals new content is ready
  useEffect(() => {
    if (refreshSignal > 0) {
      setRefreshKey((k) => k + 1);
    }
  }, [refreshSignal]);

  return (
    <div className="preview-panel">
      {/* toolbar */}
      <div className="preview-toolbar">
        <Monitor size={16} />
        <span className="preview-title">Preview</span>

        {url && (
          <>
            <span className="preview-url">{url}</span>
            <div className="preview-actions">
              <button
                onClick={() => setRefreshKey((k) => k + 1)}
                title="Refresh preview"
              >
                <RefreshCw size={14} />
              </button>
              <button
                onClick={() => window.open(url, '_blank')}
                title="Open in new tab"
              >
                <ExternalLink size={14} />
              </button>
            </div>
          </>
        )}
      </div>

      {/* content */}
      <div className="preview-content">
        {url ? (
          <iframe
            key={refreshKey}
            src={`${url}${url.includes('?') ? '&' : '?'}_r=${refreshKey}`}
            title="App Preview"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        ) : (
          <div className="preview-empty">
            {isLoading ? (
              <div className="preview-loading">
                <div className="spinner" />
                <p>Starting preview…</p>
              </div>
            ) : hasProject ? (
              <div>
                <Play size={48} strokeWidth={1} />
                <p>Preview is not running</p>
                <button className="btn-primary" style={{ marginTop: 16 }} onClick={onStartPreview}>
                  <Play size={16} style={{ marginRight: 6 }} />
                  Start Preview
                </button>
              </div>
            ) : (
              <div>
                <Monitor size={48} strokeWidth={1} />
                <p>Your app preview will appear here</p>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
