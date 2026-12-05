import { useCallback, useEffect, useState } from "react";
import Ms4InteractiveChart from "./Ms4InteractiveChart";

type TechMap = {
  pv: number;
  wind_onshore: number;
  wind_offshore: number;
  biomass: number;
  hydro: number;
};

type YearSummary = {
  weather_year: number;
  intervals: number;
  total_ee_twh: number;
  min_power_gw: number;
  max_power_gw: number;
  sf: TechMap;
  p_alt_mw: TechMap;
  p_neu_mw: TechMap;
  energy_twh: TechMap;
  vlh_h: TechMap;
};

type Ms4ScenarioMeta = {
  scenario_id: string;
  name: string;
  target_year: number;
  variant: string;
};

type Ms4EvalResponse = {
  ready: boolean;
  message?: string;
  scenarios: Ms4ScenarioMeta[];
  available_weather_years: number[];
  active_scenario: Ms4ScenarioMeta;
  active_weather_year: number;
  weakest_ee_year: number;
  detail: YearSummary;
  weather_check_all_years: YearSummary[];
};

const TECH_ROWS: readonly { key: keyof TechMap; label: string; vlhHint: string }[] = [
  { key: "pv", label: "Photovoltaik (PV)", vlhHint: "~900 h" },
  { key: "wind_onshore", label: "Wind Onshore (Land)", vlhHint: "~2.100 h" },
  { key: "wind_offshore", label: "Wind Offshore (See)", vlhHint: "~3.500 h" },
  { key: "biomass", label: "Biomasse", vlhHint: "Grundlast" },
  { key: "hydro", label: "Wasserkraft", vlhHint: "Laufwasser" },
];

