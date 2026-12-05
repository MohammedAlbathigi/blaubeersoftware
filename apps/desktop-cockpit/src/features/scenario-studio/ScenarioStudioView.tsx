import { useEffect, useState } from "react";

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
  seasonal_h2_twh: number;
  seasonal_power_gw: number;
  reserve_gw: number;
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

type Props = {
  engineUrl: string;
  scenarios: ScenarioRecord[];
  activeScenarioId: string;
  onScenarioSaved: (saved: ScenarioRecord) => void;
  onScenarioDeleted: (deletedId: string) => void;
};

function SliderRow({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit: string;
  onChange: (v: number) => void;
}) {
  return (
    <div style={{ marginBottom: 9 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginBottom: 2 }}>
        <span style={{ fontWeight: 500, color: "#1e293b" }}>{label}</span>
        <span style={{ fontWeight: 700, color: "#0f172a" }}>
          {value.toLocaleString("de-DE")} {unit}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        style={{ width: "100%", accentColor: "#2563eb", cursor: "pointer" }}
      />
    </div>
  );
}

function MagicalTriangleRadar({ scores }: { scores: { climate: number; security: number; economy: number } }) {
  const cx = 130;
  const cy = 120;
  const rMax = 84;
  const pt = (deg: number, pct: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    const r = (Math.max(0, Math.min(100, pct)) / 100) * rMax;
    return String(cx + r * Math.cos(rad)) + "," + String(cy + r * Math.sin(rad));
  };
  const poly = [pt(0, scores.climate), pt(120, scores.security), pt(240, scores.economy)].join(" ");
  const ref = [pt(0, 80), pt(120, 95), pt(240, 75)].join(" ");

  return (
    <svg viewBox="0 0 260 220" style={{ width: "100%", maxHeight: 205 }}>
      {[33, 66, 100].map((lvl) => (
        <polygon key={lvl} points={[pt(0, lvl), pt(120, lvl), pt(240, lvl)].join(" ")} fill="none" stroke="#e2e8f0" />
      ))}
      <polygon points={ref} fill="none" stroke="#94a3b8" strokeDasharray="4 3" strokeWidth={1.5} />
      <polygon points={poly} fill="rgba(37, 99, 235, 0.22)" stroke="#2563eb" strokeWidth={2.4} />
      <text x={cx} y={18} textAnchor="middle" fontSize={11.5} fontWeight={700} fill="#166534">Klimaziele ({scores.climate})</text>
      <text x={246} y={194} textAnchor="end" fontSize={11.5} fontWeight={700} fill="#0369a1">Versorgung ({scores.security})</text>
      <text x={14} y={194} textAnchor="start" fontSize={11.5} fontWeight={700} fill="#7c3aed">Wirtschaft ({scores.economy})</text>
    </svg>
  );
}

