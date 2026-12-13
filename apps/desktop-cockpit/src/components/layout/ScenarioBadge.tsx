import { FONT } from "../../features/baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../../features/scenario-studio/ScenarioStudioView";

export default function ScenarioBadge({
  scenario,
  onEditInStudio,
}: {
  scenario?: ScenarioRecord;
  onEditInStudio: () => void;
}) {
  if (!scenario) {
    return (
      <button
        type="button"
        onClick={onEditInStudio}
        style={{ padding: "5px 11px", fontSize: 12, fontWeight: 700, borderRadius: 999, border: "1px solid #fecaca", background: "#fef2f2", color: "#b91c1c", cursor: "pointer", fontFamily: FONT }}
      >
        Kein Szenario aktiv – im Szenario-Studio auswählen
      </button>
    );
  }

  return (
    <div
      style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 4px 3px 11px", borderRadius: 999, border: "1px solid #c4b5fd", background: "#f5f3ff", fontSize: 12, fontFamily: FONT, maxWidth: 520 }}
    >
      <span style={{ color: "#6d28d9", fontWeight: 700 }}>Szenario:</span>
      <span style={{ fontWeight: 600, color: "#0f172a", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
        {scenario.params.name}
      </span>
      <span style={{ color: "#64748b", whiteSpace: "nowrap" }}>({scenario.params.target_year})</span>
      <button
        type="button"
        onClick={onEditInStudio}
        style={{ padding: "3px 9px", fontSize: 11.5, fontWeight: 700, borderRadius: 999, border: "none", background: "#7c3aed", color: "#fff", cursor: "pointer", whiteSpace: "nowrap" }}
      >
        Im Studio bearbeiten
      </button>
    </div>
  );
}
