import config from '../config.js';
import { copilotAuth } from './copilot-auth.js';

/* ---- Copilot API constants --------------------------------------- */
const COPILOT_CHAT_ENDPOINT =
  'https://api.githubcopilot.com/chat/completions';

/* Copilot-specific headers that identify us as a valid integration */
const COPILOT_HEADERS = {
  'Editor-Version': 'vscode/1.96.0',
  'Editor-Plugin-Version': 'copilot-chat/0.24.0',
  'Copilot-Integration-Id': 'vscode-chat',
  'Openai-Intent': 'conversation-panel',
};

/* ------------------------------------------------------------------ */
/*  System prompt — instructs the model to generate Vite + React apps */
/* ------------------------------------------------------------------ */
const SYSTEM_PROMPT = `You are an expert React developer inside "Copilot Spark", an automated code-generation system.

RESPONSE FORMAT — respond with ONLY a valid JSON object:
{"message":"...","files":{"src/App.jsx":"...","src/App.css":"..."},"dependencies":{}}

CRITICAL RULES:
1. Put ALL components, hooks, and logic in ONE file: src/App.jsx. Never split into separate component files.
2. Always include BOTH src/App.jsx and src/App.css in every response.
3. Use React 18 functional components with hooks. Modern ES-module JS.
4. Project already has: react, react-dom, vite, @vitejs/plugin-react.
5. Use CSS-in-JS (inline styles) as much as possible to minimize App.css size. This keeps responses small.
6. For CSS animations, use inline keyframes via style tags within the JSX, or simple CSS transitions.
7. Do NOT modify vite.config.js, index.html, or src/main.jsx.
8. Complete file contents only — never "..." or placeholders.
9. When updating, output the COMPLETE updated file, not just changed parts. Every response must be self-contained.
10. JSON ESCAPING: Use \\n for newlines, \\t for tabs. All backslash sequences must be valid JSON.
11. Keep code CONCISE. Use minimal comments. Prefer compact but readable code.
12. The response must be complete valid JSON. Do not get cut off.`;

/* ------------------------------------------------------------------ */
/*  CopilotService                                                    */
/* ------------------------------------------------------------------ */
export class CopilotService {
  constructor() {
    this.fallbackEndpoint = config.github.endpoint;
    this.fallbackApiKey = config.github.token;
    this.model = config.github.model;
    // Token budget — generous when using Copilot API, conservative for Models API
    this.maxInputChars = 28_000;
  }

  /**
   * Returns { endpoint, token, headers, maxTokens } based on auth state.
   * If signed into Copilot → use the Copilot API with premium limits.
   * Otherwise → fall back to GitHub Models / configured endpoint.
   */
  async _getApiConfig() {
    const copilotToken = await copilotAuth.getToken().catch(() => null);

    if (copilotToken) {
      return {
        endpoint: COPILOT_CHAT_ENDPOINT,
        token: copilotToken,
        headers: { ...COPILOT_HEADERS },
        maxTokens: 16384,    // Copilot premium allows much larger responses
        isCopilot: true,
      };
    }

    // Fallback to GitHub Models / manual endpoint
    if (!this.fallbackApiKey) {
      throw new Error(
        'Not authenticated. Sign in with GitHub Copilot, or set GITHUB_TOKEN in .env.',
      );
    }
    return {
      endpoint: this.fallbackEndpoint,
      token: this.fallbackApiKey,
      headers: {},
      maxTokens: 8192,
      isCopilot: false,
    };
  }

  /* ---------- non-streaming generate (used by auto-fix) ---------- */
  async generate(conversation, currentFiles = {}) {
    const api = await this._getApiConfig();
    const messages = this._buildMessages(conversation, currentFiles, api.isCopilot);

    console.log(`     🚀 API: ${api.isCopilot ? 'Copilot (premium)' : 'GitHub Models (fallback)'} — max_tokens=${api.maxTokens}`);

    const response = await fetch(api.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${api.token}`,
        ...api.headers,
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: 0.2,
        max_tokens: api.maxTokens,
        stream: false,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Copilot API ${response.status}: ${body}`);
    }

    const data = await response.json();
    const content = data.choices?.[0]?.message?.content;
    if (!content) throw new Error('Empty response from Copilot API');

