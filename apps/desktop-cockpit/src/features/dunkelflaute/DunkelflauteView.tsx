import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import ScenarioBadge from "../../components/layout/ScenarioBadge";
import { FONT, formatDate } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import {
  buildParamsFromStudioScenario,
  fetchAvailableWeatherYearsAndRef,
  fetchRealNetzlastMwh,
  fetchRealWeatherYearSeries,
  fetchStorageCostCatalog,
  runQuarterHourSimulation,
  type StorageCostCatalog,
  type WeatherYearSeries,
} from "./dunkelflauteModel";

type ViewTab = "rldc" | "timeseries" | "comparison" | "csv";
type Hover = { x: number; y: number; w: number; h: number };

const M = { left: 62, right: 32, top: 24, bottom: 34 };
const shortDate = d3.utcFormat("%d.%m. %H:%M");
const f1 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const f2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const f0 = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 0 });

const CARD: CSSProperties = { background: "#ffffff", borderRadius: 10, border: "1px solid #e2e8f0", padding: "10px 14px" };
const BTN: CSSProperties = { padding: "5px 10px", fontSize: 12, fontFamily: FONT, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#1e293b", cursor: "pointer", fontWeight: 600 };
const TAB: CSSProperties = { ...BTN, background: "#eff6ff", borderColor: "#93c5fd", color: "#1d4ed8", fontWeight: 700 };

export default function DunkelflauteView({
  engineUrl,
  scenario,
  activeStudioScenario,
  scenarios = [],
  onEditInStudio = () => {},
}: {
  engineUrl: string;
  scenario?: ScenarioRecord;
  activeStudioScenario?: ScenarioRecord;
  scenarios?: ScenarioRecord[];
  onEditInStudio?: () => void;
}) {
  const activeScen = scenario ?? activeStudioScenario;

  const [catalog, setCatalog] = useState<StorageCostCatalog | null>(null);
  const [validYears, setValidYears] = useState<number[]>([]);
  const [refCaps, setRefCaps] = useState<{ refPvGw: number; refWindOnGw: number; refWindOffGw: number } | null>(null);
  const [netzlastMwh, setNetzlastMwh] = useState<Float64Array | null>(null);
  const [genSeries, setGenSeries] = useState<WeatherYearSeries | null>(null);
  const [errorMsg, setErrorMsg] = useState<string>("");

  const [weatherYear, setWeatherYear] = useState<number>(activeScen?.params.weather_year ?? 2023);
  const [tab, setTab] = useState<ViewTab>("rldc");
  const [tsStart, setTsStart] = useState(0);
  const [hover, setHover] = useState<Hover | null>(null);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setErrorMsg("");
    Promise.all([
      fetchStorageCostCatalog(engineUrl),
      fetchAvailableWeatherYearsAndRef(engineUrl),
      fetchRealNetzlastMwh(engineUrl),
    ])
      .then(([cat, wyMeta, nl]) => {
        if (cancelled) return;
        setCatalog(cat);
        setValidYears(wyMeta.years);
        setRefCaps({ refPvGw: wyMeta.refPvGw, refWindOnGw: wyMeta.refWindOnGw, refWindOffGw: wyMeta.refWindOffGw });
        setNetzlastMwh(nl);
      })
      .catch((err) => !cancelled && setErrorMsg(String(err)));
    return () => {
      cancelled = true;
    };
  }, [engineUrl]);

  useEffect(() => {
    if (activeScen) setWeatherYear(activeScen.params.weather_year);
  }, [activeScen?.params.scenario_id]);

  useEffect(() => {
    if (!refCaps) return;
    let cancelled = false;
    const effWy = validYears.includes(weatherYear) ? weatherYear : validYears[validYears.length - 1] ?? 2023;
    fetchRealWeatherYearSeries(engineUrl, effWy, refCaps)
      .then((s) => !cancelled && setGenSeries(s))
      .catch((err) => !cancelled && setErrorMsg(String(err)));
    return () => {
      cancelled = true;
    };
  }, [engineUrl, weatherYear, refCaps, validYears]);

  const params = useMemo(() => (catalog ? buildParamsFromStudioScenario(activeScen, catalog) : null), [activeScen, catalog]);
  const activeCostRec = catalog && params ? catalog.data[String(params.targetYear)] : null;

  const sim = useMemo(
    () => (genSeries && netzlastMwh && params && activeCostRec ? runQuarterHourSimulation(genSeries, netzlastMwh, params, activeCostRec) : null),
    [genSeries, netzlastMwh, params, activeCostRec]
  );

  const rldc = useMemo(() => {
    if (!sim) return null;
    return {
      before: Float64Array.from(sim.resBeforeFlex, (v) => (v * 4) / 1000).sort((a, b) => b - a),
      after: Float64Array.from(sim.resAfterFlex, (v) => (v * 4) / 1000).sort((a, b) => b - a),
    };
  }, [sim]);

  const allCompareList = useMemo(() => {
    if (!genSeries || !netzlastMwh || !catalog) return [];
    const list = scenarios.length > 0 ? scenarios : activeScen ? [activeScen] : [];
    return list.slice(0, 10).map((s) => {
      const sp = buildParamsFromStudioScenario(s, catalog);
      const cRec = catalog.data[String(sp.targetYear)];
      return { sp, res: runQuarterHourSimulation(genSeries, netzlastMwh, sp, cRec) };
    });
  }, [genSeries, netzlastMwh, scenarios, activeScen, catalog]);

  useEffect(() => {
    if (sim) setTsStart(sim.dunkelflauteStartIdx);
  }, [sim?.dunkelflauteStartIdx]);

  const tooltip = useMemo(() => {
    if (!hover || !sim || !genSeries || !rldc || tab === "csv") return null;
    const pw = hover.w - M.left - M.right;
    const ph = hover.h - M.top - M.bottom;
    if (hover.x < M.left || hover.x > M.left + pw || hover.y < M.top || hover.y > M.top + ph) return null;
    const rel = (hover.x - M.left) / pw;

    if (tab === "rldc") {
      const i = Math.max(0, Math.min(sim.count - 1, Math.round(rel * (sim.count - 1))));
      return {
        title: "RLDC: " + f1.format((i / Math.max(1, sim.count - 1)) * 100) + " % der Zeit",
        rows: [
          ["Vor Flexibilisierung", f1.format(rldc.before[i]) + " GW", "#cbd5e1"],
          ["Nach Batterie, PHS, DSM & H2", f1.format(rldc.after[i]) + " GW", "#60a5fa"],
        ],
      };
    }
    if (tab === "timeseries") {
      const win = Math.min(sim.count, 672);
      const s0 = Math.max(0, Math.min(tsStart, sim.count - win));
      const i = Math.max(s0, Math.min(s0 + win - 1, s0 + Math.round(rel * Math.max(1, win - 1))));
      const r = (sim.resAfterFlex[i] * 4) / 1000;
      return {
        title: formatDate(new Date(genSeries.starts[i])),
        rows: [
          ["Netzlast (inkl. DSM)", f1.format((sim.demandArr[i] * 4) / 1000) + " GW", "#f8fafc"],
          ["EE-Einspeisung", f1.format((sim.eeRawArr[i] * 4) / 1000) + " GW", "#4ade80"],
          r >= 0 ? ["Ungedecktes Rest-Defizit", f1.format(r) + " GW", "#fb923c"] : ["Abregelung", f1.format(-r) + " GW", "#facc15"],
          ["SoC Batterie / H2-Kaverne", f1.format(sim.batterySocPct[i]) + " % / " + f1.format(sim.h2SocPct[i]) + " %", "#60a5fa"],
        ],
      };
    }
    if (allCompareList.length === 0) return null;
    const c = allCompareList[Math.max(0, Math.min(allCompareList.length - 1, Math.floor(rel * allCompareList.length)))];
    return {
      title: c.sp.name,
      rows: [
        ["Nutzbarer EE-Anteil", f1.format(c.res.usableEeSharePct) + " %", "#4ade80"],
        ["Speicherkosten (CSV)", f2.format(c.res.costs.totalStorageAnnualBnEur) + " Mrd. €/a", "#c084fc"],
        ["Ungedeckte Spitze", f1.format(c.res.peakBackupGw) + " GW", "#fb923c"],
      ],
    };
  }, [hover, sim, genSeries, rldc, tab, tsStart, allCompareList]);

  useEffect(() => {
    if (tab === "csv") return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap || !sim || !genSeries || !rldc) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const draw = () => {
      const r = wrap.getBoundingClientRect();
      const w = Math.max(200, r.width);
      const h = Math.max(150, r.height);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.font = "11px " + FONT;
      const pw = w - M.left - M.right;
      const ph = h - M.top - M.bottom;

      if (tab === "rldc") {
        const n = sim.count;
        const yMax = Math.max(20, rldc.before[0] * 1.08, rldc.after[0] * 1.08);
        const yMin = Math.min(-20, rldc.before[n - 1] * 1.08, rldc.after[n - 1] * 1.08);
        const xPos = (i: number) => M.left + (i / Math.max(1, n - 1)) * pw;
        const yPos = (v: number) => M.top + ((yMax - v) / (yMax - yMin)) * ph;

        for (const tk of d3.scaleLinear().domain([yMin, yMax]).nice().ticks(6)) {
          const py = yPos(tk);
          if (py < M.top - 1) continue;
          ctx.strokeStyle = "#e5e7eb";
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(String(tk) + " GW", M.left - 8, py + 3);
        }

        const step = Math.max(1, Math.floor(n / 900));
        const area = (fn: (v: number) => number, col: string) => {
          ctx.beginPath();
          ctx.moveTo(xPos(0), yPos(0));
          for (let i = 0; i < n; i += step) ctx.lineTo(xPos(i), yPos(fn(rldc.after[i])));
          ctx.lineTo(xPos(n - 1), yPos(0));
          ctx.closePath();
          ctx.fillStyle = col;
          ctx.fill();
        };
        area((v) => Math.max(0, v), "rgba(239,68,68,0.16)");
        area((v) => Math.min(0, v), "rgba(234,179,8,0.22)");

        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = "#64748b";
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (let i = 0; i < n; i += step) (i === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, xPos(i), yPos(rldc.before[i]));
        ctx.stroke();
        ctx.restore();

        ctx.strokeStyle = "#2563eb";
        ctx.lineWidth = 2.3;
        ctx.beginPath();
        for (let i = 0; i < n; i += step) (i === 0 ? ctx.moveTo : ctx.lineTo).call(ctx, xPos(i), yPos(rldc.after[i]));
        ctx.stroke();

        ctx.fillStyle = "#64748b";
        ctx.textAlign = "center";
        for (const pct of [0, 20, 40, 60, 80, 100]) ctx.fillText(String(pct) + " % der Zeit", M.left + (pct / 100) * pw, M.top + ph + 20);
      } else if (tab === "timeseries") {
        const win = Math.min(sim.count, 672);
        const s0 = Math.max(0, Math.min(tsStart, sim.count - win));
        let max = 20;
        for (let i = s0; i < s0 + win; i += 1) max = Math.max(max, (sim.demandArr[i] * 4) / 1000, (sim.eeRawArr[i] * 4) / 1000);
        max *= 1.1;
        const xPos = (i: number) => M.left + ((i - s0) / Math.max(1, win - 1)) * pw;
        const yPos = (v: number) => M.top + ((max - v) / max) * ph;

        for (const tk of d3.scaleLinear().domain([0, max]).nice().ticks(5)) {
          const py = yPos(tk);
          if (py < M.top - 1) continue;
          ctx.strokeStyle = "#e5e7eb";
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(String(tk) + " GW", M.left - 8, py + 3);
        }

        ctx.beginPath();
        ctx.moveTo(xPos(s0), yPos(0));
        for (let i = s0; i < s0 + win; i += 1) ctx.lineTo(xPos(i), yPos((sim.eeRawArr[i] * 4) / 1000));
        ctx.lineTo(xPos(s0 + win - 1), yPos(0));
        ctx.closePath();
        ctx.fillStyle = "rgba(22,163,74,0.18)";
        ctx.fill();

        const stroke = (arr: Float64Array, col: string, clampZero = false) => {
          ctx.strokeStyle = col;
          ctx.lineWidth = 1.9;
          ctx.beginPath();
          for (let i = s0; i < s0 + win; i += 1) {
            const v = clampZero ? Math.max(0, (arr[i] * 4) / 1000) : (arr[i] * 4) / 1000;
            (i === s0 ? ctx.moveTo : ctx.lineTo).call(ctx, xPos(i), yPos(v));
          }
          ctx.stroke();
        };
        stroke(sim.eeRawArr, "#16a34a");
        stroke(sim.demandArr, "#0f172a");
        stroke(sim.resAfterFlex, "#dc2626", true);

        ctx.fillStyle = "#64748b";
        ctx.textAlign = "center";
        const step = Math.max(1, Math.floor(win / 7));
        for (let i = s0; i < s0 + win; i += step) ctx.fillText(shortDate(new Date(genSeries.starts[i])), xPos(i), M.top + ph + 20);
      } else if (tab === "comparison") {
        const slot = pw / Math.max(1, allCompareList.length);
        const bw = Math.min(64, slot * 0.54);
        const yPos = (v: number) => M.top + ((105 - v) / 105) * ph;

        for (const pct of [0, 20, 40, 60, 80, 100]) {
          const py = yPos(pct);
          ctx.strokeStyle = pct === 80 ? "#16a34a" : "#e5e7eb";
          ctx.lineWidth = pct === 80 ? 1.8 : 1;
          ctx.beginPath();
          ctx.moveTo(M.left, py);
          ctx.lineTo(M.left + pw, py);
          ctx.stroke();
          ctx.fillStyle = pct === 80 ? "#15803d" : "#64748b";
          ctx.textAlign = "right";
          ctx.fillText(String(pct) + " %", M.left - 8, py + 3);
        }

        allCompareList.forEach((c, i) => {
          const val = Math.min(100, c.res.usableEeSharePct);
          const cx = M.left + (i + 0.5) * slot;
          const top = yPos(val);
          const isCur = c.sp.id === params?.id;
          ctx.fillStyle = val >= 79.95 ? "#16a34a" : isCur ? "#2563eb" : "#94a3b8";
          ctx.fillRect(cx - bw / 2, top, bw, yPos(0) - top);
          ctx.fillStyle = "#0f172a";
          ctx.textAlign = "center";
          ctx.font = "700 11px " + FONT;
          ctx.fillText(f1.format(val) + " %", cx, top - 6);
          ctx.font = "10.5px " + FONT;
          ctx.fillStyle = "#334155";
          ctx.fillText(c.sp.name.length > 16 ? c.sp.name.slice(0, 15) + "…" : c.sp.name, cx, M.top + ph + 15);
          ctx.fillStyle = "#7c3aed";
          ctx.fillText(f2.format(c.res.costs.totalStorageAnnualBnEur) + " Mrd. €", cx, M.top + ph + 29);
        });
      }
    };

    const ro = new ResizeObserver(draw);
    ro.observe(wrap);
    draw();
    return () => ro.disconnect();
  }, [tab, sim, genSeries, rldc, tsStart, allCompareList, params?.id]);

  if (errorMsg) return <div style={{ padding: 24, color: "#dc2626", fontWeight: 600 }}>Datenfehler: {errorMsg}</div>;
  if (!activeScen) return <div style={{ padding: 24 }}><ScenarioBadge scenario={activeScen} onEditInStudio={onEditInStudio} /></div>;
  if (!catalog || !sim || !params || !activeCostRec || !genSeries) return <div style={{ padding: 24 }}>Lade Original-CSVs (Kosten, Netzlast &amp; SMARD) …</div>;

  const goal = sim.usableEeSharePct >= 79.95;

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0, fontSize: 17 }}>Speicher, Flexibilisierung &amp; Dunkelflaute</h2>
          <ScenarioBadge scenario={activeScen} onEditInStudio={onEditInStudio} />
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span style={{ fontSize: 11.5, color: "#475569", background: "#f1f5f9", padding: "4px 9px", borderRadius: 6 }}>
            Kosten-CSV: <strong>{activeCostRec.csvFile}</strong>
          </span>
          <select
            value={genSeries.weatherYear}
            onChange={(e) => setWeatherYear(Number(e.target.value))}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 700, fontSize: 12 }}
          >
            {validYears.map((y) => (
              <option key={y} value={y}>Wetterjahr {y}</option>
            ))}
          </select>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD, background: goal ? "#f0fdf4" : "#eff6ff", borderColor: goal ? "#bbf7d0" : "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#475569" }}>Nutzbarer EE-Anteil</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: goal ? "#16a34a" : "#1d4ed8" }}>{f1.format(sim.usableEeSharePct)} %</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>Verbrauch: {f1.format(sim.totalDemandTwh)} TWh</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Abregelung</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: "#ca8a04" }}>{f1.format(sim.curtailedTwh)} TWh</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>{f1.format(sim.curtailedPct)} % von {f0.format(sim.grossEeTwh)} TWh</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Speicher- &amp; H2-Abgabe</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: "#0284c7" }}>
            {f1.format(sim.batteryDischargedTwh + sim.phsDischargedTwh + sim.h2ReconvertedTwh)} TWh
          </div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>Bat {f1.format(sim.batteryDischargedTwh)} · H2 {f1.format(sim.h2ReconvertedTwh)}</div>
        </div>
        <div onClick={() => { setTab("timeseries"); setTsStart(Math.max(0, sim.peakBackupIdx - 336)); }} style={{ ...CARD, cursor: "pointer" }}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Ungedeckte Spitze (t_Peak)</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: sim.peakBackupGw > 0 ? "#dc2626" : "#16a34a" }}>{f1.format(sim.peakBackupGw)} GW</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>{sim.peakBackupGw > 0 ? formatDate(new Date(sim.peakBackupTimestampMs)) : "Vollständig gedeckt"}</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Dunkelflaute (7d / Dauer)</div>
          <div style={{ fontSize: 19, fontWeight: 800 }}>{f1.format(sim.max7dDeficitTwh)} TWh</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>Max. Folge: {f1.format(sim.maxConsecutiveDeficitHours)} h</div>
        </div>
        <div style={{ ...CARD, background: "#f5f3ff", borderColor: "#ddd6fe" }}>
          <div style={{ fontSize: 11, color: "#6d28d9" }}>Speicherkosten ({params.targetYear})</div>
          <div style={{ fontSize: 19, fontWeight: 800, color: "#5b21b6" }}>{f2.format(sim.costs.totalStorageAnnualBnEur)} Mrd. €/a</div>
          <div style={{ fontSize: 10.5, color: "#64748b" }}>CAPEX {f2.format(sim.costs.capexAnnualBnEur)} · OPEX {f2.format(sim.costs.opexAnnualBnEur)}</div>
        </div>
      </div>

      <div style={{ ...CARD, flex: 1, minHeight: 165, display: "flex", flexDirection: "column", gap: 8, overflow: "hidden" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", flexShrink: 0 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" onClick={() => setTab("rldc")} style={tab === "rldc" ? TAB : BTN}>Geordnete Jahresdauerlinie (RLDC)</button>
            <button type="button" onClick={() => setTab("timeseries")} style={tab === "timeseries" ? TAB : BTN}>15-Min-Zeitreihe &amp; Dunkelflaute</button>
            <button type="button" onClick={() => setTab("comparison")} style={tab === "comparison" ? TAB : BTN}>Szenariovergleich (% &amp; Mrd. €)</button>
            <button type="button" onClick={() => setTab("csv")} style={tab === "csv" ? TAB : BTN}>Geladene Kosten-CSV ({activeCostRec.csvFile})</button>
          </div>
          {tab === "timeseries" && (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <button type="button" onClick={() => setTsStart(sim.dunkelflauteStartIdx)} style={BTN}>7d-Dunkelflaute</button>
              <button type="button" onClick={() => setTsStart(Math.max(0, sim.peakBackupIdx - 336))} style={BTN}>Spitzenpunkt</button>
              <input type="range" min={0} max={Math.max(0, sim.count - 672)} value={tsStart} onChange={(e) => setTsStart(Number(e.target.value))} style={{ width: 150, accentColor: "#2563eb" }} />
            </div>
          )}
        </div>

        {tab === "csv" ? (
          <div style={{ flex: 1, overflowY: "auto" }}>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
              <thead>
                <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#475569", position: "sticky", top: 0, background: "#fff" }}>
                  <th style={{ padding: 5 }}>Technology</th>
                  <th style={{ padding: 5 }}>Parameter</th>
                  <th style={{ padding: 5 }}>Value</th>
                  <th style={{ padding: 5 }}>Unit</th>
                  <th style={{ padding: 5 }}>Status</th>
                  <th style={{ padding: 5 }}>Formula Hint</th>
                </tr>
              </thead>
              <tbody>
                {(activeCostRec.rows || []).map((row, idx) => (
                  <tr key={idx} style={{ borderBottom: "1px solid #f1f5f9" }}>
                    <td style={{ padding: 5, fontWeight: 600 }}>{row.technology}</td>
                    <td style={{ padding: 5 }}>{row.parameter}</td>
                    <td style={{ padding: 5, fontWeight: 700, color: "#1d4ed8" }}>{row.value.toLocaleString("de-DE", { maximumFractionDigits: 4 })}</td>
                    <td style={{ padding: 5, color: "#64748b" }}>{row.unit}</td>
                    <td style={{ padding: 5 }}>{row.software_status}</td>
                    <td style={{ padding: 5, color: "#475569", fontSize: 10.5 }}>{row.formula_hint}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div
            ref={wrapRef}
            onMouseMove={(e: ReactMouseEvent<HTMLDivElement>) => {
              const r = wrapRef.current?.getBoundingClientRect();
              if (r) setHover({ x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height });
            }}
            onMouseLeave={() => setHover(null)}
            style={{ position: "relative", flex: 1, minHeight: 0, cursor: "crosshair" }}
          >
            <canvas ref={canvasRef} style={{ width: "100%", height: "100%", display: "block" }} />
            {tooltip && hover && (
              <div style={{ position: "absolute", top: Math.max(8, Math.min(hover.y - 12, 160)), left: hover.x > hover.w * 0.56 ? Math.max(8, hover.x - 275) : hover.x + 14, width: 265, background: "rgba(15,23,42,0.96)", color: "#f8fafc", borderRadius: 8, padding: "9px 12px", pointerEvents: "none" }}>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>{tooltip.title}</div>
                {tooltip.rows.map(([label, value, color]) => (
                  <div key={label} style={{ display: "flex", justifyContent: "space-between", gap: 8, fontSize: 11, marginBottom: 2 }}>
                    <span style={{ color: "#cbd5e1" }}>{label}</span>
                    <strong style={{ color }}>{value}</strong>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      <div style={{ ...CARD, display: "flex", justifyContent: "space-between", flexWrap: "wrap", gap: "6px 16px", fontSize: 11.5, color: "#334155", flexShrink: 0 }}>
        <span><strong style={{ color: "#6d28d9" }}>Batterie-Mix ({params.targetYear}):</strong> {f1.format(params.utilityBatterySharePct)} % Groß / {f1.format(params.homeBatterySharePct)} % Heim ({f2.format(sim.batteryMix.invPowerEurKw)} €/kW · {f2.format(sim.batteryMix.invEnergyEurKwh)} €/kWh · RTE {f1.format(sim.batteryMix.etaRteAc * 100)} %)</span>
        <span><strong>Speicherkosten/a (CSV):</strong> Bat {f0.format(sim.costs.batteryAnnualMioEur)} · PHS {f0.format(sim.costs.phsAnnualMioEur)} · PtG {f0.format(sim.costs.electrolysisAnnualMioEur)} · Kav {f0.format(sim.costs.h2CavernAnnualMioEur)} · GuD {f0.format(sim.costs.h2GuDAnnualMioEur)} Mio. €</span>
      </div>
    </div>
  );
}
