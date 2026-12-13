import csv
import re
from pathlib import Path
from pydantic import BaseModel
from simulation_engine.config import DATA_DIR, RAW_DIR

EXPORTS_DIR = DATA_DIR / "05-exports"


class UpdateBatteryMixRequest(BaseModel):
    year: int
    utility_share_pct: float


def _discover_cost_csvs() -> dict[int, Path]:
    """Findet alle real vorhandenen costs_<Jahr>_software_speicher*.csv Dateien in 01-raw/."""
    if not RAW_DIR.exists():
        raise FileNotFoundError(f"Ordner {RAW_DIR} existiert nicht.")

    found: dict[int, Path] = {}
    for f in sorted(RAW_DIR.glob("*.csv")):
        m = re.search(r"costs_(\d{4})_software_speicher", f.name, re.IGNORECASE)
        if m:
            found[int(m.group(1))] = f

    if not found:
        raise FileNotFoundError(
            "Keine costs_<Jahr>_software_speicher.csv Dateien in workspace-data/01-raw/ gefunden."
        )
    return dict(sorted(found.items()))


def _parse_single_cost_csv(path: Path) -> tuple[dict[str, dict[str, float]], list[dict], float]:
    """Liest alle Technologien, Parameter und das hinterlegte Batterie-Verhaeltnis direkt aus der CSV."""
    tech_map: dict[str, dict[str, float]] = {}
    raw_rows: list[dict] = []
    source_share_pct: float | None = None

    with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            tech = (row.get("technology") or "").strip()
            param = (row.get("parameter") or "").strip()
            val_str = (row.get("value") or "").strip().replace(",", ".")
            if not tech or not param or not val_str:
                continue

            val = float(val_str)
            tech_map.setdefault(tech, {})[param] = val
            raw_rows.append({
                "technology": tech,
                "parameter": param,
                "value": val,
                "unit": (row.get("unit") or "").strip(),
                "source": (row.get("source") or "").strip(),
                "further_description": (row.get("further description") or "").strip(),
                "software_status": (row.get("software_status") or "").strip(),
                "cost_component": (row.get("cost_component") or "").strip(),
                "formula_hint": (row.get("formula_hint") or "").strip(),
            })

            if tech == "battery" and source_share_pct is None:
                m_src = re.search(r"(\d+(?:[.,]\d+)?)\s*%\s*utility", row.get("source") or "", re.IGNORECASE)
                if m_src:
                    source_share_pct = float(m_src.group(1).replace(",", "."))

    # Falls nicht im source-Text -> exakt algebraisch aus battery, utility battery & home battery berechnen
    if source_share_pct is None:
        u_inv = tech_map["utility battery"]["investment_power"]
        h_inv = tech_map["home battery"]["investment_power"]
        b_inv = tech_map["battery"]["investment_power"]
        if abs(u_inv - h_inv) > 1e-9:
            source_share_pct = round(((b_inv - h_inv) / (u_inv - h_inv)) * 100.0, 1)
        else:
            source_share_pct = 50.0

    return tech_map, raw_rows, round(max(0.0, min(100.0, source_share_pct)), 1)


def load_all_storage_cost_years() -> dict:
    csv_map = _discover_cost_csvs()
    years_list = list(csv_map.keys())
    years_out: dict[str, dict] = {}

    for yr, csv_path in csv_map.items():
        tech_map, raw_rows, util_pct = _parse_single_cost_csv(csv_path)
        years_out[str(yr)] = {
            "year": yr,
            "csvFile": csv_path.name,
            "defaultUtilitySharePct": util_pct,
            "technologies": tech_map,
            "rows": raw_rows,
        }

    return {"years": years_list, "data": years_out}


def get_cost_record_for_year(year: int) -> dict:
    catalog = load_all_storage_cost_years()
    if str(year) not in catalog["data"]:
        available = ", ".join(str(y) for y in catalog["years"])
        raise ValueError(f"Keine Kostendatei fuer Zieljahr {year} vorhanden. Vorhandene CSV-Jahre: {available}")
    return catalog["data"][str(year)]


def update_battery_csv_mix(year: int, utility_share_pct: float) -> dict:
    csv_map = _discover_cost_csvs()
    if year not in csv_map:
        raise FileNotFoundError(f"costs_{year}_software_speicher.csv nicht in 01-raw/ gefunden.")

    csv_file = csv_map[year]
    tech_map, _, _ = _parse_single_cost_csv(csv_file)
    util_params = tech_map["utility battery"]
    home_params = tech_map["home battery"]

    w_util = max(0.0, min(1.0, utility_share_pct / 100.0))
    w_home = 1.0 - w_util
    util_pct = round(w_util * 100.0, 1)
    home_pct = round(w_home * 100.0, 1)

    mix_values: dict[str, float] = {}
    for p_key in util_params:
        if p_key in home_params:
            mix_values[p_key] = round(w_util * util_params[p_key] + w_home * home_params[p_key], 4)

    source_text = (
        f"Weighted mix ({home_pct}% home battery / {util_pct}% utility-scale) "
        f"from PyPSA costs_{year} (DEA / Energywatchgroup)"
    )

    with csv_file.open("r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh)
        fieldnames = list(reader.fieldnames or [])
        rows = list(reader)

    for r in rows:
        if (r.get("technology") or "").strip() == "battery":
            param = (r.get("parameter") or "").strip()
            if param in mix_values:
                r["value"] = str(mix_values[param])
                r["source"] = source_text
                if param in ("investment_power", "investment_energy"):
                    comp_lbl = "inverter" if param == "investment_power" else "storage"
                    r["further description"] = (
                        f"Merged battery {comp_lbl} CAPEX ({home_pct}% home battery + {util_pct}% utility battery)"
                    )

    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    export_path = EXPORTS_DIR / csv_file.name

    for out_p in (csv_file, export_path):
        with out_p.open("w", encoding="utf-8", newline="") as fh:
            writer = csv.DictWriter(fh, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)

    return {
        "status": "ok",
        "updated_in_raw": str(csv_file),
        "exported_to": str(export_path),
        "mix": mix_values,
    }
