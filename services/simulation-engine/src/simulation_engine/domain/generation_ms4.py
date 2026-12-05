import numpy as np
import polars as pl
from simulation_engine.config import DATA_DIR, PROCESSED_DIR, RAW_DIR
from simulation_engine.database.db_manager import get_db
from simulation_engine.ingestion.smard_pipeline import run_smard_ingestion

EXPORTS_DIR = DATA_DIR / "05-exports"
MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"

HISTORICAL_CAPACITY_FALLBACK_MW: dict[int, dict[str, float]] = {
    2016: {"pv": 39224.0, "wind_onshore": 41160.0, "wind_offshore": 3283.0, "biomass": 7052.0, "hydro": 5613.0},
    2017: {"pv": 40679.0, "wind_onshore": 45460.0, "wind_offshore": 4131.0, "biomass": 7227.0, "hydro": 5607.0},
    2018: {"pv": 42339.0, "wind_onshore": 50516.0, "wind_offshore": 5387.0, "biomass": 7544.0, "hydro": 5637.0},
    2019: {"pv": 45299.0, "wind_onshore": 52447.0, "wind_offshore": 6393.0, "biomass": 7752.0, "hydro": 5316.0},
}

BIO_HYDRO_PDF_FALLBACK_MW: dict[str, tuple[float, float]] = {
    "min_2030": (4800.0, 5200.0),
    "mittel_2030": (5000.0, 5200.0),
    "max_2030": (5300.0, 5200.0),
    "min_2045": (2500.0, 4500.0),
    "mittel_2045": (2700.0, 4500.0),
    "max_2045": (3000.0, 4500.0),
}

SCENARIO_META = [
    ("min_2030", "2030 — Min (Langsam)", 2030, "Min", "Min 2030 [MW]"),
    ("mittel_2030", "2030 — Mittel (Plan / EEG)", 2030, "Mittel", "Mittel 2030 [MW]"),
    ("max_2030", "2030 — Max (Schnell)", 2030, "Max", "Max 2030 [MW]"),
    ("min_2045", "2045 — Min (Langsam)", 2045, "Min", "Min 2045 [MW]"),
    ("mittel_2045", "2045 — Mittel (Plan)", 2045, "Mittel", "Mittel 2045 [MW]"),
    ("max_2045", "2045 — Max (Schnell)", 2045, "Max", "Max 2045 [MW]"),
]


def _parse_mw_value(val: object) -> float:
    if val is None:
        return 0.0
    s = str(val).strip()
    if not s or s in ("-", "–", "—"):
        return 0.0
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    elif s.count(".") >= 1 and len(s.split(".")[-1]) == 3:
        s = s.replace(".", "")
    try:
        return float(s)
    except ValueError:
        return 0.0


def load_installed_capacities() -> dict[int, dict[str, float]]:
    capacities: dict[int, dict[str, float]] = {yr: dict(vals) for yr, vals in HISTORICAL_CAPACITY_FALLBACK_MW.items()}
    if not RAW_DIR.exists():
        return capacities

    cap_files = [
        f for f in sorted(RAW_DIR.glob("*.csv"))
        if ("installiert" in f.name.lower() or "leistung" in f.name.lower())
        and "studien" not in f.name.lower()
    ]

    for csv_path in cap_files:
        raw = pl.read_csv(csv_path, separator=";", infer_schema_length=0)
        cols = {c.lstrip("\ufeff").strip(): c for c in raw.columns}

        def match_col(prefix: str) -> str:
            for clean_name, orig_name in cols.items():
                if clean_name.lower().startswith(prefix.lower()):
                    return orig_name
            raise KeyError("Spalte nicht gefunden: " + prefix)

        c_date = match_col("Datum von")
        c_bio = match_col("Biomasse")
        c_hydro = match_col("Wasserkraft")
        c_woff = match_col("Wind Offshore")
        c_won = match_col("Wind Onshore")
        c_pv = match_col("Photovoltaik")

        for row in raw.iter_rows(named=True):
            date_str = str(row[c_date] or "").strip()
            if len(date_str) >= 10:
                yr = int(date_str[6:10])
                if 2016 <= yr <= 2025:
                    capacities[yr] = {
                        "pv": _parse_mw_value(row[c_pv]),
                        "wind_onshore": _parse_mw_value(row[c_won]),
                        "wind_offshore": _parse_mw_value(row[c_woff]),
                        "biomass": _parse_mw_value(row[c_bio]),
                        "hydro": _parse_mw_value(row[c_hydro]),
                    }
    return capacities


