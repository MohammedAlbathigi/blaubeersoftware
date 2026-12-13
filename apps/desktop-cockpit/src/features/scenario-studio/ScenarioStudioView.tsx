import { useEffect, useState, type CSSProperties } from "react";
import { FONT } from "../baseline-analysis/smardDataModel";
import {
  computeBatteryMix,
  fetchStorageCostCatalog,
  snapToCostYear,
  type StorageCostCatalog,
  type YearCostRecord,
} from "../dunkelflaute/dunkelflauteModel";

export type ScenarioParams = {
  scenario_id: string;
  name: string;
  target_year: number;
  weather_year: number;
  is_preset: boolean;
  justification: string;
  base_demand_twh: number;
  ev_millions: number;
  heat_pumps_millions: number;
  electrolysis_twh: number;
  flexibility_gw: number;
  pv_gw: number;
  wind_onshore_gw: number;
  wind_offshore_gw: number;
  biomass_gw: number;
  hydro_gw: number;
  battery_gwh: number;
  battery_power_gw: number;
  utility_battery_share_pct?: number;
  home_battery_share_pct?: number;
  battery_init_soc_pct?: number;
  battery_min_soc_pct?: number;
  phs_power_gw?: number;
  phs_cap_gwh?: number;
  electrolyzer_gw?: number;
  seasonal_h2_twh: number;
  h2_init_soc_pct?: number;
  seasonal_power_gw: number;
  reserve_gw: number;
  sector_coupling_share_pct?: number;
  dsm_share_pct?: number;
  dsm_window_hours?: number;
  dsm_rebound_factor?: number;
  wacc_pct?: number;
};

export type ScenarioResult = {
  total_demand_twh: number;
  ee_share_pct: number;
  curtailment_twh: number;
  backup_twh: number;
  unserved_gwh: number;
  lol_hours: number;
  peak_backup_gw: number;
  max_dunkelflaute_twh: number;
  storage_supplied_twh: number;
  capex_bn: number;
  opex_bn: number;
  total_cost_bn: number;
  cost_eur_per_mwh: number;
  generation_split_twh: { pv: number; wind_onshore: number; wind_offshore: number; bio_hydro: number };
  triangle_scores: { climate: number; security: number; economy: number };
};

export type ScenarioRecord = {
  params: ScenarioParams;
  result: ScenarioResult;
};

type StudyTargetPkg = {
  scenario_id: string;
  name: string;
  target_year: number;
  p_inst_neu_mw: { pv: number; wind_onshore: number; wind_offshore: number };
};

type Props = {
  engineUrl: string;
  scenarios: ScenarioRecord[];
  activeScenarioId: string;
  onSelectScenario: (id: string) => void;
  onScenarioSaved: (saved: ScenarioRecord) => void;
  onScenarioDeleted: (deletedId: string) => void;
};

const FALLBACK_COST_REC: YearCostRecord = {
  year: 2030,
  csvFile: null,
  defaultUtilitySharePct: 45.0,
  technologies: {
    "utility battery": { investment_power: 195.0, investment_energy: 172.0, FOM: 0.2512, VOM: 0.0, efficiency: 0.96, lifetime_power: 10.0, lifetime_energy: 24.0 },
    "home battery": { investment_power: 320.42, investment_energy: 285.91, FOM: 0.2512, VOM: 0.0, efficiency: 0.96, lifetime_power: 10.0, lifetime_energy: 24.0 },
    electrolysis: {},
    "hydrogen storage underground": {},
    hydrogen_reconversion_CCGT: {},
    PHS: {},
  },
};

