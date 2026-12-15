import json
import math
import numpy as np
import polars as pl
from pydantic import BaseModel
from typing import Literal
from simulation_engine.domain.verbrauch_service import get_profile
from simulation_engine.config import DATA_DIR, RAW_DIR
from simulation_engine.database.db_manager import get_db
from simulation_engine.domain.generation_ms4 import (
    _compute_year_frame,
    _load_constant_2025_bio_hydro_slots,
    load_installed_capacities,
)
from simulation_engine.domain.storage_costs_service import get_cost_record_for_year

SCENARIOS_DIR = DATA_DIR / "04-scenarios"


class ScenarioInput(BaseModel):
    scenario_id: str
    name: str
    target_year: int = 2030
    weather_year: int = 2023
    is_preset: bool = False
    justification: str = ""
    # CSV-Modus nur aktiv, wenn ein Verbrauchsszenario ausgewaehlt ist.
    verbrauch_szenario: Literal["Min", "Mittel", "Max"] | None = None
    verbrauch_basisjahr: int | None = None
    verbrauch_ev_anteil: float | None = None
    verbrauch_flex_anteil: float | None = None
    base_demand_twh: float = 520.0
    ev_millions: float = 12.0
    heat_pumps_millions: float = 5.5
    electrolysis_twh: float = 45.0
    flexibility_gw: float = 15.0
    pv_gw: float = 215.0
    wind_onshore_gw: float = 115.0
    wind_offshore_gw: float = 30.0
    biomass_gw: float = 8.77
    hydro_gw: float = 5.35
    utility_battery_share_pct: float = 45.0
    home_battery_share_pct: float = 55.0
    battery_power_gw: float = 60.0
    battery_gwh: float = 120.0
    battery_init_soc_pct: float = 50.0
    battery_min_soc_pct: float = 10.0
    phs_power_gw: float = 6.5
    phs_cap_gwh: float = 40.0
    electrolyzer_gw: float = 25.0
    seasonal_h2_twh: float = 20.0
    h2_init_soc_pct: float = 65.0
    seasonal_power_gw: float = 25.0
    reserve_gw: float = 55.0
    sector_coupling_share_pct: float = 24.0
    dsm_share_pct: float = 30.0
    dsm_window_hours: float = 24.0
    dsm_rebound_factor: float = 1.0
    wacc_pct: float = 6.0


DEFAULT_PRESETS: list[ScenarioInput] = [
    ScenarioInput(
        scenario_id="bmwk-2030",
        name="2030 — BMWK / EEG Zielpfad",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="EEG-Ausbaupfad 2030 mit Speicherkosten aus costs_2030_software_speicher.csv.",
        base_demand_twh=510.0,
        ev_millions=14.0,
        heat_pumps_millions=6.0,
        electrolysis_twh=45.0,
        pv_gw=215.0,
        wind_onshore_gw=115.0,
        wind_offshore_gw=30.0,
        utility_battery_share_pct=45.0,
        home_battery_share_pct=55.0,
        battery_power_gw=65.0,
        battery_gwh=135.0,
        electrolyzer_gw=25.0,
        seasonal_h2_twh=20.0,
        reserve_gw=65.0,
    ),
    ScenarioInput(
        scenario_id="agora-2030",
        name="2030 — Agora Referenz (Big 5)",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="Agora-Referenz 2030 mit Speicherkosten aus costs_2030_software_speicher.csv.",
        base_demand_twh=505.0,
        ev_millions=12.0,
        heat_pumps_millions=5.0,
        electrolysis_twh=38.0,
        pv_gw=200.0,
        wind_onshore_gw=110.0,
        wind_offshore_gw=30.0,
        utility_battery_share_pct=45.0,
        home_battery_share_pct=55.0,
        battery_power_gw=45.0,
        battery_gwh=95.0,
        electrolyzer_gw=20.0,
        seasonal_h2_twh=14.0,
        reserve_gw=55.0,
    ),
    ScenarioInput(
        scenario_id="klimaneutral-2045",
        name="2045 — Klimaneutralität (100 % Pfad)",
        target_year=2045,
        weather_year=2023,
        is_preset=True,
        justification="Klimaneutralitätspfad 2045 mit Speicherkosten aus costs_2045_software_speicher.csv.",
        base_demand_twh=530.0,
        ev_millions=36.0,
        heat_pumps_millions=14.5,
        electrolysis_twh=180.0,
        pv_gw=400.0,
        wind_onshore_gw=165.0,
        wind_offshore_gw=70.0,
        utility_battery_share_pct=70.0,
        home_battery_share_pct=30.0,
        battery_power_gw=140.0,
        battery_gwh=380.0,
        electrolyzer_gw=55.0,
        seasonal_h2_twh=55.0,
        reserve_gw=85.0,
        sector_coupling_share_pct=48.0,
        dsm_share_pct=65.0,
    ),
]


