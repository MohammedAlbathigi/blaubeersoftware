import { useEffect, useRef, useState } from "react";
import { FONT } from "../baseline-analysis/smardDataModel";

type AgentMode = "beratung" | "szenario";
type ToolCall = { tool: string; arguments: Record<string, unknown>; result: unknown };
type CreatedScenario = { scenario_id: string; name: string };
type UiAction = { module_id: string; label: string };
type ChatMsg = {
  role: "user" | "assistant";
  content: string;
  toolCalls?: ToolCall[];
  grounded?: boolean;
  ungrounded?: string[];
  created?: CreatedScenario[];
  uiActions?: UiAction[];
};
type AgentStatus = { ollama_running: boolean; model_installed: boolean; model: string; display_name?: string };

const EXAMPLES: Record<AgentMode, string[]> = {
  beratung: [
    "Was ist der Gesamt-Ökostrom in diesem Szenario?",
    "Wie viele Stunden lagen wir 2024 über 80 % EE?",
    "Wann sind die schlimmsten 7 Tage Dunkelflaute? Mach einen Mehrjahres-Stresstest.",
    "Welches Szenario erreicht 80 % am günstigsten?",
    "Sind unsere Daten vollständig?",
  ],
  szenario: [
    "Erstelle ein 2030-Szenario mit starkem Windausbau und viel Batteriespeicher, das die 80 % EE erreicht.",
    "Baue ein günstiges 2045-Szenario mit hoher Lastflexibilität und großem H2-Speicher.",
    "Erstelle eine Variante von bmwk-2030 mit 30 % mehr Photovoltaik.",
  ],
};

const MODE_LABEL: Record<AgentMode, string> = {
  beratung: "Beratung",
  szenario: "Szenario erstellen",
};

