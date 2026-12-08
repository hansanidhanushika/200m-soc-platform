import { Bot, ChevronDown, Flame, Loader2, MessageSquare, Radar, Send, Shield, Sparkles, X, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { get, post } from '../lib/api';

type Message = { role: 'user' | 'assistant'; content: string };

const QUICK_ACTIONS = [
  { label: 'SOC Overview', icon: Shield, prompt: 'Give me a full security overview of the current SOC status with risk assessment and prioritized recommendations.' },
  { label: 'Critical Alerts', icon: Flame, prompt: 'List all critical and high severity open alerts. For each, explain the threat, provide investigation steps, and suggest remediation commands.' },
  { label: 'Threat Summary', icon: Radar, prompt: 'Provide a threat intelligence summary: what attack patterns are we seeing, any active campaigns, and recommended detection rules.' },
  { label: 'Incident Playbook', icon: Zap, prompt: 'Generate an incident response playbook for the most critical current alert, including containment, eradication, and recovery steps with specific commands.' },
  { label: 'Health Check', icon: Sparkles, prompt: 'Run a SOC health check: are there any stale alerts, unacknowledged critical items, or cases needing escalation? Provide a prioritized action list.' },
];

function MarkdownContent({ content }: { content: string }) {
  const html = useRef('');
  html.current = content
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/```(\w*)\n([\s\S]*?)```/g, (_m, lang, code) => `<pre><code class="lang-${lang}">${code.trim()}</code></pre>`)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/^\s*###\s+(.+)$/gm, '<h4>$1</h4>')
    .replace(/^\s*##\s+(.+)$/gm, '<h3>$1</h3>')
    .replace(/^\s*#\s+(.+)$/gm, '<h3>$1</h3>')
    .replace(/^\s*[-*]\s+(.+)$/gm, '<li>$1</li>')
    .replace(/(<li>.*<\/li>)/gs, '<ul>$1</ul>')
    .replace(/<\/ul>\s*<ul>/g, '')
    .replace(/^\s*(\d+)\.\s+(.+)$/gm, '<li>$2</li>')
    .replace(/\n{2,}/g, '<br/><br/>')
    .replace(/\n/g, '<br/>');
  return <div className="copilot-md" dangerouslySetInnerHTML={{ __html: html.current }} />;
}

export function AICopilotChat() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    get<{ enabled: boolean }>('/api/copilot/status')
      .then((d) => setEnabled(d.enabled))
      .catch(() => setEnabled(false));
  }, []);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, open]);

  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);

  const sendMessage = useCallback(async (content: string) => {
    if (!content.trim() || loading) return;
    setError('');
    const userMsg: Message = { role: 'user', content: content.trim() };
    const history = [...messages, userMsg];
    setMessages(history);
    setInput('');
    setLoading(true);
    try {
      const res = await post<{ response: string }>('/api/copilot/chat', { messages: history });
      setMessages([...history, { role: 'assistant', content: res.response }]);
    } catch (e: any) {
      setError(e.message || 'Failed to get response');
    } finally {
      setLoading(false);
    }
  }, [messages, loading]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    sendMessage(input);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      sendMessage(input);
    }
  };

  if (enabled === false) return null;

  return (
    <>
      <button
        type="button"
        className={`copilot-fab${open ? ' open' : ''}`}
        onClick={() => setOpen(!open)}
        aria-label={open ? 'Close AI Assistant' : 'Open AI Assistant'}
      >
        {open ? <ChevronDown size={22} /> : <Bot size={22} />}
        {!open && <span className="copilot-fab-label">AI</span>}
      </button>

      {open && (
        <div className="copilot-panel" role="dialog" aria-label="AI Security Assistant">
          <header className="copilot-header">
            <div className="copilot-header-left">
              <div className="copilot-header-icon"><Bot size={18} /></div>
              <div>
                <strong>SOC AI Assistant</strong>
                <small>Security Operations Copilot</small>
              </div>
            </div>
            <button type="button" className="copilot-close" onClick={() => setOpen(false)} aria-label="Close">
              <X size={16} />
            </button>
          </header>

          <div className="copilot-body" ref={scrollRef}>
            {messages.length === 0 && (
              <div className="copilot-welcome">
                <div className="copilot-welcome-icon"><Shield size={32} /></div>
                <h3>Security Operations Assistant</h3>
                <p>Ask me about alerts, incidents, threat analysis, or remediation steps. I have full context of your SOC environment.</p>
                <div className="copilot-quick-actions">
                  {QUICK_ACTIONS.map((qa) => (
                    <button
                      key={qa.label}
                      type="button"
                      className="copilot-quick-btn"
                      onClick={() => sendMessage(qa.prompt)}
                      disabled={loading}
                    >
                      <qa.icon size={14} />
                      <span>{qa.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg, i) => (
              <div key={i} className={`copilot-msg copilot-msg-${msg.role}`}>
                {msg.role === 'assistant' && <div className="copilot-msg-avatar"><Bot size={14} /></div>}
                <div className="copilot-msg-bubble">
                  {msg.role === 'assistant' ? <MarkdownContent content={msg.content} /> : msg.content}
                </div>
                {msg.role === 'user' && <div className="copilot-msg-avatar user"><MessageSquare size={14} /></div>}
              </div>
            ))}

            {loading && (
              <div className="copilot-msg copilot-msg-assistant">
                <div className="copilot-msg-avatar"><Bot size={14} /></div>
                <div className="copilot-msg-bubble copilot-typing">
                  <Loader2 size={14} className="copilot-spin" />
                  <span>Analyzing...</span>
                </div>
              </div>
            )}

            {error && <div className="copilot-error">{error}</div>}
          </div>

          {messages.length > 0 && (
            <div className="copilot-quick-bar">
              {QUICK_ACTIONS.slice(0, 3).map((qa) => (
                <button
                  key={qa.label}
                  type="button"
                  className="copilot-quick-chip"
                  onClick={() => sendMessage(qa.prompt)}
                  disabled={loading}
                >
                  <qa.icon size={12} />
                  {qa.label}
                </button>
              ))}
            </div>
          )}

          <form className="copilot-input-area" onSubmit={handleSubmit}>
            <textarea
              ref={inputRef}
              className="copilot-input"
              placeholder="Ask about alerts, threats, remediation..."
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={1}
              disabled={loading}
            />
            <button
              type="submit"
              className="copilot-send"
              disabled={!input.trim() || loading}
              aria-label="Send message"
            >
              <Send size={16} />
            </button>
          </form>
        </div>
      )}
    </>
  );
}