def _annuity(wacc_pct: float, lifetime: float) -> float:
    n = float(lifetime)
    i = float(wacc_pct) / 100.0
    if i <= 1e-6:
        return 1.0 / n
    q = (1.0 + i) ** n
    return (i * q) / (q - 1.0)


def _load_real_netzlast_profile() -> np.ndarray:
    """Liest ausschliesslich das echte 15-Min-Lastprofil aus 01_Netzlast.csv (ohne Kostenbezug, ohne Fallback)."""
    files = [f for f in sorted(RAW_DIR.glob("*.csv")) if "netzlast" in f.name.lower()]
    if not files:
        raise FileNotFoundError("01_Netzlast.csv fehlt in workspace-data/01-raw/.")

    raw = pl.read_csv(files[0], separator=";", infer_schema_length=0, encoding="utf8-lossy")
    cols = {c.lstrip("\ufeff").strip().lower(): c for c in raw.columns}
    base_col = next(
        (v for k, v in cols.items() if k.startswith(("netzlast [mwh]", "netzlast_2025", "gesamt (netzlast)"))),
        None,
    )
    if base_col is None:
        raise KeyError("Netzlast-Spalte in 01_Netzlast.csv nicht gefunden.")

    s = pl.col(base_col).cast(pl.Utf8).str.strip_chars()
    num = pl.when(s.str.contains(",")).then(s.str.replace_all(r"\.", "").str.replace(",", ".")).otherwise(s)
    arr = raw.select(num.cast(pl.Float64, strict=False)).to_series().drop_nulls().to_numpy()
    if len(arr) == 0:
        raise ValueError("01_Netzlast.csv enthaelt keine gueltigen Lastwerte.")
    return arr


def _csv_time_axes(year: int) -> tuple[np.ndarray, np.ndarray]:
    """Physical UTC slots and corresponding German local labels (2015–2025)."""
    if not 2015 <= year <= 2025:
        raise ValueError("CSV-Modus: Zeitachsen nur fuer Basisjahre 2015-2025 definiert.")
    from datetime import date, timedelta

    def last_sunday(month: int) -> date:
        end = date(year, month, 31)
        return end - timedelta(days=(end.weekday() + 1) % 7)

    def epoch(text: str) -> int:
        return int(np.datetime64(text, "ms").astype(np.int64))

    hour = 3_600_000
    quarter = 900_000
    begin = epoch(f"{year}-01-01T00:00:00") - hour
    end = epoch(f"{year + 1}-01-01T00:00:00") - hour
    utc = np.arange(begin, end, quarter, dtype=np.int64)
    spring = epoch(f"{last_sunday(3).isoformat()}T01:00:00")
    autumn = epoch(f"{last_sunday(10).isoformat()}T01:00:00")
    local = utc + hour + np.where((utc >= spring) & (utc < autumn), hour, 0)
    return utc, local


def _csv_year_rows(df: pl.DataFrame, year: int) -> pl.DataFrame:
    begin = int(np.datetime64(f"{year}-01-01", "ms").astype(np.int64))
    end = int(np.datetime64(f"{year + 1}-01-01", "ms").astype(np.int64))
    return df.filter((pl.col("start_ms") >= begin) & (pl.col("start_ms") < end))


