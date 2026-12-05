import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import { FONT, formatDate, type DbBinaryData } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import {
  buildNormalizedSeries,
  fetchDuckDbRawForDunkelflaute,
  fetchStudyPackages,
  runQuarterHourSimulation,
  type ScenarioParams,
} from "./dunkelflauteModel";

type ViewTab = "rldc" | "timeseries" | "comparison";
type TooltipRow = { label: string; value: string; color?: string };
type TooltipData = { x: number; y: number; wrapWidth: number; title: string; subtitle?: string; rows: TooltipRow[] };

const CHART_MARGIN = { left: 62, right: 38, top: 26, bottom: 34 };
const formatShortDate = d3.utcFormat("%d.%m. %H:%M");
const fmt1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const fmt0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });

const CARD_STYLE: CSSProperties = {
  background: "#ffffff",
  borderRadius: 10,
  border: "1px solid #e2e8f0",
  padding: "10px 14px",
};

const BTN_STYLE: CSSProperties = {
  padding: "5px 10px",
  fontSize: 12,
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

function SliderRow({
  label,
  value,
  min,
  max,
  step,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#334155" }}>
        <span>{label}</span>
        <strong style={{ color: "#0f172a" }}>
          {value.toLocaleString("de-DE")} {unit}
        </strong>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", height: 14, accentColor: "#2563eb", cursor: "pointer", margin: 0 }}
      />
    </div>
  );
}

export default function DunkelflauteView({
  engineUrl,
  activeStudioScenario,
}: {
  engineUrl: string;
  activeStudioScenario?: ScenarioRecord;
}) {
  const [rawDb, setRawDb] = useState<DbBinaryData | null>(null);
  const [packages, setPackages] = useState<ScenarioParams[]>([]);
  const [loading, setLoading] = useState(true);
  const [yearFilter, setYearFilter] = useState<number | "all">(2023);

  const [activePresetId, setActivePresetId] = useState<string>("mittel_2030");
  const [params, setParams] = useState<ScenarioParams | null>(null);
  const [activeTab, setActiveTab] = useState<ViewTab>("rldc");
  const [tsWindowStart, setTsWindowStart] = useState(0);

  const [hoverPoint, setHoverPoint] = useState<{ x: number; y: number; wrapWidth: number; wrapHeight: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chartWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    Promise.all([fetchDuckDbRawForDunkelflaute(engineUrl), fetchStudyPackages(engineUrl)])
      .then(([dbRes, pkgList]) => {
        if (cancelled) return;
        setRawDb(dbRes);
        setPackages(pkgList);
        const defaultPkg = pkgList.find((p) => p.id === "mittel_2030") ?? pkgList[0] ?? null;
        if (defaultPkg) {
          setActivePresetId(defaultPkg.id);
          setParams({ ...defaultPkg });
        }
        if (dbRes && dbRes.availableYears.includes(2023)) setYearFilter(2023);
        else if (dbRes && dbRes.availableYears.length > 0) setYearFilter(dbRes.availableYears[0]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [engineUrl]);

  const aligned = useMemo(() => (rawDb ? buildNormalizedSeries(rawDb, yearFilter) : null), [rawDb, yearFilter]);
  const sim = useMemo(() => (aligned && params ? runQuarterHourSimulation(aligned, params) : null), [aligned, params]);

  const rldcSorted = useMemo(() => {
    if (!sim) return null;
    const sortedBefore = Float64Array.from(sim.resBeforeFlex, (v) => (v * 4) / 1000).sort((a, b) => b - a);
    const sortedAfter = Float64Array.from(sim.resAfterFlex, (v) => (v * 4) / 1000).sort((a, b) => b - a);
    return { sortedBefore, sortedAfter };
  }, [sim]);

  const allPresetRuns = useMemo(() => {
    if (!aligned || packages.length === 0) return [];
    return packages.map((sc) => ({
      scenario: sc,
      result: runQuarterHourSimulation(aligned, sc),
    }));
  }, [aligned, packages]);

  useEffect(() => {
    if (sim) setTsWindowStart(sim.dunkelflauteStartIdx);
  }, [sim?.dunkelflauteStartIdx]);

  const handlePresetChange = (id: string) => {
    const found = packages.find((s) => s.id === id);
    if (found) {
      setActivePresetId(found.id);
      setParams({ ...found });
    }
  };

  const applyFromTopbarScenario = () => {
    if (!activeStudioScenario) return;
    const p = activeStudioScenario.params;
    const totalTwh = p.base_demand_twh + p.ev_millions * 2.6 + p.heat_pumps_millions * 4.5 + p.electrolysis_twh;
    setActivePresetId("studio-sync");
    setParams({
      id: p.scenario_id,
      shortLabel: "Topbar",
      year: p.target_year,
      name: p.name,
      demandTwh: Math.round(totalTwh),
      sectorCouplingSharePct: Math.round(((totalTwh - p.base_demand_twh) / Math.max(1, totalTwh)) * 100),
      pvGw: p.pv_gw,
      windOnGw: p.wind_onshore_gw,
      windOffGw: p.wind_offshore_gw,
      biomassGw: p.biomass_gw,
      hydroGw: p.hydro_gw,
      batteryPowerGw: p.battery_power_gw,
      batteryCapGwh: p.battery_gwh,
      dsmSharePct: Math.min(80, Math.round(p.flexibility_gw * 2)),
      electrolyzerGw: Math.round(p.seasonal_power_gw),
    });
  };

  const updateParam = <K extends keyof ScenarioParams>(key: K, value: ScenarioParams[K]) => {
    setActivePresetId("custom");
    setParams((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  const tooltipData = useMemo<TooltipData | null>(() => {
    if (!hoverPoint || !sim || !aligned) return null;
    const { left: mL, right: mR, top: mT, bottom: mB } = CHART_MARGIN;
    const pw = Math.max(10, hoverPoint.wrapWidth - mL - mR);
    const ph = Math.max(10, hoverPoint.wrapHeight - mT - mB);
    if (hoverPoint.x < mL || hoverPoint.x > mL + pw || hoverPoint.y < mT || hoverPoint.y > mT + ph) return null;
    const relX = (hoverPoint.x - mL) / pw;

    if (activeTab === "rldc" && rldcSorted) {
      const n = sim.count;
      const idx = Math.max(0, Math.min(n - 1, Math.round(relX * (n - 1))));
      const beforeGw = rldcSorted.sortedBefore[idx];
      const afterGw = rldcSorted.sortedAfter[idx];
      return {
        x: hoverPoint.x,
        y: hoverPoint.y,
        wrapWidth: hoverPoint.wrapWidth,
        title: "Dauerlinie: " + fmt1.format((idx / Math.max(1, n - 1)) * 100) + " % der Zeit",
        rows: [
          { label: "Vor Flexibilisierung", value: fmt1.format(beforeGw) + " GW", color: "#cbd5e1" },
          { label: "Nach Batterie, DSM & H2", value: fmt1.format(afterGw) + " GW", color: "#60a5fa" },
        ],
      };
    }
    if (activeTab === "timeseries") {
      const winLen = Math.min(sim.count, 672);
      const start = Math.max(0, Math.min(tsWindowStart, sim.count - winLen));
      const idx = Math.max(start, Math.min(start + winLen - 1, start + Math.round(relX * Math.max(1, winLen - 1))));
      const resAfterGw = (sim.resAfterFlex[idx] * 4) / 1000;
      return {
        x: hoverPoint.x,
        y: hoverPoint.y,
        wrapWidth: hoverPoint.wrapWidth,
        title: formatDate(new Date(aligned.starts[idx])),
        rows: [
          { label: "Last (inkl. DSM)", value: fmt1.format((sim.demandArr[idx] * 4) / 1000) + " GW", color: "#f8fafc" },
          { label: "EE-Einspeisung", value: fmt1.format((sim.eeRawArr[idx] * 4) / 1000) + " GW", color: "#4ade80" },
          resAfterGw >= 0
            ? { label: "Backup-Defizit", value: fmt1.format(resAfterGw) + " GW", color: "#fb923c" }
            : { label: "Abregelung", value: fmt1.format(Math.abs(resAfterGw)) + " GW", color: "#facc15" },
          { label: "Batterie-Füllstand", value: fmt1.format(sim.batterySocPct[idx]) + " %", color: "#60a5fa" },
        ],
      };
    }
    if (activeTab === "comparison" && allPresetRuns.length > 0) {
      const idx = Math.max(0, Math.min(allPresetRuns.length - 1, Math.floor(relX * allPresetRuns.length)));
      const { scenario: sc, result: res } = allPresetRuns[idx];
      return {
        x: hoverPoint.x,
        y: hoverPoint.y,
        wrapWidth: hoverPoint.wrapWidth,
        title: sc.name,
        subtitle: "aus studienziele.csv · Verbrauch " + String(sc.demandTwh) + " TWh",
        rows: [
          { label: "Nutzbarer EE-Anteil", value: fmt1.format(res.usableEeSharePct) + " %", color: "#4ade80" },
          { label: "PV / Wind On / Off", value: String(sc.pvGw) + " / " + String(sc.windOnGw) + " / " + String(sc.windOffGw) + " GW", color: "#93c5fd" },
          { label: "Abregelung", value: fmt1.format(res.curtailedTwh) + " TWh", color: "#facc15" },
          { label: "Backup-Spitze", value: fmt1.format(res.peakBackupGw) + " GW (" + fmt1.format(res.fossilBackupTwh) + " TWh)", color: "#fb923c" },
        ],
      };
    }
    return null;
  }, [hoverPoint, sim, aligned, activeTab, rldcSorted, tsWindowStart, allPresetRuns]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const wrap = chartWrapRef.current;
    if (!canvas || !wrap || !sim || !aligned) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(200, rect.width);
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

      if (activeTab === "rldc" && rldcSorted) {
        const n = sim.count;
        const { sortedBefore, sortedAfter } = rldcSorted;
        const yMax = Math.max(20, sortedBefore[0] * 1.08, sortedAfter[0] * 1.08);
        const yMin = Math.min(-20, sortedBefore[n - 1] * 1.08, sortedAfter[n - 1] * 1.08);
        const xPos = (i: number) => mL + (i / Math.max(1, n - 1)) * pw;
        const yPos = (gw: number) => mT + ((yMax - gw) / Math.max(1, yMax - yMin)) * ph;
        const zeroY = yPos(0);

        const yScale = d3.scaleLinear().domain([yMin, yMax]).nice();
        ctx.strokeStyle = "#e5e7eb";
        for (const tk of yScale.ticks(6)) {
          const py = yPos(tk);
          if (py < mT || py > mT + ph) continue;
          ctx.beginPath();
          ctx.moveTo(mL, py);
          ctx.lineTo(mL + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.font = "11px " + FONT;
          ctx.textAlign = "right";
          ctx.fillText(String(tk) + " GW", mL - 8, py + 3);
        }

        ctx.strokeStyle = "#94a3b8";
        ctx.beginPath();
        ctx.moveTo(mL, zeroY);
        ctx.lineTo(mL + pw, zeroY);
        ctx.stroke();

        const step = Math.max(1, Math.floor(n / 900));
        ctx.beginPath();
        ctx.moveTo(xPos(0), zeroY);
        for (let i = 0; i < n; i += step) ctx.lineTo(xPos(i), yPos(Math.max(0, sortedAfter[i])));
        ctx.lineTo(xPos(n - 1), zeroY);
        ctx.closePath();
        ctx.fillStyle = "rgba(239, 68, 68, 0.16)";
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(xPos(0), zeroY);
        for (let i = 0; i < n; i += step) ctx.lineTo(xPos(i), yPos(Math.min(0, sortedAfter[i])));
        ctx.lineTo(xPos(n - 1), zeroY);
        ctx.closePath();
        ctx.fillStyle = "rgba(234, 179, 8, 0.22)";
        ctx.fill();

        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = "#64748b";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < n; i += step) {
          if (i === 0) ctx.moveTo(xPos(i), yPos(sortedBefore[i]));
          else ctx.lineTo(xPos(i), yPos(sortedBefore[i]));
        }
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        for (let i = 0; i < n; i += step) {
          if (i === 0) ctx.moveTo(xPos(i), yPos(sortedAfter[i]));
          else ctx.lineTo(xPos(i), yPos(sortedAfter[i]));
        }
        ctx.stroke();

        for (const pct of [0, 20, 40, 60, 80, 100]) {
          ctx.fillStyle = "#64748b";
          ctx.font = "11px " + FONT;
          ctx.textAlign = "center";
          ctx.fillText(String(pct) + " % der Zeit", mL + (pct / 100) * pw, mT + ph + 20);
        }
      } else if (activeTab === "timeseries") {
        const winLen = Math.min(sim.count, 672);
        const start = Math.max(0, Math.min(tsWindowStart, sim.count - winLen));
        const end = start + winLen;
        let maxGw = 20;
        for (let i = start; i < end; i += 1) maxGw = Math.max(maxGw, (sim.demandArr[i] * 4) / 1000, (sim.eeRawArr[i] * 4) / 1000);
        maxGw *= 1.1;
        const xPos = (i: number) => mL + ((i - start) / Math.max(1, winLen - 1)) * pw;
        const yPos = (gw: number) => mT + ((maxGw - gw) / maxGw) * ph;

        const yScale = d3.scaleLinear().domain([0, maxGw]).nice();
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
          ctx.fillText(String(tk) + " GW", mL - 8, py + 3);
        }

        ctx.beginPath();
        ctx.moveTo(xPos(start), yPos(0));
        for (let i = start; i < end; i += 1) ctx.lineTo(xPos(i), yPos((sim.eeRawArr[i] * 4) / 1000));
        ctx.lineTo(xPos(end - 1), yPos(0));
        ctx.closePath();
        ctx.fillStyle = "rgba(22, 163, 74, 0.18)";
        ctx.fill();

        const strokeLine = (arr: Float64Array, color: string, clampZero = false) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          for (let i = start; i < end; i += 1) {
            const gw = clampZero ? Math.max(0, (arr[i] * 4) / 1000) : (arr[i] * 4) / 1000;
            if (i === start) ctx.moveTo(xPos(i), yPos(gw));
            else ctx.lineTo(xPos(i), yPos(gw));
          }
          ctx.stroke();
        };
        strokeLine(sim.eeRawArr, "#16a34a");
        strokeLine(sim.demandArr, "#0f172a");
        strokeLine(sim.resAfterFlex, "#ea580c", true);

        const tickStep = Math.max(1, Math.floor(winLen / 7));
        ctx.fillStyle = "#64748b";
        ctx.font = "11px " + FONT;
        ctx.textAlign = "center";
        for (let i = start; i < end; i += tickStep) {
          ctx.fillText(formatShortDate(new Date(aligned.starts[i])), xPos(i), mT + ph + 20);
        }
      } else if (activeTab === "comparison") {
        const items = allPresetRuns;
        const barSlot = pw / Math.max(1, items.length);
        const barW = Math.min(72, barSlot * 0.56);
        const yPos = (pct: number) => mT + ((105 - pct) / 105) * ph;

        for (const pct of [0, 20, 40, 60, 80, 100]) {
          const py = yPos(pct);
          ctx.strokeStyle = pct === 80 ? "#16a34a" : "#e5e7eb";
          ctx.lineWidth = pct === 80 ? 1.8 : 1;
          ctx.beginPath();
          ctx.moveTo(mL, py);
          ctx.lineTo(mL + pw, py);
          ctx.stroke();
          ctx.fillStyle = pct === 80 ? "#15803d" : "#64748b";
          ctx.font = (pct === 80 ? "700 " : "") + "11px " + FONT;
          ctx.textAlign = "right";
          ctx.fillText(String(pct) + " %", mL - 8, py + 3);
        }

        items.forEach((it, idx) => {
          const val = Math.min(100, it.result.usableEeSharePct);
          const cx = mL + (idx + 0.5) * barSlot;
          const topY = yPos(val);
          ctx.fillStyle = val >= 79.95 ? "#16a34a" : "#2563eb";
          ctx.fillRect(cx - barW / 2, topY, barW, yPos(0) - topY);
          ctx.fillStyle = "#0f172a";
          ctx.font = "700 11.5px " + FONT;
          ctx.textAlign = "center";
          ctx.fillText(fmt1.format(val) + " %", cx, topY - 6);
          ctx.fillStyle = "#334155";
          ctx.font = "600 11px " + FONT;
          ctx.fillText(it.scenario.shortLabel, cx, mT + ph + 16);
          ctx.fillStyle = "#64748b";
          ctx.font = "10.5px " + FONT;
          ctx.fillText(String(it.scenario.demandTwh) + " TWh", cx, mT + ph + 30);
        });
      }
    };

    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    draw();
    return () => ro.disconnect();
  }, [activeTab, sim, aligned, rldcSorted, tsWindowStart, allPresetRuns, hoverPoint]);

  if (loading) return <div style={{ padding: 24 }}>Lade Pakete aus studienziele.csv &amp; DuckDB …</div>;
  if (!rawDb || !aligned || !sim || !params) {
    return <div style={{ padding: 24 }}>Noch keine Daten in DuckDB geladen.</div>;
  }

  const goalReached = sim.usableEeSharePct >= 79.95;
  const validYears = rawDb.availableYears.filter((y) => y <= 2025);

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
                <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>Speicher, Flexibilisierung &amp; Dunkelflaute</h2>
        </div>


        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select
            value={activePresetId}
            onChange={(e) => handlePresetChange(e.target.value)}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #93c5fd", background: "#eff6ff", color: "#0f172a", fontWeight: 700, fontSize: 12 }}
          >
            {activePresetId === "custom" && <option value="custom">Eigene Anpassung ({params.year})</option>}
            {activePresetId === "studio-sync" && <option value="studio-sync">Topbar: {params.name}</option>}
            {packages.map((sc) => (
              <option key={sc.id} value={sc.id}>
                Paket: {sc.name}
              </option>
            ))}
          </select>

          <select
            value={String(yearFilter)}
            onChange={(e) => setYearFilter(e.target.value === "all" ? "all" : Number(e.target.value))}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", background: "#ffffff", fontWeight: 700, fontSize: 12 }}
          >
            {validYears.map((yr) => (
              <option key={yr} value={yr}>Wetterbasis {yr}</option>
            ))}
            <option value="all">Mehrjahres-Stresstest ({validYears[0]}–{validYears[validYears.length - 1]})</option>
          </select>

          {activeStudioScenario && (
            <button type="button" onClick={applyFromTopbarScenario} style={{ ...BTN_STYLE, background: "#2563eb", color: "#ffffff", borderColor: "#2563eb", fontWeight: 600 }}>
              Topbar-Szenario übernehmen
            </button>
          )}
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD_STYLE, background: goalReached ? "#f0fdf4" : "#eff6ff", borderColor: goalReached ? "#bbf7d0" : "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: goalReached ? "#166534" : "#1e40af" }}>Nutzbarer EE-Anteil</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: goalReached ? "#16a34a" : "#1d4ed8" }}>{fmt1.format(sim.usableEeSharePct)} %</div>
          <div style={{ fontSize: 11, color: "#475569" }}>{goalReached ? "≥ 80-%-Ziel erreicht" : "Unter 80-%-Ziel"}</div>
        </div>
        <div style={CARD_STYLE}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Stromverbrauch</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{fmt0.format(sim.totalDemandTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Brutto-EE: {fmt0.format(sim.grossEeTwh)} TWh</div>
        </div>
        <div style={CARD_STYLE}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Abregelung</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#ca8a04" }}>{fmt1.format(sim.curtailedTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>{fmt1.format(sim.curtailedPct)} % der EE-Erzeugung</div>
        </div>
        <div style={CARD_STYLE}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Speicher- &amp; H2-Beitrag</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#0284c7" }}>{fmt1.format(sim.batteryDischargedTwh + sim.h2ReconvertedTwh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Bat: {fmt1.format(sim.batteryDischargedTwh)} · H2: {fmt1.format(sim.h2ReconvertedTwh)} TWh</div>
        </div>
        <div style={CARD_STYLE}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Benötigtes Backup</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#dc2626" }}>{fmt1.format(sim.peakBackupGw)} GW</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>{fmt1.format(sim.fossilBackupTwh)} TWh Residuallast</div>
        </div>
      </div>

      <div style={{ ...CARD_STYLE, flex: 1, minHeight: 165, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" onClick={() => setActiveTab("rldc")} style={activeTab === "rldc" ? TAB_ACTIVE : BTN_STYLE}>
              Geordnete Jahresdauerlinie (RLDC)
            </button>
            <button type="button" onClick={() => setActiveTab("timeseries")} style={activeTab === "timeseries" ? TAB_ACTIVE : BTN_STYLE}>
              15-Min-Zeitreihe &amp; 7-Tage-Dunkelflaute
            </button>
            <button type="button" onClick={() => setActiveTab("comparison")} style={activeTab === "comparison" ? TAB_ACTIVE : BTN_STYLE}>
              Studienzielvergleich (2030 &amp; 2045)
            </button>
          </div>

          {activeTab === "timeseries" && (
            <div style={{ display: "flex", gap: 6, alignItems: "center", flex: 1, justifyContent: "flex-end" }}>
              <button type="button" onClick={() => setTsWindowStart(sim.dunkelflauteStartIdx)} style={BTN_STYLE}>Kritischste Dunkelflaute</button>
              <button type="button" onClick={() => setTsWindowStart(sim.surplusWeekStartIdx)} style={BTN_STYLE}>Überschusswoche</button>
              <input type="range" min={0} max={Math.max(0, sim.count - 672)} value={tsWindowStart} onChange={(e) => setTsWindowStart(Number(e.target.value))} style={{ width: 150, accentColor: "#2563eb" }} />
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
            <div style={{ position: "absolute", top: Math.max(8, Math.min(tooltipData.y - 12, 160)), left: tooltipData.x > tooltipData.wrapWidth * 0.56 ? Math.max(8, tooltipData.x - 275) : tooltipData.x + 14, width: 265, background: "rgba(15, 23, 42, 0.96)", color: "#f8fafc", borderRadius: 8, padding: "9px 12px", pointerEvents: "none" }}>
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

      <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD_STYLE, display: "flex", flexDirection: "column", gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>1. Verbrauch &amp; Sektorkopplung</strong>
          <SliderRow label="Stromverbrauch" value={params.demandTwh} min={450} max={1400} step={5} unit="TWh" onChange={(v) => updateParam("demandTwh", v)} />
          <SliderRow label="Anteil WP / E-Autos / Flex" value={params.sectorCouplingSharePct} min={5} max={60} step={1} unit="%" onChange={(v) => updateParam("sectorCouplingSharePct", v)} />
        </div>
        <div style={{ ...CARD_STYLE, display: "flex", flexDirection: "column", gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>2. Ausbau EE</strong>
          <SliderRow label="Photovoltaik" value={params.pvGw} min={80} max={520} step={1} unit="GW" onChange={(v) => updateParam("pvGw", v)} />
          <SliderRow label="Wind Onshore" value={params.windOnGw} min={60} max={210} step={1} unit="GW" onChange={(v) => updateParam("windOnGw", v)} />
          <SliderRow label="Wind Offshore" value={params.windOffGw} min={8} max={85} step={1} unit="GW" onChange={(v) => updateParam("windOffGw", v)} />
        </div>
        <div style={{ ...CARD_STYLE, display: "flex", flexDirection: "column", gap: 6 }}>
          <strong style={{ fontSize: 12.5 }}>3. Flexibilisierung &amp; Speicher</strong>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <SliderRow label="Batterie-Leistung" value={params.batteryPowerGw} min={0} max={180} step={5} unit="GW" onChange={(v) => updateParam("batteryPowerGw", v)} />
            <SliderRow label="Batterie-Kapazität" value={params.batteryCapGwh} min={0} max={550} step={10} unit="GWh" onChange={(v) => updateParam("batteryCapGwh", v)} />
            <SliderRow label="DSM (24h)" value={params.dsmSharePct} min={0} max={85} step={5} unit="%" onChange={(v) => updateParam("dsmSharePct", v)} />
            <SliderRow label="Elektrolyse (H2)" value={params.electrolyzerGw} min={0} max={80} step={2} unit="GW" onChange={(v) => updateParam("electrolyzerGw", v)} />
          </div>
        </div>
      </div>
    </div>
  );
}
