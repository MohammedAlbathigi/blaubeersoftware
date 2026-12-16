import { useEffect, useState, type CSSProperties } from "react";
import { FONT } from "../baseline-analysis/smardDataModel";
import {
  annuityFactor,
  computeBatteryMix,
  fetchStorageCostCatalog,
  snapToCostYear,
  type StorageCostCatalog,
} from "../dunkelflaute/dunkelflauteModel";

type VerbrauchSzenario = "Min" | "Mittel" | "Max";

type VerbrauchKennzahlen = {
  zieljahr: number;
  basisjahr: number;
  szenario: VerbrauchSzenario;
  intervalle: number;
  gesamt_twh: number;
  ev_anteil: number;
  flex_anteil: number;
  lastspitze_gw: number;
  zeitstempel_geprueft: boolean;
  wp_verfuegbar?: boolean;
  wp_twh?: number | null;
  wp_lastspitze_gw?: number | null;
  wp_anteil?: number | null;
  wp_profiljahr?: number | null;
  wp_zeitstempel_geprueft?: boolean;
  wp_anzahl?: number | null;
  wp_waermebedarf_kwh_pro_wp?: number | null;
  wp_jaz?: number | null;
  rest_ohne_wp_twh?: number | null;
  ev_max_anteil_mit_wp?: number | null;
};