export default function ErzeugungView({ engineUrl }: { engineUrl: string }) {
  const [ms4PackageId, setMs4PackageId] = useState<string>("mittel_2030");
  const [weatherYear, setWeatherYear] = useState<number | null>(null);
  const [data, setData] = useState<Ms4EvalResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [statusNote, setStatusNote] = useState<string>("");

  const loadEval = useCallback(async () => {
    if (!engineUrl) return;
    setLoading(true);
    let url = engineUrl + "/ms4/evaluate?scenario_id=" + encodeURIComponent(ms4PackageId);
    if (weatherYear !== null) {
      url += "&weather_year=" + String(weatherYear);
    }
    const res = await fetch(url);
    const json: Ms4EvalResponse = await res.json();
    setData(json);
    if (json.ready && weatherYear === null) {
      setWeatherYear(json.active_weather_year);
    }
    setLoading(false);
  }, [engineUrl, ms4PackageId, weatherYear]);

  useEffect(() => {
    void loadEval();
  }, [loadEval]);

  const handleReingest = async () => {
    setStatusNote("Führe alle SMARD-CSVs (2016–2025) zusammen …");
    const res = await fetch(engineUrl + "/ingest-smard", { method: "POST" });
    const info = await res.json();
    if (info.status === "ok") {
      setStatusNote("CSVs erfolgreich aktualisiert.");
      await loadEval();
    } else {
      setStatusNote(info.message || "Fehler beim Import.");
    }
  };

  const handleExport = async (scope: string) => {
    setStatusNote("Schreibe lückenfreie 15-Min-CSV (Output 1) …");
    const res = await fetch(
      engineUrl +
      "/ms4/export-csv?scenario_id=" +
      encodeURIComponent(ms4PackageId) +
      "&weather_year=" +
      encodeURIComponent(scope),
      { method: "POST" }
    );
    const info = await res.json();
    if (info.status === "ok") {
      setStatusNote(
        "Gespeichert (" + info.rows_exported.toLocaleString("de-DE") + " Zeilen): " + String(info.output1_file)
      );
    }
  };

  if (loading && !data) {
    return <div style={{ padding: 24 }}>Berechne Erzeugungs-Modul (2016–2025) …</div>;
  }

  if (!data || !data.ready) {
    return (
      <div style={{ padding: 24 }}>
        <p>{data?.message}</p>
        <button
          type="button"
          onClick={handleReingest}
          style={{ padding: "8px 14px", borderRadius: 7, background: "#2563eb", color: "#fff", border: "none", cursor: "pointer" }}
        >
          Jetzt alle CSVs (2016–2025) aus 01-raw/ einlesen
        </button>
      </div>
    );
  }

  const d = data.detail;
  const cardStyle: React.CSSProperties = {
    background: "#ffffff",
    border: "1px solid #e2e8f0",
    borderRadius: 10,
    padding: "10px 14px",
  };

  return (
    <div
      style={{
        padding: "12px 20px",
        height: "100%",
        boxSizing: "border-box",
        display: "flex",
        flexDirection: "column",
        gap: 10,
        overflow: "hidden",
      }}
    >
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8, flexShrink: 0 }}>
        <div>
          <h2 style={{ margin: 0, fontSize: 17 }}>Erzeugung</h2>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <select
            value={ms4PackageId}
            onChange={(e) => setMs4PackageId(e.target.value)}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #93c5fd", background: "#eff6ff", fontWeight: 700, fontSize: 12 }}
          >
            {data.scenarios.map((s) => (
              <option key={s.scenario_id} value={s.scenario_id}>
                Paket: {s.name}
              </option>
            ))}
          </select>

          <select
            value={data.active_weather_year}
            onChange={(e) => setWeatherYear(Number(e.target.value))}
            style={{ padding: "5px 10px", borderRadius: 6, border: "1px solid #cbd5e1", fontWeight: 700, fontSize: 12 }}
          >
            {data.available_weather_years.map((yr) => (
              <option key={yr} value={yr}>
                Wetterjahr {yr} {yr === data.weakest_ee_year ? "(Schwächstes EE-Jahr)" : ""}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={handleReingest}
            style={{ padding: "5px 10px", fontSize: 12, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer", fontWeight: 600 }}
          >
            CSVs neu einlesen
          </button>

          <button
            type="button"
            onClick={() => handleExport(String(data.active_weather_year))}
            style={{ padding: "5px 11px", fontSize: 12, fontWeight: 600, borderRadius: 6, border: "none", background: "#2563eb", color: "#fff", cursor: "pointer" }}
          >
            CSV Export ({data.active_weather_year})
          </button>

          <button
            type="button"
            onClick={() => handleExport("all")}
            style={{ padding: "5px 11px", fontSize: 12, fontWeight: 600, borderRadius: 6, border: "none", background: "#0f172a", color: "#fff", cursor: "pointer" }}
          >
            CSV Export (Alle Jahre)
          </button>
        </div>
      </div>

      {statusNote && (
        <div style={{ background: "#dcfce7", color: "#166534", padding: "5px 12px", borderRadius: 7, fontSize: 12, fontWeight: 600, flexShrink: 0 }}>
          {statusNote}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 10, flexShrink: 0 }}>
        <div style={{ ...cardStyle, background: "#eff6ff", borderColor: "#bfdbfe" }}>
          <div style={{ fontSize: 11, color: "#1e40af" }}>Gesamt-Ökostrom (E_EE)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#1d4ed8" }}>{d.total_ee_twh.toLocaleString("de-DE")} TWh</div>
          <div style={{ fontSize: 11, color: "#475569" }}>Wetterbasis {d.weather_year} ({d.intervals.toLocaleString("de-DE")} Intervalle)</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Niedrigste 15-Min-Leistung (Dunkelflaute)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#dc2626" }}>{d.min_power_gw.toLocaleString("de-DE")} GW</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Minimum Wind + Sonne + Bio/Wasser</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Höchste 15-Min-Leistung (EE-Spitze)</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#16a34a" }}>{d.max_power_gw.toLocaleString("de-DE")} GW</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Maximale Einspeisespitze</div>
        </div>
        <div style={cardStyle}>
          <div style={{ fontSize: 11, color: "#64748b" }}>Schwächstes Wetterjahr</div>
          <div style={{ fontSize: 20, fontWeight: 800, color: "#0f172a" }}>{data.weakest_ee_year}</div>
          <div style={{ fontSize: 11, color: "#64748b" }}>Referenz für Dunkelflauten-Check</div>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1.2fr 0.8fr", gap: 10, flexShrink: 0 }}>
        <div style={cardStyle}>
          <strong style={{ display: "block", marginBottom: 6, fontSize: 13 }}>
            Skalierungsfaktoren (SF = P_inst,neu / P_inst,alt) &amp; Volllaststunden (Wetterjahr {d.weather_year})
          </strong>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#475569" }}>
                <th style={{ padding: "4px" }}>Anlage</th>
                <th style={{ padding: "4px" }}>P_alt ({d.weather_year})</th>
                <th style={{ padding: "4px" }}>P_neu ({data.active_scenario.target_year})</th>
                <th style={{ padding: "4px" }}>Skalierungsfaktor</th>
                <th style={{ padding: "4px" }}>E_Ziel</th>
                <th style={{ padding: "4px" }}>Volllaststunden</th>
              </tr>
            </thead>
            <tbody>
              {TECH_ROWS.map((t) => (
                <tr key={t.key} style={{ borderBottom: "1px solid #f1f5f9" }}>
                  <td style={{ padding: "4.5px 4px", fontWeight: 600 }}>{t.label}</td>
                  <td style={{ padding: "4.5px 4px" }}>{(d.p_alt_mw[t.key] / 1000).toLocaleString("de-DE")} GW</td>
                  <td style={{ padding: "4.5px 4px", fontWeight: 600 }}>{(d.p_neu_mw[t.key] / 1000).toLocaleString("de-DE")} GW</td>
                  <td style={{ padding: "4.5px 4px", color: "#2563eb", fontWeight: 700 }}>{d.sf[t.key].toLocaleString("de-DE")}×</td>
                  <td style={{ padding: "4.5px 4px", fontWeight: 600 }}>{d.energy_twh[t.key].toLocaleString("de-DE")} TWh</td>
                  <td style={{ padding: "4.5px 4px" }}>
                    <strong>{d.vlh_h[t.key].toLocaleString("de-DE")} h</strong>{" "}
                    <span style={{ color: "#94a3b8", fontSize: 10.5 }}>({t.vlhHint})</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div style={{ ...cardStyle, maxHeight: 192, overflowY: "auto" }}>
          <strong style={{ display: "block", marginBottom: 6, fontSize: 13 }}>10-Jahres-Wetter-Check (2016–2025)</strong>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11.5 }}>
            <thead>
              <tr style={{ borderBottom: "2px solid #e2e8f0", textAlign: "left", color: "#475569" }}>
                <th style={{ padding: "4px" }}>Wetterjahr</th>
                <th style={{ padding: "4px" }}>Intervalle</th>
                <th style={{ padding: "4px" }}>Gesamt E_EE</th>
                <th style={{ padding: "4px" }}>Min. GW</th>
              </tr>
            </thead>
            <tbody>
              {data.weather_check_all_years.map((wy) => (
                <tr
                  key={wy.weather_year}
                  onClick={() => setWeatherYear(wy.weather_year)}
                  style={{
                    borderBottom: "1px solid #f1f5f9",
                    background: wy.weather_year === data.active_weather_year ? "#eff6ff" : "transparent",
                    cursor: "pointer",
                  }}
                >
                  <td style={{ padding: "4.5px 4px", fontWeight: 700 }}>{wy.weather_year}</td>
                  <td style={{ padding: "4.5px 4px" }}>{wy.intervals.toLocaleString("de-DE")}</td>
                  <td style={{ padding: "4.5px 4px", fontWeight: 600 }}>{wy.total_ee_twh.toLocaleString("de-DE")} TWh</td>
                  <td style={{ padding: "4.5px 4px", color: "#dc2626" }}>{wy.min_power_gw.toLocaleString("de-DE")} GW</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Interaktiver Dual-Canvas-Graph im verbleibenden unteren Bereich (ohne Scrollbalken!) */}
      <Ms4InteractiveChart
        engineUrl={engineUrl}
        scenarioId={ms4PackageId}
        scenarioName={data.active_scenario.name}
        weatherYear={data.active_weather_year}
      />
    </div>
  );
}
