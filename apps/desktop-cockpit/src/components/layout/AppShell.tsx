import { useCallback, useEffect, useState } from "react";
import SmardAnalysisView from "../../features/baseline-analysis/SmardAnalysisView";
import DunkelflauteView from "../../features/dunkelflaute/DunkelflauteView";
import ErzeugungView from "../../features/erzeugung/ErzeugungView";
import DataLineageView from "../../features/lineage/DataLineageView";
import NetzlastView from "../../features/netzlast/NetzlastView";
import ScenarioStudioView, { type ScenarioRecord } from "../../features/scenario-studio/ScenarioStudioView";
import Sidebar, { ANALYSIS_MODULES, PLATFORM_MODULES, type ModuleId } from "./Sidebar";

const SCENARIO_STORAGE_KEY = "blaubeer_active_scenario";

function readStorage(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage nicht verfuegbar
  }
}

export default function AppShell({ engineUrl }: { engineUrl: string }) {
  const [activeModule, setActiveModule] = useState<ModuleId>("scenario-studio");
  const [scenarios, setScenarios] = useState<ScenarioRecord[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string>(() => readStorage(SCENARIO_STORAGE_KEY, "bmwk-2030"));

  const reloadScenarios = useCallback(async () => {
    if (!engineUrl) return;
    try {
      const res = await fetch(engineUrl + "/scenarios");
      if (res.ok) setScenarios((await res.json()).scenarios || []);
    } catch {
      // Engine noch nicht bereit
    }
  }, [engineUrl]);

  useEffect(() => {
    void reloadScenarios();
  }, [reloadScenarios]);

  useEffect(() => writeStorage(SCENARIO_STORAGE_KEY, activeScenarioId), [activeScenarioId]);

  const activeScenario = scenarios.find((s) => s.params.scenario_id === activeScenarioId) ?? scenarios[0];

  const handleSaved = (saved: ScenarioRecord) => {
    setScenarios((prev) => {
      const idx = prev.findIndex((x) => x.params.scenario_id === saved.params.scenario_id);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = saved;
        return copy;
      }
      return [...prev, saved];
    });
    setActiveScenarioId(saved.params.scenario_id);
  };

  const handleDeleted = (deletedId: string) => {
    setScenarios((prev) => {
      const remaining = prev.filter((x) => x.params.scenario_id !== deletedId);
      if (remaining.length > 0) setActiveScenarioId(remaining[0].params.scenario_id);
      return remaining;
    });
  };

  const goToStudio = () => setActiveModule("scenario-studio");

  const allModules = [...ANALYSIS_MODULES, ...PLATFORM_MODULES];
  const currentLabel =
    activeModule === "dashboard" ? "Dashboard (Übersicht)" : allModules.find((m) => m.id === activeModule)?.label ?? "Modul";

  return (
    <div className="dashboard-layout">
      <Sidebar activeModule={activeModule} onSelectModule={setActiveModule} engineReady={Boolean(engineUrl)} />

      <main className="main-content">
        <div className="workspace-viewport">
          {!engineUrl ? (
            <div style={{ padding: 28 }}>Verbinde mit lokaler Python + DuckDB Engine …</div>
          ) : activeModule === "analyse" ? (
            <SmardAnalysisView engineUrl={engineUrl} />
          ) : activeModule === "erzeugung" ? (
            <ErzeugungView engineUrl={engineUrl} scenario={activeScenario} onEditInStudio={goToStudio} />
          ) : activeModule === "netzlast" ? (
            <NetzlastView engineUrl={engineUrl} scenario={activeScenario} scenarios={scenarios} onEditInStudio={goToStudio} />
          ) : activeModule === "dunkelflaute" ? (
            <DunkelflauteView engineUrl={engineUrl} scenario={activeScenario} scenarios={scenarios} onEditInStudio={goToStudio} />
          ) : activeModule === "scenario-studio" ? (
            <ScenarioStudioView
              engineUrl={engineUrl}
              scenarios={scenarios}
              activeScenarioId={activeScenario ? activeScenario.params.scenario_id : activeScenarioId}
              onSelectScenario={setActiveScenarioId}
              onScenarioSaved={handleSaved}
              onScenarioDeleted={handleDeleted}
            />
          ) : activeModule === "lineage" ? (
            <DataLineageView engineUrl={engineUrl} onOpenModule={setActiveModule} />
          ) : (
            <div style={{ padding: 28 }}>
              <h2 style={{ marginTop: 0 }}>{currentLabel}</h2>
              <p style={{ color: "#475569" }}>Modul bereit.</p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
