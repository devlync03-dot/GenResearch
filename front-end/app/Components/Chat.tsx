"use client";
import { useState, useEffect, useMemo, useRef } from "react";
import { getCurrentUserId } from "../../lib/db";
import { API_BASE } from "../../lib/api";

const C = {
  cream: "#f5f0e8", creamLight: "#faf8f2", creamDark: "#efe8d8",
  inkDark: "#2c1f0e", inkMid: "#5a3e20", inkLight: "#7a6040",
  gold: "#8b6914", goldLight: "#c8971e", goldFaint: "rgba(139,105,20,0.09)",
  sienna: "#a0522d", umber: "#6b5c38", white: "#fffef9",
  border: "rgba(180,160,120,0.22)", green: "#5a8a3c",
  shadow: "rgba(120,100,60,0.10)",
  borderGold: "rgba(139,105,20,0.4)",
};

export interface Source {
  paper_id: string;
  title: string;
  relevance: number;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  evidenceSummary?: string;
  thinking?: string;
  isThinking?: boolean;
  sources?: Source[];
  timestamp: string;
  isStreaming?: boolean;
  streamError?: string;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: ChatMessage[];
}

interface PaperOption {
  id: string;
  title: string;
  status: string;
  vector_chunks: number;
}

/**
 * Extracts answer text and strips private thought markup before it reaches the UI.
 */