def _compute_csv_generation_frame(
    year: int, p_neu: dict, p_alt: dict, slots: dict | None
) -> tuple[pl.DataFrame, str]:
    """Read the chronological original source for CSV mode only.

    Do not alter the original MS4 importer or its parquet. Keep both occurrences
    of the autumn clock hour if the raw source proves the full physical sequence.
    Preserve the existing MS4 scaling and calendar-slot bio/hydro policy.
    """
    from simulation_engine.ingestion.smard_pipeline import _normalize_single_gen_csv

    utc, local = _csv_time_axes(year)
    columns = ["pv_mwh", "wind_onshore_mwh", "wind_offshore_mwh",
               "biomass_mwh", "hydro_mwh", "other_ee_mwh"]
    files = [
        f for f in sorted(RAW_DIR.glob("*.csv"))
        if "erzeugung" in f.name.lower()
        and not any(s in f.name.lower() for s in ("installiert", "leistung", "studien"))
    ]
    selected = None
    source = None
    diagnostics = []
    for path in files:
        try:
            frame = _csv_year_rows(_normalize_single_gen_csv(path), year)
            if frame.height == 0:
                continue
            stamps = frame["start_ms"].to_numpy()
            diagnostics.append(f"{path.name}: {frame.height} Werte, {len(np.unique(stamps))} eindeutige Zeitstempel")
            if not np.array_equal(stamps, local):
                continue
            values = np.column_stack([frame[c].to_numpy() for c in columns]).astype(np.float64)
            if not np.isfinite(values).all() or (values < 0).any():
                diagnostics[-1] += " (ungueltige Erzeugungswerte)"
                continue
        except (OSError, ValueError, TypeError, KeyError, pl.exceptions.PolarsError) as exc:
            diagnostics.append(f"{path.name}: {exc}")
            continue
        if selected is None:
            selected, source = values, path.name
        elif not np.array_equal(selected, values):
            raise ValueError(f"CSV-Modus: widerspruechliche vollstaendige Erzeugungsquellen: {source}, {path.name}.")
    if selected is None:
        raise ValueError(
            f"CSV-Modus: keine vollstaendige chronologische Erzeugungs-Originaldatei fuer {year}. "
            f"Erwartet {len(utc)} physische Viertelstunden inklusive doppelter Herbststunde. "
            + " | ".join(diagnostics)
        )

    # Identical installed-capacity scaling as the original generation module.
    e_pv = selected[:, 0] * (p_neu["pv"] / p_alt["pv"] if p_alt["pv"] > 0 else 0.0)
    e_won = selected[:, 1] * (p_neu["wind_onshore"] / p_alt["wind_onshore"] if p_alt["wind_onshore"] > 0 else 0.0)
    e_woff = selected[:, 2] * (p_neu["wind_offshore"] / p_alt["wind_offshore"] if p_alt["wind_offshore"] > 0 else 0.0)
    if slots is not None:
        keys = pl.Series("ms", local).cast(pl.Datetime("ms")).dt.strftime("%m-%d %H:%M").to_list()
        e_bio = np.zeros(len(utc))
        e_hydro = np.zeros(len(utc))
        e_other = np.zeros(len(utc))
        for i, key in enumerate(keys):
            vals = slots.get(key)
            if vals is None and key.startswith("02-29 "):
                vals = slots.get("02-28 " + key[6:])
            if vals is not None:
                e_bio[i], e_hydro[i], e_other[i] = vals
    else:
        e_bio, e_hydro, e_other = selected[:, 3], selected[:, 4], selected[:, 5]

    total = e_pv + e_won + e_woff + e_bio + e_hydro + e_other
    frame = pl.DataFrame({
        "start_ms": utc, "end_ms": utc + 900_000,
        "weather_year": np.full(len(utc), year, dtype=np.int32),
        "pv_mwh": np.round(e_pv, 3), "wind_onshore_mwh": np.round(e_won, 3),
        "wind_offshore_mwh": np.round(e_woff, 3), "biomass_mwh": np.round(e_bio, 3),
        "hydro_mwh": np.round(e_hydro, 3), "other_ee_mwh": np.round(e_other, 3),
        "ee_total_mwh": np.round(total, 3),
    })
    return frame, source


