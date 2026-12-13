import csv
from pathlib import Path
from pydantic import BaseModel
from simulation_engine.config import DATA_DIR, RAW_DIR

EXPORTS_DIR = DATA_DIR / "05-exports"
SUPPORTED_COST_YEARS = [2025, 2030, 2040, 2045, 2050]

# Vorgegebene Standard-Verhaeltnisse Grossbatterie [%] laut Spezifikation Seite 2
DEFAULT_UTILITY_SHARE_PCT: dict[int, float] = {
    2025: 29.3,
    2030: 45.0,
    2040: 65.0,
    2045: 70.0,
    2050: 75.0,
}

# Fallback-Werte (falls noch nicht alle 5 Jahres-CSVs in 01-raw/ liegen)
FALLBACK_BY_YEAR: dict[int, dict[str, dict[str, float]]] = {
    2025: {
        "utility battery": {"investment_power": 287.4657, "investment_energy": 250.0283, "FOM": 0.2512, "VOM": 0.0, "efficiency": 0.955, "lifetime_power": 10.0, "lifetime_energy": 22.5},
        "home battery": {"investment_power": 405.9268, "investment_energy": 354.0137, "FOM": 0.2512, "VOM": 0.0, "efficiency": 0.955, "lifetime_power": 10.0, "lifetime_energy": 22.5},
        "electrolysis": {"investment": 2263.2023, "FOM": 4.0, "VOM": 0.0, "efficiency": 0.5874, "lifetime": 25.0},
        "hydrogen storage underground": {"investment": 3.3426, "FOM": 0.0, "VOM": 0.0, "lifetime": 100.0},
        "hydrogen_reconversion_CCGT": {"investment": 1142.1117, "FOM": 3.3392, "VOM": 5.744, "efficiency": 0.57, "lifetime": 25.0},
        "PHS": {"investment": 2888.5279, "FOM": 1.0, "VOM": 0.0, "efficiency": 0.75, "lifetime": 80.0},
    },
    2030: {
        "utility battery": {"investment_power": 195.0, "investment_energy": 172.0, "FOM": 0.2512, "VOM": 0.0, "efficiency": 0.96, "lifetime_power": 10.0, "lifetime_energy": 24.0},
        "home battery": {"investment_power": 320.42, "investment_energy": 285.91, "FOM": 0.2512, "VOM": 0.0, "efficiency": 0.96, "lifetime_power": 10.0, "lifetime_energy": 24.0},
        "electrolysis": {"investment": 1650.0, "FOM": 3.5, "VOM": 0.0, "efficiency": 0.63, "lifetime": 25.0},
        "hydrogen storage underground": {"investment": 2.8, "FOM": 0.0, "VOM": 0.0, "lifetime": 100.0},
        "hydrogen_reconversion_CCGT": {"investment": 1050.0, "FOM": 3.2, "VOM": 5.5, "efficiency": 0.58, "lifetime": 25.0},
        "PHS": {"investment": 2888.5279, "FOM": 1.0, "VOM": 0.0, "efficiency": 0.75, "lifetime": 80.0},
    },
    2040: {
        "utility battery": {"investment_power": 125.0, "investment_energy": 118.0, "FOM": 0.25, "VOM": 0.0, "efficiency": 0.965, "lifetime_power": 12.0, "lifetime_energy": 25.0},
        "home battery": {"investment_power": 209.46, "investment_energy": 196.31, "FOM": 0.25, "VOM": 0.0, "efficiency": 0.965, "lifetime_power": 12.0, "lifetime_energy": 25.0},
        "electrolysis": {"investment": 1150.0, "FOM": 3.0, "VOM": 0.0, "efficiency": 0.67, "lifetime": 28.0},
        "hydrogen storage underground": {"investment": 2.3, "FOM": 0.0, "VOM": 0.0, "lifetime": 100.0},
        "hydrogen_reconversion_CCGT": {"investment": 980.0, "FOM": 3.0, "VOM": 5.2, "efficiency": 0.60, "lifetime": 25.0},
        "PHS": {"investment": 2888.5279, "FOM": 1.0, "VOM": 0.0, "efficiency": 0.75, "lifetime": 80.0},
    },
    2045: {
        "utility battery": {"investment_power": 102.0, "investment_energy": 108.0, "FOM": 0.25, "VOM": 0.0, "efficiency": 0.968, "lifetime_power": 12.0, "lifetime_energy": 25.0},
        "home battery": {"investment_power": 166.53, "investment_energy": 175.63, "FOM": 0.25, "VOM": 0.0, "efficiency": 0.968, "lifetime_power": 12.0, "lifetime_energy": 25.0},
        "electrolysis": {"investment": 980.0, "FOM": 2.8, "VOM": 0.0, "efficiency": 0.69, "lifetime": 30.0},
        "hydrogen storage underground": {"investment": 2.1, "FOM": 0.0, "VOM": 0.0, "lifetime": 100.0},
        "hydrogen_reconversion_CCGT": {"investment": 940.0, "FOM": 2.9, "VOM": 5.0, "efficiency": 0.60, "lifetime": 25.0},
        "PHS": {"investment": 2888.5279, "FOM": 1.0, "VOM": 0.0, "efficiency": 0.75, "lifetime": 80.0},
    },
    2050: {
        "utility battery": {"investment_power": 78.0, "investment_energy": 98.0, "FOM": 0.25, "VOM": 0.0, "efficiency": 0.97, "lifetime_power": 15.0, "lifetime_energy": 25.0},
        "home battery": {"investment_power": 123.56, "investment_energy": 152.04, "FOM": 0.25, "VOM": 0.0, "efficiency": 0.97, "lifetime_power": 15.0, "lifetime_energy": 25.0},
        "electrolysis": {"investment": 850.0, "FOM": 2.5, "VOM": 0.0, "efficiency": 0.70, "lifetime": 30.0},
        "hydrogen storage underground": {"investment": 2.0, "FOM": 0.0, "VOM": 0.0, "lifetime": 100.0},
        "hydrogen_reconversion_CCGT": {"investment": 900.0, "FOM": 2.8, "VOM": 4.8, "efficiency": 0.61, "lifetime": 25.0},
        "PHS": {"investment": 2888.5279, "FOM": 1.0, "VOM": 0.0, "efficiency": 0.75, "lifetime": 80.0},
    },
}