const CARD: CSSProperties = { background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 14px" };
const BTN: CSSProperties = { padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", fontWeight: 600, fontFamily: FONT };
const fmt1 = (v: number) => v.toLocaleString("de-DE", { maximumFractionDigits: 1 });
const fmt2 = (v: number) => v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (v: number | undefined, fb: number) => (typeof v === "number" && Number.isFinite(v) ? v : fb);

function SliderRow({
  label, value, min, max, step = 1, unit, onChange,
}: {
  label: string; value: number; min: number; max: number; step?: number; unit: string; onChange: (v: number) => void;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 1 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "#334155" }}>
        <span>{label}</span>
        <strong style={{ color: "#0f172a" }}>{value.toLocaleString("de-DE", { maximumFractionDigits: 2 })} {unit}</strong>
      </div>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", height: 14, margin: 0, accentColor: "#2563eb", cursor: "pointer" }} />
    </div>
  );
}

function MagicalTriangleRadar({ scores }: { scores: { climate: number; security: number; economy: number } }) {
  const cx = 130;
  const cy = 118;
  const rMax = 80;
  const pt = (deg: number, pct: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    const r = (Math.max(0, Math.min(100, pct)) / 100) * rMax;
    return String(cx + r * Math.cos(rad)) + "," + String(cy + r * Math.sin(rad));
  };
  return (
    <svg viewBox="0 0 260 215" style={{ width: "100%", maxHeight: 195 }}>
      {[33, 66, 100].map((lvl) => (
        <polygon key={lvl} points={[pt(0, lvl), pt(120, lvl), pt(240, lvl)].join(" ")} fill="none" stroke="#e2e8f0" />
      ))}
      <polygon points={[pt(0, 80), pt(120, 95), pt(240, 75)].join(" ")} fill="none" stroke="#94a3b8" strokeDasharray="4 3" strokeWidth={1.5} />
      <polygon points={[pt(0, scores.climate), pt(120, scores.security), pt(240, scores.economy)].join(" ")}
        fill="rgba(37, 99, 235, 0.22)" stroke="#2563eb" strokeWidth={2.4} />
      <text x={cx} y={20} textAnchor="middle" fontSize={11} fontWeight={700} fill="#166534">Klimaziele ({scores.climate})</text>
      <text x={248} y={190} textAnchor="end" fontSize={11} fontWeight={700} fill="#0369a1">Versorgung ({scores.security})</text>
      <text x={12} y={190} textAnchor="start" fontSize={11} fontWeight={700} fill="#7c3aed">Wirtschaft ({scores.economy})</text>
    </svg>
  );
}

