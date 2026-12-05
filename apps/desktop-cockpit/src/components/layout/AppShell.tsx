import { useState } from "react";
import SmardAnalysisView from "../../features/baseline-analysis/SmardAnalysisView";
import DunkelflauteView from "../../features/dunkelflaute/DunkelflauteView";
import ErzeugungView from "../../features/erzeugung/ErzeugungView";
import DataLineageView from "../../features/lineage/DataLineageView";
import NetzlastView from "../../features/netzlast/NetzlastView";
import Sidebar, { ANALYSIS_MODULES, PLATFORM_MODULES, type ModuleId } from "./Sidebar";

export default function AppShell({ engineUrl }: { engineUrl: string }) {
  const [activeModule, setActiveModule] = useState<ModuleId>("erzeugung");

  const allModules = [...ANALYSIS_MODULES, ...PLATFORM_MODULES];
  const currentLabel =
    activeModule === "dashboard"
      ? "Dashboard (Übersicht)"
      : allModules.find((m) => m.id === activeModule)?.label ?? "Modul";

  return (
    <div className="dashboard-layout">
      <Sidebar
        activeModule={activeModule}
        onSelectModule={setActiveModule}
        engineReady={Boolean(engineUrl)}
      />

      <main className="main-content">
        <div className="workspace-viewport">
          {!engineUrl ? (
            <div style={{ padding: 28 }}>Verbinde mit lokaler Python + DuckDB Engine …</div>
          ) : activeModule === "analyse" ? (
            <SmardAnalysisView engineUrl={engineUrl} />
          ) : activeModule === "erzeugung" ? (
            <ErzeugungView engineUrl={engineUrl} />
          ) : activeModule === "netzlast" ? (
            <NetzlastView engineUrl={engineUrl} />
          ) : activeModule === "dunkelflaute"  ? (
            <DunkelflauteView engineUrl={engineUrl} />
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