export type ScenarioParams = {
  scenario_id: string;
  name: string;
  target_year: number;
  weather_year: number;
  is_preset: boolean;
  justification: string;
  verbrauch_szenario?: VerbrauchSzenario | null;
  verbrauch_basisjahr?: number | null;
  verbrauch_ev_anteil?: number | null;
  verbrauch_flex_anteil?: number | null;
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
  verbrauch?: VerbrauchKennzahlen & { modus: "csv"; dsm_aktiv: boolean };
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
  triangle_scores?: { climate: number; security: number; economy: number };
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

const CARD: CSSProperties = { background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 10, padding: "10px 14px" };
const BTN: CSSProperties = { padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", fontWeight: 600, fontFamily: FONT };
const fmt1 = (v: number) => v.toLocaleString("de-DE", { maximumFractionDigits: 1 });
const fmt2 = (v: number) => v.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmt0 = (v: number) => v.toLocaleString("de-DE", { maximumFractionDigits: 0 });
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
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", height: 14, margin: 0, accentColor: "#2563eb", cursor: "pointer" }}
      />
    </div>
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
  const [weatherYears, setWeatherYears] = useState<number[]>([2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025]);
  const [costCatalog, setCostCatalog] = useState<StorageCostCatalog | null>(null);
  const [costError, setCostError] = useState<string>("");
  const [csvNote, setCsvNote] = useState<string>("");
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [weatherYearsConfirmed, setWeatherYearsConfirmed] = useState(false);
  const [verbrauchData, setVerbrauchData] = useState<{ year: number; rows: VerbrauchKennzahlen[] } | null>(null);
  const [verbrauchError, setVerbrauchError] = useState("");
  const [verbrauchLoading, setVerbrauchLoading] = useState(false);
  const csvMode = draft?.verbrauch_szenario != null;
  const csvTarget = csvMode ? draft?.target_year : undefined;

  // Load the checked annual values and default EV fractions from the Python service.
  // No separate demand scaling or duplicate annual target table in the renderer.
  useEffect(() => {
    setVerbrauchData(null);
    setVerbrauchError("");
    if (csvTarget === undefined) {
      setVerbrauchLoading(false);
      return;
    }
    const controller = new AbortController();
    setVerbrauchLoading(true);
    fetch(engineUrl + "/verbrauch/validierung?zieljahr=" + csvTarget, { signal: controller.signal })
      .then(async (res) => {
        const data = await res.json();
        if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "HTTP " + res.status);
        if (data.zieljahr !== csvTarget || !Array.isArray(data.szenarien) || data.szenarien.length !== 33) {
          throw new Error("33 Verbrauchsszenarien erwartet.");
        }
        if (!controller.signal.aborted) setVerbrauchData({ year: csvTarget, rows: data.szenarien });
      })
      .catch((err) => { if (!controller.signal.aborted) setVerbrauchError(String(err)); })
      .finally(() => { if (!controller.signal.aborted) setVerbrauchLoading(false); });
    return () => controller.abort();
  }, [engineUrl, csvTarget]);

  useEffect(() => {
    fetch(engineUrl + "/ms4/evaluate?scenario_id=mittel_2030")
      .then((r) => r.json())
      .then((d) => {
        if (d.scenarios) setStudyTargets(d.scenarios);
        if (Array.isArray(d.available_weather_years) && d.available_weather_years.length) {
          setWeatherYears(d.available_weather_years);
          setWeatherYearsConfirmed(true);
        }
      })
      .catch(() => {});

    fetchStorageCostCatalog(engineUrl)
      .then((cat) => setCostCatalog(cat))
      .catch((err) => setCostError(String(err)));
  }, [engineUrl]);

  useEffect(() => {
    if (activeRecord) {
      setDraft({ ...activeRecord.params });
      setLiveResult(activeRecord.result);
      setIsDirty(false);
      setSaveError("");
    }
  }, [activeRecord?.params.scenario_id, activeRecord]);

  if (costError) {
    return <div style={{ padding: 24, color: "#dc2626", fontWeight: 600 }}>Kostendatei-Fehler: {costError}</div>;
  }
  if (!draft || !liveResult || !costCatalog) {
    return <div style={{ padding: 24 }}>Lade Szenarien &amp; Original-Kostendateien (costs_*.csv) …</div>;
  }

  const availableCostYears = costCatalog.years;
  const cYear = snapToCostYear(draft.target_year, availableCostYears);
  const costRec = costCatalog.data[String(cYear)];
  const csvCostYears = availableCostYears.filter((y) => y === 2030 || y === 2045);
  const csvWeatherYears = weatherYears.filter((y) => y >= 2015 && y <= 2025);
  const basisYear = draft.verbrauch_basisjahr ?? draft.weather_year;
  const csvKennzahlen = csvMode && verbrauchData?.year === draft.target_year
    ? verbrauchData.rows.find((row) => row.basisjahr === basisYear && row.szenario === draft.verbrauch_szenario)
    : undefined;
  const evShare = draft.verbrauch_ev_anteil ?? csvKennzahlen?.ev_anteil;
  const flexShare = draft.verbrauch_flex_anteil ?? csvKennzahlen?.flex_anteil;
  const wpAvailable = csvKennzahlen?.wp_verfuegbar === true
    && typeof csvKennzahlen.wp_twh === "number" && Number.isFinite(csvKennzahlen.wp_twh)
    && typeof csvKennzahlen.wp_lastspitze_gw === "number" && Number.isFinite(csvKennzahlen.wp_lastspitze_gw)
    && typeof csvKennzahlen.ev_max_anteil_mit_wp === "number" && Number.isFinite(csvKennzahlen.ev_max_anteil_mit_wp)
    && typeof csvKennzahlen.wp_anzahl === "number" && Number.isFinite(csvKennzahlen.wp_anzahl)
    && typeof csvKennzahlen.wp_waermebedarf_kwh_pro_wp === "number" && Number.isFinite(csvKennzahlen.wp_waermebedarf_kwh_pro_wp)
    && typeof csvKennzahlen.wp_jaz === "number" && csvKennzahlen.wp_jaz > 0
    && csvKennzahlen.wp_profiljahr === basisYear && csvKennzahlen.wp_zeitstempel_geprueft === true;
  const wpTwh = wpAvailable ? csvKennzahlen!.wp_twh! : undefined;
  const maxEvShare = wpAvailable ? Math.max(0, Math.min(1, csvKennzahlen!.ev_max_anteil_mit_wp!)) : 1;
  const evTooHigh = evShare !== undefined && evShare > maxEvShare + 1e-10;
  const csvReady = !!csvKennzahlen && !verbrauchLoading && !verbrauchError
    && weatherYearsConfirmed && csvWeatherYears.includes(basisYear)
    && basisYear === draft.weather_year && csvCostYears.includes(draft.target_year)
    && evShare !== undefined && Number.isFinite(evShare) && evShare >= 0 && evShare <= 1
    && flexShare !== undefined && Number.isFinite(flexShare) && flexShare >= 0 && flexShare <= 1
    && !evTooHigh && (csvKennzahlen.wp_verfuegbar !== true || wpAvailable);
  const csvEvTwh = csvKennzahlen && evShare !== undefined ? csvKennzahlen.gesamt_twh * evShare : undefined;
  const selectableStudyTargets = csvMode
    ? studyTargets.filter((st) => st.target_year === draft.target_year)
    : studyTargets;

  const update = <K extends keyof ScenarioParams>(key: K, val: ScenarioParams[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: val } : prev));
    setIsDirty(true);
  };

  const handleVerbrauchModeChange = (mode: string) => {
    setSaveError("");
    if (mode === "legacy") {
      setDraft((prev) => prev ? { ...prev, verbrauch_szenario: null, verbrauch_basisjahr: null,
        verbrauch_ev_anteil: null, verbrauch_flex_anteil: null } : prev);
    } else {
      const yr = csvCostYears.includes(draft.target_year) ? draft.target_year : csvCostYears[0];
      if (yr === undefined) return;
      const basis = csvWeatherYears.includes(draft.weather_year) ? draft.weather_year : (csvWeatherYears[0] ?? 2025);
      const util = costCatalog.data[String(yr)].defaultUtilitySharePct;
      setDraft((prev) => prev ? {
        ...prev, target_year: yr, weather_year: basis, verbrauch_basisjahr: basis,
        verbrauch_szenario: "Mittel", verbrauch_ev_anteil: null, verbrauch_flex_anteil: null,
        ...(yr !== prev.target_year ? { utility_battery_share_pct: util,
          home_battery_share_pct: Math.round((100 - util) * 10) / 10 } : {}),
      } : prev);
    }
    setIsDirty(true);
  };

  const handleWeatherYearChange = (yr: number) => {
    setDraft((prev) => prev ? { ...prev, weather_year: yr,
      ...(csvMode ? { verbrauch_basisjahr: yr } : {}) } : prev);
    setIsDirty(true);
  };

  const handleVerbrauchSzenarioChange = (scenario: VerbrauchSzenario) => {
    setDraft((prev) => prev ? { ...prev, verbrauch_szenario: scenario,
      verbrauch_ev_anteil: null, verbrauch_flex_anteil: null } : prev);
    setIsDirty(true);
  };

  const handleTargetYearChange = (yr: number) => {
    const defaultUtil = costCatalog.data[String(yr)].defaultUtilitySharePct;
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            target_year: yr,
            ...(csvMode ? { verbrauch_ev_anteil: null, verbrauch_flex_anteil: null } : {}),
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
    const utilPct = num(draft.utility_battery_share_pct, costRec.defaultUtilitySharePct);
    setCsvNote("Schreibe Batterie-Mix in " + costRec.csvFile + " …");
    try {
      const res = await fetch(engineUrl + "/storage-costs/update-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ year: cYear, utility_share_pct: utilPct }),
      });
      const info = await res.json();
      if (info.status === "ok") {
        setCostCatalog(await fetchStorageCostCatalog(engineUrl));
        setCsvNote("CSV aktualisiert: " + String(info.updated_in_raw || info.exported_to));
      }
    } catch (e) {
      setCsvNote("Fehler beim CSV-Schreiben: " + String(e));
    }
  };

  const applyStudyTarget = (pkg: StudyTargetPkg) => {
    const validYr = snapToCostYear(pkg.target_year, availableCostYears);
    const defaultUtil = costCatalog.data[String(validYr)].defaultUtilitySharePct;
    setDraft((prev) =>
      prev
        ? {
            ...prev,
            target_year: validYr,
            utility_battery_share_pct: defaultUtil,
            home_battery_share_pct: Math.round((100 - defaultUtil) * 10) / 10,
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
    if (csvMode && !csvReady) return;
    setSaveError("");
    setSaving(true);
    try {
      const payload: ScenarioParams = {
        ...(draft.is_preset
          ? { ...draft, scenario_id: "custom-" + String(Date.now()).slice(-6), name: draft.name + " (Eigene Variante)", is_preset: false }
          : draft),
        target_year: cYear,
      };
      const res = await fetch(engineUrl + "/scenarios/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(typeof body?.detail === "string" ? body.detail : "Simulation fehlgeschlagen (HTTP " + res.status + ").");
      }
      const saved: ScenarioRecord = await res.json();
      if (!saved.params || !saved.result) throw new Error("Ungültige Simulationsantwort.");
      setDraft(saved.params);
      setLiveResult(saved.result);
      setIsDirty(false);
      onScenarioSaved(saved);
    } catch (err) {
      setSaveError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (draft.is_preset) return;
    await fetch(engineUrl + "/scenarios/" + draft.scenario_id, { method: "DELETE" });
    onScenarioDeleted(draft.scenario_id);
  };

  // Live-Berechnung der 5 vorhandenen Speicherkosten-Komponenten direkt aus costs_<Jahr>_software_speicher.csv
  const utilShare = num(draft.utility_battery_share_pct, costRec.defaultUtilitySharePct);
  const homeShare = num(draft.home_battery_share_pct, Math.round((100 - utilShare) * 10) / 10);
  const batMix = computeBatteryMix(costRec, utilShare);
  const wacc = num(draft.wacc_pct, 6.0);
  const phsT = costRec.technologies.PHS;
  const ptgT = costRec.technologies.electrolysis;
  const cavT = costRec.technologies["hydrogen storage underground"];
  const gudT = costRec.technologies.hydrogen_reconversion_CCGT;

  const batCostMio =
    (draft.battery_power_gw * 1e6 * batMix.invPowerEurKw * (annuityFactor(wacc, batMix.lifetimePowerY) + batMix.fomPct / 100) +
      draft.battery_gwh * 1e6 * batMix.invEnergyEurKwh * annuityFactor(wacc, batMix.lifetimeEnergyY)) / 1e6;
  const phsCostMio =
    (num(draft.phs_power_gw, 6.5) * 1e6 * phsT.investment * (annuityFactor(wacc, phsT.lifetime) + phsT.FOM / 100)) / 1e6;
  const ptgCostMio =
    (num(draft.electrolyzer_gw, draft.seasonal_power_gw) * 1e6 * ptgT.investment * (annuityFactor(wacc, ptgT.lifetime) + ptgT.FOM / 100)) / 1e6;
  const cavCostMio =
    (draft.seasonal_h2_twh * 1e9 * cavT.investment * (annuityFactor(wacc, cavT.lifetime) + cavT.FOM / 100)) / 1e6;
  const gudCostMio =
    (draft.reserve_gw * 1e6 * gudT.investment * (annuityFactor(wacc, gudT.lifetime) + gudT.FOM / 100)) / 1e6;
  const liveStorageBn = (batCostMio + phsCostMio + ptgCostMio + cavCostMio + gudCostMio) / 1000;

  const estDemand = csvMode ? csvKennzahlen?.gesamt_twh
    : draft.base_demand_twh + draft.ev_millions * 2.6 + draft.heat_pumps_millions * 4.5 + draft.electrolysis_twh;
  const r = liveResult;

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
                {s.params.is_preset ? "Vorlage: " : "Szenario: "}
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
            disabled={saving || (csvMode && !csvReady)}
            style={{ ...BTN, border: "none", background: isDirty ? "#2563eb" : "#0f172a", color: "#fff" }}
          >
            {saving ? "Simuliere …" : isDirty ? "▶ Simulieren & speichern" : "✓ Gespeichert"}
          </button>
        </div>
      </div>

      {saveError && (
        <div role="alert" style={{ color: "#b91c1c", fontSize: 12, flexShrink: 0 }}>{saveError}</div>
      )}
      {csvMode && isDirty && (
        <div style={{ color: "#475569", fontSize: 11.5, flexShrink: 0 }}>Ergebnisse oben: letzte gespeicherte Simulation. Entwurfswerte unten werden erst durch „Simulieren &amp; speichern“ übernommen.</div>
      )}
      {csvNote && (
        <div style={{ background: "#dcfce7", color: "#166534", padding: "4px 12px", borderRadius: 6, fontSize: 11.5, fontWeight: 600, flexShrink: 0 }}>
          {csvNote}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...CARD, background: r.ee_share_pct >= 80 ? "#f0fdf4" : "#eff6ff", borderColor: r.ee_share_pct >= 80 ? "#bbf7d0" : "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#475569" }}>Nutzbarer EE-Anteil</div>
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
          <div style={{ fontSize: 11, color: "#64748b" }}>Entwurf: {estDemand === undefined ? "–" : fmt1(estDemand) + " TWh"}</div>
        </div>
        <div style={CARD}>
          <div style={{ fontSize: 11, color: "#475569" }}>Ungedeckte Spitze</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: r.peak_backup_gw > 0 ? "#ea580c" : "#16a34a" }}>{fmt1(r.peak_backup_gw)} GW</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>{fmt1(r.backup_twh)} TWh Restdefizit</div>
        </div>
        <div style={{ ...CARD, background: "#f5f3ff", borderColor: "#ddd6fe" }}>
          <div style={{ fontSize: 11, color: "#6d28d9" }}>Speicherkosten ({cYear} CSV)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#5b21b6" }}>{fmt2(liveStorageBn)} Mrd. €/a</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Live aus {costRec.csvFile}</div>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: "grid", gridTemplateColumns: "1.38fr 0.62fr", gap: 10, overflow: "hidden" }}>
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10, paddingRight: 4 }}>
          <div style={{ ...CARD, display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 10 }}>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Name
              <input
                type="text"
                value={draft.name}
                onChange={(e) => update("name", e.target.value)}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 600, boxSizing: "border-box" }}
              />
            </label>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              Zieljahr (Kosten-CSV)
              <select
                value={cYear}
                onChange={(e) => handleTargetYearChange(Number(e.target.value))}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
              >
                {(csvMode ? csvCostYears : availableCostYears).map((y) => (
                  <option key={y} value={y}>{y} ({costCatalog.data[String(y)].csvFile})</option>
                ))}
              </select>
            </label>
            <label style={{ fontSize: 11.5, color: "#475569" }}>
              {csvMode ? "Wetter-/Verbrauchsbasisjahr" : "Wetterjahr"}
              <select
                value={draft.weather_year}
                onChange={(e) => handleWeatherYearChange(Number(e.target.value))}
                style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}
              >
                {(csvMode ? csvWeatherYears : weatherYears).map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </label>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <strong style={{ fontSize: 12.5 }}>1. Verbrauch &amp; Sektorkopplung</strong>
              <label style={{ fontSize: 11.5, color: "#475569" }}>
                Verbrauchsmodell
                <select value={csvMode ? "csv" : "legacy"} onChange={(e) => handleVerbrauchModeChange(e.target.value)}
                  style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                  <option value="legacy">Bisheriges Modell</option>
                  <option value="csv" disabled={!csvCostYears.length}>Studienbasierte CSV-Zeitreihen</option>
                </select>
              </label>
              {csvMode ? (
                <>
                  <label style={{ fontSize: 11.5, color: "#475569" }}>
                    Verbrauchsszenario
                    <select value={draft.verbrauch_szenario ?? "Mittel"} onChange={(e) => handleVerbrauchSzenarioChange(e.target.value as VerbrauchSzenario)}
                      style={{ width: "100%", marginTop: 3, padding: "5px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                      <option value="Min">Min</option><option value="Mittel">Mittel</option><option value="Max">Max</option>
                    </select>
                  </label>
                  <div style={{ fontSize: 11.5, color: "#475569" }}>Basisjahr: {basisYear} · Zieljahr: {draft.target_year} · 15 Minuten</div>
                  {!weatherYearsConfirmed && <div style={{ fontSize: 11.5, color: "#b45309" }}>Verfügbare Wetterjahre noch nicht bestätigt. Gekoppelte Simulation erst nach Datenprüfung.</div>}
                  {weatherYearsConfirmed && !csvWeatherYears.includes(basisYear) && <div style={{ fontSize: 11.5, color: "#b45309" }}>Für dieses Basisjahr fehlen passende Erzeugungsdaten. Bitte ein verfügbares Wetterjahr wählen.</div>}
                  {verbrauchLoading && <div style={{ fontSize: 11.5 }}>Prüfe Verbrauchs-CSV …</div>}
                  {verbrauchError && <div role="alert" style={{ color: "#b91c1c", fontSize: 11.5 }}>{verbrauchError}</div>}
                  {csvKennzahlen && evShare !== undefined && flexShare !== undefined && csvEvTwh !== undefined && (
                    <>
                      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5 }}>
                        <strong>Gesamtverbrauch</strong><strong>{fmt2(csvKennzahlen.gesamt_twh)} TWh</strong>
                      </div>
                      <SliderRow label="EV-Anteil am Gesamtverbrauch" value={evShare * 100} min={0} max={Math.floor(maxEvShare * 10000 + 1e-8) / 100} step={0.01} unit="%" onChange={(v) => update("verbrauch_ev_anteil", v / 100)} />
                      {evTooHigh && <div role="alert" style={{ fontSize: 11.5, color: "#b91c1c" }}>EV-Anteil zu hoch für dieses WP-Profil. Maximum {fmt2(Math.floor(maxEvShare * 10000 + 1e-8) / 100)} %. EV-Anteil reduzieren oder CSV-Standardwerte laden.</div>}
                      <SliderRow label="Flexibler EV-Anteil" value={flexShare * 100} min={0} max={100} step={1} unit="%" onChange={(v) => update("verbrauch_flex_anteil", v / 100)} />
                      <button type="button" style={BTN} onClick={() => {
                        setDraft((prev) => prev ? { ...prev, verbrauch_ev_anteil: null, verbrauch_flex_anteil: null } : prev);
                        setIsDirty(true);
                      }}>EV-Standardwerte aus CSV</button>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, fontSize: 11.5 }}>
                        <span>EV: <strong>{fmt2(csvEvTwh)} TWh</strong></span>
                        <span>{wpAvailable ? "Rest ohne EV & WP" : "Rest inkl. WP"}: <strong>{evTooHigh ? "—" : fmt2(csvKennzahlen.gesamt_twh - csvEvTwh - (wpTwh ?? 0)) + " TWh"}</strong></span>
                        <span>EV flexibel: <strong>{fmt2(csvEvTwh * flexShare)} TWh</strong></span>
                        <span>EV unflexibel: <strong>{fmt2(csvEvTwh * (1 - flexShare))} TWh</strong></span>
                        <span>Lastspitze: <strong>{fmt2(csvKennzahlen.lastspitze_gw)} GW</strong></span>
                        <span>Intervalle: <strong>{fmt0(csvKennzahlen.intervalle)}</strong></span>
                      </div>
                      <div style={{ background: "#f5f3ff", border: "1px solid #ddd6fe", borderRadius: 8, padding: "8px 10px", display: "flex", flexDirection: "column", gap: 5 }}>
                        <strong style={{ color: "#6d28d9", fontSize: 12.5 }}>Wärmepumpen{wpAvailable ? " · TLP " + basisYear : ""}</strong>
                        {wpAvailable ? <>
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", fontSize: 12 }}>
                            <span>Jahresstromverbrauch</span><strong style={{ color: "#6d28d9", fontSize: 16 }}>{fmt2(wpTwh!)} TWh</strong>
                          </div>
                          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 5, fontSize: 11.5 }}>
                            <span>Anlagen: <strong>{fmt2(csvKennzahlen.wp_anzahl! / 1e6)} Mio.</strong></span>
                            <span>JAZ: <strong>{fmt2(csvKennzahlen.wp_jaz!)}</strong></span>
                            <span>Wärmebedarf: <strong>{fmt0(csvKennzahlen.wp_waermebedarf_kwh_pro_wp!)} kWh/a je WP</strong></span>
                            <span>WP-Lastspitze: <strong>{fmt2(csvKennzahlen.wp_lastspitze_gw!)} GW</strong></span>
                          </div>
                          <span style={{ fontSize: 11, color: "#5b21b6" }}>Parameter aus wp_parameter.csv. Temperaturprofil: DWD München-Stadt als regionale Referenz. {csvKennzahlen.wp_zeitstempel_geprueft ? "WP-UTC-Raster geprüft." : "WP-Zeitstempel noch nicht geprüft."}</span>
                        </> : <span style={{ fontSize: 11.5, color: "#475569" }}>{csvKennzahlen.wp_verfuegbar===true?"WP-Kennzahlen unvollständig. Bitte CSV-Daten prüfen.":"Kein separates WP-Profil für "+basisYear+". Wetterprofile nur für 2019 und 2025 vorhanden; Wärmepumpen bleiben im Restverbrauch enthalten."}</span>}
                      </div>
                      <div style={{ fontSize: 11, color: "#64748b" }}>Jahressumme und Anzahl geprüft. Ein Abgleich der Gesamtverbrauchs-Zeitachse erfolgt beim Simulieren.</div>
                    </>
                  )}
                  <div style={{ fontSize: 11, color: "#64748b" }}>EV und verfügbare WP-Profile sind Anteile des Gesamtverbrauchs. Industrie-H2 bleibt im Rest enthalten. Keine zusätzliche Addition oder Lastverschiebung im CSV-Modus.</div>
                </>
              ) : (
                <>
                  <SliderRow label="Grundverbrauch" value={draft.base_demand_twh} min={420} max={620} step={5} unit="TWh" onChange={(v) => update("base_demand_twh", v)} />
                  <SliderRow label="Elektroautos" value={draft.ev_millions} min={1} max={42} step={0.5} unit="Mio." onChange={(v) => update("ev_millions", v)} />
                  <SliderRow label="Wärmepumpen" value={draft.heat_pumps_millions} min={1} max={18} step={0.5} unit="Mio." onChange={(v) => update("heat_pumps_millions", v)} />
                  <SliderRow label="Elektrolyse / Industrie-H2" value={draft.electrolysis_twh} min={0} max={250} step={5} unit="TWh" onChange={(v) => update("electrolysis_twh", v)} />
                </>
              )}
            </div>

            <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 4 }}>
                <strong style={{ fontSize: 12.5 }}>2. Erneuerbare Energien</strong>
                {selectableStudyTargets.length > 0 && (
                  <select
                    value=""
                    onChange={(e) => {
                      const found = selectableStudyTargets.find((st) => st.scenario_id === e.target.value);
                      if (found) applyStudyTarget(found);
                    }}
                    style={{ padding: "2px 6px", fontSize: 11, borderRadius: 5, border: "1px solid #93c5fd", background: "#eff6ff", color: "#1d4ed8", fontWeight: 600 }}
                  >
                    <option value="" disabled>Werte aus studienziele.csv …</option>
                    {selectableStudyTargets.map((st) => (
                      <option key={st.scenario_id} value={st.scenario_id}>{st.name}</option>
                    ))}
                  </select>
                )}
              </div>
              <SliderRow label="Photovoltaik" value={draft.pv_gw} min={80} max={500} step={1} unit="GW" onChange={(v) => update("pv_gw", v)} />
              <SliderRow label="Wind Onshore" value={draft.wind_onshore_gw} min={60} max={220} step={1} unit="GW" onChange={(v) => update("wind_onshore_gw", v)} />
              <SliderRow label="Wind Offshore" value={draft.wind_offshore_gw} min={8} max={90} step={1} unit="GW" onChange={(v) => update("wind_offshore_gw", v)} />
              <SliderRow label="Biomasse (Basis 2025)" value={draft.biomass_gw} min={4} max={16} step={0.1} unit="GW" onChange={(v) => update("biomass_gw", v)} />
              <SliderRow label="Wasserkraft (Basis 2025)" value={draft.hydro_gw} min={3} max={8} step={0.1} unit="GW" onChange={(v) => update("hydro_gw", v)} />
            </div>
          </div>

          <div style={{ ...CARD, background: "#f8fafc", borderColor: "#cbd5e1", display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <strong style={{ fontSize: 12.5 }}>Batterie-Mix (Groß ↔ Heim = 100 %) · {costRec.csvFile}</strong>
              <button
                type="button"
                onClick={handleWriteMixToCsv}
                style={{ ...BTN, padding: "4px 10px", fontSize: 11.5, background: "#2563eb", color: "#fff", border: "none" }}
              >
                Mix in CSV speichern
              </button>
            </div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              <SliderRow label="Anteil Großbatterien (utility battery)" value={utilShare} min={0} max={100} step={0.5} unit="%" onChange={handleUtilityChange} />
              <SliderRow label="Anteil Heimspeicher (home battery)" value={homeShare} min={0} max={100} step={0.5} unit="%" onChange={handleHomeChange} />
            </div>
            <div style={{ fontSize: 11, color: "#475569", display: "flex", justifyContent: "space-between" }}>
              <span>Mix CAPEX (CSV): <strong>{fmt2(batMix.invPowerEurKw)} €/kW · {fmt2(batMix.invEnergyEurKwh)} €/kWh</strong></span>
              <span>AC-RTE: <strong>{fmt1(batMix.etaRteAc * 100)} %</strong></span>
            </div>
          </div>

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
              <strong style={{ fontSize: 12.5 }}>4. Langzeitspeicher (H2 &amp; CCGT-Rückverstromung)</strong>
              <SliderRow label="Elektrolyse-Leistung" value={num(draft.electrolyzer_gw, draft.seasonal_power_gw)} min={0} max={100} step={2} unit="GW" onChange={(v) => update("electrolyzer_gw", v)} />
              <SliderRow label="H2-Kavernenkapazität" value={draft.seasonal_h2_twh} min={0} max={100} step={1} unit="TWh" onChange={(v) => update("seasonal_h2_twh", v)} />
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                <SliderRow label="H2-Start 1. Jan" value={num(draft.h2_init_soc_pct, 65)} min={0} max={100} step={5} unit="%" onChange={(v) => update("h2_init_soc_pct", v)} />
                <SliderRow label="H2-CCGT Leistung" value={draft.reserve_gw} min={0} max={120} step={2} unit="GW" onChange={(v) => update("reserve_gw", v)} />
              </div>
            </div>
          </div>

          <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 6 }}>
            <strong style={{ fontSize: 12.5 }}>5. Flexibilisierung (DSM) &amp; WACC</strong>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(5, 1fr)", gap: 10 }}>
              {csvMode ? (
                <div style={{ gridColumn: "span 4", fontSize: 11.5, color: "#475569" }}>DSM ist im CSV-Modus deaktiviert. Flexible EV-Anteile sind nur Kennzahlen; WACC bleibt veränderbar.</div>
              ) : (
                <>
                  <SliderRow label="Sektorkopplung" value={num(draft.sector_coupling_share_pct, 24)} min={5} max={65} step={1} unit="%" onChange={(v) => update("sector_coupling_share_pct", v)} />
                  <SliderRow label="DSM-Anteil" value={num(draft.dsm_share_pct, 30)} min={0} max={90} step={5} unit="%" onChange={(v) => update("dsm_share_pct", v)} />
                  <SliderRow label="DSM-Fenster" value={num(draft.dsm_window_hours, 24)} min={1} max={24} step={1} unit="h" onChange={(v) => update("dsm_window_hours", v)} />
                  <SliderRow label="Rebound-Faktor" value={num(draft.dsm_rebound_factor, 1.0)} min={1.0} max={1.2} step={0.01} unit="" onChange={(v) => update("dsm_rebound_factor", v)} />
                </>
              )}
              <SliderRow label="WACC Zinssatz" value={num(draft.wacc_pct, 6.0)} min={1} max={12} step={0.5} unit="%" onChange={(v) => update("wacc_pct", v)} />
            </div>
          </div>

          <div style={{ ...CARD, display: "flex", flexDirection: "column", gap: 5 }}>
            <strong style={{ fontSize: 12.5 }}>6. Begründung &amp; Studienbezug</strong>
            <textarea
              rows={2}
              value={draft.justification}
              onChange={(e) => update("justification", e.target.value)}
              placeholder="Studienbezug & Annahmen …"
              style={{ width: "100%", padding: 8, borderRadius: 6, border: "1px solid #cbd5e1", fontSize: 12, fontFamily: FONT, boxSizing: "border-box", resize: "vertical" }}
            />
          </div>
        </div>

        {/* Rechte Spalte: Ausschliesslich reale Jahresbilanz & vorhandene Speicherkosten aus costs_<Jahr>_software_speicher.csv */}
        <div style={{ overflowY: "auto", display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ ...CARD, fontSize: 12, display: "grid", gap: 6, color: "#334155" }}>
            <strong style={{ fontSize: 13, color: "#0f172a" }}>Energetische Jahresbilanz</strong>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Photovoltaik</span><strong>{fmt1(r.generation_split_twh.pv)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Wind Onshore</span><strong>{fmt1(r.generation_split_twh.wind_onshore)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Wind Offshore</span><strong>{fmt1(r.generation_split_twh.wind_offshore)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Biomasse &amp; Wasser (2025)</span><strong>{fmt1(r.generation_split_twh.bio_hydro)} TWh</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: "1px solid #f1f5f9", paddingTop: 5 }}>
              <span>Abgabe aus Speichern</span><strong>{fmt1(r.storage_supplied_twh)} TWh</strong>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Abregelung (Überschuss)</span><strong>{fmt1(r.curtailment_twh)} TWh</strong>
            </div>
          </div>

          <div style={{ ...CARD, fontSize: 12, display: "grid", gap: 6, color: "#334155" }}>
            <div>
              <strong style={{ fontSize: 13, color: "#0f172a", display: "block" }}>Speicherkosten (aus CSV)</strong>
              <span style={{ fontSize: 11, color: "#64748b" }}>Quelle: {costRec.csvFile} (WACC {fmt1(wacc)} %)</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Batterie-Mix (Groß/Heim)</span><strong>{fmt0(batCostMio)} Mio. €/a</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Pumpspeicher (PHS)</span><strong>{fmt0(phsCostMio)} Mio. €/a</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>Elektrolyse (electrolysis)</span><strong>{fmt0(ptgCostMio)} Mio. €/a</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>H2-Kaverne (underground)</span><strong>{fmt0(cavCostMio)} Mio. €/a</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between" }}><span>H2-CCGT Rückverstromung</span><strong>{fmt0(gudCostMio)} Mio. €/a</strong></div>
            <div style={{ display: "flex", justifyContent: "space-between", borderTop: "2px solid #e2e8f0", paddingTop: 6, color: "#5b21b6", fontSize: 13 }}>
              <strong>Summe Speicherkosten</strong>
              <strong>{fmt2(liveStorageBn)} Mrd. €/a</strong>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
