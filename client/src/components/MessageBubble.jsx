import ReactMarkdown from 'react-markdown';
import { FileCode, AlertCircle } from 'lucide-react';

export default function MessageBubble({ message }) {
  const { role, content, files } = message;

  if (role === 'error') {
    return (
      <div className="message error">
        <AlertCircle size={16} />
        <span>{content}</span>
      </div>
    );
  }

  return (
    <div className={`message ${role}`}>
      <div className="message-content">
        {role === 'assistant' ? (
          <ReactMarkdown>{content}</ReactMarkdown>
        ) : (
          <p>{content}</p>
        )}
      </div>

      {files && files.length > 0 && (
        <div className="message-files">
          <FileCode size={14} />
          <span>
            {files.length} file{files.length !== 1 && 's'} modified
          </span>
          <div className="file-list">
            {files.map((f) => (
              <span key={f} className="file-tag">
                {f}
              </span>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
