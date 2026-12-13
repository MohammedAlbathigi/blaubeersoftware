from datetime import datetime
from pathlib import Path
import polars as pl
from simulation_engine.config import DATA_DIR, DB_PATH, PROCESSED_DIR, RAW_DIR, SMARD_PARQUET_PATH

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"
EXPORTS_DIR = DATA_DIR / "05-exports"


def _fmt_size(num_bytes: int) -> str:
    if num_bytes <= 0:
        return "0 KB"
    if num_bytes >= 1024 * 1024:
        return str(round(num_bytes / (1024 * 1024), 2)).replace(".", ",") + " MB"
    return str(max(1, round(num_bytes / 1024))) + " KB"


def _scan_files(files: list[Path]) -> tuple[int, str, list[str], str]:
    existing = [f for f in files if f.exists()]
    if not existing:
        return 0, "0 KB", [], "–"
    total_bytes = sum(f.stat().st_size for f in existing)
    latest_mtime = max(f.stat().st_mtime for f in existing)
    ts_str = datetime.fromtimestamp(latest_mtime).strftime("%d.%m.%Y %H:%M")
    return len(existing), _fmt_size(total_bytes), [f.name for f in existing], ts_str


def _parquet_row_count(path: Path) -> int:
    if not path.exists():
        return 0
    try:
        return int(pl.scan_parquet(path).select(pl.len()).collect().item())
    except Exception:
        return 0