def _csv_profile_match(reference: np.ndarray, demand: np.ndarray) -> dict:
    """Compare equally normalized profiles, not overwrite the modeled values.

    Original model inputs have whole-MWh resolution. First try an exact
    proportional match and a rounded-reference match. Otherwise, accept a
    pointwise deviation of at most the scaled value of 1 historical MWh plus
    0.05 MWh export tolerance. This is a declared alignment tolerance, not a
    claim that the source values are identical.
    """
    factor = float(demand.sum()) / float(reference.sum())
    direct = float(np.max(np.abs(reference * factor - demand)))
    rounded = np.floor(reference + 0.5)
    rounded_diff = float("inf")
    if rounded.sum() > 0:
        rounded_diff = float(np.max(np.abs(
            rounded * (float(demand.sum()) / float(rounded.sum())) - demand
        )))
    if direct <= 0.05:
        return {"ok": True, "methode": "direkt", "max_abweichung_mwh": direct,
                "toleranz_mwh": 0.05}
    if rounded_diff <= 0.05:
        return {"ok": True, "methode": "historische_werte_auf_ganze_mwh_gerundet",
                "max_abweichung_mwh": rounded_diff, "toleranz_mwh": 0.05,
                "max_abweichung_ungerundet_mwh": direct}
    tolerance = factor * 1.0 + 0.05
    return {"ok": direct <= tolerance, "methode": "profilvergleich_mit_1_mwh_basistoleranz",
            "max_abweichung_mwh": direct, "toleranz_mwh": tolerance}


def _verify_csv_demand_reference(year: int, demand: np.ndarray) -> dict:
    """Prove row order against a timestamped historical demand source.

    Scenario CSVs have no timestamps. The original source must have the complete
    local-clock sequence and match the scenario after a uniform scaling.
    """
    from simulation_engine.ingestion.smard_pipeline import _find_col, _extract_time_exprs, _parse_german_col

    _, local = _csv_time_axes(year)
    files = [
        f for f in sorted(RAW_DIR.glob("*.csv"))
        if "verbrauch" in f.name.lower() or "netzlast" in f.name.lower()
    ]
    diagnostics = []
    for path in files:
        try:
            raw = pl.read_csv(path, separator=";", infer_schema_length=0, encoding="utf8-lossy")
            value_col = _find_col(raw.columns, "Gesamt") or _find_col(raw.columns, "Netzlast")
            if value_col is None:
                continue
            s_expr, _ = _extract_time_exprs(raw)
            frame = _csv_year_rows(raw.select([s_expr, _parse_german_col(value_col).alias("load_mwh")]), year)
            if frame.height == 0:
                continue
            diagnostics.append(f"{path.name}: {frame.height} Werte")
            if not np.array_equal(frame["start_ms"].to_numpy(), local):
                diagnostics[-1] += " (Zeitachse nicht exakt)"
                continue
            vals = frame["load_mwh"].to_numpy().astype(np.float64)
            if not np.isfinite(vals).all() or (vals < 0).any() or vals.sum() <= 0:
                diagnostics[-1] += " (ungueltige Verbrauchswerte)"
                continue
            match = _csv_profile_match(vals, demand)
            diagnostics[-1] += (
                f" (max. Abweichung {match['max_abweichung_mwh']:.6f} MWh; "
                f"Toleranz {match['toleranz_mwh']:.6f} MWh)"
            )
            if match["ok"]:
                return {"datei": path.name, **match}
        except (OSError, ValueError, TypeError, KeyError, pl.exceptions.PolarsError) as exc:
            diagnostics.append(f"{path.name}: {exc}")
    raise ValueError(
        f"CSV-Modus: Verbrauchs-Zeilenreihenfolge fuer {year} nicht nachweisbar. "
        "Bitte die originale SMARD-Netzlastdatei mit Zeitstempeln in 01-raw bereitstellen. "
        + " | ".join(diagnostics)
    )


