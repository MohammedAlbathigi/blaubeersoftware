# Blaubeerkuchen — Energiesystem- & Szenariosimulation (2030 / 2045)

## Overview

Modulares, vollständig lokal ausführbares Desktop-Simulations- und Analysetool zur Untersuchung der deutschen Klimaziele im Stromsektor bis **2030 (80 % EE)** und **2045 (Klimaneutralität)** in **viertelstundenscharfer Auflösung** auf Basis historischer SMARD-Marktdaten und offizieller Referenzstudien.

**Module:**
- **Anteil EE (Ist-Analyse)** — Viertelstundenscharfe Auswertung historischer SMARD-Erzeugungs- und Verbrauchsdaten (2020–2026) inkl. gestapelter Flächendarstellung, gleitender Glättung, Histogramm-Verteilung und CSV-/PNG-Export
- **Erzeugung** — Hochskalierung von 10 historischen Wetterjahren (2016–2025) auf die Ausbauziele 2030 & 2045 (`Min / Mittel / Max`) mittels technologiespezifischer Skalierungsfaktoren, Volllaststunden-Validierung und lückenfreiem 15-Min-CSV-Export
- **Netzlastmodell** — Viertelstundenscharfe Projektion des Nettostromverbrauchs (Basis 2025 auf 2030 & 2045), interaktiver A/B-Szenariovergleich sowie Spitzenlast- und Leistungsanalyse
- **Speicher & Dunkelflaute** — Chronologische 15-Minuten-Dispatch-Simulation (Lastflexibilisierung/DSM, Batteriespeicher, H₂-Elektrolyse & Rückverstromung), geordnete Jahresdauerlinie (RLDC) und 7-Tage-Dunkelflauten-Stresstest
- **Data Lineage** — Interaktiver Pipeline- und Abhängigkeitsgraph von den Rohdaten (`01-raw`) über die Parquet-/DuckDB-Speicherschicht bis in alle Berechnungsmodule und Export-Artefakte

## Tech Stack

| Layer | Tech |
|---|---|
| Framework | Electron, React 18, TypeScript, Vite (`electron-vite`) |
| Styling & Charts | Blueprint.js Icons, Custom CSS, HTML5 Dual-Canvas & D3 |
| Backend (Local Sidecar) | Python, FastAPI, Uvicorn |
| Data & Compute Engine | DuckDB, Polars, NumPy, Apache Parquet |
| Packaging & Deployment | Electron-Builder & PyInstaller (Standalone Windows `.exe` / NSIS Installer) |

## Projektstruktur

```text
blaubeersoftware/
├── apps/
│   └── desktop-cockpit/        # Electron Main/Sidecar + React/TypeScript Frontend
├── services/
│   └── simulation-engine/      # Lokaler Python-Rechenservice (FastAPI, Polars, DuckDB)
├── workspace-data/
│   ├── 01-raw/                 # Eingangs-CSVs (SMARD, 01_Netzlast.csv, studienziele.csv)
│   ├── 02-processed/           # Automatisch generierte Zstd-Parquet-Zeitreihen
│   └── 05-exports/             # Exportierte 15-Minuten-Ergebnisdateien
├── research/                   # Begleitende Analyse-Notebooks & Excel-Abgleich
└── tests/                      # Unit- & Energiebilanz-Tests