def build_live_lineage_graph() -> dict:
    all_raw = sorted(RAW_DIR.glob("*.csv")) if RAW_DIR.exists() else []

    smard_gen = [f for f in all_raw if "smard_erzeugung" in f.name.lower()]
    smard_load = [f for f in all_raw if "smard_verbrauch" in f.name.lower()]
    hist_gen = [f for f in all_raw if "realisierte_erzeugung" in f.name.lower()]
    inst_cap = [f for f in all_raw if ("installiert" in f.name.lower() or "leistung" in f.name.lower()) and "studien" not in f.name.lower()]
    studien = [f for f in all_raw if "studien" in f.name.lower()]
    netzlast = [f for f in all_raw if "netzlast" in f.name.lower()]

    smard_rows = _parquet_row_count(SMARD_PARQUET_PATH)
    ms4_rows = _parquet_row_count(MS4_PARQUET_PATH)
    export_files = sorted(EXPORTS_DIR.glob("*.csv")) if EXPORTS_DIR.exists() else []

    def make_file_node(nid: str, title: str, category: str, col: int, row: int, files: list[Path], extra_rows: int = 0) -> dict:
        cnt, size_str, names, mtime = _scan_files(files)
        subtitle = size_str
        if extra_rows > 0:
            subtitle = f"{extra_rows:,}".replace(",", ".") + " Zeilen · " + size_str
        elif cnt > 1:
            subtitle = str(cnt) + " Dateien · " + size_str
        return {
            "id": nid,
            "title": title,
            "subtitle": subtitle if cnt > 0 else "Noch nicht vorhanden",
            "category": category,
            "column": col,
            "row": row,
            "status": "READY" if cnt > 0 else "MISSING",
            "files": names,
            "size": size_str,
            "rows": extra_rows,
            "updatedAt": mtime,
            "targetModule": None,
        }

    nodes = [
        make_file_node("raw_smard_gen", "SMARD Erzeugung (2020–2026)", "RAW", 0, 0, smard_gen),
        make_file_node("raw_smard_load", "SMARD Verbrauch (2020–2026)", "RAW", 0, 1, smard_load),
        make_file_node("raw_hist_gen", "Historische Erzeugung (2016–2019)", "RAW", 0, 2, hist_gen),
        make_file_node("raw_inst_cap", "Installierte Leistung [MW]", "RAW", 0, 3, inst_cap),
        make_file_node("raw_studien", "Studienziele (2030 & 2045)", "RAW", 0, 4, studien),
        make_file_node("raw_netzlast", "01_Netzlast.csv (Team Verbrauch)", "RAW", 0, 5, netzlast),
        make_file_node("ds_smard_pq", "smard_15min.parquet", "DATASET", 1, 1, [SMARD_PARQUET_PATH], smard_rows),
        make_file_node("ds_ms4_pq", "ms4_15min.parquet (10 J.)", "DATASET", 1, 2, [MS4_PARQUET_PATH], ms4_rows),
        make_file_node("ds_duckdb", "blaubeer.duckdb (SQL Engine)", "DATASET", 1, 4, [DB_PATH]),
        {
            "id": "mod_analyse",
            "title": "Anteil EE (Ist-Analyse)",
            "subtitle": "Binär-Stream · Histogramm · Fläche",
            "category": "MODULE",
            "column": 2,
            "row": 0,
            "status": "READY" if smard_rows > 0 else "MISSING",
            "files": ["SmardAnalysisView.tsx"],
            "size": "15-Min-Auflösung",
            "rows": smard_rows,
            "updatedAt": "Live aktiv",
            "targetModule": "analyse",
        },
        {
            "id": "mod_erzeugung",
            "title": "Erzeugung (MS4 Skalierung)",
            "subtitle": "SF = P_neu / P_alt · 2016–2025",
            "category": "MODULE",
            "column": 2,
            "row": 2,
            "status": "READY" if ms4_rows > 0 else "MISSING",
            "files": ["generation_ms4.py", "ErzeugungView.tsx"],
            "size": "6 Studien-Pakete",
            "rows": ms4_rows,
            "updatedAt": "Live aktiv",
            "targetModule": "erzeugung",
        },
        {
            "id": "mod_netzlast",
            "title": "Netzlastmodell (2025 -> 2045)",
            "subtitle": "A/B-Skalierung & Spitzenlast",
            "category": "MODULE",
            "column": 2,
            "row": 3,
            "status": "READY",
            "files": ["NetzlastView.tsx"],
            "size": "6 Studien-Pakete",
            "rows": 35040,
            "updatedAt": "Live aktiv",
            "targetModule": "netzlast",
        },
        {
            "id": "mod_dunkelflaute",
            "title": "Speicher & Dunkelflaute",
            "subtitle": "RLDC · Batterie · DSM · H2-Backup",
            "category": "MODULE",
            "column": 2,
            "row": 5,
            "status": "READY" if smard_rows > 0 else "MISSING",
            "files": ["DunkelflauteView.tsx"],
            "size": "Δt = 0,25 h Dispatch",
            "rows": smard_rows,
            "updatedAt": "Live aktiv",
            "targetModule": "dunkelflaute",
        },
        make_file_node("out_exports", "MS4 Übergabe-CSVs (05-exports)", "OUTPUT", 3, 2, export_files),
    ]

    edges = [
        {"from": "raw_smard_gen", "to": "ds_smard_pq", "label": "Inner Join"},
        {"from": "raw_smard_load", "to": "ds_smard_pq", "label": "Netzlast"},
        {"from": "raw_smard_gen", "to": "ds_ms4_pq", "label": "2020–2025"},
        {"from": "raw_hist_gen", "to": "ds_ms4_pq", "label": "2016–2019"},
        {"from": "ds_smard_pq", "to": "ds_duckdb", "label": "SQL View"},
        {"from": "ds_smard_pq", "to": "mod_analyse", "label": "Binärstream"},
        {"from": "ds_ms4_pq", "to": "mod_erzeugung", "label": "10 Wetterjahre"},
        {"from": "raw_inst_cap", "to": "mod_erzeugung", "label": "P_inst,alt"},
        {"from": "raw_studien", "to": "mod_erzeugung", "label": "P_inst,neu"},
        {"from": "raw_netzlast", "to": "mod_netzlast", "label": "Basisprofil"},
        {"from": "raw_studien", "to": "mod_netzlast", "label": "Pakete"},
        {"from": "ds_smard_pq", "to": "mod_dunkelflaute", "label": "Normprofile"},
        {"from": "raw_studien", "to": "mod_dunkelflaute", "label": "6 Pakete"},
        {"from": "raw_netzlast", "to": "mod_dunkelflaute", "label": "2030 TWh"},
        {"from": "mod_erzeugung", "to": "out_exports", "label": "CSV Export"},
    ]

    return {"nodes": nodes, "edges": edges}
