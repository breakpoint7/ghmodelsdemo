import { useState, useEffect, useCallback } from 'react';
import AuthGate from './components/AuthGate';
import ChatPanel from './components/ChatPanel';
import PreviewPanel from './components/PreviewPanel';
import FilesPanel from './components/FilesPanel';
import Sidebar from './components/Sidebar';
import {
  createProject,
  listProjects,
  sendMessage,
  deleteProject,
  startProject,
  activateProject,
  getProject,
  getModels,
} from './services/api';
import { getAuthStatus } from './services/auth';

export default function App() {
  return (
    <AuthGate>
      <AppContent />
    </AuthGate>
  );
}

function AppContent() {
  const [projects, setProjects] = useState([]);
  const [activeId, setActiveId] = useState(null);
  const [messages, setMessages] = useState({}); // projectId → msg[]
  const [previewUrl, setPreviewUrl] = useState(null);
  const [generating, setGenerating] = useState(false);
  const [status, setStatus] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [previewRefresh, setPreviewRefresh] = useState(0);
  const [showFiles, setShowFiles] = useState(false);
  const [selectedModel, setSelectedModel] = useState('');
  const [availableModels, setAvailableModels] = useState([]);
  const [runtime, setRuntime] = useState('docker');

  const active = projects.find((p) => p.id === activeId);

  /* ---- load project list + models on mount ----------------------- */
  useEffect(() => {
    listProjects().then(setProjects).catch(console.error);
    getModels()
      .then((data) => {
        setAvailableModels(data.models);
        setSelectedModel(data.defaultModel);
      })
      .catch(console.error);
    getAuthStatus()
      .then((data) => {
        if (data.runtime) setRuntime(data.runtime);
      })
      .catch(() => {});
  }, []);

  /* ---- project actions ------------------------------------------- */
  const handleCreate = async (name) => {
    const p = await createProject(name);
    setProjects((prev) => [...prev, p]);
    setActiveId(p.id);
    setMessages((prev) => ({ ...prev, [p.id]: [] }));
    setPreviewUrl(null);
    setShowNew(false);
  };

  const handleDelete = async (id) => {
    await deleteProject(id);
    setProjects((prev) => prev.filter((p) => p.id !== id));
    if (activeId === id) {
      setActiveId(null);
      setPreviewUrl(null);
    }
  };

  const handleSelect = async (id) => {
    setActiveId(id);

    // Tell the server to switch the preview proxy to this project
    try {
      const { previewUrl: url, active } = await activateProject(id);
      if (active && url) {
        setPreviewUrl(url);
        setPreviewRefresh((k) => k + 1);
      } else {
        // Session not running — show no preview
        const p = projects.find((x) => x.id === id);
        setPreviewUrl(p?.previewUrl || null);
      }
    } catch {
      const p = projects.find((x) => x.id === id);
      setPreviewUrl(p?.previewUrl || null);
    }

    // Load conversation history if we don't have it yet
    if (!messages[id]) {
      try {
        const full = await getProject(id);
        if (full.conversation && full.conversation.length > 0) {
          setMessages((prev) => ({
            ...prev,
            [id]: full.conversation.map((m) => ({
              role: m.role,
              content: m.content,
            })),
          }));
        }
      } catch { /* ignore */ }
    }
  };

  /* ---- start preview (restart container) ------------------------- */
  const [startingPreview, setStartingPreview] = useState(false);

  const handleStartPreview = async () => {
    if (!activeId || startingPreview) return;
    setStartingPreview(true);
    setStatus('Starting preview…');
    try {
      const { previewUrl: url } = await startProject(activeId);
      setPreviewUrl(url);
      setPreviewRefresh((k) => k + 1);
      setProjects((prev) =>
        prev.map((p) =>
          p.id === activeId ? { ...p, previewUrl: url, status: 'running' } : p,
        ),
      );
      setStatus('');
    } catch (err) {
      setStatus(`Error: ${err.message}`);
    } finally {
      setStartingPreview(false);
    }
  };

  /* ---- chat ------------------------------------------------------ */
  const handleSend = useCallback(
    async (text) => {
      if (!activeId || generating) return;
      setGenerating(true);
      setStatus('Thinking…');

      // Optimistic user bubble
      setMessages((prev) => ({
        ...prev,
        [activeId]: [...(prev[activeId] || []), { role: 'user', content: text }],
      }));

      let assistantMsg = '';
      let filesWritten = [];

      try {
        await sendMessage(activeId, text, {
          onChunk() {
            /* raw JSON tokens — not displayed directly */
          },
          onMessage(data) {
            assistantMsg = data.content;
          },
          onStatus(data) {
            setStatus(data.message);
            if (data.previewUrl) {
              setPreviewUrl(data.previewUrl);
              // Force iframe refresh so updated content is shown
              setPreviewRefresh((k) => k + 1);
              setProjects((prev) =>
                prev.map((p) =>
                  p.id === activeId
                    ? { ...p, previewUrl: data.previewUrl, status: 'running' }
                    : p,
                ),
              );
            }
          },
          onFiles(data) {
            filesWritten = data.files;
          },
          onError(data) {
            setStatus(`Error: ${data.message}`);
          },
          onDone() {
            if (assistantMsg) {
              setMessages((prev) => ({
                ...prev,
                [activeId]: [
                  ...(prev[activeId] || []),
                  { role: 'assistant', content: assistantMsg, files: filesWritten },
                ],
              }));
            }
            setGenerating(false);
            setStatus('');
          },
        }, { model: selectedModel });
      } catch (err) {
        setMessages((prev) => ({
          ...prev,
          [activeId]: [
            ...(prev[activeId] || []),
            { role: 'error', content: err.message },
          ],
        }));
        setGenerating(false);
        setStatus('');
      }
    },
    [activeId, generating, selectedModel],
  );

  /* ---- render ---------------------------------------------------- */
  const rightPanelView = showFiles ? 'files' : 'preview';

  return (
    <div className="app">
      <Sidebar
        projects={projects}
        activeId={activeId}
        onSelect={handleSelect}
        onNew={() => setShowNew(true)}
        onDelete={handleDelete}
      />

      <div className="main-content">
        {active ? (
          <>
            <div className="project-header">
              <h2>{active.name}</h2>
              {status && (
                <div className="status-badge">
                  <span className="status-dot" />
                  {status}
                </div>
              )}
              <div className="header-spacer" />
              <span className={`runtime-badge runtime-${runtime}`}>
                {runtime === 'aca' ? '☁ ACA Sessions' : '🐳 Docker'}
              </span>
              <span className="auth-badge auth-badge-ok">✦ GitHub Models</span>
              <div className="model-selector">
                <select
                  value={selectedModel}
                  onChange={(e) => setSelectedModel(e.target.value)}
                  title="Choose AI model"
                >
                  {availableModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.provider})
                    </option>
                  ))}
                </select>
              </div>
              <div className="view-toggle">
                <button
                  className={rightPanelView === 'preview' ? 'active' : ''}
                  onClick={() => setShowFiles(false)}
                  title="Show preview"
                >
                  Preview
                </button>
                <button
                  className={rightPanelView === 'files' ? 'active' : ''}
                  onClick={() => setShowFiles(true)}
                  title="Show source files"
                >
                  Code
                </button>
              </div>
            </div>
            <div className="workspace-area">
              <ChatPanel
                messages={messages[activeId] || []}
                onSend={handleSend}
                isGenerating={generating}
              />
              {showFiles ? (
                <FilesPanel
                  projectId={activeId}
                  onClose={() => setShowFiles(false)}
                  refreshSignal={previewRefresh}
                />
              ) : (
                <PreviewPanel
                  url={previewUrl}
                  isLoading={generating || startingPreview}
                  refreshSignal={previewRefresh}
                  onStartPreview={handleStartPreview}
                  hasProject={!!active}
                />
              )}
            </div>
          </>
        ) : (
          <div className="empty-state">
            <div className="empty-content">
              <div className="spark-icon">✦</div>
              <h1>Copilot Spark</h1>
              <p>Describe an app and watch Copilot build it for you</p>
              <button className="btn-primary" onClick={() => setShowNew(true)}>
                Create New Project
              </button>
            </div>
          </div>
        )}
      </div>

      {showNew && (
        <NewProjectDialog
          onCreate={handleCreate}
          onClose={() => setShowNew(false)}
        />
      )}
    </div>
  );
}

/* ---- New‑project dialog ------------------------------------------- */

function NewProjectDialog({ onCreate, onClose }) {
  const [name, setName] = useState('');

  const submit = (e) => {
    e.preventDefault();
    if (name.trim()) onCreate(name.trim());
  };

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>New Project</h3>
        <form onSubmit={submit}>
          <input
            type="text"
            placeholder="Project name…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
          <div className="modal-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={!name.trim()}
            >
              Create
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