def _load_csv_scenario_demand(p: ScenarioInput, starts: np.ndarray, generation_source: str):
    """Use the verified prepared load profile unchanged, without DSM or additions."""
    basis = p.weather_year if p.verbrauch_basisjahr is None else p.verbrauch_basisjahr
    if basis != p.weather_year:
        raise ValueError("CSV-Modus: Verbrauchsbasisjahr und Wetterjahr muessen uebereinstimmen.")
    profile = get_profile(
        p.target_year, basis, p.verbrauch_szenario,
        ev_share=p.verbrauch_ev_anteil, flex_share=p.verbrauch_flex_anteil,
    )
    demand = np.asarray(profile["gesamt_mwh"], dtype=np.float64)
    expected, _ = _csv_time_axes(basis)
    if len(demand) != len(expected) or not np.array_equal(starts, expected):
        raise ValueError("CSV-Modus: UTC-Zeitachsen stimmen nicht ueberein.")
    reference = _verify_csv_demand_reference(basis, demand)
    info = dict(profile["kennzahlen"])
    info["modus"] = "csv"
    info["dsm_aktiv"] = False
    info["zeitstempel_geprueft"] = True
    info["zeitbasis"] = "UTC; lokale SMARD-Zeit mit Sommer-/Winterzeit"
    info["erzeugungsreferenz"] = generation_source
    info["verbrauchsreferenz"] = reference["datei"]
    info["zeitachsen_referenzvergleich"] = reference
    print(f"CSV-ZEITACHSEN OK: {basis}, {len(demand)} Viertelstunden, {info['gesamt_twh']:.6f} TWh", flush=True)
    print(f"Referenzvergleich: {reference}", flush=True)
    return demand, info