class UpdateBatteryMixRequest(BaseModel):
    year: int
    utility_share_pct: float


def _find_cost_csv(year: int) -> Path | None:
    if not RAW_DIR.exists():
        return None
    for f in sorted(RAW_DIR.glob("*.csv")):
        low = f.name.lower()
        if "costs" in low and str(year) in low:
            return f
    return None


def _parse_cost_csv(path: Path) -> dict[str, dict[str, float]]:
    tech_map: dict[str, dict[str, float]] = {}
    with path.open("r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        reader = csv.DictReader(fh)
        for row in reader:
            tech = (row.get("technology") or "").strip()
            param = (row.get("parameter") or "").strip()
            val_str = (row.get("value") or "").strip().replace(",", ".")
            if not tech or not param or not val_str:
                continue
            try:
                val = float(val_str)
            except ValueError:
                continue
            tech_map.setdefault(tech, {})[param] = val
    return tech_map


def load_all_storage_cost_years() -> dict:
    years_out: dict[str, dict] = {}
    for yr in SUPPORTED_COST_YEARS:
        csv_file = _find_cost_csv(yr)
        base = {k: dict(v) for k, v in FALLBACK_BY_YEAR[yr].items()}
        source_file = None

        if csv_file is not None:
            parsed = _parse_cost_csv(csv_file)
            for t_key, p_dict in parsed.items():
                base.setdefault(t_key, {}).update(p_dict)
            source_file = csv_file.name

        # Aktuelles Verhaeltnis aus CSV rekonstruieren (falls battery-Zeile schon geaendert wurde)
        default_util = DEFAULT_UTILITY_SHARE_PCT[yr]
        u_inv = base["utility battery"]["investment_power"]
        h_inv = base["home battery"]["investment_power"]
        b_inv = base.get("battery", {}).get("investment_power")
        if b_inv is not None and abs(u_inv - h_inv) > 1e-6:
            inferred = ((b_inv - h_inv) / (u_inv - h_inv)) * 100.0
            if 0.0 <= inferred <= 100.0:
                default_util = round(inferred, 1)

        years_out[str(yr)] = {
            "year": yr,
            "csvFile": source_file,
            "defaultUtilitySharePct": default_util,
            "technologies": base,
        }

    return {"years": SUPPORTED_COST_YEARS, "data": years_out}


def update_battery_csv_mix(year: int, utility_share_pct: float) -> dict:
    target_yr = year if year in SUPPORTED_COST_YEARS else min(SUPPORTED_COST_YEARS, key=lambda y: abs(y - year))
    w_util = max(0.0, min(1.0, utility_share_pct / 100.0))
    w_home = 1.0 - w_util
    util_pct = round(w_util * 100.0, 1)
    home_pct = round(w_home * 100.0, 1)

    csv_file = _find_cost_csv(target_yr)
    all_data = load_all_storage_cost_years()["data"][str(target_yr)]["technologies"]
    util_params = all_data["utility battery"]
    home_params = all_data["home battery"]

    mix_values: dict[str, float] = {}
    for p_key in ("investment_power", "investment_energy", "FOM", "VOM", "efficiency", "lifetime_power", "lifetime_energy"):
        u_val = util_params.get(p_key, 0.0)
        h_val = home_params.get(p_key, 0.0)
        mix_values[p_key] = round(w_util * u_val + w_home * h_val, 4)

    source_text = (
        "Weighted mix ("
        + str(home_pct)
        + "% home battery / "
        + str(util_pct)
        + "% utility-scale) from PyPSA costs_"
        + str(target_yr)
        + " (DEA / Energywatchgroup)"
    )

    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    export_path = EXPORTS_DIR / ("costs_" + str(target_yr) + "_software_speicher.csv")

    if csv_file is not None and csv_file.exists():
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
                            "Merged battery "
                            + comp_lbl
                            + " CAPEX ("
                            + str(home_pct)
                            + "% home battery + "
                            + str(util_pct)
                            + "% utility battery)"
                        )

        # Sowohl Original-CSV in 01-raw/ aktualisieren als auch Export-Kopie ablegen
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

    # Falls keine Roh-CSV fuer dieses Jahr vorlag -> saubere 10-Spalten-CSV in 05-exports erzeugen
    fieldnames = [
        "technology", "parameter", "value", "unit", "source",
        "further description", "currency_year", "software_status", "cost_component", "formula_hint",
    ]
    unit_map = {
        "investment_power": "EUR/kW", "investment_energy": "EUR/kWh", "FOM": "%/year",
        "VOM": "EUR/MWh", "efficiency": "per unit", "lifetime_power": "years", "lifetime_energy": "years",
    }
    with export_path.open("w", encoding="utf-8", newline="") as fh:
        writer = csv.DictWriter(fh, fieldnames=fieldnames)
        writer.writeheader()
        for param, val in mix_values.items():
            writer.writerow({
                "technology": "battery",
                "parameter": param,
                "value": str(val),
                "unit": unit_map.get(param, ""),
                "source": source_text,
                "further description": "Dynamic battery mix from Blaubeerkuchen UI",
                "currency_year": str(target_yr),
                "software_status": "Pflicht",
                "cost_component": "Mix",
                "formula_hint": "",
            })

    return {"status": "ok", "updated_in_raw": None, "exported_to": str(export_path), "mix": mix_values}