export default function ScenarioStudioView({
  engineUrl,
  scenarios,
  activeScenarioId,
  onSelectScenario,
  onScenarioSaved,
  onScenarioDeleted,
}: Props) {
  const activeRecord = scenarios.find((s) => s.params.scenario_id === activeScenarioId) ?? scenarios[0];
  const [draft, setDraft] = useState<ScenarioParams | null>(activeRecord ? activeRecord.params : null);
  const [liveResult, setLiveResult] = useState<ScenarioResult | null>(activeRecord ? activeRecord.result : null);
  const [studyTargets, setStudyTargets] = useState<StudyTargetPkg[]>([]);
  const [costCatalog, setCostCatalog] = useState<StorageCostCatalog | null>(null);
  const [csvNote, setCsvNote] = useState<string>("");
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch(engineUrl + "/ms4/scenarios")
      .then((r) => r.json())
      .then((d) => setStudyTargets(d.scenarios || []))
      .catch(() => setStudyTargets([]));
    fetchStorageCostCatalog(engineUrl)
      .then((cat) => setCostCatalog(cat))
      .catch(() => setCostCatalog(null));
  }, [engineUrl]);

  useEffect(() => {
    if (activeRecord) {
      setDraft({ ...activeRecord.params });
      setLiveResult(activeRecord.result);
      setIsDirty(false);
    }
  }, [activeRecord?.params.scenario_id, activeRecord]);

  if (!draft || !liveResult) {
    return <div style={{ padding: 24 }}>Lade Szenarien aus DuckDB …</div>;
  }

  const update = <K extends keyof ScenarioParams>(key: K, val: ScenarioParams[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: val } : prev));
    setIsDirty(true);
  };

  // Zieljahr-Wechsel laedt automatisch das hinterlegte Standard-Verhaeltnis aus costs_<Jahr>.csv!
  const handleTargetYearChange = (yr: number) => {
    const cYear = snapToCostYear(yr);
    const defaultUtil = costCatalog?.data[String(cYear)]?.defaultUtilitySharePct ?? (cYear >= 2045 ? 70.0 : 45.0);
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            target_year: yr,
            utility_battery_share_pct: defaultUtil,
            home_battery_share_pct: Math.round((100 - defaultUtil) * 10) / 10,
          }
        : prev
    );
    setIsDirty(true);
  };

  const handleUtilityChange = (val: number) => {
    const u = Math.round(Math.max(0, Math.min(100, val)) * 10) / 10;
    setDraft((prev) => (prev ? { ...prev, utility_battery_share_pct: u, home_battery_share_pct: Math.round((100 - u) * 10) / 10 } : prev));
    setIsDirty(true);
  };

  const handleHomeChange = (val: number) => {
    const h = Math.round(Math.max(0, Math.min(100, val)) * 10) / 10;
    setDraft((prev) => (prev ? { ...prev, home_battery_share_pct: h, utility_battery_share_pct: Math.round((100 - h) * 10) / 10 } : prev));
    setIsDirty(true);
  };

  const handleWriteMixToCsv = async () => {
    const cYear = snapToCostYear(draft.target_year);
    const utilPct = num(draft.utility_battery_share_pct, 45);
    setCsvNote("Schreibe Batterie-Mix in costs_" + String(cYear) + "_software_speicher.csv …");
    try {
      const res = await fetch(engineUrl + "/storage-costs/update-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year: cYear, utility_share_pct: utilPct }),
      });
      const info = await res.json();
      if (info.status === "ok") {
        setCsvNote("CSV aktualisiert: " + String(info.updated_in_raw || info.exported_to));
      }
    } catch (e) {
      setCsvNote("Fehler beim CSV-Schreiben: " + String(e));
    }
  };

  const applyStudyTarget = (pkg: StudyTargetPkg) => {
    handleTargetYearChange(pkg.target_year);
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            pv_gw: Math.round(pkg.p_inst_neu_mw.pv / 1000),
            wind_onshore_gw: Math.round(pkg.p_inst_neu_mw.wind_onshore / 1000),
            wind_offshore_gw: Math.round(pkg.p_inst_neu_mw.wind_offshore / 1000),
          }
        : prev
    );
    setIsDirty(true);
  };

  const handleClone = () => {
    setDraft({ ...draft, scenario_id: "custom-" + String(Date.now()).slice(-6), name: draft.name + " (Variante)", is_preset: false });
    setIsDirty(true);
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload: ScenarioParams = draft.is_preset
        ? { ...draft, scenario_id: "custom-" + String(Date.now()).slice(-6), name: draft.name + " (Eigene Variante)", is_preset: false }
        : draft;
      const res = await fetch(engineUrl + "/scenarios/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const saved: ScenarioRecord = await res.json();
      setDraft(saved.params);
      setLiveResult(saved.result);
      setIsDirty(false);
      onScenarioSaved(saved);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (draft.is_preset) return;
    await fetch(engineUrl + "/scenarios/" + draft.scenario_id, { method: "DELETE" });
    onScenarioDeleted(draft.scenario_id);
  };

  const cYear = snapToCostYear(draft.target_year);
  const costRec = costCatalog?.data[String(cYear)] ?? FALLBACK_COST_REC;
  const utilShare = num(draft.utility_battery_share_pct, costRec.defaultUtilitySharePct);
  const homeShare = num(draft.home_battery_share_pct, Math.round((100 - utilShare) * 10) / 10);
  const batMix = computeBatteryMix(costRec, utilShare);

  const estDemand = draft.base_demand_twh + draft.ev_millions * 2.6 + draft.heat_pumps_millions * 4.5 + draft.electrolysis_twh;
  const r = liveResult;
  const isAi = draft.scenario_id.startsWith("ki-");

  return (
    <div style={{ padding: "12px 20px", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", gap: 10, fontFamily: FONT, color: "#0f172a", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <h2 style={{ margin: 0, fontSize: 17 }}>Szenario-Studio</h2>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <select
            value={draft.scenario_id}
            onChange={(e) => onSelectScenario(e.target.value)}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #93c5fd", background: "#eff6ff", fontWeight: 700, fontSize: 12, maxWidth: 360 }}
          >
            {!scenarios.some((s) => s.params.scenario_id === draft.scenario_id) && (
              <option value={draft.scenario_id}>{draft.name} (ungespeichert)</option>
            )}
            {scenarios.map((s) => (
              <option key={s.params.scenario_id} value={s.params.scenario_id}>
                {s.params.is_preset ? "Vorlage: " : s.params.scenario_id.startsWith("ki-") ? "KI: " : "Eigenes: "}
                {s.params.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={handleClone} style={BTN}>+ Als Variante abzweigen</button>
          {!draft.is_preset && (
            <button type="button" onClick={handleDelete} style={{ ...BTN, borderColor: "#fecaca", background: "#fef2f2", color: "#dc2626" }}>Löschen</button>
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            style={{ ...BTN, border: "none", background: isDirty ? "#2563eb" : "#0f172a", color: "#fff" }}
          >
            {saving ? "Simuliere …" : isDirty ? "▶ Simulieren & speichern" : "✓ Gespeichert"}
          </button>
        </div>
      </div>

      {csvNote && (
        <div style={{ background: "#dcfce7", color: "#166534", padding: "4px 12px", borderRadius: 6, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
          {csvNote}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD, background: r.ee_share_pct >= 80 ? "#f0fdf4" : "#eff6ff", borderColor: r.ee_share_pct >= 80 ? "#bbf7d0" : "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#475569" }}>EE-Anteil</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: r.ee_share_pct >= 80 ? "#16a34a" : "#1d4ed8" }}>{fmt1(r.ee_share_pct)} %</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Abregelung {fmt1(r.curtailment_twh)} TWh</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Versorgungssicherheit</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: r.lol_hours === 0 ? "#16a34a" : "#dc2626" }}>
            {r.lol_hours === 0 ? "100 % gedeckt" : fmt1(r.lol_hours) + " h Lücke"}
          </div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Max. Defizit {fmt1(r.max_dunkelflaute_twh)} TWh</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Gesamtverbrauch</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{fmt1(r.total_demand_twh)} TWh</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Entwurf: {fmt1(estDemand)} TWh</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Reserve-Einsatz</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#ea580c" }}>{fmt1(r.peak_backup_gw)} GW</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>{fmt1(r.backup_twh)} TWh im Jahr</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Gesamtkosten (CAPEX + OPEX)</div>
          <div style={{ fontSize: 20, fontWeight: 800 }}>{fmt1(r.total_cost_bn)} Mrd. €</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>{fmt1(r.cost_eur_per_mwh)} €/MWh</div>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "1.38fr 0.62fr", gap: 10, overflow: "hidden" }}>
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingRight: 4 }}>
          <div style={{ ...CARD, display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 10 }}>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Name
              <input type="text" value={draft.name} onChange={(e) => update("name", e.target.value)}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 600, boxSizing: "border-box" }} />
            </label>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Zieljahr
              <select value={draft.target_year} onChange={(e) => handleTargetYearChange(Number(e.target.value))}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                {[2025, 2030, 2035, 2040, 2045, 2050].map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Wetterjahr
              <select value={draft.weather_year} onChange={(e) => update("weather_year", Number(e.target.value))}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                {[2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025].map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>1. Verbrauch &amp; Sektorkopplung</strong>
              <SliderRow label="Grundverbrauch" value={draft.base_demand_twh} min={420} max={620} step={5} unit="TWh" onChange={(v) => update("base_demand_twh", v)} />
              <SliderRow label="Elektroautos" value={draft.ev_millions} min={1} max={42} step={0.5} unit="Mio." onChange={(v) => update("ev_millions", v)} />
              <SliderRow label="Wärmepumpen" value={draft.heat_pumps_millions} min={1} max={18} step={0.5} unit="Mio." onChange={(v) => update("heat_pumps_millions", v)} />
              <SliderRow label="Elektrolyse / Industrie-H2" value={draft.electrolysis_twh} min={0} max={250} step={5} unit="TWh" onChange={(v) => update("electrolysis_twh", v)} />
            </div>

            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                <strong style={{ fontSize: 12.5 }}>2. Erneuerbare Energien</strong>
              </div>
              <SliderRow label="Photovoltaik" value={draft.pv_gw} min={80} max={500} step={1} unit="GW" onChange={(v) => update("pv_gw", v)} />
              <SliderRow label="Wind Onshore" value={draft.wind_onshore_gw} min={60} max={220} step={1} unit="GW" onChange={(v) => update("wind_onshore_gw", v)} />
              <SliderRow label="Wind Offshore" value={draft.wind_offshore_gw} min={8} max={90} step={1} unit="GW" onChange={(v) => update("wind_offshore_gw", v)} />
              <SliderRow label="Biomasse" value={draft.biomass_gw} min={4} max={16} step={0.5} unit="GW" onChange={(v) => update("biomass_gw", v)} />
              <SliderRow label="Wasserkraft" value={draft.hydro_gw} min={3} max={8} step={0.1} unit="GW" onChange={(v) => update("hydro_gw", v)} />
            </div>
          </div>

          {/* Gekoppelter Batterie-Mix-Regler + CSV-Rueckschreibung */}
          <div style={{ ...CARD, background: "#f8fafc", borderColor: "#cbd5e1", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 12.5 }}>Batterie-Mix (Groß ↔ Heim = 100 %) {cYear}</strong>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <SliderRow label="Anteil Großbatterien (utility)" value={utilShare} min={0} max={100} step={0.5} unit="%" onChange={handleUtilityChange} />
              <SliderRow label="Anteil Heimspeicher (home)" value={homeShare} min={0} max={100} step={0.5} unit="%" onChange={handleHomeChange} />
            </div>
            <div style={{ fontSize: 11, color: "#475569", display: "flex", justifyContent: "space-between" }}>
              <span>Mix CAPEX: <strong>{fmt2(batMix.invPowerEurKw)} €/kW · {fmt2(batMix.invEnergyEurKwh)} €/kWh</strong></span>
              <span>RTE: <strong>{fmt1(batMix.etaRteAc * 100)} %</strong></span>
            </div>
          </div>

          {/* Kurzzeitspeicher & Langzeitspeicher nebeneinander */}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>3. Kurzzeitspeicher (Batterie &amp; PHS)</strong>
              <SliderRow label="Batterieleistung gesamt" value={draft.battery_power_gw} min={0} max={200} step={5} unit="GW" onChange={(v) => update("battery_power_gw", v)} />
              <SliderRow label="Batteriekapazität gesamt" value={draft.battery_gwh} min={0} max={600} step={10} unit="GWh" onChange={(v) => update("battery_gwh", v)} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <SliderRow label="Start-SoC" value={num(draft.battery_init_soc_pct, 50)} min={0} max={100} step={5} unit="%" onChange={(v) => update("battery_init_soc_pct", v)} />
                <SliderRow label="Min-SoC (DoD)" value={num(draft.battery_min_soc_pct, 10)} min={0} max={30} step={5} unit="%" onChange={(v) => update("battery_min_soc_pct", v)} />
                <SliderRow label="PHS-Leistung" value={num(draft.phs_power_gw, 6.5)} min={0} max={20} step={0.5} unit="GW" onChange={(v) => update("phs_power_gw", v)} />
                <SliderRow label="PHS-Kapazität" value={num(draft.phs_cap_gwh, 40)} min={0} max={100} step={5} unit="GWh" onChange={(v) => update("phs_cap_gwh", v)} />
              </div>
            </div>

            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>4. Langzeitspeicher (H2 &amp; GuD-Backup)</strong>
              <SliderRow label="Elektrolyse-Leistung" value={num(draft.electrolyzer_gw, draft.seasonal_power_gw)} min={0} max={100} step={2} unit="GW" onChange={(v) => update("electrolyzer_gw", v)} />
              <SliderRow label="H2-Kavernenkapazität" value={draft.seasonal_h2_twh} min={0} max={100} step={1} unit="TWh" onChange={(v) => update("seasonal_h2_twh", v)} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <SliderRow label="H2-Start 1. Jan" value={num(draft.h2_init_soc_pct, 65)} min={0} max={100} step={5} unit="%" onChange={(v) => update("h2_init_soc_pct", v)} />
                <SliderRow label="H2-GuD Leistung" value={draft.reserve_gw} min={0} max={120} step={2} unit="GW" onChange={(v) => update("reserve_gw", v)} />
              </div>
            </div>
          </div>

          {/* Flexibilisierung (DSM) & WACC */}
          <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
            <strong style={{ fontSize: 12.5 }}>5. Flexibilisierung (DSM) &amp; WACC</strong>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10 }}>
              <SliderRow label="Sektorkopplung" value={num(draft.sector_coupling_share_pct, 24)} min={5} max={65} step={1} unit="%" onChange={(v) => update("sector_coupling_share_pct", v)} />
              <SliderRow label="DSM-Anteil" value={num(draft.dsm_share_pct, 30)} min={0} max={90} step={5} unit="%" onChange={(v) => update("dsm_share_pct", v)} />
              <SliderRow label="DSM-Fenster" value={num(draft.dsm_window_hours, 24)} min={1} max={24} step={1} unit="h" onChange={(v) => update("dsm_window_hours", v)} />
              <SliderRow label="Rebound-Faktor" value={num(draft.dsm_rebound_factor, 1.0)} min={1.0} max={1.2} step={0.01} unit="" onChange={(v) => update("dsm_rebound_factor", v)} />
              <SliderRow label="WACC Zinssatz" value={num(draft.wacc_pct, 6.0)} min={1} max={12} step={0.5} unit="%" onChange={(v) => update("wacc_pct", v)} />
            </div>
          </div>

          <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 5 }}>
            <strong style={{ fontSize: 12.5 }}>
              6. Begründung {isAi && <span style={{ fontSize: 11, color: "#7c3aed" }}>(vom KI-Assistenten erstellt)</span>}
            </strong>
            <textarea
              rows={2}
              value={draft.justification}
              onChange={(e) => update("justification", e.target.value)}
              placeholder="Studienbezug & Annahmen …"
              style={{ width: "100%", padding: 8, borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12, fontFamily: FONT, boxSizing: "border-box", resize: "vertical" }}
            />
          </div>
        </div>

        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={CARD}>
            <strong style={{ fontSize: 12.5 }}>Magisches Dreieck</strong>
            <MagicalTriangleRadar scores={r.triangle_scores} />
            <div style={{ fontSize: 10.5, color: "#64748b", textAlign: "center" }}>Blau = Szenario · Grau = Zielkorridor</div>
          </div>

          <div style={{ ...CARD, fontSize: 12, display: "grid", gap: 5, color: "#334155" }}>
            <strong style={{ fontSize: 12.5, color: "#0f172a" }}>Jahresbilanz</strong>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Photovoltaik</span><strong>{fmt1(r.generation_split_twh.pv)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Wind Onshore</span><strong>{fmt1(r.generation_split_twh.wind_onshore)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Wind Offshore</span><strong>{fmt1(r.generation_split_twh.wind_offshore)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Biomasse &amp; Wasser</span><strong>{fmt1(r.generation_split_twh.bio_hydro)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Aus Speichern</span><strong>{fmt1(r.storage_supplied_twh)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #e2e8f0", paddingTop: 5 }}>
              <span>CAPEX / OPEX</span><strong>{fmt1(r.capex_bn)} / {fmt1(r.opex_bn)} Mrd. €</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