def load_study_scenarios() -> list[dict]:
    csv_files = [f for f in sorted(RAW_DIR.glob("*.csv")) if "studien" in f.name.lower()] if RAW_DIR.exists() else []
    if not csv_files:
        raise FileNotFoundError("studienziele.csv nicht in workspace-data/01-raw/ gefunden.")

    lines = csv_files[0].read_text(encoding="utf-8-sig").splitlines()
    headers = [h.strip() for h in lines[0].split(";")]

    row_map: dict[str, dict[str, float]] = {}
    for line in lines[1:]:
        if not line.strip():
            continue
        parts = [p.strip() for p in line.split(";")]
        tech_label = parts[0].lower()
        values = {headers[i]: _parse_mw_value(parts[i]) for i in range(1, min(len(headers), len(parts)))}
        if "photovoltaik" in tech_label or "(pv)" in tech_label:
            row_map["pv"] = values
        elif "onshore" in tech_label:
            row_map["wind_onshore"] = values
        elif "offshore" in tech_label:
            row_map["wind_offshore"] = values
        elif "biomasse" in tech_label:
            row_map["biomass"] = values
        elif "wasser" in tech_label:
            row_map["hydro"] = values

    scenarios: list[dict] = []
    for scen_id, label, target_year, variant, col_key in SCENARIO_META:
        fb_bio, fb_hydro = BIO_HYDRO_PDF_FALLBACK_MW[scen_id]
        scenarios.append(
            {
                "scenario_id": scen_id,
                "name": label,
                "target_year": target_year,
                "variant": variant,
                "p_inst_neu_mw": {
                    "pv": row_map.get("pv", {}).get(col_key, 0.0),
                    "wind_onshore": row_map.get("wind_onshore", {}).get(col_key, 0.0),
                    "wind_offshore": row_map.get("wind_offshore", {}).get(col_key, 0.0),
                    "biomass": row_map.get("biomass", {}).get(col_key, fb_bio),
                    "hydro": row_map.get("hydro", {}).get(col_key, fb_hydro),
                },
            }
        )
    return scenarios


def get_complete_weather_years(capacities: dict[int, dict[str, float]]) -> list[int]:
    if not MS4_PARQUET_PATH.exists():
        run_smard_ingestion()
    if not MS4_PARQUET_PATH.exists():
        return []
    with get_db() as con:
        rows = con.execute(
            """
            SELECT year, COUNT(*) AS cnt
            FROM read_parquet(?)
            WHERE year BETWEEN 2016 AND 2025
            GROUP BY year
            HAVING COUNT(*) >= 34000
            ORDER BY year
            """,
            [MS4_PARQUET_PATH.as_posix()],
        ).fetchall()
    return [int(r[0]) for r in rows if int(r[0]) in capacities]


def _compute_year_frame(weather_year: int, p_neu: dict[str, float], p_alt: dict[str, float]) -> tuple[dict, pl.DataFrame]:
    sf = {k: (p_neu[k] / p_alt[k] if p_alt[k] > 0 else 0.0) for k in p_neu}

    with get_db() as con:
        cols = con.execute(
            """
            SELECT start_ms, end_ms, pv_mwh, wind_onshore_mwh, wind_offshore_mwh,
                   biomass_mwh, hydro_mwh
            FROM read_parquet(?)
            WHERE year = ?
            ORDER BY start_ms
            """,
            [MS4_PARQUET_PATH.as_posix(), weather_year],
        ).fetchnumpy()

    e_pv = cols["pv_mwh"] * sf["pv"]
    e_won = cols["wind_onshore_mwh"] * sf["wind_onshore"]
    e_woff = cols["wind_offshore_mwh"] * sf["wind_offshore"]
    e_bio = cols["biomass_mwh"] * sf["biomass"]
    e_hydro = cols["hydro_mwh"] * sf["hydro"]
    e_ee = e_pv + e_won + e_woff + e_bio + e_hydro

    energies_mwh = {
        "pv": float(np.sum(e_pv)),
        "wind_onshore": float(np.sum(e_won)),
        "wind_offshore": float(np.sum(e_woff)),
        "biomass": float(np.sum(e_bio)),
        "hydro": float(np.sum(e_hydro)),
    }
    vlh = {k: round(energies_mwh[k] / p_neu[k], 0) if p_neu[k] > 0 else 0.0 for k in p_neu}

    total_ee_mwh = float(np.sum(e_ee))
    min_ee_gw = round((float(np.min(e_ee)) * 4.0) / 1000.0, 2)
    max_ee_gw = round((float(np.max(e_ee)) * 4.0) / 1000.0, 2)

    summary = {
        "weather_year": weather_year,
        "intervals": len(e_ee),
        "total_ee_twh": round(total_ee_mwh / 1e6, 2),
        "min_power_gw": min_ee_gw,
        "max_power_gw": max_ee_gw,
        "sf": {k: round(v, 4) for k, v in sf.items()},
        "p_alt_mw": {k: round(v, 0) for k, v in p_alt.items()},
        "p_neu_mw": {k: round(v, 0) for k, v in p_neu.items()},
        "energy_twh": {k: round(v / 1e6, 2) for k, v in energies_mwh.items()},
        "vlh_h": vlh,
    }

    result_df = pl.DataFrame(
        {
            "start_ms": cols["start_ms"],
            "end_ms": cols["end_ms"],
            "weather_year": np.full(len(e_ee), weather_year, dtype=np.int32),
            "pv_mwh": np.round(e_pv, 3),
            "wind_onshore_mwh": np.round(e_won, 3),
            "wind_offshore_mwh": np.round(e_woff, 3),
            "biomass_mwh": np.round(e_bio, 3),
            "hydro_mwh": np.round(e_hydro, 3),
            "ee_total_mwh": np.round(e_ee, 3),
        }
    )
    return summary, result_df