def simulate_scenario_15min(p: ScenarioInput) -> dict:
    dt = 0.25

    # 1. Speicherkosten & Wirkungsgrade AUSSCHLIESSLICH aus der echten costs_<target_year>_software_speicher.csv
    cost_rec = get_cost_record_for_year(p.target_year)
    techs = cost_rec["technologies"]
    u_b = techs["utility battery"]
    h_b = techs["home battery"]
    ptg_t = techs["electrolysis"]
    cav_t = techs["hydrogen storage underground"]
    gud_t = techs["hydrogen_reconversion_CCGT"]
    phs_t = techs["PHS"]

    w_u = max(0.0, min(1.0, p.utility_battery_share_pct / 100.0))
    w_h = 1.0 - w_u
    inv_p_bat = w_u * u_b["investment_power"] + w_h * h_b["investment_power"]
    inv_e_bat = w_u * u_b["investment_energy"] + w_h * h_b["investment_energy"]
    fom_bat = w_u * u_b["FOM"] + w_h * h_b["FOM"]
    vom_bat = w_u * u_b["VOM"] + w_h * h_b["VOM"]
    eta_bat = w_u * u_b["efficiency"] + w_h * h_b["efficiency"]
    life_p_bat = w_u * u_b["lifetime_power"] + w_h * h_b["lifetime_power"]
    life_e_bat = w_u * u_b["lifetime_energy"] + w_h * h_b["lifetime_energy"]

    # 2. Echte 15-Min-Erzeugung aus SMARD + Biomasse_und_Wasserkraft_fuer_2025.csv + smard_installierte_leistung.csv
    caps = load_installed_capacities()
    if p.weather_year not in caps or 2025 not in caps:
        raise ValueError(f"Installierte Leistung fuer {p.weather_year} bzw. 2025 fehlt in smard_installierte_leistung.csv.")
    cap25 = caps[2025]
    slots = _load_constant_2025_bio_hydro_slots()

    p_neu_mw = {
        "pv": p.pv_gw * 1000.0,
        "wind_onshore": p.wind_onshore_gw * 1000.0,
        "wind_offshore": p.wind_offshore_gw * 1000.0,
        "biomass": cap25["biomass"],
        "hydro": cap25["hydro"],
        "other_ee": cap25["other_ee"],
    }
    generation_source = None
    if p.verbrauch_szenario is not None:
        gen_df, generation_source = _compute_csv_generation_frame(
            p.weather_year, p_neu_mw, caps[p.weather_year], slots
        )
    else:
        _, gen_df = _compute_year_frame(p.weather_year, p_neu_mw, caps[p.weather_year], cap25, slots)

    starts = gen_df["start_ms"].to_numpy()
    gen_pv = gen_df["pv_mwh"].to_numpy()
    gen_won = gen_df["wind_onshore_mwh"].to_numpy()
    gen_woff = gen_df["wind_offshore_mwh"].to_numpy()
    gen_bh = gen_df["biomass_mwh"].to_numpy() + gen_df["hydro_mwh"].to_numpy() + gen_df["other_ee_mwh"].to_numpy()
    ee_raw = gen_df["ee_total_mwh"].to_numpy()
    n = len(ee_raw)

    # 3. Verbrauch: CSV-Modus (optional) oder unveraendertes bisheriges Modell.
    verbrauch_info = None
    if p.verbrauch_szenario is not None:
        demand, verbrauch_info = _load_csv_scenario_demand(p, starts, generation_source)
    else:
        # 3. Echte 15-Min-Netzlast aus 01_Netzlast.csv skaliert auf Szenario-Verbrauch + Water-Filling DSM
        raw_load_prof = _load_real_netzlast_profile()
        if len(raw_load_prof) >= n:
            load_slice = raw_load_prof[:n]
        else:
            # Schalttag (35.136 vs. 35.040): letzten Tag sauber anfuegen
            extra = raw_load_prof[-(n - len(raw_load_prof)) :]
            load_slice = np.concatenate([raw_load_prof, extra])
        load_norm = load_slice / float(np.sum(load_slice))

        total_demand_twh = p.base_demand_twh + p.ev_millions * 2.6 + p.heat_pumps_millions * 4.5 + p.electrolysis_twh
        total_mwh = total_demand_twh * 1e6

        sec_share = max(0.05, min(0.65, p.sector_coupling_share_pct / 100.0))
        dsm_frac = max(0.0, min(0.9, p.dsm_share_pct / 100.0))
        classic_load = load_norm * (total_mwh * (1.0 - sec_share))

        hours = ((starts / 3600000.0) % 24.0)
        months = ((starts / (86400000.0 * 30.4375)) % 12.0)
        sec_w = (1.0 + 0.55 * np.cos((months - 0.5) / 12.0 * 2.0 * np.pi)) * (1.0 + 0.45 * np.exp(-((hours - 18.5) / 2.8) ** 2))
        sec_profile = (sec_w / np.sum(sec_w)) * (total_mwh * sec_share)

        fixed_load = classic_load + sec_profile * (1.0 - dsm_frac)
        flex_pool = sec_profile * dsm_frac
        demand = np.copy(fixed_load)

        block_q = max(4, int(round(p.dsm_window_hours * 4)))
        for s0 in range(0, n, block_q):
            s1 = min(n, s0 + block_q)
            b_flex = float(np.sum(flex_pool[s0:s1]))
            if b_flex > 0:
                shifted = b_flex * p.dsm_rebound_factor
                r_seg = fixed_load[s0:s1] - ee_raw[s0:s1]
                lo_w = float(np.min(r_seg))
                hi_w = float(np.max(r_seg)) + shifted / max(1, s1 - s0) + 1.0
                for _ in range(14):
                    mid_w = 0.5 * (lo_w + hi_w)
                    if float(np.sum(np.maximum(0.0, mid_w - r_seg))) < shifted:
                        lo_w = mid_w
                    else:
                        hi_w = mid_w
                demand[s0:s1] += np.maximum(0.0, hi_w - r_seg)

    # 4. Speicher-Kaskade exakt nach Dokument 1.pdf & CSV-Wirkungsgraden (ohne fossilen Fallback!)
    bat_max = p.battery_gwh * 1000.0
    bat_min = bat_max * (p.battery_min_soc_pct / 100.0)
    bat_step = p.battery_power_gw * 1000.0 * dt
    bat_soc = max(bat_min, bat_max * (p.battery_init_soc_pct / 100.0))

    phs_max = p.phs_cap_gwh * 1000.0
    phs_step = p.phs_power_gw * 1000.0 * dt
    eta_phs = math.sqrt(phs_t["efficiency"])
    phs_soc = phs_max * 0.5

    h2_max = p.seasonal_h2_twh * 1e6
    ptg_gw = p.electrolyzer_gw
    ptg_step = ptg_gw * 1000.0 * dt
    gud_step = p.reserve_gw * 1000.0 * dt
    eta_ptg = ptg_t["efficiency"]
    eta_gud = gud_t["efficiency"]
    h2_soc = h2_max * (p.h2_init_soc_pct / 100.0)

    curt = bat_out = phs_out = ptg_in = h2_in = gud_out = unserved = 0.0
    lol_q = 0
    peak_uncovered_mw = 0.0
    cur_def_run = max_def_run = 0.0

    for r in (demand - ee_raw).tolist():
        if r < 0:
            cur_def_run = 0.0
            sur = -r
            if bat_max > 0 and bat_step > 0:
                ch_b = min(sur, bat_step, max(0.0, bat_max - bat_soc) / eta_bat)
                bat_soc += ch_b * eta_bat
                sur -= ch_b
            if phs_max > 0 and phs_step > 0 and sur > 0:
                ch_p = min(sur, phs_step, max(0.0, phs_max - phs_soc) / eta_phs)
                phs_soc += ch_p * eta_phs
                sur -= ch_p
            if h2_max > 0 and ptg_step > 0 and sur > 0:
                ch_h = min(sur, ptg_step, max(0.0, h2_max - h2_soc) / eta_ptg)
                h2_soc += ch_h * eta_ptg
                ptg_in += ch_h
                h2_in += ch_h * eta_ptg
                sur -= ch_h
            curt += sur
        elif r > 0:
            def_val = r
            if bat_max > 0 and bat_step > 0 and bat_soc > bat_min:
                dis_b = min(def_val, bat_step, (bat_soc - bat_min) * eta_bat)
                bat_soc -= dis_b / eta_bat
                bat_out += dis_b
                def_val -= dis_b
            if phs_max > 0 and phs_step > 0 and phs_soc > 0 and def_val > 0:
                dis_p = min(def_val, phs_step, phs_soc * eta_phs)
                phs_soc -= dis_p / eta_phs
                phs_out += dis_p
                def_val -= dis_p
            if gud_step > 0 and h2_soc > 0 and def_val > 0:
                dis_h = min(def_val, gud_step, h2_soc * eta_gud)
                h2_soc -= dis_h / eta_gud
                gud_out += dis_h
                def_val -= dis_h

            if def_val > 0.05:
                unserved += def_val
                lol_q += 1
                cur_def_run += def_val
                if cur_def_run > max_def_run:
                    max_def_run = cur_def_run
                if def_val / dt > peak_uncovered_mw:
                    peak_uncovered_mw = def_val / dt
            else:
                cur_def_run = 0.0
        else:
            cur_def_run = 0.0

    # 5. Speicherkosten EXAKT nach formula_hint der geladenen costs_<Jahr>_software_speicher.csv (0 % Fremd-/Fallback-Kosten!)
    bat_capex = (
        p.battery_power_gw * 1e6 * inv_p_bat * _annuity(p.wacc_pct, life_p_bat)
        + p.battery_gwh * 1e6 * inv_e_bat * _annuity(p.wacc_pct, life_e_bat)
    )
    bat_opex = p.battery_power_gw * 1e6 * inv_p_bat * (fom_bat / 100.0) + bat_out * vom_bat

    phs_capex = p.phs_power_gw * 1e6 * phs_t["investment"] * _annuity(p.wacc_pct, phs_t["lifetime"])
    phs_opex = p.phs_power_gw * 1e6 * phs_t["investment"] * (phs_t["FOM"] / 100.0) + phs_out * phs_t["VOM"]

    ptg_capex = ptg_gw * 1e6 * ptg_t["investment"] * _annuity(p.wacc_pct, ptg_t["lifetime"])
    ptg_opex = ptg_gw * 1e6 * ptg_t["investment"] * (ptg_t["FOM"] / 100.0) + ptg_in * ptg_t["VOM"]

    cav_capex = p.seasonal_h2_twh * 1e9 * cav_t["investment"] * _annuity(p.wacc_pct, cav_t["lifetime"])
    cav_opex = p.seasonal_h2_twh * 1e9 * cav_t["investment"] * (cav_t["FOM"] / 100.0) + h2_in * cav_t["VOM"]

    gud_capex = p.reserve_gw * 1e6 * gud_t["investment"] * _annuity(p.wacc_pct, gud_t["lifetime"])
    gud_opex = p.reserve_gw * 1e6 * gud_t["investment"] * (gud_t["FOM"] / 100.0) + gud_out * gud_t["VOM"]

    capex_bn = (bat_capex + phs_capex + ptg_capex + cav_capex + gud_capex) / 1e9
    opex_bn = (bat_opex + phs_opex + ptg_opex + cav_opex + gud_opex) / 1e9
    total_cost_bn = capex_bn + opex_bn

    total_actual_mwh = float(np.sum(demand))
    ee_share_pct = max(0.0, min(100.0, ((total_actual_mwh - unserved) / max(1.0, total_actual_mwh)) * 100.0))
    lol_hours = lol_q * dt
    cost_per_mwh = (total_cost_bn * 1000.0) / max(1.0, total_actual_mwh / 1e6)

    target_goal = 95.0 if p.target_year >= 2045 else 80.0
    climate_score = min(100.0, (ee_share_pct / target_goal) * 85.0 + (15.0 if ee_share_pct >= target_goal else 0.0))
    security_score = max(0.0, 100.0 - lol_hours * 2.0)
    economy_score = max(10.0, min(100.0, 100.0 - total_cost_bn * 1.4))

    return {
        **({"verbrauch": verbrauch_info} if verbrauch_info is not None else {}),
        "total_demand_twh": round(total_actual_mwh / 1e6, 1),
        "ee_share_pct": round(ee_share_pct, 1),
        "curtailment_twh": round(curt / 1e6, 1),
        "backup_twh": round(unserved / 1e6, 1),
        "unserved_gwh": round(unserved / 1e3, 2),
        "lol_hours": round(lol_hours, 2),
        "peak_backup_gw": round(peak_uncovered_mw / 1000.0, 1),
        "max_dunkelflaute_twh": round(max_def_run / 1e6, 2),
        "storage_supplied_twh": round((bat_out + phs_out + gud_out) / 1e6, 1),
        "capex_bn": round(capex_bn, 2),
        "opex_bn": round(opex_bn, 2),
        "total_cost_bn": round(total_cost_bn, 2),
        "cost_eur_per_mwh": round(cost_per_mwh, 1),
        "generation_split_twh": {
            "pv": round(float(np.sum(gen_pv)) / 1e6, 1),
            "wind_onshore": round(float(np.sum(gen_won)) / 1e6, 1),
            "wind_offshore": round(float(np.sum(gen_woff)) / 1e6, 1),
            "bio_hydro": round(float(np.sum(gen_bh)) / 1e6, 1),
        },
        "triangle_scores": {
            "climate": round(climate_score, 1),
            "security": round(security_score, 1),
            "economy": round(economy_score, 1),
        },
    }


