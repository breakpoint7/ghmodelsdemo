import { randomUUID } from 'crypto';
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  statSync,
  cpSync,
  existsSync,
  rmSync,
} from 'fs';
import { join, relative, dirname } from 'path';
import config from '../config.js';

const META_FILE = '.spark.json';

class ProjectService {
  constructor() {
    this.projects = new Map(); // id → project object
  }

  /* ---- initialisation (called at server boot) -------------------- */
  init() {
    const wsDir = config.workspace.dir;
    mkdirSync(wsDir, { recursive: true });

    let restored = 0;
    for (const entry of readdirSync(wsDir)) {
      const projectPath = join(wsDir, entry);
      const metaPath = join(projectPath, META_FILE);
      if (!statSync(projectPath).isDirectory()) continue;

      if (existsSync(metaPath)) {
        try {
          const meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
          const project = {
            id: meta.id || entry,
            name: meta.name || entry,
            description: meta.description || '',
            createdAt: meta.createdAt || new Date().toISOString(),
            status: 'idle',
            port: null,
            conversation: meta.conversation || [],
            path: projectPath,
          };
          this.projects.set(project.id, project);
          restored++;
        } catch {
          console.warn(`  ⚠  Skipping unreadable project in ${entry}`);
        }
      } else {
        // Legacy workspace folder with no meta — import it
        const project = {
          id: entry,
          name: entry,
          description: '',
          createdAt: new Date().toISOString(),
          status: 'idle',
          port: null,
          conversation: [],
          path: projectPath,
        };
        this.projects.set(project.id, project);
        this._saveMeta(project);
        restored++;
      }
    }

    if (restored > 0) {
      console.log(`  📂 Restored ${restored} project(s) from workspace`);
    }
  }

  /* ---- persistence helpers --------------------------------------- */
  _saveMeta(project) {
    const metaPath = join(project.path, META_FILE);
    const meta = {
      id: project.id,
      name: project.name,
      description: project.description,
      createdAt: project.createdAt,
      conversation: project.conversation,
    };
    try {
      writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf-8');
    } catch { /* best effort */ }
  }

  /* ---- CRUD ----------------------------------------------------- */
  createProject(name, description = '') {
    const id = randomUUID().slice(0, 8);
    const projectPath = join(config.workspace.dir, id);
    const templatePath = join(config.templates.dir, 'vite-react');

    // Scaffold from template
    cpSync(templatePath, projectPath, { recursive: true });

    const project = {
      id,
      name,
      description,
      createdAt: new Date().toISOString(),
      status: 'idle',   // idle | generating | building | running | error
      port: null,
      conversation: [],
      path: projectPath,
    };

    this.projects.set(id, project);
    this._saveMeta(project);
    return project;
  }

  getProject(id) {
    return this.projects.get(id) ?? null;
  }

  listProjects() {
    return Array.from(this.projects.values()).map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      port: p.port,
      createdAt: p.createdAt,
    }));
  }

  deleteProject(id) {
    const project = this.projects.get(id);
    this.projects.delete(id);

    // Remove workspace files so the project doesn't reappear on restart
    if (project?.path && existsSync(project.path)) {
      try {
        rmSync(project.path, { recursive: true, force: true });
        console.log(`  🗑  Deleted project files: ${project.path}`);
      } catch (err) {
        console.warn(`  ⚠  Could not delete project files: ${err.message}`);
      }
    }
  }

  updateProject(id, updates) {
    const project = this.projects.get(id);
    if (!project) return null;
    Object.assign(project, updates);
    return project;
  }

  /* ---- file operations ------------------------------------------ */

  // Files that must not be overwritten by generated code
  static PROTECTED_FILES = new Set([
    'vite.config.js',
    'index.html',
    'src/main.jsx',
    'package.json',
    'Dockerfile',
  ]);

  writeFiles(projectId, files) {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Project not found');

    const written = [];
    for (const [filePath, content] of Object.entries(files)) {
      // Skip protected files to preserve our polling config etc.
      if (ProjectService.PROTECTED_FILES.has(filePath)) {
        console.log(`     ⛔ Skipping protected file: ${filePath}`);
        continue;
      }
      const fullPath = join(project.path, filePath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content, 'utf-8');
      written.push(filePath);
    }
    return written;
  }

  addDependencies(projectId, dependencies) {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Project not found');
    if (!dependencies || Object.keys(dependencies).length === 0) return false;

    const pkgPath = join(project.path, 'package.json');
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8'));

    let changed = false;
    pkg.dependencies = pkg.dependencies || {};
    for (const [name, version] of Object.entries(dependencies)) {
      if (pkg.dependencies[name] !== version) {
        pkg.dependencies[name] = version;
        changed = true;
      }
    }

    if (changed) {
      writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + '\n', 'utf-8');
    }
    return changed;
  }

  /**
   * Walk the project directory and return { relativePath: content }.
   * Skips node_modules, .git, Dockerfile, and binary files.
   */
  getProjectFiles(projectId) {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Project not found');

    const files = {};
    const SKIP = new Set(['node_modules', '.git', 'Dockerfile', '.vite']);

    const walk = (dir) => {
      for (const entry of readdirSync(dir)) {
        if (SKIP.has(entry)) continue;
        const full = join(dir, entry);
        const stat = statSync(full);
        if (stat.isDirectory()) {
          walk(full);
        } else if (stat.size < 100_000) {
          // skip very large files
          const rel = relative(project.path, full).replace(/\\/g, '/');
          try {
            files[rel] = readFileSync(full, 'utf-8');
          } catch { /* skip unreadable */ }
        }
      }
    };
    walk(project.path);
    return files;
  }

  /* ---- conversation --------------------------------------------- */
  addConversationMessage(projectId, role, content) {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Project not found');
    project.conversation.push({ role, content });
    this._saveMeta(project);
  }

  getConversation(projectId) {
    return this.projects.get(projectId)?.conversation ?? [];
  }
}

export const projectService = new ProjectService();
