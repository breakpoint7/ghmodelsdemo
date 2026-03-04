import { useState, useRef, useEffect } from 'react';
import { Send, Loader2 } from 'lucide-react';
import MessageBubble from './MessageBubble';

export default function ChatPanel({ messages, onSend, isGenerating }) {
  const [input, setInput] = useState('');
  const endRef = useRef(null);
  const textareaRef = useRef(null);

  // Auto-scroll on new messages
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isGenerating]);

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current;
    if (ta) {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 120) + 'px';
    }
  }, [input]);

  const submit = (e) => {
    e.preventDefault();
    if (input.trim() && !isGenerating) {
      onSend(input.trim());
      setInput('');
    }
  };

  const handleKey = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit(e);
    }
  };

  const suggestions = [
    {
      icon: '📝',
      label: 'Todo App',
      prompt:
        'Build a beautiful todo app with dark theme, smooth animations, categories, and local storage persistence',
    },
    {
      icon: '🌤️',
      label: 'Weather Dashboard',
      prompt:
        'Create a weather dashboard with a search bar, current conditions card, and 5-day forecast using a mock data approach',
    },
    {
      icon: '⏱️',
      label: 'Pomodoro Timer',
      prompt:
        'Build a pomodoro timer with start/pause/reset, customizable work and break durations, and visual progress ring',
    },
  ];

  return (
    <div className="chat-panel">
      <div className="chat-messages">
        {messages.length === 0 && !isGenerating && (
          <div className="chat-empty">
            <p>Describe the app you want to build&hellip;</p>
            <div className="chat-suggestions">
              {suggestions.map((s) => (
                <button key={s.label} onClick={() => onSend(s.prompt)}>
                  {s.icon} {s.label}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((msg, i) => (
          <MessageBubble key={i} message={msg} />
        ))}

        {isGenerating && (
          <div className="message assistant generating">
            <Loader2 size={16} className="spin" />
            <span>Generating&hellip;</span>
          </div>
        )}

        <div ref={endRef} />
      </div>

      <form className="chat-input-area" onSubmit={submit}>
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKey}
          placeholder={
            isGenerating
              ? 'Copilot is working…'
              : 'Describe what you want to build or change…'
          }
          disabled={isGenerating}
          rows={1}
        />
        <button type="submit" disabled={!input.trim() || isGenerating}>
          <Send size={18} />
        </button>
      </form>
    </div>
  );
}