def save_and_run_scenario(params: ScenarioInput) -> dict:
    result = simulate_scenario_15min(params)
    SCENARIOS_DIR.mkdir(parents=True, exist_ok=True)
    record = {"params": params.model_dump(), "result": result}
    (SCENARIOS_DIR / (params.scenario_id + ".json")).write_text(json.dumps(record, indent=2, ensure_ascii=False), encoding="utf-8")

    with get_db() as con:
        con.execute(
            """
            INSERT OR REPLACE INTO scenarios
            (scenario_id, name, target_year, is_preset, params_json, result_json)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [
                params.scenario_id,
                params.name,
                params.target_year,
                params.is_preset,
                json.dumps(params.model_dump(), ensure_ascii=False),
                json.dumps(result, ensure_ascii=False),
            ],
        )
    return record


def ensure_default_scenarios() -> None:
    with get_db() as con:
        cnt = con.execute("SELECT COUNT(*) FROM scenarios").fetchone()[0]
    if cnt == 0:
        for preset in DEFAULT_PRESETS:
            save_and_run_scenario(preset)


def list_all_scenarios() -> list[dict]:
    ensure_default_scenarios()
    with get_db() as con:
        rows = con.execute("SELECT params_json, result_json FROM scenarios ORDER BY is_preset DESC, target_year ASC, name ASC").fetchall()
    return [{"params": ScenarioInput(**json.loads(r[0])).model_dump(), "result": json.loads(r[1])} for r in rows]


def delete_scenario_by_id(scenario_id: str) -> None:
    with get_db() as con:
        con.execute("DELETE FROM scenarios WHERE scenario_id = ? AND is_preset = FALSE", [scenario_id])
    snap = SCENARIOS_DIR / (scenario_id + ".json")
    if snap.exists():
        snap.unlink()