def evaluate_ms4_scenario(scenario_id: str, selected_weather_year: int | None = None) -> dict:
    capacities = load_installed_capacities()
    scenarios = load_study_scenarios()
    valid_years = get_complete_weather_years(capacities)

    if not valid_years:
        return {"ready": False, "message": "Bitte einmal auf 'CSVs neu einlesen' klicken."}

    scen = next((s for s in scenarios if s["scenario_id"] == scenario_id), scenarios[1])
    active_wy = selected_weather_year if selected_weather_year in valid_years else valid_years[0]

    weather_comparison: list[dict] = []
    active_detail: dict | None = None

    for wy in valid_years:
        summary, _ = _compute_year_frame(wy, scen["p_inst_neu_mw"], capacities[wy])
        weather_comparison.append(summary)
        if wy == active_wy:
            active_detail = summary

    assert active_detail is not None
    weakest_year = min(weather_comparison, key=lambda x: x["total_ee_twh"])

    return {
        "ready": True,
        "scenarios": scenarios,
        "available_weather_years": valid_years,
        "active_scenario": scen,
        "active_weather_year": active_wy,
        "weakest_ee_year": weakest_year["weather_year"],
        "detail": active_detail,
        "weather_check_all_years": weather_comparison,
    }


def get_ms4_year_binary(scenario_id: str, weather_year: int) -> bytes:
    capacities = load_installed_capacities()
    scenarios = load_study_scenarios()
    valid_years = get_complete_weather_years(capacities)
    scen = next((s for s in scenarios if s["scenario_id"] == scenario_id), scenarios[1])
    wy = weather_year if weather_year in valid_years else valid_years[0]

    _, df = _compute_year_frame(wy, scen["p_inst_neu_mw"], capacities[wy])

    chunks = [
        np.ascontiguousarray(df["start_ms"].to_numpy(), dtype="<f8").tobytes(),
        np.ascontiguousarray(df["end_ms"].to_numpy(), dtype="<f8").tobytes(),
        np.ascontiguousarray(df["biomass_mwh"].to_numpy() * 0.004, dtype="<f8").tobytes(),
        np.ascontiguousarray(df["hydro_mwh"].to_numpy() * 0.004, dtype="<f8").tobytes(),
        np.ascontiguousarray(df["wind_offshore_mwh"].to_numpy() * 0.004, dtype="<f8").tobytes(),
        np.ascontiguousarray(df["wind_onshore_mwh"].to_numpy() * 0.004, dtype="<f8").tobytes(),
        np.ascontiguousarray(df["pv_mwh"].to_numpy() * 0.004, dtype="<f8").tobytes(),
    ]
    return b"".join(chunks)


def export_ms4_outputs_to_csv(scenario_id: str, weather_year: int | str) -> dict:
    capacities = load_installed_capacities()
    scenarios = load_study_scenarios()
    valid_years = get_complete_weather_years(capacities)
    scen = next((s for s in scenarios if s["scenario_id"] == scenario_id), scenarios[1])

    years_to_run = valid_years if str(weather_year) == "all" else [int(weather_year)]
    frames: list[pl.DataFrame] = []
    for wy in years_to_run:
        if wy in capacities:
            _, df = _compute_year_frame(wy, scen["p_inst_neu_mw"], capacities[wy])
            frames.append(df)

    full_df = pl.concat(frames).unique(subset=["start_ms"], keep="first").sort("start_ms")
    formatted = full_df.with_columns(
        pl.from_epoch(pl.col("start_ms"), time_unit="ms").dt.strftime("%d.%m.%Y %H:%M").alias("Datum von"),
        pl.from_epoch(pl.col("end_ms"), time_unit="ms").dt.strftime("%d.%m.%Y %H:%M").alias("Datum bis"),
    )

    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    suffix = scen["scenario_id"] + "_wetter_" + str(weather_year)
    out1_path = EXPORTS_DIR / ("OUTPUT1_Erzeugung_" + suffix + ".csv")

    formatted.select(
        [
            "Datum von",
            "Datum bis",
            pl.col("weather_year").alias("Wetterjahr"),
            pl.col("pv_mwh").alias("Photovoltaik [MWh]"),
            pl.col("wind_onshore_mwh").alias("Wind Onshore [MWh]"),
            pl.col("wind_offshore_mwh").alias("Wind Offshore [MWh]"),
            pl.col("biomass_mwh").alias("Biomasse [MWh]"),
            pl.col("hydro_mwh").alias("Wasserkraft [MWh]"),
            pl.col("ee_total_mwh").alias("Gesamt_EE [MWh]"),
        ]
    ).write_csv(out1_path, separator=";")

    return {
        "status": "ok",
        "rows_exported": len(full_df),
        "output1_file": str(out1_path),
    }
