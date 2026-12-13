# Blaubeerkuchen — Energiesystem- & Szenariosimulation (2030 / 2045)

Vollständig lokal ausführbare Desktop-Plattform zur Simulation und Bewertung der deutschen Klimaziele im Stromsektor (**80 % EE bis 2030**, **Klimaneutralität 2045**) in **15-Minuten-Auflösung** auf Basis von SMARD-Marktdaten, Leitstudien und PyPSA-Kostendaten.

## Module

- **Szenario-Studio** — Zentraler Parameter-Hub (Verbrauch, Sektorkopplung, EE, gekoppelter Groß-/Heimspeicher-Mix mit CSV-Sync, PHS, H₂-Kaverne, GuD-Reserve, DSM & WACC) inkl. Bewertung im Magischen Dreieck
- **Anteil EE (Ist-Analyse)** — Auswertung historischer SMARD-Zeitreihen (2020–2026) mit Flächendarstellung, Glättung, Histogramm und Export
- **Erzeugung** — Skalierung von 10 Wetterjahren (2016–2025) auf Szenario- und Studienziele (`studienziele.csv`, konstante Bio-/Wasser-Basis 2025)
- **Netzlastmodell** — 15-Min-Verbrauchsprojektion (Basis 2025), Spitzenlast-Fokus und Szenariovergleich
- **Speicher & Dunkelflaute** — Chronologische Kaskadensimulation (Water-Filling-DSM, Batterie, PHS, Elektrolyse/H₂, Reserve), Jahresdauerlinie (RLDC) und PyPSA-Annuitätenkosten
- **Data Lineage** — Interaktiver Abhängigkeitsgraph von `01-raw` über Parquet/DuckDB bis zu allen Modulen
- **Blueberry-AI (Rechtes Seitenpanel, `Strg+K`)** — Lokal eingebetteter KI-Assistent (`Qwen 2.5` via `llama.cpp`) mit deterministischem Ontology-Tool-Calling, Zahlen-Verifikation und Closed-Loop-Szenario-Optimierer

## Tech Stack

| Layer | Tech |
|---|---|
| Desktop & UI | Electron, React 18, TypeScript, Vite (`electron-vite`), Blueprint.js, D3 & HTML5 Canvas |
| Backend Sidecar | Python, FastAPI, Uvicorn |
| Data & Compute | DuckDB, Polars, NumPy, Apache Parquet |
| Local AI Sidecar | `llama.cpp` (`llama-server`), Qwen 2.5 (GGUF, 4-Bit), Ontology Tool-Calling & Solver |
| Packaging | Electron-Builder & PyInstaller (Standalone Windows `.exe` & NSIS Setup-Installer) |

## Projektstruktur

```text
blaubeersoftware/
├── apps/desktop-cockpit/       # Electron (Python- & LLM-Sidecar) + React/TypeScript UI
├── services/simulation-engine/ # FastAPI, Polars-Ingest, DuckDB, Simulation, Ontology & AI-Agent
│   └── tests/                  # Automatisierte 100-Szenarien-Evaluationssuite
├── llm-runtime/                # Portabler llama-server + lokales GGUF-Sprachmodell (gitignored)
└── workspace-data/
    ├── 01-raw/                 # SMARD-CSVs, 01_Netzlast.csv, studienziele.csv, PyPSA costs_*.csv
    ├── 02-processed/           # Komprimierte 15-Min-Parquet-Zeitreihen
    ├── 04-scenarios/           # Gespeicherte Szenario-Snapshots (JSON)
    └── 05-exports/             # Generierte CSV-Exporte
```