export default function ScenarioStudioView({
  engineUrl,
  scenarios,
  activeScenarioId,
  onScenarioSaved,
  onScenarioDeleted,
}: Props) {
  const activeRecord = scenarios.find((s) => s.params.scenario_id === activeScenarioId) ?? scenarios[0];
  const [draft, setDraft] = useState<ScenarioParams | null>(activeRecord ? activeRecord.params : null);
  const [liveResult, setLiveResult] = useState<ScenarioResult | null>(activeRecord ? activeRecord.result : null);
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (activeRecord) {
      setDraft({ ...activeRecord.params });
      setLiveResult(activeRecord.result);
      setIsDirty(false);
    }
  }, [activeScenarioId, activeRecord]);

  if (!draft || !liveResult) {
    return <div style={{ padding: 24 }}>Lade Szenario-Studio …</div>;
  }

  const updateField = <K extends keyof ScenarioParams>(key: K, val: ScenarioParams[K]) => {
    setDraft((prev) => (prev ? { ...prev, [key]: val } : prev));
    setIsDirty(true);
  };

  const handleCloneAsNew = () => {
    setDraft({
      ...draft,
      scenario_id: "custom-" + String(Date.now()).slice(-6),
      name: draft.name + " (Variante)",
      is_preset: false,
    });
    setIsDirty(true);
  };

  const handleSimulateAndSave = async () => {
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

  const estDemand = draft.base_demand_twh + draft.ev_millions * 2.6 + draft.heat_pumps_millions * 4.5 + draft.electrolysis_twh;
  const cardStyle: React.CSSProperties = { background: "#ffffff", border: "1px solid #e2e8f0", borderRadius: 10, padding: 15, marginBottom: 12 };

  return (
    <div style={{ display: "grid", gridTemplateColumns: "1.08fr 0.92fr", gap: 20, padding: "18px 22px", height: "100%", overflow: "hidden" }}>
      <div style={{ overflowY: "auto", paddingRight: 6 }}>
        <div style={{ ...cardStyle, background: "#f8fafc", borderColor: "#cbd5e1" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
            <h2 style={{ margin: 0, fontSize: 18 }}>Szenario-Studio</h2>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" onClick={handleCloneAsNew} style={{ padding: "6px 11px", fontSize: 12, borderRadius: 7, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", fontWeight: 600 }}>
                + Als Variante abzweigen
              </button>
              {!draft.is_preset && (
                <button type="button" onClick={handleDelete} style={{ padding: "6px 10px", fontSize: 12, borderRadius: 7, border: "1px solid #fecaca", background: "#fef2f2", color: "#dc2626", cursor: "pointer" }}>
                  Löschen
                </button>
              )}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: 10 }}>
            <label style={{ fontSize: 12 }}>
              Szenario-Name
              <input type="text" value={draft.name} onChange={(e) => updateField("name", e.target.value)} style={{ width: "100%", marginTop: 4, padding: "6px 8px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 600 }} />
            </label>
            <label style={{ fontSize: 12 }}>
              Zieljahr
              <select value={draft.target_year} onChange={(e) => updateField("target_year", Number(e.target.value))} style={{ width: "100%", marginTop: 4, padding: "6px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                <option value={2030}>2030</option>
                <option value={2035}>2035</option>
                <option value={2040}>2040</option>
                <option value={2045}>2045</option>
              </select>
            </label>
            <label style={{ fontSize: 12 }}>
              Wetterjahr
              <select value={draft.weather_year} onChange={(e) => updateField("weather_year", Number(e.target.value))} style={{ width: "100%", marginTop: 4, padding: "6px 8px", borderRadius: 6, border: "1px solid #cbd5e1" }}>
                {[2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025].map((yr) => (
                  <option key={yr} value={yr}>{yr}</option>
                ))}
              </select>
            </label>
          </div>
        </div>

        <div style={cardStyle}>
          <div style={{ display: "flex", justifyContent: "space-between", marginBottom: 8 }}>
            <strong style={{ fontSize: 13.5 }}>1. Stromverbrauch &amp; Flexibilität</strong>
            <span style={{ fontSize: 12, fontWeight: 700, color: "#2563eb" }}>Summe: {estDemand.toFixed(1).replace(".", ",")} TWh/a</span>
          </div>
          <SliderRow label="Grundverbrauch" value={draft.base_demand_twh} min={420} max={620} step={5} unit="TWh" onChange={(v) => updateField("base_demand_twh", v)} />
          <SliderRow label="Elektromobilität" value={draft.ev_millions} min={1} max={42} step={0.5} unit="Mio." onChange={(v) => updateField("ev_millions", v)} />
          <SliderRow label="Wärmepumpen" value={draft.heat_pumps_millions} min={1} max={18} step={0.5} unit="Mio." onChange={(v) => updateField("heat_pumps_millions", v)} />
          <SliderRow label="Elektrolyse / Industrie-H2" value={draft.electrolysis_twh} min={0} max={250} step={5} unit="TWh" onChange={(v) => updateField("electrolysis_twh", v)} />
          <SliderRow label="Flexibilisierung (DSM)" value={draft.flexibility_gw} min={0} max={60} step={1} unit="GW" onChange={(v) => updateField("flexibility_gw", v)} />
        </div>

        <div style={cardStyle}>
          <strong style={{ display: "block", fontSize: 13.5, marginBottom: 8 }}>2. Ausbau Erneuerbare Energien</strong>
          <SliderRow label="Photovoltaik" value={draft.pv_gw} min={80} max={500} step={5} unit="GW" onChange={(v) => updateField("pv_gw", v)} />
          <SliderRow label="Wind Onshore" value={draft.wind_onshore_gw} min={60} max={220} step={2} unit="GW" onChange={(v) => updateField("wind_onshore_gw", v)} />
          <SliderRow label="Wind Offshore" value={draft.wind_offshore_gw} min={8} max={90} step={2} unit="GW" onChange={(v) => updateField("wind_offshore_gw", v)} />
          <SliderRow label="Biomasse" value={draft.biomass_gw} min={4} max={16} step={0.5} unit="GW" onChange={(v) => updateField("biomass_gw", v)} />
        </div>

        <div style={cardStyle}>
          <strong style={{ display: "block", fontSize: 13.5, marginBottom: 8 }}>3. Speicher &amp; Reservekraftwerke</strong>
          <SliderRow label="Batteriespeicher (Kapazität)" value={draft.battery_gwh} min={10} max={400} step={5} unit="GWh" onChange={(v) => updateField("battery_gwh", v)} />
          <SliderRow label="Saisonalspeicher (H2-Kavernen)" value={draft.seasonal_h2_twh} min={0} max={80} step={2} unit="TWh" onChange={(v) => updateField("seasonal_h2_twh", v)} />
          <SliderRow label="Reservekraftwerke (H2-Gas)" value={draft.reserve_gw} min={10} max={90} step={2} unit="GW" onChange={(v) => updateField("reserve_gw", v)} />
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: 12, overflowY: "auto" }}>
        <button
          type="button"
          onClick={handleSimulateAndSave}
          disabled={saving}
          style={{ padding: "12px 18px", borderRadius: 10, border: "none", background: isDirty ? "#2563eb" : "#0f172a", color: "#fff", fontSize: 14, fontWeight: 700, cursor: "pointer" }}
        >
          {saving ? "Simuliere …" : isDirty ? "▶ Änderungen simulieren & speichern" : "✓ Szenario berechnet & aktiv"}
        </button>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 10 }}>
          <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 11, color: "#64748b" }}>KLIMAZIELE</div>
            <div style={{ fontSize: 21, fontWeight: 800, color: liveResult.ee_share_pct >= 80 ? "#16a34a" : "#d97706" }}>{liveResult.ee_share_pct.toLocaleString("de-DE")} %</div>
            <div style={{ fontSize: 11, color: "#64748b" }}>Abregelung: {liveResult.curtailment_twh} TWh</div>
          </div>
          <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 11, color: "#64748b" }}>VERSORGUNG</div>
            <div style={{ fontSize: 21, fontWeight: 800, color: liveResult.lol_hours === 0 ? "#16a34a" : "#dc2626" }}>{liveResult.lol_hours === 0 ? "100 % sicher" : String(liveResult.lol_hours) + " h Lücke"}</div>
            <div style={{ fontSize: 11, color: "#64748b" }}>Max. Defizit: {liveResult.max_dunkelflaute_twh} TWh</div>
          </div>
          <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 10, padding: 12 }}>
            <div style={{ fontSize: 11, color: "#64748b" }}>KOSTEN (CAPEX+OPEX)</div>
            <div style={{ fontSize: 21, fontWeight: 800 }}>{liveResult.total_cost_bn.toLocaleString("de-DE")} Mrd. €</div>
            <div style={{ fontSize: 11, color: "#64748b" }}>{liveResult.cost_eur_per_mwh} €/MWh</div>
          </div>
        </div>

        <div style={cardStyle}>
          <strong style={{ fontSize: 14 }}>Magisches Dreieck der Energiewende</strong>
          <MagicalTriangleRadar scores={liveResult.triangle_scores} />
        </div>
      </div>
    </div>
  );
}
