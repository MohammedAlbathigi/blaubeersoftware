import { useEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import { FONT, formatDate } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import {
  evaluateScenario,
  fetchNetzlastFromDuckDb,
  parseNetzlastCsv,
  strokeTimeSeries,
  type CsvMetadata,
  type ParsedNetzlastData,
  type PresetKey,
  type ScenarioSetting,
  type UnitMode,
} from "./netzlastModel";

type ViewTab = "timeseries" | "comparison";
type TooltipRow = { label: string; value: string; color?: string };
type TooltipData = { x: number; y: number; wrapWidth: number; title: string; subtitle?: string; rows: TooltipRow[] };

const CHART_MARGIN = { left: 72, right: 32, top: 26, bottom: 38 };
const formatShortDate = d3.utcFormat("%d.%m. %H:%M");
const fmt1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt4 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 4, maximumFractionDigits: 4 });

const CARD_STYLE: CSSProperties = {
  background: "#ffffff",
  borderRadius: 10,
  border: "1px solid #e2e8f0",
  padding: "10px 14px",
};

const BTN_STYLE: CSSProperties = {
  padding: "4px 9px",
  fontSize: 11.5,
  fontFamily: FONT,
  borderRadius: 6,
  border: "1px solid #cbd5e1",
  background: "#ffffff",
  color: "#1e293b",
  cursor: "pointer",
  fontWeight: 500,
};

const TAB_ACTIVE: CSSProperties = {
  ...BTN_STYLE,
  background: "#eff6ff",
  borderColor: "#93c5fd",
  color: "#1d4ed8",
  fontWeight: 700,
};