    return this._parseResponse(content);
  }

  /* ---------- streaming generate --------------------------------- */
  async *generateStream(conversation, currentFiles = {}) {
    const api = await this._getApiConfig();
    const messages = this._buildMessages(conversation, currentFiles, api.isCopilot);

    console.log(`     🚀 API: ${api.isCopilot ? 'Copilot (premium)' : 'GitHub Models (fallback)'} — max_tokens=${api.maxTokens}`);

    const response = await fetch(api.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${api.token}`,
        ...api.headers,
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: 0.2,
        max_tokens: api.maxTokens,
        stream: true,
      }),
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`Copilot API ${response.status}: ${body}`);
    }

    let fullContent = '';
    let finishReason = null;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = ''; // Buffer for incomplete SSE lines across chunks

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      sseBuffer += decoder.decode(value, { stream: true });

      // Process only complete lines (terminated by \n)
      const lines = sseBuffer.split('\n');
      sseBuffer = lines.pop() || ''; // Keep the last (potentially incomplete) line in the buffer

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;
        const payload = trimmed.slice(6);
        if (payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          const delta = parsed.choices?.[0]?.delta?.content;
          if (delta) {
            fullContent += delta;
            yield { type: 'chunk', content: delta };
          }
          // Track finish reason
          const fr = parsed.choices?.[0]?.finish_reason;
          if (fr) finishReason = fr;
        } catch {
          /* skip malformed SSE chunks */
        }
      }
    }

    // Detect truncation
    if (finishReason === 'length') {
      console.warn('  ⚠  Response truncated (finish_reason=length). Content length:', fullContent.length);
    }

    // Parse the accumulated JSON response
    try {
      const result = this._parseResponse(fullContent);
      // Sanity check: if truncated and very few files recovered, warn
      const fileCount = Object.keys(result.files).length;
      if (finishReason === 'length' && fileCount > 0) {
        console.warn(`  ⚠  Truncated response yielded ${fileCount} file(s) — content may be incomplete`);
        // Check if any file content looks truncated (doesn't end with a typical closing)
        for (const [path, content] of Object.entries(result.files)) {
          const trimmed = content.trimEnd();
          if (
            !trimmed.endsWith('}') &&
            !trimmed.endsWith(';') &&
            !trimmed.endsWith(')') &&
            !trimmed.endsWith('`') &&
            !trimmed.endsWith('>') &&
            !trimmed.endsWith('*/') &&
            trimmed.length > 100
          ) {
            console.warn(`  ⚠  File "${path}" may be truncated (ends with: "...${trimmed.slice(-30)}"`);
            // Remove truncated files to avoid writing broken code
            delete result.files[path];
          }
        }
      }
      yield { type: 'result', ...result };
    } catch (e) {
      yield { type: 'error', error: e.message };
    }
  }

  /* ---------- auto-fix helper ------------------------------------ */
  async fixBuildErrors(conversation, currentFiles, errorLog) {
    // Detect missing imports specifically
    const missingImports = [];
    const importRe = /Failed to resolve import "([^"]+)"/g;
    let m;
    while ((m = importRe.exec(errorLog)) !== null) {
      missingImports.push(m[1]);
    }

    let fixInstruction;
    if (missingImports.length > 0) {
      fixInstruction = [
        `The app has missing file errors. These imports could not be resolved:`,
        ...missingImports.map((i) => `  - ${i}`),
        '',
        'IMPORTANT: Either create these missing files, OR (preferred) refactor App.jsx to put ALL components in a single file so no separate component files are needed.',
        'Return the corrected files as JSON.',
      ].join('\n');
    } else {
      fixInstruction = [
        'The app failed to build. Error:',
        '```',
        errorLog.slice(0, 1500),
        '```',
        'Return corrected files as JSON.',
      ].join('\n');
    }

    // Only send the last user message + error to stay within token budget
    const lastUserMsg = [...conversation].reverse().find((m) => m.role === 'user');
    const fixConversation = [
      ...(lastUserMsg ? [lastUserMsg] : []),
      { role: 'user', content: fixInstruction },
    ];
    return this.generate(fixConversation, currentFiles);
  }

  /* ---------- internal helpers ----------------------------------- */
  _estimateChars(messages) {
    return messages.reduce((sum, m) => sum + m.content.length, 0);
  }

  _buildMessages(conversation, currentFiles, isCopilot = false) {
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }];

    // When using Copilot premium, we have much more budget
    const maxFileCtx = isCopilot ? 40_000 : 8_000;
    const maxInput = isCopilot ? 100_000 : this.maxInputChars;

    // ---- inject current file snapshot ----
    if (Object.keys(currentFiles).length > 0) {
      let ctx = 'CURRENT PROJECT FILES:\n';
      let used = 0;
      const entries = Object.entries(currentFiles).sort(
        (a, b) => a[1].length - b[1].length, // smallest first
      );
      for (const [path, content] of entries) {
        const block = `\n--- ${path} ---\n${content}\n`;
        if (used + block.length > maxFileCtx) {
          ctx += `\n(… more files omitted to save context)\n`;
          break;
        }
        ctx += block;
        used += block.length;
      }
      messages.push({ role: 'system', content: ctx });
    }

    // ---- append conversation history (trimmed to budget) ----
    const budgetChars = maxInput - this._estimateChars(messages);
    const trimmed = this._trimConversation(conversation, budgetChars);
    for (const msg of trimmed) {
      messages.push({ role: msg.role, content: msg.content });
    }

    return messages;
  }

  /**
   * Keep the first user message + as many recent messages as fit in
   * `budgetChars`. If messages must be dropped, insert a summary note.
   */
  _trimConversation(conversation, budgetChars) {
    if (conversation.length === 0) return [];

    const first = conversation[0]; // original description
    let remaining = budgetChars - first.content.length;
    if (remaining < 0) {
      // Even the first message is too big — truncate it
      return [{ ...first, content: first.content.slice(0, budgetChars) }];
    }

    // Walk backwards to collect most-recent messages
    const tail = [];
    for (let i = conversation.length - 1; i >= 1; i--) {
      const msg = conversation[i];
      if (msg.content.length > remaining) break;
      remaining -= msg.content.length;
      tail.unshift(msg);
    }

    const result = [first];
    // If we dropped messages in the middle, add a note
    const keptIndices = 1 + tail.length; // first + tail
    if (keptIndices < conversation.length) {
      result.push({
        role: 'user',
        content: `[${conversation.length - keptIndices} earlier messages omitted for brevity]`,
      });
    }
    result.push(...tail);
    return result;
  }

  _parseResponse(raw) {
    let json = raw.trim();

    // Strip markdown code fences if the model wrapped them
    const fenceMatch = json.match(/```(?:json)?\s*([\s\S]*?)```/);
    if (fenceMatch) json = fenceMatch[1].trim();

    // Extract outermost { … }
    const first = json.indexOf('{');
    const last = json.lastIndexOf('}');
    if (first !== -1 && last > first) {
      json = json.slice(first, last + 1);
    }

    // ---- Attempt 1: parse as-is ----
    try {
      const parsed = JSON.parse(json);
      return this._extract(parsed);
    } catch { /* fall through to sanitisation */ }

    // ---- Attempt 2: fix invalid escape sequences ----
    // Inside JSON strings, \X is only valid when X ∈ {", \, /, b, f, n, r, t, u}.
    // Models often produce \S, \c, \d, etc. — replace them with \\X.
    const sanitized = json.replace(
      /\\(?!["\\/ bfnrtu])/g,
      '\\\\',
    );
    try {
      const parsed = JSON.parse(sanitized);
      console.log('  ⚠  Recovered from invalid JSON escapes via sanitisation');
      return this._extract(parsed);
    } catch { /* fall through */ }

    // ---- Attempt 3: regex extraction as last resort ----
    try {
      return this._regexExtract(json);
    } catch { /* fall through */ }

    throw new Error(
      `Failed to parse AI response after all recovery attempts.\nFirst 500 chars: ${raw.slice(0, 500)}`,
    );
  }

  _extract(parsed) {
    return {
      message: parsed.message || 'Files generated.',
      files: parsed.files || {},
      dependencies: parsed.dependencies || {},
    };
  }

  /**
   * Fallback: pull file blocks out of the raw text when JSON.parse fails
   * completely. Looks for "src/…": "…" patterns.
   */
  _regexExtract(raw) {
    const files = {};
    // Match  "message": "..."
    const msgMatch = raw.match(/"message"\s*:\s*"((?:[^"\\]|\\.)*?)"/);
    const message = msgMatch
      ? msgMatch[1].replace(/\\n/g, '\n').replace(/\\"/g, '"')
      : 'Files generated (recovered from malformed response).';

    // Match each  "<path>": "<content>"  inside "files"
    const filesBlock = raw.match(/"files"\s*:\s*\{([\s\S]*?)\}\s*[,}]/);
    if (filesBlock) {
      // Use a state machine to extract key-value pairs from the files block
      const block = filesBlock[1];
      const filePattern = /"([^"]+\.(?:jsx?|tsx?|css|json|html|md))"\s*:\s*"/g;
      let match;
      while ((match = filePattern.exec(block)) !== null) {
        const path = match[1];
        // Walk forward to find the closing quote (respecting escapes)
        let i = filePattern.lastIndex;
        let content = '';
        while (i < block.length) {
          if (block[i] === '\\' && i + 1 < block.length) {
            const next = block[i + 1];
            if (next === 'n') { content += '\n'; i += 2; continue; }
            if (next === 't') { content += '\t'; i += 2; continue; }
            if (next === '"') { content += '"'; i += 2; continue; }
            if (next === '\\') { content += '\\'; i += 2; continue; }
            // skip invalid escape
            content += next; i += 2; continue;
          }
          if (block[i] === '"') break;
          content += block[i];
          i++;
        }
        if (content.length > 0) files[path] = content;
      }
    }

    if (Object.keys(files).length === 0) {
      throw new Error('Regex extraction found no files');
    }

    console.log(`  ⚠  Recovered ${Object.keys(files).length} files via regex extraction`);
    return { message, files, dependencies: {} };
  }
}

export const copilotService = new CopilotService();