export function extractThinkingAndAnswer(text: string): { thinking: string; answer: string } {
  if (!text) return { thinking: "", answer: "" };

  const privateThoughts = /<(?:think|thought|thinking)>[\s\S]*?(?:<\/(?:think|thought|thinking)>|$)/gi;
  let cleaned = text.replace(privateThoughts, "").trim();
  cleaned = cleaned.replace(/<\/(?:think|thought|thinking)>/gi, "").trim();

  const summaryMatches = [...cleaned.matchAll(/<summary>([\s\S]*?)(?:<\/summary>|(?=<answer>)|$)/gi)];
  const answerMatches = [...cleaned.matchAll(/<answer>([\s\S]*?)(?:<\/answer>|$)/gi)];
  if (summaryMatches.length || answerMatches.length) {
    const thinking = summaryMatches
      .map((match) => match[1].trim())
      .filter(Boolean)
      .join("\n\n");
    let answer = answerMatches
      .map((match) => match[1].trim())
      .filter(Boolean)
      .join("\n\n");

    if (!answer && summaryMatches.length) {
      const afterSummary = cleaned
        .replace(/<summary>[\s\S]*?(?:<\/summary>|$)/gi, "")
        .replace(/<\/?answer>/gi, "")
        .trim();
      answer = afterSummary;
    }
    return { thinking, answer };
  }

  const legacySummary = /(?:^|\n+)\s*(?:Evidence summary|Summary of evidence)\s*:\s*/i;
  const legacyMatch = legacySummary.exec(cleaned);
  if (legacyMatch) {
    const answerStart = /(?:^|\n+)\s*(?:(?:Concise|Descriptive)\s+Grounded\s+Answer|Final(?:\s+(?:draft|version|answer))?|Answer)\s*:\s*/i.exec(
      cleaned.slice(legacyMatch.index + legacyMatch[0].length),
    );
    if (answerStart) {
      const answerIndex = legacyMatch.index + legacyMatch[0].length + answerStart.index;
      return {
        thinking: cleaned.slice(legacyMatch.index + legacyMatch[0].length, answerIndex).trim(),
        answer: cleaned.slice(answerIndex + answerStart[0].length).trim(),
      };
    }
  }

  const reasoningStart = /^(?:Alright,?\s+let me tackle this user query|We are given a user question|The user (?:wants|is asking)|Important: The user is asking|The user's question is|Given the strict rules|Let me (?:think|reason|draft|check|answer)|Let's (?:think|reason|tackle this user query|analyze the question)|Reasoning:|Analysis:|I (?:need to|should) answer|We need to answer|I(?:'ll| will) analyze|First,? I need to|Looking at the document excerpts)\b/i;
  const finalMarker = /(?:^|\n+)\s*(?:(?:Concise|Descriptive)\s+Grounded\s+Answer|Final(?:\s+(?:draft|version|answer))?|Answer)\s*:\s*/i;
  if (reasoningStart.test(cleaned)) {
    const markerMatch = finalMarker.exec(cleaned);
    if (markerMatch) {
      return {
        thinking: "",
        answer: cleaned.slice(markerMatch.index + markerMatch[0].length).trim(),
      };
    }
    const answerStart = /\n{2,}(?=(?:#{1,3}\s|\*\*|Based on\b|In summary\b|According to\b|The answer is\b|The main (?:conclusions|findings)\b))/i.exec(cleaned);
    if (answerStart) {
      return {
        thinking: "",
        answer: cleaned.slice(answerStart.index + answerStart[0].length).trim(),
      };
    }
    return { thinking: "", answer: "" };
  }

  return { thinking: "", answer: cleaned };
}

/**
 * Strips private model-thought tags so they never appear in the permanent answer.
 */
export function stripThinking(text: string): string {
  if (!text) return "";
  const { answer } = extractThinkingAndAnswer(text);
  return answer;
}

function renderInlineMarkdown(text: string, keyPrefix: string) {
  const parts = text.split(/(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*]+\*|_[^_]+_)/g);
  return parts.map((part, index) => {
    if ((part.startsWith("**") && part.endsWith("**")) || (part.startsWith("__") && part.endsWith("__"))) {
      return <strong key={`${keyPrefix}-${index}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={`${keyPrefix}-${index}`} style={{ background: C.creamDark, borderRadius: 3, padding: "1px 4px", fontSize: "0.92em" }}>{part.slice(1, -1)}</code>;
    }
    if ((part.startsWith("*") && part.endsWith("*")) || (part.startsWith("_") && part.endsWith("_"))) {
      return <em key={`${keyPrefix}-${index}`}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
}

function FormattedAnswer({ content }: { content: string }) {
  const lines = stripThinking(content).split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index].trim();
    if (!line) {
      index++;
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push(
        <h3 key={`heading-${index}`} style={{ fontFamily: "'Playfair Display', serif", fontSize: 16, color: C.inkDark, margin: "14px 0 6px" }}>
          {renderInlineMarkdown(heading[2], `heading-${index}`)}
        </h3>
      );
      index++;
      continue;
    }

    const listMatch = line.match(/^([-*+]|\d+[.)])\s+(.+)$/);
    if (listMatch) {
      const ordered = /^\d/.test(listMatch[1]);
      const items: string[] = [];
      while (index < lines.length) {
        const item = lines[index].trim().match(/^([-*+]|\d+[.)])\s+(.+)$/);
        if (!item || /^\d/.test(item[1]) !== ordered) break;
        items.push(item[2]);
        index++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={`list-${index}`} style={{ paddingLeft: 22, margin: "6px 0 10px" }}>
          {items.map((item, itemIndex) => (
            <li key={`list-${index}-${itemIndex}`} style={{ paddingLeft: 3, marginBottom: 5 }}>
              {renderInlineMarkdown(item, `list-${index}-${itemIndex}`)}
            </li>
          ))}
        </List>
      );
      continue;
    }

    const paragraph = [line];
    index++;
    while (index < lines.length && lines[index].trim() && !/^(#{1,3})\s+|([-*+]|\d+[.)])\s+/.test(lines[index].trim())) {
      paragraph.push(lines[index].trim());
      index++;
    }
    blocks.push(
      <p key={`paragraph-${index}`} style={{ margin: "0 0 9px" }}>
        {renderInlineMarkdown(paragraph.join(" "), `paragraph-${index}`)}
      </p>
    );
  }

  return <div>{blocks}</div>;
}

export default function Chat() {
  const [sessions, setSessions] = useState<ChatSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string>("");
  const [input, setInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [userId, setUserId] = useState<string | null>(null);
  const [papers, setPapers] = useState<PaperOption[]>([]);
  const [paperLoadError, setPaperLoadError] = useState("");
  const [selectedPaper, setSelectedPaper] = useState<string>("all");
  const scrollRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Load user & sessions from localStorage
  useEffect(() => {
    const init = async () => {
      const uid = await getCurrentUserId();
      setUserId(uid);
      if (uid) {
        const storageKey = `genresearch_chat_sessions_${uid}`;
        try {
          const saved = localStorage.getItem(storageKey);
          let loadedSessions: ChatSession[] = [];
          if (saved) {
            loadedSessions = JSON.parse(saved) as ChatSession[];
          } else {
            // Check legacy storage
            const legacySaved = localStorage.getItem(`genresearch_chat_${uid}`);
            if (legacySaved) {
              const legacyMsgs: ChatMessage[] = JSON.parse(legacySaved);
              if (legacyMsgs.length > 0) {
                const firstUserMsg = legacyMsgs.find((message) => message.role === "user")?.content || "Previous Research";
                const title = firstUserMsg.slice(0, 30) + (firstUserMsg.length > 30 ? "..." : "");
                loadedSessions = [{
                  id: crypto.randomUUID(),
                  title,
                  createdAt: new Date().toISOString(),
                  updatedAt: new Date().toISOString(),
                  messages: legacyMsgs,
                }];
              }
            }
          }

          if (loadedSessions.length === 0) {
            const newS: ChatSession = {
              id: crypto.randomUUID(),
              title: "New Conversation",
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              messages: [],
            };
            loadedSessions = [newS];
          }

          loadedSessions = loadedSessions.map((session) => ({
            id: session.id,
            title: session.title,
            createdAt: session.createdAt,
            updatedAt: session.updatedAt,
            messages: session.messages.map((message) => {
              if (message.role !== "assistant") return message;
              const storedMessage = message as ChatMessage & {
                documentAnswer?: string;
                passages?: Array<{ paper_id?: string; title?: string }>;
              };
              const parsed = extractThinkingAndAnswer(
                storedMessage.documentAnswer || message.content,
              );
              const passageSources = storedMessage.passages?.length
                ? Array.from(new Map(
                    storedMessage.passages
                      .filter((passage) => passage.paper_id && passage.title)
                      .map((passage) => [
                        passage.paper_id!,
                        { paper_id: passage.paper_id!, title: passage.title!, relevance: 1 },
                      ]),
                  ).values())
                : undefined;
              return {
                id: message.id,
                role: message.role,
                content: parsed.answer || "This earlier response did not contain a complete user-facing answer.",
                sources: message.sources || passageSources,
                timestamp: message.timestamp,
                streamError: message.streamError,
              };
            }),
          }));
          setSessions(loadedSessions);
          setActiveSessionId(loadedSessions[0]?.id || "");
        } catch (e) {
          console.error("Failed to load chat sessions", e);
        }

        try {
          const res = await fetch(`${API_BASE}/papers/?user_id=${uid}`);
          if (!res.ok) throw new Error(`Could not load indexed papers (${res.status}).`);
          const data = await res.json();
          setPapers(
            (data.papers || [])
              .filter((p: PaperOption) => p.status === "indexed")
              .map((p: PaperOption) => ({
                id: p.id,
                title: p.title,
                status: p.status,
                vector_chunks: p.vector_chunks ?? 0,
              }))
          );
        } catch (error) {
          setPaperLoadError(error instanceof Error ? error.message : "Could not load indexed papers.");
        }
      }
    };
    init();
  }, []);

  // Save sessions to localStorage whenever they change
  useEffect(() => {
    if (userId && sessions.length > 0) {
      try {
        localStorage.setItem(`genresearch_chat_sessions_${userId}`, JSON.stringify(sessions));
      } catch {
        /* storage limit */
      }
    }
  }, [sessions, userId]);

  // Current active session
  const activeSession = sessions.find((session) => session.id === activeSessionId) || sessions[0];
  const activeMessages = useMemo(
    () => activeSession?.messages ?? [],
    [activeSession?.messages],
  );

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: "smooth" });
  }, [activeMessages]);

  const handleCreateNewChat = () => {
    // If an uninitiated empty chat already exists, switch to it instead of creating duplicates
    const existingEmpty = sessions.find((s) => s.messages.length === 0 || s.title === "New Conversation");
    if (existingEmpty) {
      setActiveSessionId(existingEmpty.id);
      setInput("");
      setTimeout(() => inputRef.current?.focus(), 100);
      return;
    }

    const newS: ChatSession = {
      id: crypto.randomUUID(),
      title: "New Conversation",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      messages: [],
    };
    setSessions((prev) => [newS, ...prev]);
    setActiveSessionId(newS.id);
    setInput("");
    setTimeout(() => inputRef.current?.focus(), 100);
  };

  const handleDeleteSession = (sessionId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const updated = sessions.filter((s) => s.id !== sessionId);
    const fallback = updated[0];
    if (activeSessionId !== sessionId) {
      setSessions(updated);
    } else if (fallback) {
      setSessions(updated);
      setActiveSessionId(fallback.id);
    } else {
      const fresh: ChatSession = {
        id: crypto.randomUUID(),
        title: "New Conversation",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        messages: [],
      };
      setSessions([fresh, ...updated]);
      setActiveSessionId(fresh.id);
    }
  };

  const sendMessage = async () => {
    const query = input.trim();
    if (!query || !userId || !activeSession || isLoading) return;

    // Auto-update session title if it's the first message
    let sessionTitle = activeSession.title;
    if (activeSession.messages.length === 0 || activeSession.title === "New Conversation") {
      sessionTitle = query.slice(0, 32) + (query.length > 32 ? "..." : "");
    }

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      content: query,
      timestamp: new Date().toISOString(),
    };

    const assistantId = crypto.randomUUID();
    const assistantMsg: ChatMessage = {
      id: assistantId,
      role: "assistant",
      content: "",
      sources: [],
      timestamp: new Date().toISOString(),
      isStreaming: true,
    };

    // Update active session messages
    setSessions((prev) =>
      prev.map((s) => {
        if (s.id === activeSession.id) {
          return {
            ...s,
            title: sessionTitle,
            updatedAt: new Date().toISOString(),
            messages: [...s.messages, userMsg, assistantMsg],
          };
        }
        return s;
      })
    );

    setInput("");
    setIsLoading(true);
    let fullContent = "";
    let sources: Source[] = [];
    let streamError = "";
    const publishPartialMessage = () => {
      const answer = stripThinking(fullContent);
      setSessions((prev) =>
        prev.map((session) => session.id === activeSession.id
          ? {
              ...session,
              messages: session.messages.map((message) => message.id === assistantId
                ? {
                    ...message,
                    content: answer,
                    sources,
                    streamError,
                  }
                : message),
            }
          : session),
      );
    };

    try {
      // Send the last few turns so follow-ups ("explain that more") can be resolved by the backend.
      const history = activeSession.messages
        .filter((m) => !m.isStreaming && m.content && !m.content.startsWith("Error:"))
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content.slice(0, 1200) }));

      const body: Record<string, unknown> = {
        user_id: userId,
        query,
        top_k: 14,
        history,
      };
      if (selectedPaper !== "all") {
        body.paper_id = selectedPaper;
      }

      const res = await fetch(`${API_BASE}/chat/ask-stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) throw new Error(`API error: ${res.status}`);

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();

      const handleStreamLine = (line: string) => {
        if (!line.trim()) return;
        try {
          const data = JSON.parse(line);
          if (data.type === "sources") {
            sources = data.sources || [];
            publishPartialMessage();
          } else if (data.type === "thinking") {
            return;
          } else if (data.type === "token") {
            if (typeof data.content === "string") fullContent += data.content;
            publishPartialMessage();
          } else if (data.type === "answer") {
            fullContent = typeof data.content === "string" ? data.content : "";
            publishPartialMessage();
          } else if (data.type === "warning") {
            streamError = data.message || "The answer may be incomplete.";
            publishPartialMessage();
          } else if (data.type === "error") {
            streamError = (data.message || "The response stream ended unexpectedly.")
              .replace(/^Chat failed:\s*/, "");
            publishPartialMessage();
          }
        } catch {
          streamError = "The connection ended before a complete response event arrived.";
        }
      };

      if (reader) {
        let buffer = "";
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          lines.forEach(handleStreamLine);
        }
        buffer += decoder.decode();
        const remainingLines = buffer.split("\n");
        remainingLines.forEach(handleStreamLine);
      } else {
        streamError = "The server did not provide a response stream.";
      }

      // Final update to clear streaming state
      const finalExtracted = extractThinkingAndAnswer(fullContent);
      const cleanedFinal = finalExtracted.answer || stripThinking(fullContent);
      const finalAnswer = cleanedFinal || (streamError
        ? "The response could not be completed."
        : "I couldn't produce a clear answer from the available document excerpts. Try rephrasing your question.");

      setSessions((prev) =>
        prev.map((s) => {
          if (s.id === activeSession.id) {
            return {
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: finalAnswer,
                      sources,
                      isStreaming: false,
                      streamError,
                    }
                  : m
              ),
            };
          }
          return s;
        })
      );
    } catch (err) {
      const partialAnswer = stripThinking(fullContent);
      const failureMessage = err instanceof Error
        ? err.message
        : "The connection ended unexpectedly.";
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id === activeSession.id) {
            return {
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: partialAnswer || `Error: ${failureMessage}`,
                      streamError: partialAnswer
                        ? `Response interrupted: ${failureMessage}`
                        : undefined,
                      isStreaming: false,
                    }
                  : m
              ),
            };
          }
          return s;
        })
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      sendMessage();
    }
  };

  const clearCurrentChat = () => {
    if (!activeSession) return;
    setSessions((prev) =>
      prev.map((s) => (s.id === activeSession.id ? { ...s, messages: [] } : s))
    );
  };

  return (
    <div style={{ display: "flex", gap: 24, height: "calc(100vh - 120px)", maxWidth: 1180, margin: "0 auto" }}>
      
      {/* ── Main Chat Area (LEFT SIDE) ────────────────────────── */}
      <div style={{ flex: 1, display: "flex", flexDirection: "column", minWidth: 0 }}>
        
        {/* Header */}
        <div style={{ marginBottom: 16 }}>
          <p style={{ margin: "0 0 12px", fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 13, color: C.inkLight }}>
            Ask questions about your indexed papers or explore research ideas. The assistant generates responses grounded in retrieved sources when available.
          </p>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end" }}>
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
                <span style={{ fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 11, fontWeight: 600, color: C.gold, textTransform: "uppercase", letterSpacing: "0.15em" }}>
                  Chat with Documents
                </span>
              </div>
              <h2 style={{ fontFamily: "'Playfair Display', serif", fontSize: 24, fontWeight: 900, color: C.inkDark, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                {activeSession?.title || "Research Chat"}
              </h2>
            </div>
            {activeMessages.length > 0 && (
              <button
                onClick={clearCurrentChat}
                style={{
                  background: "transparent",
                  border: `1.5px solid ${C.border}`,
                  borderRadius: 3,
                  padding: "6px 12px",
                  fontFamily: "'Crimson Pro', Georgia, serif",
                  fontSize: 12,
                  color: C.inkLight,
                  cursor: "pointer",
                  transition: "all .2s",
                }}
                onMouseEnter={(e) => {
                  (e.target as HTMLButtonElement).style.borderColor = C.sienna;
                  (e.target as HTMLButtonElement).style.color = C.sienna;
                }}
                onMouseLeave={(e) => {
                  (e.target as HTMLButtonElement).style.borderColor = C.border;
                  (e.target as HTMLButtonElement).style.color = C.inkLight;
                }}
              >
                Clear Current Thread
              </button>
            )}
          </div>
        </div>

        {/* Paper Filter Scope */}
        {paperLoadError && (
          <p role="alert" style={{ marginBottom: 12, color: C.sienna, fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 13 }}>
            {paperLoadError} Check that the backend is running and `NEXT_PUBLIC_API_URL` points to it.
          </p>
        )}
        {papers.length > 0 && (
          <div style={{ marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <span style={{ fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 11.5, fontWeight: 600, color: C.gold, textTransform: "uppercase", letterSpacing: "0.1em" }}>
                Search Scope
              </span>
              <select
                value={selectedPaper}
                onChange={(e) => setSelectedPaper(e.target.value)}
                style={{
                  flex: 1,
                  maxWidth: 360,
                  padding: "6px 10px",
                  fontFamily: "'Crimson Pro', Georgia, serif",
                  fontSize: 13,
                  color: C.inkDark,
                  background: C.creamLight,
                  border: `1px solid ${C.border}`,
                  borderRadius: 3,
                  cursor: "pointer",
                  outline: "none",
                }}
              >
                <option value="all">All Available Documents ({papers.filter(p => p.vector_chunks > 0).length})</option>
                {papers.map((p) => (
                  <option key={p.id} value={p.id} disabled={p.vector_chunks === 0}>
                    {p.title}{p.vector_chunks === 0 ? " (missing from vector index)" : ""}
                  </option>
                ))}
              </select>
            </div>
            {papers.some(p => p.vector_chunks === 0) && (
              <p role="status" style={{
                marginTop: 8,
                fontFamily: "'Crimson Pro', Georgia, serif",
                fontSize: 13,
                color: C.sienna,
              }}>
                Some papers are marked indexed but have no chunks in the vector index. Re-index those papers before asking questions about them.
              </p>
            )}
          </div>
        )}

        {/* Messages Scroll Area */}
        <div
          ref={scrollRef}
          style={{
            flex: 1,
            overflowY: "auto",
            padding: "16px 4px",
            display: "flex",
            flexDirection: "column",
            gap: 16,
          }}
        >
          {activeMessages.length === 0 && (
            <div
              style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                padding: 30,
              }}
            >
              <div
                style={{
                  width: 56,
                  height: 56,
                  borderRadius: "50%",
                  background: C.goldFaint,
                  border: `1.5px solid ${C.borderGold}`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: 24,
                  marginBottom: 16,
                }}
              >
                💬
              </div>
              <h3 style={{ fontFamily: "'Playfair Display', serif", fontSize: 20, fontWeight: 800, color: C.inkDark, marginBottom: 6 }}>
                New Chat Thread
              </h3>
              <p style={{ fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 14.5, color: C.inkLight, maxWidth: 400, lineHeight: 1.5 }}>
                Ask questions about your indexed papers, compare findings, or explore a research topic. Choose a paper above to focus the conversation.
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 20, justifyContent: "center" }}>
                {[
                  "Summarize key findings",
                  "What methodology was used?",
                  "What are the main conclusions?",
                  "Compare results across papers",
                ].map((suggestion) => (
                  <button
                    key={suggestion}
                    onClick={() => {
                      setInput(suggestion);
                      inputRef.current?.focus();
                    }}
                    style={{
                      padding: "7px 14px",
                      background: C.creamLight,
                      border: `1px solid ${C.border}`,
                      borderRadius: 18,
                      fontFamily: "'Crimson Pro', Georgia, serif",
                      fontSize: 12.5,
                      color: C.inkMid,
                      cursor: "pointer",
                      transition: "all .2s",
                    }}
                    onMouseEnter={(e) => {
                      (e.target as HTMLButtonElement).style.borderColor = C.gold;
                      (e.target as HTMLButtonElement).style.color = C.gold;
                      (e.target as HTMLButtonElement).style.background = C.goldFaint;
                    }}
                    onMouseLeave={(e) => {
                      (e.target as HTMLButtonElement).style.borderColor = C.border;
                      (e.target as HTMLButtonElement).style.color = C.inkMid;
                      (e.target as HTMLButtonElement).style.background = C.creamLight;
                    }}
                  >
                    {suggestion}
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeMessages.map((msg) => (
            <div
              key={msg.id}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: msg.role === "user" ? "flex-end" : "flex-start",
              }}
            >
              {/* Role Label */}
              <span
                style={{
                  fontFamily: "'Crimson Pro', Georgia, serif",
                  fontSize: 10,
                  fontWeight: 600,
                  color: msg.role === "user" ? C.gold : C.green,
                  letterSpacing: "0.12em",
                  textTransform: "uppercase",
                  marginBottom: 4,
                }}
              >
                {msg.role === "user" ? "You" : "GenResearch AI"}
              </span>

              {/* Message Bubble */}
              <div
                style={{
                  maxWidth: msg.role === "user" ? "75%" : "88%",
                  padding: msg.role === "user" ? "12px 16px" : 10,
                  background: msg.role === "user" ? C.inkDark : C.creamLight,
                  color: msg.role === "user" ? C.cream : C.inkDark,
                  border: `1px solid ${msg.role === "user" ? "transparent" : C.border}`,
                  borderRadius: msg.role === "user" ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
                  fontFamily: "'Crimson Pro', Georgia, serif",
                  fontSize: 14,
                  lineHeight: 1.6,
                  boxShadow: `0 2px 8px ${C.shadow}`,
                }}
              >
                {msg.content ? (
                  <div
                    style={{
                      padding: msg.role === "assistant" ? "14px 16px" : 0,
                      background: msg.role === "assistant" ? C.white : "transparent",
                      border: msg.role === "assistant" ? `1px solid ${C.border}` : "none",
                      borderRadius: 8,
                      color: msg.role === "assistant" ? C.inkDark : C.cream,
                      fontSize: msg.role === "assistant" ? 15.5 : 14,
                      lineHeight: 1.75,
                    }}
                  >
                    {msg.role === "assistant" && (
                      <div
                        style={{
                          marginBottom: 8,
                          color: C.gold,
                          fontFamily: "'Crimson Pro', Georgia, serif",
                          fontSize: 10,
                          fontWeight: 700,
                          letterSpacing: "0.12em",
                          textTransform: "uppercase",
                        }}
                      >
                        Answer
                      </div>
                    )}
                    <FormattedAnswer content={msg.content} />
                  </div>
                ) : msg.isStreaming ? (
                  <div style={{ display: "flex", alignItems: "center", gap: 8, color: C.inkLight }}>
                    <span style={{ display: "inline-block", animation: "spin 1.2s linear infinite" }}>⟳</span>
                    {msg.sources?.length
                      ? "Writing an answer from the retrieved evidence..."
                      : "Searching your documents..."}
                  </div>
                ) : null}
                {msg.streamError && (
                  <p role="status" style={{ marginTop: 10, paddingTop: 8, borderTop: `1px solid ${C.border}`, color: C.sienna, fontSize: 12 }}>
                    Response may be incomplete: {msg.streamError}
                  </p>
                )}
              </div>

              {/* Sources */}
              {msg.sources && msg.sources.length > 0 && !msg.isStreaming && (
                <div style={{ marginTop: 8, display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {msg.sources.map((src, i) => (
                    <div
                      key={`${src.paper_id}-${i}`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 10px",
                        background: C.goldFaint,
                        border: `1px solid ${C.borderGold}`,
                        borderRadius: 16,
                        fontFamily: "'Crimson Pro', Georgia, serif",
                        fontSize: 11,
                      }}
                    >
                      <span style={{ color: C.gold, fontWeight: 700 }}>📄</span>
                      <span style={{ color: C.inkMid, maxWidth: 160, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {src.title}
                      </span>
                      <span
                        style={{
                          fontSize: 9.5,
                          color: C.green,
                          fontWeight: 600,
                          background: "rgba(90,138,60,0.1)",
                          padding: "1px 5px",
                          borderRadius: 6,
                        }}
                      >
                        {Math.round(src.relevance * 100)}%
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Timestamp */}
              <span
                style={{
                  fontFamily: "'Crimson Pro', Georgia, serif",
                  fontSize: 10,
                  color: C.inkLight,
                  marginTop: 3,
                  opacity: 0.6,
                }}
              >
                {new Date(msg.timestamp).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}
              </span>
            </div>
          ))}
        </div>

        {/* Input Box */}
        <div style={{ padding: "12px 0 0", borderTop: `1px solid ${C.border}` }}>
          <div
            style={{
              display: "flex",
              gap: 10,
              alignItems: "flex-end",
              background: C.creamLight,
              border: `1.5px solid ${C.border}`,
              borderRadius: 6,
              padding: "8px 12px",
            }}
          >
            <textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              placeholder="Ask about your papers or research..."
              rows={1}
              style={{
                flex: 1,
                resize: "none",
                border: "none",
                outline: "none",
                background: "transparent",
                fontFamily: "'Crimson Pro', Georgia, serif",
                fontSize: 14,
                color: C.inkDark,
                lineHeight: 1.4,
                maxHeight: 100,
                overflowY: "auto",
              }}
              disabled={isLoading}
            />
            <button
              onClick={sendMessage}
              disabled={!input.trim() || isLoading}
              style={{
                width: 34,
                height: 34,
                borderRadius: "50%",
                flexShrink: 0,
                background: input.trim() && !isLoading ? C.inkDark : C.creamDark,
                border: "none",
                cursor: input.trim() && !isLoading ? "pointer" : "not-allowed",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: input.trim() && !isLoading ? C.cream : C.inkLight,
                fontSize: 14,
                transition: "all .2s",
              }}
            >
              {isLoading ? "⟳" : "➤"}
            </button>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", padding: "4px 4px 0", fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 10.5, color: C.inkLight, opacity: 0.6 }}>
            <span>Press Enter to send · Shift+Enter for new line</span>
            <span>AI-generated responses · sources included when available</span>
          </div>
        </div>

      </div>

      {/* ── Chat Threads Sidebar (RIGHT SIDE) ─────────────────── */}
      <div
        style={{
          width: 260,
          background: C.creamLight,
          border: `1px solid ${C.border}`,
          borderRadius: 6,
          padding: "16px 12px",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
        }}
      >
        {/* New Chat Button */}
        <button
          onClick={handleCreateNewChat}
          style={{
            width: "100%",
            padding: "11px 14px",
            borderRadius: 4,
            background: C.inkDark,
            color: C.cream,
            border: "none",
            fontFamily: "'Crimson Pro', Georgia, serif",
            fontSize: 14,
            fontWeight: 600,
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 8,
            marginBottom: 16,
            transition: "all .2s",
            boxShadow: `0 2px 8px ${C.shadow}`,
          }}
          onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = C.gold; }}
          onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = C.inkDark; }}
        >
          <span>+</span> New Chat
        </button>

        {/* Sessions Header */}
        <div style={{ fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 11, fontWeight: 700, color: C.gold, textTransform: "uppercase", letterSpacing: "0.1em", marginBottom: 10, paddingLeft: 4 }}>
          Conversations ({sessions.length})
        </div>

        {/* List of Conversations */}
        <div style={{ flex: 1, overflowY: "auto", display: "flex", flexDirection: "column", gap: 4, paddingRight: 2 }}>
          {sessions.map((s) => {
            const isActive = s.id === activeSessionId;
            return (
              <div
                key={s.id}
                onClick={() => setActiveSessionId(s.id)}
                style={{
                  padding: "9px 12px",
                  borderRadius: 4,
                  background: isActive ? C.white : "transparent",
                  border: `1px solid ${isActive ? C.borderGold : "transparent"}`,
                  cursor: "pointer",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  transition: "all .2s",
                  boxShadow: isActive ? `0 2px 6px ${C.shadow}` : "none",
                }}
                onMouseEnter={(e) => {
                  if (!isActive) (e.currentTarget as HTMLDivElement).style.background = "rgba(139,105,20,0.06)";
                }}
                onMouseLeave={(e) => {
                  if (!isActive) (e.currentTarget as HTMLDivElement).style.background = "transparent";
                }}
              >
                <div style={{ flex: 1, minWidth: 0, paddingRight: 6 }}>
                  <div
                    style={{
                      fontFamily: "'Playfair Display', serif",
                      fontSize: 13,
                      fontWeight: isActive ? 800 : 600,
                      color: isActive ? C.inkDark : C.inkMid,
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    💬 {s.title}
                  </div>
                  <div style={{ fontFamily: "'Crimson Pro', Georgia, serif", fontSize: 10.5, color: C.inkLight, opacity: 0.8, marginTop: 2 }}>
                    {new Date(s.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })} · {s.messages.length} msgs
                  </div>
                </div>

                <button
                  onClick={(e) => handleDeleteSession(s.id, e)}
                  title="Delete Chat"
                  style={{
                    background: "none",
                    border: "none",
                    color: C.inkLight,
                    fontSize: 12,
                    cursor: "pointer",
                    padding: "2px 4px",
                    opacity: 0.6,
                    transition: "opacity .2s, color .2s",
                  }}
                  onMouseEnter={(e) => {
                    (e.target as HTMLButtonElement).style.opacity = "1";
                    (e.target as HTMLButtonElement).style.color = C.sienna;
                  }}
                  onMouseLeave={(e) => {
                    (e.target as HTMLButtonElement).style.opacity = "0.6";
                    (e.target as HTMLButtonElement).style.color = C.inkLight;
                  }}
                >
                  ✕
                </button>
              </div>
            );
          })}
        </div>
      </div>

    </div>
  );
}