function ScenarioControlCard({
  title,
  accentColor,
  setting,
  sf,
  meta,
  include2025Preset,
  onSelectPreset,
  onChangeTwh,
}: {
  title: string;
  accentColor: string;
  setting: ScenarioSetting;
  sf: number;
  meta: CsvMetadata;
  include2025Preset: boolean;
  onSelectPreset: (p: Exclude<PresetKey, "custom">) => void;
  onChangeTwh: (v: number) => void;
}) {
  return (
    <div style={{ ...CARD_STYLE, display: "flex", flexDirection: "column", gap: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <strong style={{ fontSize: 12.5, color: accentColor }}>{title}</strong>
        <span style={{ fontSize: 11.5, color: "#64748b" }}>
          SF = <strong style={{ color: "#0f172a" }}>{fmt4.format(sf)}</strong>
        </span>
      </div>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
        <select
          value={setting.preset}
          onChange={(e) => {
            const val = e.target.value as PresetKey;
            if (val !== "custom") onSelectPreset(val);
          }}
          style={{ flex: 1, padding: "4px 8px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#f8fafc", fontSize: 12, fontWeight: 700 }}
        >
          {setting.preset === "custom" && <option value="custom">Eigener Reglerwert</option>}
          {include2025Preset && <option value="2025">Basis 2025 ({fmt1.format(meta.baseYearTwh)} TWh)</option>}
          {meta.packages.map((pkg) => (
            <option key={pkg.id} value={pkg.id}>
              Paket: {pkg.name} ({fmt1.format(pkg.targetTwh)} TWh)
            </option>
          ))}
        </select>

        <div style={{ display: "flex", alignItems: "center", gap: 5, fontSize: 12 }}>
          <input
            type="number"
            min={200}
            max={1500}
            step={1}
            value={Math.round(setting.targetTwh * 10) / 10}
            onChange={(e) => onChangeTwh(Number(e.target.value))}
            style={{ width: 68, padding: "3px 6px", borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12, fontWeight: 700, textAlign: "right" }}
          />
          <strong>TWh</strong>
        </div>
      </div>

      <input
        type="range"
        min={350}
        max={1350}
        step={1}
        value={setting.targetTwh}
        onChange={(e) => onChangeTwh(Number(e.target.value))}
        style={{ width: "100%", height: 14, accentColor, cursor: "pointer", margin: 0 }}
      />
    </div>
  );
}

export default function NetzlastView({
  engineUrl,
  activeStudioScenario,
}: {
  engineUrl: string;
  activeStudioScenario?: ScenarioRecord;
}) {
  const [data, setData] = useState<ParsedNetzlastData | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  const [settingA, setSettingA] = useState<ScenarioSetting>({ preset: "mittel_2030", targetTwh: 609 });
  const [settingB, setSettingB] = useState<ScenarioSetting>({ preset: "mittel_2045", targetTwh: 1050 });

  const [unitMode, setUnitMode] = useState<UnitMode>("powerGw");
  const [activeTab, setActiveTab] = useState<ViewTab>("timeseries");
  const [windowQuarters, setWindowQuarters] = useState<number>(672);
  const [tsWindowStart, setTsWindowStart] = useState<number>(0);

  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number; wrapWidth: number; wrapHeight: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartWrapRef = useRef<HTMLDivElement>(null);

  const applyData = (parsed: ParsedNetzlastData) => {
    setData(parsed);
    const p30 = parsed.meta.packages.find((p) => p.id === "mittel_2030");
    const p45 = parsed.meta.packages.find((p) => p.id === "mittel_2045");
    setSettingA({ preset: "mittel_2030", targetTwh: p30?.targetTwh ?? parsed.meta.mittelTwh });
    setSettingB({ preset: "mittel_2045", targetTwh: p45?.targetTwh ?? 1050 });
    const win = Math.min(parsed.count, 672);
    setTsWindowStart(Math.max(0, Math.min(parsed.count - win, parsed.peakIdx - Math.floor(win / 2))));
    setStatusMsg(null);
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetchNetzlastFromDuckDb(engineUrl)
      .then((res) => {
        if (!cancelled && res) applyData(res);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [engineUrl]);

  const handleFileUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        applyData(parseNetzlastCsv(String(reader.result ?? ""), file.name));
      } catch (err) {
        setStatusMsg(err instanceof Error ? err.message : "CSV-Formatfehler");
      }
    };
    reader.readAsText(file, "utf-8");
  };

  const selectPreset = (which: "A" | "B", preset: Exclude<PresetKey, "custom">) => {
    if (!data) return;
    const pkg = data.meta.packages.find((p) => p.id === preset);
    const targetTwh = preset === "2025" ? data.meta.baseYearTwh : pkg?.targetTwh ?? data.meta.mittelTwh;
    const next: ScenarioSetting = { preset, targetTwh };
    if (which === "A") setSettingA(next);
    else setSettingB(next);
  };

  const updateTargetTwh = (which: "A" | "B", val: number) => {
    if (!Number.isFinite(val)) return;
    const next: ScenarioSetting = { preset: "custom", targetTwh: Math.max(100, Math.min(1500, val)) };
    if (which === "A") setSettingA(next);
    else setSettingB(next);
  };

  const evalBase2025 = useMemo(() => (data ? evaluateScenario(data, { preset: "2025", targetTwh: data.meta.baseYearTwh }, "") : null), [data]);
  const evalA = useMemo(() => (data ? evaluateScenario(data, settingA, "A") : null), [data, settingA]);
  const evalB = useMemo(() => (data ? evaluateScenario(data, settingB, "B") : null), [data, settingB]);

  // Szenariovergleich nutzt exakt die 6 Pakete aus studienziele.csv (+ Basis 2025)
  const comparisonBars = useMemo(() => {
    if (!data || !evalBase2025) return [];
    const barColors: Record<string, string> = {
      min_2030: "#16a34a",
      mittel_2030: "#2563eb",
      max_2030: "#0284c7",
      min_2045: "#7c3aed",
      mittel_2045: "#9333ea",
      max_2045: "#ea580c",
    };
    return [
      { shortLabel: "Basis 2025", color: "#64748b", ev: evalBase2025 },
      ...data.meta.packages.map((pkg) => ({
        shortLabel: pkg.shortLabel,
        color: barColors[pkg.id] ?? "#2563eb",
        ev: evaluateScenario(data, { preset: pkg.id, targetTwh: pkg.targetTwh }, ""),
      })),
    ];
  }, [data, evalBase2025]);

  const effectiveWinLen = data ? Math.min(data.count, windowQuarters) : 0;
  const clampedStart = data ? Math.max(0, Math.min(tsWindowStart, data.count - effectiveWinLen)) : 0;
  const unitFactor = unitMode === "powerGw" ? 4 / 1000 : 1;

  const tooltipData = useMemo<TooltipData | null>(() => {
    if (!hoverPoint || !data || !evalBase2025 || !evalA || !evalB) return null;
    const { left: mL, right: mR, top: mT, bottom: mB } = CHART_MARGIN;
    const pw = Math.max(10, hoverPoint.wrapWidth - mL - mR);
    const ph = Math.max(10, hoverPoint.wrapHeight - mT - mB);
    if (hoverPoint.x < mL || hoverPoint.x > mL + pw || hoverPoint.y < mT || hoverPoint.y > mT + ph) return null;
    const relX = (hoverPoint.x - mL) / pw;

    if (activeTab === "timeseries" && effectiveWinLen > 0) {
      const idx = Math.max(clampedStart, Math.min(clampedStart + effectiveWinLen - 1, clampedStart + Math.round(relX * Math.max(1, effectiveWinLen - 1))));
      const mwh25 = evalBase2025.seriesMwh[idx];
      const mwhA = evalA.seriesMwh[idx];
      const mwhB = evalB.seriesMwh[idx];
      const gwA = (mwhA * 4) / 1000;
      const gwB = (mwhB * 4) / 1000;
      return {
        x: hoverPoint.x,
        y: hoverPoint.y,
        wrapWidth: hoverPoint.wrapWidth,
        title: formatDate(new Date(data.starts[idx])),
        rows: [
          { label: "Basis 2025", value: fmt2.format((mwh25 * 4) / 1000) + " GW", color: "#cbd5e1" },
          { label: evalA.label, value: fmt2.format(gwA) + " GW (" + fmt1.format(mwhA) + " MWh)", color: "#60a5fa" },
          { label: evalB.label, value: fmt2.format(gwB) + " GW (" + fmt1.format(mwhB) + " MWh)", color: "#fb923c" },
          { label: "Differenz (A − B)", value: (gwA - gwB >= 0 ? "+" : "") + fmt2.format(gwA - gwB) + " GW", color: "#4ade80" },
        ],
      };
    }

    if (activeTab === "comparison" && comparisonBars.length > 0) {
      const idx = Math.max(0, Math.min(comparisonBars.length - 1, Math.floor(relX * comparisonBars.length)));
      const item = comparisonBars[idx];
      const ev = item.ev;
      return {
        x: hoverPoint.x,
        y: hoverPoint.y,
        wrapWidth: hoverPoint.wrapWidth,
        title: ev.label,
        subtitle: "SF = " + fmt4.format(ev.sf) + (ev.eeInfoGw ? " · " + ev.eeInfoGw : ""),
        rows: [
          { label: "Jahresverbrauch", value: fmt2.format(ev.targetTwh) + " TWh", color: "#60a5fa" },
          { label: "Änderung ggü. 2025", value: (ev.deltaVs2025Twh >= 0 ? "+" : "") + fmt2.format(ev.deltaVs2025Twh) + " TWh", color: "#f8fafc" },
          { label: "Spitzenlast", value: fmt2.format(ev.peakGw) + " GW", color: "#4ade80" },
        ],
      };
    }
    return null;
  }, [hoverPoint, data, evalBase2025, evalA, evalB, activeTab, effectiveWinLen, clampedStart, comparisonBars]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = chartWrapRef.current;
    if (!canvas || !wrap || !data || !evalBase2025 || !evalA || !evalB) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(250, rect.width);
      const h = Math.max(150, rect.height);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const { left: mL, right: mR, top: mT, bottom: mB } = CHART_MARGIN;
      const pw = Math.max(10, w - mL - mR);
      const ph = Math.max(10, h - mT - mB);

      if (activeTab === "timeseries" && effectiveWinLen > 0) {
        const start = clampedStart;
        const end = start + effectiveWinLen;
        let maxVal = 1;
        for (let i = start; i < end; i += 1) {
          maxVal = Math.max(maxVal, evalBase2025.seriesMwh[i] * unitFactor, evalA.seriesMwh[i] * unitFactor, evalB.seriesMwh[i] * unitFactor);
        }
        maxVal *= 1.1;

        const xPos = (i: number) => (effectiveWinLen <= 1 ? mL + pw / 2 : mL + ((i - start) / (effectiveWinLen - 1)) * pw);
        const yPos = (val: number) => mT + ((maxVal - val) / maxVal) * ph;

        const yScale = d3.scaleLinear().domain([0, maxVal]).nice();
        ctx.strokeStyle = "#e5e7eb";
        for (const tk of yScale.ticks(5)) {
          const py = yPos(tk);
          if (py < mT || py > mT + ph) continue;
          ctx.beginPath();
          ctx.moveTo(mL, py);
          ctx.lineTo(mL + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.font = "11px " + FONT;
          ctx.textAlign = "right";
          ctx.fillText(tk.toLocaleString("de-DE") + " " + (unitMode === "powerGw" ? "GW" : "MWh"), mL - 8, py + 3);
        }

        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = "#94a3b8";
        ctx.lineWidth = 1.5;
        strokeTimeSeries(ctx, evalBase2025.seriesMwh, unitFactor, start, effectiveWinLen, pw, xPos, yPos);
        ctx.restore();

        ctx.strokeStyle = "#ea580c";
        ctx.lineWidth = 1.9;
        strokeTimeSeries(ctx, evalB.seriesMwh, unitFactor, start, effectiveWinLen, pw, xPos, yPos);

        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.2;
        strokeTimeSeries(ctx, evalA.seriesMwh, unitFactor, start, effectiveWinLen, pw, xPos, yPos);

        const tickStep = Math.max(1, Math.floor(effectiveWinLen / Math.min(7, effectiveWinLen)));
        ctx.fillStyle = "#64748b";
        ctx.font = "11px " + FONT;
        ctx.textAlign = "center";
        for (let i = start; i < end; i += tickStep) {
          ctx.fillText(formatShortDate(new Date(data.starts[i])), xPos(i), mT + ph + 22);
        }

        ctx.font = "11px " + FONT;
        ctx.textAlign = "left";
        ctx.fillStyle = "#64748b";
        ctx.fillText("- - Basis 2025 (" + fmt1.format(data.meta.baseYearTwh) + " TWh)", mL + 8, mT + 12);
        ctx.fillStyle = "#2563eb";
        ctx.fillText("— " + evalA.label + " (" + fmt1.format(evalA.targetTwh) + " TWh)", mL + 185, mT + 12);
        ctx.fillStyle = "#ea580c";
        ctx.fillText("— " + evalB.label + " (" + fmt1.format(evalB.targetTwh) + " TWh)", mL + 470, mT + 12);
      } else if (activeTab === "comparison" && comparisonBars.length > 0) {
        const items = comparisonBars;
        const maxTwh = Math.max(...items.map((it) => it.ev.targetTwh), 100) * 1.15;
        const barSlot = pw / items.length;
        const barW = Math.min(68, barSlot * 0.56);
        const yPos = (twh: number) => mT + ((maxTwh - twh) / maxTwh) * ph;

        const yScale = d3.scaleLinear().domain([0, maxTwh]).nice();
        for (const tk of yScale.ticks(5)) {
          const py = yPos(tk);
          if (py < mT || py > mT + ph) continue;
          ctx.strokeStyle = "#e5e7eb";
          ctx.beginPath();
          ctx.moveTo(mL, py);
          ctx.lineTo(mL + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.font = "11px " + FONT;
          ctx.textAlign = "right";
          ctx.fillText(String(tk) + " TWh", mL - 8, py + 3);
        }

        items.forEach((it, idx) => {
          const val = it.ev.targetTwh;
          const cx = mL + (idx + 0.5) * barSlot;
          const topY = yPos(val);
          ctx.fillStyle = it.color;
          ctx.fillRect(cx - barW / 2, topY, barW, yPos(0) - topY);

          ctx.fillStyle = "#0f172a";
          ctx.font = "700 11.5px " + FONT;
          ctx.textAlign = "center";
          ctx.fillText(fmt1.format(val) + " TWh", cx, topY - 6);
          ctx.fillStyle = "#334155";
          ctx.font = "600 11px " + FONT;
          ctx.fillText(it.shortLabel, cx, mT + ph + 16);
          ctx.fillStyle = "#64748b";
          ctx.font = "10.5px " + FONT;
          ctx.fillText("Peak " + fmt1.format(it.ev.peakGw) + " GW", cx, mT + ph + 30);
        });
      }
    };

    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    draw();
    return () => ro.disconnect();
  }, [activeTab, data, evalBase2025, evalA, evalB, effectiveWinLen, clampedStart, unitFactor, unitMode, comparisonBars, hoverPoint]);

  if (loading) return <div style={{ padding: 24 }}>Lade Pakete &amp; Netzlast …</div>;
  if (!data || !evalBase2025 || !evalA || !evalB) return <div style={{ padding: 24 }}>Keine Netzlast-Daten geladen.</div>;

  const diffTwhAB = evalA.targetTwh - evalB.targetTwh;
  const diffPeakGwAB = evalA.peakGw - evalB.peakGw;

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
                <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>Netzlastmodell &amp; Nettostromverbrauch</h2>
        </div>

        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          {activeStudioScenario && (
            <button
              type="button"
              onClick={() => updateTargetTwh("A", Math.round(activeStudioScenario.result.total_demand_twh))}
              style={{ ...BTN_STYLE, background: "#2563eb", color: "#fff", borderColor: "#2563eb", fontWeight: 600 }}
            >
              Topbar-Szenario in A laden
            </button>
          )}
          <label style={{ ...BTN_STYLE, fontWeight: 600 }}>
            Eigene 01_Netzlast.csv laden
            <input type="file" accept=".csv" onChange={handleFileUpload} style={{ display: "none" }} />
          </label>
        </div>
      </div>

      {statusMsg && <div style={{ color: "#dc2626", fontSize: 12 }}>{statusMsg}</div>}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={CARD_STYLE}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Basisjahr 2025</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{fmt2.format(data.meta.baseYearTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Peak: {fmt2.format(evalBase2025.peakGw)} GW</div>
        </div>
        <div style={{ ...CARD_STYLE, background: "#eff6ff", borderColor: "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#1e40af" }}>{evalA.label}</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#1d4ed8" }}>{fmt2.format(evalA.targetTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#475569" }}>SF = {fmt4.format(evalA.sf)} · Peak: {fmt2.format(evalA.peakGw)} GW</div>
        </div>
        <div style={{ ...CARD_STYLE, background: "#fff7ed", borderColor: "#fed7aa" }}>
          <div style={{ fontSize: 11, color: "#9a3412" }}>{evalB.label}</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#ea580c" }}>{fmt2.format(evalB.targetTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#475569" }}>SF = {fmt4.format(evalB.sf)} · Peak: {fmt2.format(evalB.peakGw)} GW</div>
        </div>
        <div style={CARD_STYLE}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Differenz (A − B)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: diffTwhAB >= 0 ? "#16a34a" : "#ca8a04" }}>
            {(diffTwhAB >= 0 ? "+" : "") + fmt2.format(diffTwhAB)} TWh
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>ΔPeak: {(diffPeakGwAB >= 0 ? "+" : "") + fmt2.format(diffPeakGwAB)} GW</div>
        </div>
      </div>

      <div style={{ ...CARD_STYLE, flex: 1, minHeight: 165, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            <button type="button" onClick={() => setActiveTab("timeseries")} style={activeTab === "timeseries" ? TAB_ACTIVE : BTN_STYLE}>
              15-Minuten-Verlauf ({unitMode === "powerGw" ? "GW" : "MWh"})
            </button>
            <button type="button" onClick={() => setActiveTab("comparison")} style={activeTab === "comparison" ? TAB_ACTIVE : BTN_STYLE}>
              Studienzielvergleich (2030 &amp; 2045 Min / Mittel / Max)
            </button>

            {activeTab === "timeseries" && (
              <>
                <span style={{ color: "#cbd5e1" }}>|</span>
                {[
                  { label: "1 Tag", q: 96 },
                  { label: "7 Tage", q: 672 },
                  { label: "30 Tage", q: 2880 },
                  { label: "Gesamtjahr", q: data.count },
                ].map((opt) => (
                  <button key={opt.label} type="button" onClick={() => setWindowQuarters(opt.q)} style={windowQuarters === opt.q ? TAB_ACTIVE : BTN_STYLE}>
                    {opt.label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setTsWindowStart(Math.max(0, Math.min(data.count - effectiveWinLen, data.peakIdx - Math.floor(effectiveWinLen / 2))))}
                  style={BTN_STYLE}
                >
                  Spitzenlast-Fokus
                </button>
              </>
            )}
          </div>

          {activeTab === "timeseries" && (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              {data.count > effectiveWinLen && (
                <input type="range" min={0} max={Math.max(0, data.count - effectiveWinLen)} value={clampedStart} onChange={(e) => setTsWindowStart(Number(e.target.value))} style={{ width: 130, accentColor: "#2563eb" }} />
              )}
              <button type="button" onClick={() => setUnitMode("powerGw")} style={unitMode === "powerGw" ? TAB_ACTIVE : BTN_STYLE}>P(t) [GW]</button>
              <button type="button" onClick={() => setUnitMode("energyMwh")} style={unitMode === "energyMwh" ? TAB_ACTIVE : BTN_STYLE}>E_i [MWh]</button>
            </div>
          )}
        </div>

        <div
          ref={chartWrapRef}
          onMouseMove={(e: ReactMouseEvent<HTMLDivElement>) => {
            const rect = chartWrapRef.current?.getBoundingClientRect();
            if (rect) setHoverPoint({ x: e.clientX - rect.left, y: e.clientY - rect.top, wrapWidth: rect.width, wrapHeight: rect.height });
          }}
          onMouseLeave={() => setHoverPoint(null)}
          style={{ position: "relative", flex: 1, minHeight: 0, width: "100%", cursor: "crosshair" }}
        >
          <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
          {tooltipData && (
            <div style={{ position: "absolute", top: Math.max(8, Math.min(tooltipData.y - 12, 150)), left: tooltipData.x > tooltipData.wrapWidth * 0.56 ? Math.max(8, tooltipData.x - 285) : tooltipData.x + 14, width: 270, background: "rgba(15, 23, 42, 0.96)", color: "#f8fafc", borderRadius: 8, padding: "9px 12px", pointerEvents: "none" }}>
              <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 2 }}>{tooltipData.title}</div>
              {tooltipData.subtitle && <div style={{ fontSize: 11, color: "#94a3b8", borderBottom: "1px solid #334155", paddingBottom: 4, marginBottom: 5 }}>{tooltipData.subtitle}</div>}
              {tooltipData.rows.map((r) => (
                <div key={r.label} style={{ display: "flex", justifyContent: "space-between", fontSize: 11, marginBottom: 2 }}>
                  <span style={{ color: "#cbd5e1" }}>{r.label}</span>
                  <strong style={{ color: r.color ?? "#f8fafc" }}>{r.value}</strong>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, flexShrink: 0 }}>
        <ScenarioControlCard
          title="Einstellung A (Hauptszenario)"
          accentColor="#2563eb"
          setting={settingA}
          sf={evalA.sf}
          meta={data.meta}
          include2025Preset={false}
          onSelectPreset={(p) => selectPreset("A", p)}
          onChangeTwh={(v) => updateTargetTwh("A", v)}
        />
        <ScenarioControlCard
          title="Einstellung B (Vergleichsszenario)"
          accentColor="#ea580c"
          setting={settingB}
          sf={evalB.sf}
          meta={data.meta}
          include2025Preset={true}
          onSelectPreset={(p) => selectPreset("B", p)}
          onChangeTwh={(v) => updateTargetTwh("B", v)}
        />
      </div>
    </div>
  );
}
