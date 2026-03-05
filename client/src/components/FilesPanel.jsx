import { useState, useEffect } from 'react';
import { Code2, FileCode, ChevronDown, ChevronRight, RefreshCw, X } from 'lucide-react';
import { getProjectFiles } from '../services/api';

export default function FilesPanel({ projectId, onClose, refreshSignal }) {
  const [files, setFiles] = useState({});
  const [activeFile, setActiveFile] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const fetchFiles = async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const data = await getProjectFiles(projectId);
      setFiles(data);
      // Auto-select first file if none selected or current was removed
      const paths = Object.keys(data);
      if (paths.length > 0 && (!activeFile || !data[activeFile])) {
        setActiveFile(paths.find((p) => p.endsWith('.jsx')) || paths[0]);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchFiles();
  }, [projectId, refreshSignal]);

  const fileList = Object.keys(files).sort((a, b) => {
    // Show .jsx first, then .css, then others
    const order = (p) => (p.endsWith('.jsx') ? 0 : p.endsWith('.css') ? 1 : 2);
    return order(a) - order(b) || a.localeCompare(b);
  });

  const getLanguage = (path) => {
    if (path.endsWith('.jsx') || path.endsWith('.js')) return 'javascript';
    if (path.endsWith('.tsx') || path.endsWith('.ts')) return 'typescript';
    if (path.endsWith('.css')) return 'css';
    if (path.endsWith('.json')) return 'json';
    if (path.endsWith('.html')) return 'html';
    return 'text';
  };

  const getFileIcon = (path) => {
    if (path.endsWith('.jsx') || path.endsWith('.tsx')) return '⚛';
    if (path.endsWith('.css')) return '🎨';
    if (path.endsWith('.json')) return '📦';
    if (path.endsWith('.html')) return '🌐';
    if (path.endsWith('.js') || path.endsWith('.ts')) return '📄';
    return '📄';
  };

  return (
    <div className="files-panel">
      <div className="files-toolbar">
        <Code2 size={16} />
        <span className="files-title">Source Files</span>
        <div className="files-actions">
          <button onClick={fetchFiles} title="Refresh files" disabled={loading}>
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
          <button onClick={onClose} title="Close files panel">
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="files-body">
        {/* File tabs */}
        <div className="files-tabs">
          {fileList.map((path) => (
            <button
              key={path}
              className={`files-tab ${activeFile === path ? 'active' : ''}`}
              onClick={() => setActiveFile(path)}
              title={path}
            >
              <span className="files-tab-icon">{getFileIcon(path)}</span>
              <span className="files-tab-name">{path.split('/').pop()}</span>
            </button>
          ))}
        </div>

        {/* File content */}
        <div className="files-content">
          {error ? (
            <div className="files-empty">
              <p>{error}</p>
            </div>
          ) : fileList.length === 0 ? (
            <div className="files-empty">
              <FileCode size={32} strokeWidth={1} />
              <p>No generated files yet</p>
              <p className="files-empty-hint">Chat with Copilot to generate code</p>
            </div>
          ) : activeFile && files[activeFile] ? (
            <>
              <div className="files-content-header">
                <span className="files-content-path">{activeFile}</span>
                <span className="files-content-lang">{getLanguage(activeFile)}</span>
                <span className="files-content-size">
                  {files[activeFile].length.toLocaleString()} chars
                </span>
              </div>
              <pre className="files-code">
                <code>{files[activeFile]}</code>
              </pre>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
