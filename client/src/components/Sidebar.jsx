import { Plus, Trash2, Zap } from 'lucide-react';

export default function Sidebar({
  projects,
  activeId,
  onSelect,
  onNew,
  onDelete,
}) {
  return (
    <div className="sidebar">
      <div className="sidebar-header">
        <Zap size={20} />
        <span>Copilot Spark</span>
      </div>

      <button className="sidebar-new-btn" onClick={onNew}>
        <Plus size={16} />
        New Project
      </button>

      <div className="sidebar-projects">
        {projects.map((p) => (
          <div
            key={p.id}
            className={`sidebar-project ${p.id === activeId ? 'active' : ''}`}
            onClick={() => onSelect(p.id)}
          >
            <span className={`project-status-dot status-${p.status || 'idle'}`} />
            <span className="project-name">{p.name}</span>
            <button
              className="project-delete"
              onClick={(e) => {
                e.stopPropagation();
                onDelete(p.id);
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}

        {projects.length === 0 && (
          <div className="sidebar-empty">No projects yet</div>
        )}
      </div>
    </div>
  );
}
