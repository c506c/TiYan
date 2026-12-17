import { useEffect, useRef, useState } from 'react';
import { Send, Sparkles, Square, Trash2 } from 'lucide-react';
import type { ChatTurn, QuestionDto } from '@tiyan/shared';
import { api, streamSse } from '../lib/api';
import { RichText } from './RichText';

interface AskAiDrawerProps {
  question: QuestionDto;
  userAnswer?: string;
  onUpdated: (q: QuestionDto) => void;
}

export function AskAiDrawer({ question, userAnswer, onUpdated }: AskAiDrawerProps) {
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamContent, setStreamContent] = useState('');
  const [streamReasoning, setStreamReasoning] = useState('');
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const activeQuestionIdRef = useRef<number>(question.id);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  // Switch-question guard: abort active request & clear stream state immediately
  useEffect(() => {
    activeQuestionIdRef.current = question.id;
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setStreamContent('');
    setStreamReasoning('');
    setError(null);
  }, [question.id]);

  useEffect(() => {
    if (typeof bottomRef.current?.scrollIntoView === 'function') {
      bottomRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [question.askChat.length, streamContent.length]);

  const send = async (preset?: string) => {
    const text = (preset ?? input).trim();
    if (!text || streaming) return;
    const askedForId = question.id;

    setInput('');
    setError(null);
    setStreaming(true);
    setStreamContent('');
    setStreamReasoning('');

    const optimisticUserTurn: ChatTurn = { role: 'user', content: text, createdAt: Date.now() };
    onUpdated({ ...question, askChat: [...question.askChat, optimisticUserTurn] });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await streamSse(
        `/api/ai/ask/${askedForId}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ message: text, userAnswer }),
          signal: controller.signal,
        },
        (evt, data) => {
          // Guard: ignore any late packets if user switched to another question
          if (activeQuestionIdRef.current !== askedForId) return;
          const payload = data as { text?: string; chat?: ChatTurn[]; error?: string };
          if (evt === 'reasoning' && payload.text) {
            setStreamReasoning((prev) => prev + payload.text);
          } else if (evt === 'content' && payload.text) {
            setStreamContent((prev) => prev + payload.text);
          } else if (evt === 'done' && payload.chat) {
            onUpdated({ ...question, askChat: payload.chat });
            setStreamContent('');
            setStreamReasoning('');
          } else if (evt === 'error' && payload.error) {
            setError(payload.error);
          }
        },
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && activeQuestionIdRef.current === askedForId) {
        setError((err as Error).message);
      }
    } finally {
      if (activeQuestionIdRef.current === askedForId) {
        setStreaming(false);
        abortRef.current = null;
      }
    }
  };

  const quickPrompts = ['为什么其它干扰项不对？', '帮我提炼记忆口诀', '举一个类比例子讲透'];

  return (
    <div className="flex flex-col h-full min-h-[360px]">
      <div className="flex items-center justify-between pb-2.5 mb-2.5 border-b border-[var(--line)]">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-deep)]">
          <Sparkles className="h-3.5 w-3.5" /> 随题追问（对话自动随本题保存）
        </div>
        {question.askChat.length > 0 && (
          <button
            type="button"
            onClick={async () => {
              await api.clearAskChat(question.id);
              onUpdated({ ...question, askChat: [] });
            }}
            className="text-xs text-[var(--text-faint)] hover:text-[var(--err)] inline-flex items-center gap-1"
          >
            <Trash2 className="h-3 w-3" /> 清空
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto space-y-3 pr-1">
        {question.askChat.length === 0 && !streaming && (
          <div className="space-y-2 py-4">
            <p className="text-xs text-[var(--text-faint)]">
              已自动附带当前题干、选项、答案与你的作答上下文，直接追问即可：
            </p>
            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((qp) => (
                <button
                  key={qp}
                  type="button"
                  onClick={() => void send(qp)}
                  className="text-xs px-2.5 py-1.5 rounded-lg border border-[var(--line-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)] transition"
                >
                  {qp}
                </button>
              ))}
            </div>
          </div>
        )}

        {question.askChat.map((turn, idx) => (
          <div
            key={idx}
            className={`rounded-xl px-3.5 py-2.5 text-sm ${
              turn.role === 'user'
                ? 'bg-[var(--accent-soft)] text-[var(--text-ink)] ml-6'
                : 'bg-[var(--bg-sunken)] border border-[var(--line)] mr-2'
            }`}
          >
            <RichText content={turn.content} />
          </div>
        ))}

        {streaming && (
          <div className="rounded-xl px-3.5 py-2.5 text-sm bg-[var(--bg-sunken)] border border-[var(--accent)] mr-2 space-y-2">
            {streamReasoning && (
              <details open className="text-xs text-[var(--text-faint)]">
                <summary className="cursor-pointer select-none">推演过程…</summary>
                <div className="mt-1 whitespace-pre-wrap pl-2 border-l-2 border-[var(--line-strong)]">
                  {streamReasoning}
                </div>
              </details>
            )}
            {streamContent ? (
              <RichText content={streamContent} />
            ) : (
              <span className="text-xs text-[var(--text-faint)] animate-pulse">正在研墨作答…</span>
            )}
          </div>
        )}

        {error && (
          <div className="rounded-lg bg-[var(--err-soft)] text-[var(--err)] px-3 py-2 text-xs">
            {error}
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
        className="pt-3 mt-2 border-t border-[var(--line)] flex gap-2"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="追问本题考点或思路…"
          className="tiyan-input flex-1 text-sm py-2"
        />
        {streaming ? (
          <button
            type="button"
            onClick={() => abortRef.current?.abort()}
            className="tiyan-btn tiyan-btn-ghost px-3 text-xs text-[var(--err)]"
            aria-label="停止生成"
          >
            <Square className="h-3.5 w-3.5" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!input.trim()}
            className="tiyan-btn tiyan-btn-primary px-3.5 text-sm"
            aria-label="发送追问"
          >
            <Send className="h-4 w-4" />
          </button>
        )}
      </form>
    </div>
  );
}