export default function AgentView({
  engineUrl,
  moduleContext,
  onClose,
  onScenarioCreated,
  onOpenScenario,
  onOpenModule,
}: {
  engineUrl: string;
  moduleContext: string;
  onClose: () => void;
  onScenarioCreated: () => void;
  onOpenScenario: (scenarioId: string) => void;
  onOpenModule: (moduleId: string) => void;
}) {
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [mode, setMode] = useState<AgentMode>("beratung");
  const [chats, setChats] = useState<Record<AgentMode, ChatMsg[]>>({ beratung: [], szenario: [] });
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [think, setThink] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [iconOk, setIconOk] = useState(true);
  const endRef = useRef<HTMLDivElement>(null);

  const messages = chats[mode];
  const ready = Boolean(status?.ollama_running && status?.model_installed);

  const refreshStatus = () => {
    fetch(engineUrl + "/agent/status")
      .then((r) => r.json())
      .then((s: AgentStatus) => setStatus(s))
      .catch(() => setStatus(null));
  };

  // Prueft alle 5 s, bis das Modell bereit ist (z. B. waehrend llama-server das Modell laedt)
  useEffect(() => {
    refreshStatus();
    if (ready) return;
    const id = window.setInterval(refreshStatus, 5000);
    return () => window.clearInterval(id);
  }, [engineUrl, ready]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, busy]);

  const appendMsg = (m: AgentMode, msg: ChatMsg) => {
    setChats((prev) => ({ ...prev, [m]: [...prev[m], msg] }));
  };

  const send = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    const currentMode = mode;
    const history = chats[currentMode].slice(-6).map((m) => ({ role: m.role, content: m.content }));
    appendMsg(currentMode, { role: "user", content: q });
    setInput("");
    setBusy(true);
    setElapsed(0);

    const ctrl = new AbortController();
    const timer = window.setInterval(() => setElapsed((s) => s + 1), 1000);
    const timeout = window.setTimeout(() => ctrl.abort(), currentMode === "szenario" ? 300_000 : 180_000);

    try {
      const res = await fetch(engineUrl + "/agent/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: q, history, think, module_context: moduleContext, mode: currentMode }),
        signal: ctrl.signal,
      });
      const data = await res.json();
      if (data.error) {
        appendMsg(currentMode, { role: "assistant", content: "⚠ " + data.error });
      } else {
        const created: CreatedScenario[] = data.created_scenarios ?? [];
        appendMsg(currentMode, {
          role: "assistant",
          content: data.answer,
          toolCalls: data.tool_calls,
          grounded: data.grounded,
          ungrounded: data.ungrounded_numbers,
          created,
          uiActions: data.ui_actions ?? [],
        });
        if (created.length > 0) onOpenScenario(created[created.length - 1].scenario_id);
      }
    } catch (e) {
      const msg = ctrl.signal.aborted
        ? "⚠ Keine Antwort in der vorgesehenen Zeit. Das Modell läuft vermutlich auf der CPU."
        : "⚠ " + String(e);
      appendMsg(currentMode, { role: "assistant", content: msg });
    } finally {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
      setBusy(false);
    }
  };

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column", fontFamily: FONT, color: "#0f172a", background: "#ffffff" }}>
      {/* Kopf */}
      <div style={{ padding: "10px 12px", borderBottom: "1px solid #e2e8f0", display: "flex", flexDirection: "column", gap: 7, flexShrink: 0 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7 }}>
            {iconOk ? (
              <img src="./icon.png" alt="" onError={() => setIconOk(false)} style={{ width: 20, height: 20, borderRadius: 5 }} />
            ) : (
              <span style={{ fontSize: 15 }}>✦</span>
            )}
            <strong style={{ fontSize: 14 }}>Blueberry-AI</strong>
          </div>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => setChats((p) => ({ ...p, [mode]: [] }))}
                title="Verlauf dieses Modus leeren"
                style={{ padding: "2px 7px", fontSize: 11, borderRadius: 5, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}
              >
                Neu
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Schließen (Strg+K)"
              style={{ padding: "2px 8px", fontSize: 13, borderRadius: 5, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Modus-Umschalter */}
        <div style={{ display: "flex", background: "#f1f5f9", borderRadius: 8, padding: 3, gap: 3 }}>
          {(["beratung", "szenario"] as AgentMode[]).map((m) => (
            <button
              key={m}
              type="button"
              disabled={busy}
              onClick={() => setMode(m)}
              style={{
                flex: 1,
                padding: "5px 6px",
                fontSize: 11.5,
                fontWeight: 700,
                borderRadius: 6,
                border: "none",
                cursor: busy ? "default" : "pointer",
                background: mode === m ? (m === "szenario" ? "#7c3aed" : "#2563eb") : "transparent",
                color: mode === m ? "#ffffff" : "#475569",
              }}
            >
              {m === "beratung" ? "💬 " : "🛠 "}
              {MODE_LABEL[m]}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, fontSize: 11 }}>
          {!ready ? (
            <span
              onClick={refreshStatus}
              title="Status erneut prüfen"
              style={{
                cursor: "pointer",
                padding: "2px 8px",
                borderRadius: 999,
                fontWeight: 600,
                background: "#fee2e2",
                color: "#991b1b",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {!status?.ollama_running ? "Modell wird gestartet …" : "Fehlt: " + status.model}
            </span>
          ) : (
            <span />
          )}
          <label style={{ display: "flex", gap: 4, alignItems: "center", cursor: "pointer", color: "#475569", whiteSpace: "nowrap" }}>
            <input type="checkbox" checked={think} onChange={(e) => setThink(e.target.checked)} /> Denkmodus
          </label>
        </div>

        <span style={{ fontSize: 10.5, color: "#94a3b8" }}>
          {mode === "szenario"
            ? "Beschreibe dein Szenario – der Assistent wählt geprüfte Parameter, begründet sie und simuliert es."
            : "Kontext: " + moduleContext}
        </span>
      </div>

      {/* Verlauf */}
      <div style={{ flex: 1, minHeight: 0, overflowY: "auto", padding: 10, display: "flex", flexDirection: "column", gap: 10, background: "#f8fafc" }}>
        {messages.length === 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
            <span style={{ fontSize: 11.5, color: "#64748b" }}>Beispiele:</span>
            {EXAMPLES[mode].map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => send(ex)}
                disabled={!ready}
                style={{ textAlign: "left", padding: "6px 8px", fontSize: 11.5, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}
              >
                {ex}
              </button>
            ))}
          </div>
        )}

        {messages.map((m, i) => (
          <div key={i} style={{ alignSelf: m.role === "user" ? "flex-end" : "stretch", maxWidth: m.role === "user" ? "88%" : "100%" }}>
            <div
              style={{
                padding: "7px 10px",
                borderRadius: 9,
                fontSize: 12.5,
                whiteSpace: "pre-wrap",
                lineHeight: 1.45,
                background: m.role === "user" ? (mode === "szenario" ? "#7c3aed" : "#2563eb") : "#ffffff",
                color: m.role === "user" ? "#fff" : "#0f172a",
                border: m.role === "user" ? "none" : "1px solid #e2e8f0",
              }}
            >
              {m.content}
            </div>

            {/* Neu erstellte Szenarien */}
            {m.role === "assistant" && (m.created ?? []).length > 0 && (
              <div style={{ marginTop: 5, display: "flex", flexDirection: "column", gap: 4 }}>
                {(m.created ?? []).map((c) => (
                  <button
                    key={c.scenario_id}
                    type="button"
                    onClick={() => onOpenScenario(c.scenario_id)}
                    style={{ textAlign: "left", padding: "6px 9px", fontSize: 11.5, fontWeight: 700, borderRadius: 7, border: "1px solid #c4b5fd", background: "#f5f3ff", color: "#6d28d9", cursor: "pointer" }}
                  >
                    → „{c.name}“ im Szenario-Studio öffnen
                  </button>
                ))}
              </div>
            )}

            {/* UI-Actions: Modulwechsel */}
            {m.role === "assistant" && (m.uiActions ?? []).length > 0 && (
              <div style={{ marginTop: 5, display: "flex", flexDirection: "column", gap: 4 }}>
                {(m.uiActions ?? []).map((a) => (
                  <button
                    key={a.module_id}
                    type="button"
                    onClick={() => onOpenModule(a.module_id)}
                    style={{ textAlign: "left", padding: "6px 9px", fontSize: 11.5, fontWeight: 700, borderRadius: 7, border: "1px solid #93c5fd", background: "#eff6ff", color: "#1d4ed8", cursor: "pointer" }}
                  >
                    → Modul „{a.label}“ öffnen
                  </button>
                ))}
              </div>
            )}

            {/* Pruefsiegel & Tool-Aufrufe */}
            {m.role === "assistant" && m.grounded !== undefined && (
              <div style={{ marginTop: 4, display: "flex", flexDirection: "column", gap: 3 }}>
                {(m.toolCalls ?? []).map((tc, k) => (
                  <details key={k} style={{ fontSize: 10.5, background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 5, padding: "3px 6px" }}>
                    <summary style={{ cursor: "pointer", fontWeight: 600, color: "#1d4ed8", wordBreak: "break-all" }}>
                      {tc.tool}({JSON.stringify(tc.arguments)})
                    </summary>
                    <pre style={{ margin: "5px 0 0", maxHeight: 200, overflow: "auto", fontSize: 10 }}>{JSON.stringify(tc.result, null, 2)}</pre>
                  </details>
                ))}
              </div>
            )}
          </div>
        ))}

        {busy && (
          <span style={{ fontSize: 11, color: "#64748b" }}>
            {mode === "szenario" ? "Szenario wird geplant, geprüft und simuliert … " : "Blueberry-AI rechnet auf den Ursprungsdaten … "}
            {elapsed} s
          </span>
        )}
        <div ref={endRef} />
      </div>

      {/* Eingabe */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
        style={{ display: "flex", gap: 6, padding: 10, borderTop: "1px solid #e2e8f0", flexShrink: 0 }}
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          disabled={!ready || busy}
          placeholder={!ready ? "Modell wird gestartet …" : mode === "szenario" ? "Szenario beschreiben …" : "Frage zu den Daten …"}
          style={{ flex: 1, minWidth: 0, padding: "7px 9px", borderRadius: 7, border: "1px solid #cbd5e1", fontSize: 12.5 }}
        />
        <button
          type="submit"
          disabled={!ready || busy}
          style={{ padding: "7px 12px", borderRadius: 7, border: "none", background: mode === "szenario" ? "#7c3aed" : "#2563eb", color: "#fff", fontWeight: 700, fontSize: 12.5, cursor: "pointer" }}
        >
          ➤
        </button>
      </form>
    </div>
  );
}
