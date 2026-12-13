from datetime import datetime
import math
import numpy as np
import polars as pl
from simulation_engine.config import PROCESSED_DIR, RAW_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import get_db
from simulation_engine.domain.generation_ms4 import (
    HISTORICAL_CAPACITY_FALLBACK_MW,
    _compute_year_frame,
    _load_constant_2025_bio_hydro_slots,
    evaluate_ms4_scenario,
    get_complete_weather_years,
    load_installed_capacities,
    load_study_scenarios,
)
from simulation_engine.domain.scenario_simulator import ScenarioInput, list_all_scenarios, save_and_run_scenario
from simulation_engine.domain.storage_costs_service import SUPPORTED_COST_YEARS, load_all_storage_cost_years

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"

HIST = "HISTORISCH_GEMESSEN"
PROJ = "PROJEKTION_STUDIENPAKET"
SCEN = "AKTIVES_SZENARIO"
COSTS = "PYPSA_KOSTENDATENBANK"

PACKAGE_IDS = ["min_2030", "mittel_2030", "max_2030", "min_2045", "mittel_2045", "max_2045"]
WEATHER_YEARS = list(range(2016, 2026))
HIST_YEARS = list(range(2016, 2027))
IST_YEARS = list(range(2020, 2027))
CARRIER_COLS = {
    "pv": "pv_mwh",
    "wind_onshore": "wind_onshore_mwh",
    "wind_offshore": "wind_offshore_mwh",
    "biomasse": "biomass_mwh",
    "wasserkraft": "hydro_mwh",
    "sonstige_ee": "other_ee_mwh",
}
DEMAND_FALLBACK_TWH = {
    "min_2030": 516.0, "mittel_2030": 609.0, "max_2030": 722.0,
    "min_2045": 900.0, "mittel_2045": 1050.0, "max_2045": 1267.0,
}

SCENARIO_TARGET_YEARS = [2025, 2030, 2035, 2040, 2045, 2050]
SCENARIO_WEATHER_YEARS = [2020, 2021, 2022, 2023, 2024, 2025]

SCENARIO_RANGES: dict[str, tuple[float, float, str]] = {
    "base_demand_twh": (420, 620, "Klassischer Grundverbrauch [TWh]"),
    "ev_millions": (1, 42, "Elektroautos [Mio.]"),
    "heat_pumps_millions": (1, 18, "Wärmepumpen [Mio.]"),
    "electrolysis_twh": (0, 250, "Elektrolyse / Industrie-H2 [TWh]"),
    "pv_gw": (80, 500, "Photovoltaik [GW]"),
    "wind_onshore_gw": (60, 220, "Wind Onshore [GW]"),
    "wind_offshore_gw": (8, 90, "Wind Offshore [GW]"),
    "biomass_gw": (4, 16, "Biomasse [GW]"),
    "hydro_gw": (3, 8, "Wasserkraft [GW]"),
    "battery_power_gw": (0, 200, "Batterieleistung gesamt [GW]"),
    "battery_gwh": (0, 600, "Batteriekapazität gesamt [GWh]"),
    "utility_battery_share_pct": (0, 100, "Anteil Großbatterien [%]"),
    "battery_init_soc_pct": (0, 100, "Batterie Start-SoC [%]"),
    "battery_min_soc_pct": (0, 30, "Batterie Mindest-SoC / DoD [%]"),
    "phs_power_gw": (0, 20, "Pumpspeicher-Leistung PHS [GW]"),
    "phs_cap_gwh": (0, 100, "Pumpspeicher-Kapazität PHS [GWh]"),
    "electrolyzer_gw": (0, 100, "Elektrolyse-Leistung [GW]"),
    "seasonal_h2_twh": (0, 100, "H2-Kavernenkapazität [TWh]"),
    "h2_init_soc_pct": (0, 100, "H2-Startfüllstand 1. Januar [%]"),
    "reserve_gw": (0, 120, "H2-GuD Rückverstromungsleistung [GW]"),
    "sector_coupling_share_pct": (5, 65, "Sektorkopplungsanteil [%]"),
    "dsm_share_pct": (0, 90, "DSM-Verschiebeanteil [%]"),
    "dsm_window_hours": (1, 24, "DSM-Verschiebedauer [h]"),
    "dsm_rebound_factor": (1.0, 1.2, "DSM Rebound-Faktor [-]"),
    "wacc_pct": (1, 12, "Kalkulatorischer Zinssatz WACC [%]"),
}


def _r(v: float, d: int = 2) -> float:
    return round(float(v), d)


def _snap_cost_year(yr: int) -> int:
    return min(SUPPORTED_COST_YEARS, key=lambda y: abs(y - yr))


def _annuity(wacc_pct: float, years: float) -> float:
    n = max(1.0, float(years))
    i = float(wacc_pct) / 100.0
    if i <= 1e-6:
        return 1.0 / n
    q = (1.0 + i) ** n
    return (i * q) / (q - 1.0)


def _de(col: str) -> pl.Expr:
    s = pl.col(col).cast(pl.Utf8).str.strip_chars()
    num = pl.when(s.str.contains(",")).then(s.str.replace_all(r"\.", "").str.replace(",", ".")).otherwise(s)
    return pl.when(s.is_in(["", "-", "–"])).then(None).otherwise(num.cast(pl.Float64, strict=False))


def _load_netzlast() -> tuple[np.ndarray, dict[str, float]]:
    files = [f for f in sorted(RAW_DIR.glob("*.csv")) if "netzlast" in f.name.lower()]
    if not files:
        raise FileNotFoundError("01_Netzlast.csv fehlt in 01-raw/")
    raw = pl.read_csv(files[0], separator=";", infer_schema_length=0, encoding="utf8-lossy")
    cols = {c.lstrip("\ufeff").strip().lower(): c for c in raw.columns}

    def find(*prefixes: str) -> str | None:
        for p in prefixes:
            for k, v in cols.items():
                if k.startswith(p):
                    return v
        return None

    base_col = find("netzlast [mwh]", "netzlast_2025", "gesamt (netzlast)")
    if base_col is None:
        raise KeyError("Netzlast-Spalte nicht gefunden")
    profile = raw.select(_de(base_col)).to_series().drop_nulls().to_numpy()

    targets = dict(DEMAND_FALLBACK_TWH)
    for key, prefixes in (
        ("min_2030", ("min_nettoverbrauch",)),
        ("mittel_2030", ("mittelwert_nettoverbrauch",)),
        ("max_2030", ("max_ nettoverbrauch", "max_nettoverbrauch")),
    ):
        c = find(*prefixes)
        if c:
            vals = raw.select(_de(c)).to_series().drop_nulls()
            if len(vals) > 0:
                targets[key] = float(vals[0])
    return profile, targets


def _check(args: dict, key: str, allowed: list, required: bool = True):
    val = args.get(key)
    if val is None:
        if required:
            raise ValueError(f"Parameter '{key}' fehlt. Erlaubt: {allowed}")
        return None
    if key.endswith("year"):
        val = int(val)
    if val not in allowed:
        raise ValueError(f"Ungültiger Wert für '{key}': {val}. Erlaubt: {allowed}")
    return val


def _find_scenario_record(scenario_ref: str | None) -> dict:
    all_scens = list_all_scenarios()
    if not all_scens:
        raise RuntimeError("Keine Szenarien in DuckDB gefunden.")
    if not scenario_ref:
        return all_scens[0]

    ref_clean = scenario_ref.strip().lower()
    for s in all_scens:
        if s["params"]["scenario_id"].lower() == ref_clean or s["params"]["name"].strip().lower() == ref_clean:
            return s
    for s in all_scens:
        if ref_clean in s["params"]["name"].lower() or s["params"]["name"].lower() in ref_clean:
            return s
    return all_scens[0]


# ===========================================================================
# ZENTRALES TOOL FUER DAS AKTIVE SZENARIO (Exakt identische Zahlen wie im UI!)
# ===========================================================================
def tool_inspect_active_scenario(args: dict) -> dict:
    """Liefert ALLE Kennzahlen, Tabellenspalten (inkl. P_alt & Studienziel-GW) und Graph-Extrempunkte des aktiven Szenarios."""
    rec = _find_scenario_record(args.get("scenario_name") or args.get("scenario_id"))
    p = rec["params"]
    res_studio = rec["result"]

    caps = load_installed_capacities()
    valid_years = get_complete_weather_years(caps)
    slots = _load_constant_2025_bio_hydro_slots()
    cap25 = caps.get(2025, HISTORICAL_CAPACITY_FALLBACK_MW[2025])

    req_wy = args.get("weather_year")
    wy = int(req_wy) if req_wy and int(req_wy) in valid_years else int(p.get("weather_year", 2023))
    if wy not in valid_years and valid_years:
        wy = valid_years[-1]

    p_neu_scen = {
        "pv": float(p["pv_gw"]) * 1000.0,
        "wind_onshore": float(p["wind_onshore_gw"]) * 1000.0,
        "wind_offshore": float(p["wind_offshore_gw"]) * 1000.0,
        "biomass": cap25["biomass"],
        "hydro": cap25["hydro"],
        "other_ee": cap25["other_ee"],
    }

    cur_summary, df = _compute_year_frame(wy, p_neu_scen, caps[wy], cap25, slots)

    # Exakte Zeitpunkte von Minimum (6,6 GW) & Maximum (172,9 GW) aus dem unteren 15-Min-Graphen!
    ee_arr = df["ee_total_mwh"].to_numpy()
    min_idx = int(np.argmin(ee_arr))
    max_idx = int(np.argmax(ee_arr))
    min_ts = pl.Series([int(df["start_ms"][min_idx])]).cast(pl.Datetime("ms")).dt.strftime("%d.%m.%Y %H:%M")[0]
    max_ts = pl.Series([int(df["start_ms"][max_idx])]).cast(pl.Datetime("ms")).dt.strftime("%d.%m.%Y %H:%M")[0]

    # 10-Jahres-Check Tabelle (alle Wetterjahre 2016-2025)
    all_wy_twh: dict[str, float] = {}
    for y in valid_years:
        s_y, _ = _compute_year_frame(y, p_neu_scen, caps[y], cap25, slots)
        all_wy_twh[str(y)] = s_y["total_ee_twh"]
    weakest_wy = int(min(all_wy_twh, key=lambda k: all_wy_twh[k])) if all_wy_twh else wy

    # Studienziele (2030 bzw. 2045) in TWh UND je Anlage in GW (Min / Mittel / Max + Delta + >Max/<Min)
    study_yr = 2045 if int(p.get("target_year", 2030)) >= 2040 else 2030
    study_pkgs = {s["scenario_id"]: s for s in load_study_scenarios()}
    min_pkg = study_pkgs.get(f"min_{study_yr}")
    mittel_pkg = study_pkgs.get(f"mittel_{study_yr}")
    max_pkg = study_pkgs.get(f"max_{study_yr}")

    def pkg_twh(pkg: dict | None) -> float:
        if not pkg:
            return 0.0
        sm, _ = _compute_year_frame(wy, pkg["p_inst_neu_mw"], caps[wy], cap25, slots)
        return sm["total_ee_twh"]

    twh_min, twh_mittel, twh_max = pkg_twh(min_pkg), pkg_twh(mittel_pkg), pkg_twh(max_pkg)

    # Komplette 6-Zeilen-Anlagentabelle exakt wie auf dem Bildschirm (inkl. P_alt & Studien-Korridor!)
    tech_table = {}
    for k in ("pv", "wind_onshore", "wind_offshore", "biomass", "hydro", "other_ee"):
        alt_gw = _r(cur_summary["p_alt_mw"][k] / 1000.0, 1)
        scen_gw = _r(p_neu_scen[k] / 1000.0, 1)
        row_info: dict = {
            "p_alt_gw": alt_gw,
            "szenario_gw": scen_gw,
            "sf": cur_summary["sf"][k],
            "e_ziel_twh": cur_summary["energy_twh"][k],
            "vlh_h": int(cur_summary["vlh_h"][k]),
        }
        if k in ("pv", "wind_onshore", "wind_offshore") and min_pkg and mittel_pkg and max_pkg:
            g_min = _r(min_pkg["p_inst_neu_mw"][k] / 1000.0, 0)
            g_mid = _r(mittel_pkg["p_inst_neu_mw"][k] / 1000.0, 0)
            g_max = _r(max_pkg["p_inst_neu_mw"][k] / 1000.0, 0)
            diff_mid = _r(scen_gw - g_mid, 1)
            status = "über Max (>Max)" if scen_gw > g_max else "unter Min (<Min)" if scen_gw < g_min else "im Studien-Korridor"
            row_info["studienziele_min_mittel_max_gw"] = f"{int(g_min)} / {int(g_mid)} / {int(g_max)} GW"
            row_info["delta_zu_mittel_gw"] = diff_mid
            row_info["korridor_einordnung"] = status
        else:
            row_info["korridor_einordnung"] = "Basis 2025 konstant (SF = 1)"
        tech_table[k] = row_info

    return {
        "datentyp": SCEN,
        "aktives_szenario_name": p["name"],
        "zieljahr": p["target_year"],
        "wetterjahr": wy,
        "intervalle": cur_summary["intervals"],
        "gesamt_oekostrom_twh": cur_summary["total_ee_twh"],
        "niedrigste_leistung_gw": cur_summary["min_power_gw"],
        "zeitpunkt_niedrigste_leistung": min_ts,
        "hoechste_leistung_gw": cur_summary["max_power_gw"],
        "zeitpunkt_hoechste_leistung": max_ts,
        "schwaechstes_wetterjahr": weakest_wy,
        "anlagen_tabelle": tech_table,
        "zehn_jahres_check_twh": all_wy_twh,
        "vergleich_studienziele_csv": {
            "vergleichsjahr": study_yr,
            "studien_korridor_twh": f"{int(round(twh_min))} / {int(round(twh_mittel))} / {int(round(twh_max))} TWh",
            "studien_mittel_twh": twh_mittel,
            "differenz_szenario_zu_mittel_twh": _r(cur_summary["total_ee_twh"] - twh_mittel, 1),
        },
        "szenario_gesamtbilanz": {
            "gesamtstromverbrauch_twh": res_studio.get("total_demand_twh"),
            "ee_anteil_am_verbrauch_pct": res_studio.get("ee_share_pct"),
            "abregelung_twh": res_studio.get("curtailment_twh"),
            "reserve_spitze_gw": res_studio.get("peak_backup_gw"),
            "gesamtkosten_mrd_eur_jahr": res_studio.get("total_cost_bn"),
        },
    }


# ===========================================================================
# WEITERE SPEZIAL-TOOLS (Historie, PyPSA-Kosten, Netzlast, Speicher-Kaskade)
# ===========================================================================
def tool_get_ontology_overview(_: dict) -> dict:
    scenarios = load_study_scenarios()
    caps = load_installed_capacities()
    cost_info = load_all_storage_cost_years()
    return {
        "datentyp": "METADATEN",
        "studien_pakete": [
            {
                "package_id": s["scenario_id"],
                "name": s["name"],
                "zieljahr": s["target_year"],
                "geplante_pv_gw": _r(s["p_inst_neu_mw"]["pv"] / 1000, 1),
                "geplante_wind_onshore_gw": _r(s["p_inst_neu_mw"]["wind_onshore"] / 1000, 1),
                "geplante_wind_offshore_gw": _r(s["p_inst_neu_mw"]["wind_offshore"] / 1000, 1),
            }
            for s in scenarios
        ],
        "gespeicherte_studio_szenarien": [
            {"scenario_id": s["params"]["scenario_id"], "name": s["params"]["name"], "zieljahr": s["params"]["target_year"]}
            for s in list_all_scenarios()
        ],
        "pypsa_kosten_jahre": cost_info["years"],
        "historische_jahre_erzeugung": HIST_YEARS,
        "wetterjahre_projektion": get_complete_weather_years(caps),
        "ist_analyse_jahre": IST_YEARS,
    }


def tool_query_storage_costs(args: dict) -> dict:
    year = _check(args, "year", SUPPORTED_COST_YEARS, required=False) or 2030
    catalog = load_all_storage_cost_years()["data"][str(year)]
    util_pct = float(args.get("utility_share_pct", catalog["defaultUtilitySharePct"]))
    w_u = max(0.0, min(1.0, util_pct / 100.0))
    w_h = 1.0 - w_u
    u = catalog["technologies"]["utility battery"]
    h = catalog["technologies"]["home battery"]
    eta_one = w_u * u.get("efficiency", 0.955) + w_h * h.get("efficiency", 0.955)

    return {
        "datentyp": COSTS,
        "zieljahr": year,
        "csv_datei": catalog["csvFile"] or "PyPSA-Referenzwerte",
        "standard_grossbatterie_pct": catalog["defaultUtilitySharePct"],
        "berechneter_batterie_mix": {
            "grossbatterie_pct": _r(w_u * 100, 1),
            "heimspeicher_pct": _r(w_h * 100, 1),
            "investment_power_eur_kw": _r(w_u * u["investment_power"] + w_h * h["investment_power"], 2),
            "investment_energy_eur_kwh": _r(w_u * u["investment_energy"] + w_h * h["investment_energy"], 2),
            "eta_roundtrip_ac_pct": _r(eta_one * eta_one * 100, 2),
        },
        "elektrolyse_eur_kw": catalog["technologies"]["electrolysis"].get("investment"),
        "h2_kaverne_eur_kwh": catalog["technologies"]["hydrogen storage underground"].get("investment"),
        "h2_gud_eur_kw": catalog["technologies"]["hydrogen_reconversion_CCGT"].get("investment"),
    }


def tool_query_historical_generation(args: dict) -> dict:
    carriers = args.get("carriers") or list(CARRIER_COLS)
    if isinstance(carriers, str):
        carriers = [carriers]
    for c in carriers:
        if c not in CARRIER_COLS:
            raise ValueError(f"Unbekannter Träger '{c}'.")
    year = _check(args, "year", HIST_YEARS, required=False)

    if not MS4_PARQUET_PATH.exists():
        raise FileNotFoundError("ms4_15min.parquet fehlt.")

    sums = ", ".join(f"SUM({col}) / 1e6 AS {key}" for key, col in CARRIER_COLS.items())
    where = f"WHERE year = {int(year)}" if year else ""
    sql = f"SELECT year, COUNT(*) AS n, {sums} FROM read_parquet('{MS4_PARQUET_PATH.as_posix()}') {where} GROUP BY year ORDER BY year"

    with get_db() as con:
        rows = con.execute(sql).fetchall()

    keys = list(CARRIER_COLS)
    years_out = []
    for r in rows:
        per = {k: _r(r[2 + i]) for i, k in enumerate(keys)}
        years_out.append({
            "jahr": int(r[0]),
            "vollstaendig": int(r[1]) >= 34000,
            "auswahl_summe_twh": _r(sum(per[c] for c in carriers)),
            "je_traeger_twh": {c: per[c] for c in carriers},
        })

    complete = sorted([y for y in years_out if y["vollstaendig"]], key=lambda y: y["auswahl_summe_twh"], reverse=True)
    return {
        "datentyp": HIST,
        "quelle": "SMARD realisierte Erzeugung (historisch gemessen 2016-2025)",
        "traeger": carriers,
        "jahre": [y for y in years_out if y["vollstaendig"]],
        "hoechstes_jahr": complete[0]["jahr"] if complete else None,
        "hoechster_wert_twh": complete[0]["auswahl_summe_twh"] if complete else None,
        "niedrigstes_jahr": complete[-1]["jahr"] if complete else None,
        "niedrigster_wert_twh": complete[-1]["auswahl_summe_twh"] if complete else None,
    }


def tool_query_ist_analyse(args: dict) -> dict:
    year = _check(args, "year", IST_YEARS, required=False)
    if not SMARD_PARQUET_PATH.exists():
        raise FileNotFoundError("smard_15min.parquet fehlt.")
    where = "WHERE consumption_mwh > 0" + (f" AND year = {int(year)}" if year else "")
    sql = f"""
        SELECT year,
               COUNT(*) AS intervalle,
               SUM(all_renewable_mwh) / 1e6 AS ee_twh,
               SUM(consumption_mwh) / 1e6 AS verbrauch_twh,
               SUM(all_renewable_mwh) / SUM(consumption_mwh) * 100 AS ee_anteil_pct,
               MIN(all_renewable_mwh / consumption_mwh * 100) AS min_pct,
               strftime(make_timestamp(CAST(arg_min(start_ms, all_renewable_mwh / consumption_mwh) AS BIGINT) * 1000), '%d.%m.%Y %H:%M') AS min_zeit,
               MAX(all_renewable_mwh / consumption_mwh * 100) AS max_pct,
               strftime(make_timestamp(CAST(arg_max(start_ms, all_renewable_mwh / consumption_mwh) AS BIGINT) * 1000), '%d.%m.%Y %H:%M') AS max_zeit
        FROM read_parquet('{SMARD_PARQUET_PATH.as_posix()}')
        {where}
        GROUP BY year ORDER BY year
    """
    with get_db() as con:
        rows = con.execute(sql).fetchall()
    return {
        "datentyp": HIST,
        "bezug": "Historischer EE-Anteil am Gesamtstromverbrauch (SMARD 2020-2026)",
        "jahre": [
            {
                "jahr": int(r[0]), "ee_twh": _r(r[2]), "verbrauch_twh": _r(r[3]),
                "ee_anteil_pct": _r(r[4]), "min_anteil_pct": _r(r[5]), "min_zeitpunkt": r[6],
                "max_anteil_pct": _r(r[7]), "max_zeitpunkt": r[8],
            }
            for r in rows
        ],
    }


def tool_run_erzeugung_ms4(args: dict) -> dict:
    scen_id = str(args.get("package_id") or "mittel_2030")
    wy = _check(args, "weather_year", WEATHER_YEARS, required=False)
    res = evaluate_ms4_scenario(scen_id, wy)
    if not res.get("ready"):
        raise RuntimeError(res.get("message", "Erzeugungsdaten nicht bereit"))
    d = res["detail"]
    return {
        "datentyp": PROJ,
        "studienpaket": res["active_scenario"]["name"],
        "wetterjahr_basis": d["weather_year"],
        "gesamt_oekostrom_twh": d["total_ee_twh"],
        "energie_je_traeger_twh": d["energy_twh"],
        "volllaststunden_h": d["vlh_h"],
        "schwaechstes_wetterjahr": res["weakest_ee_year"],
    }


def tool_query_netzlast(args: dict) -> dict:
    pkg = _check(args, "package_id", PACKAGE_IDS)
    profile, targets = _load_netzlast()
    base_twh = float(np.sum(profile)) / 1e6
    target = targets[pkg]
    sf = target / base_twh
    return {
        "datentyp": PROJ,
        "paket": pkg,
        "basisjahr_2025_twh": _r(base_twh),
        "ziel_verbrauch_twh": _r(target),
        "skalierungsfaktor": _r(sf, 4),
        "spitzenlast_ziel_gw": _r(np.max(profile) * sf * 4 / 1000),
    }


def tool_simulate_storage_dunkelflaute(args: dict) -> dict:
    rec = _find_scenario_record(args.get("scenario_name") or args.get("scenario_id"))
    p = rec["params"]

    wy = int(args.get("weather_year") or p.get("weather_year", 2023))
    c_year = _snap_cost_year(int(p.get("target_year", 2030)))
    cost_rec = load_all_storage_cost_years()["data"][str(c_year)]
    techs = cost_rec["technologies"]

    w_u = float(p.get("utility_battery_share_pct", cost_rec["defaultUtilitySharePct"])) / 100.0
    w_h = 1.0 - w_u
    u_b, h_b = techs["utility battery"], techs["home battery"]
    inv_p = w_u * u_b["investment_power"] + w_h * h_b["investment_power"]
    inv_e = w_u * u_b["investment_energy"] + w_h * h_b["investment_energy"]
    fom_b = w_u * u_b.get("FOM", 0.2512) + w_h * h_b.get("FOM", 0.2512)
    eta_bat = w_u * u_b.get("efficiency", 0.955) + w_h * h_b.get("efficiency", 0.955)
    life_p = w_u * u_b.get("lifetime_power", 10.0) + w_h * h_b.get("lifetime_power", 10.0)
    life_e = w_u * u_b.get("lifetime_energy", 22.5) + w_h * h_b.get("lifetime_energy", 22.5)

    caps = load_installed_capacities()
    cap25 = caps.get(2025, HISTORICAL_CAPACITY_FALLBACK_MW[2025])
    p_neu = {
        "pv": float(p["pv_gw"]) * 1000.0,
        "wind_onshore": float(p["wind_onshore_gw"]) * 1000.0,
        "wind_offshore": float(p["wind_offshore_gw"]) * 1000.0,
        "biomass": cap25["biomass"],
        "hydro": cap25["hydro"],
        "other_ee": cap25["other_ee"],
    }
    _, df = _compute_year_frame(wy, p_neu, caps.get(wy, cap25), cap25, _load_constant_2025_bio_hydro_slots())
    ee = df["ee_total_mwh"].to_numpy()
    n = len(ee)

    total_twh = float(rec["result"].get("total_demand_twh") or 720.0)
    profile, _ = _load_netzlast()
    prof_resized = np.resize(profile, n)
    demand = prof_resized * ((total_twh * 1e6) / max(1.0, float(np.sum(prof_resized))))

    bat_max = float(p.get("battery_gwh", 100.0)) * 1000.0
    bat_min = bat_max * (float(p.get("battery_min_soc_pct", 10.0)) / 100.0)
    bat_step = float(p.get("battery_power_gw", 45.0)) * 250.0
    bat_soc = max(bat_min, bat_max * (float(p.get("battery_init_soc_pct", 50.0)) / 100.0))

    phs_max = float(p.get("phs_cap_gwh", 40.0)) * 1000.0
    phs_step = float(p.get("phs_power_gw", 6.5)) * 250.0
    eta_phs = math.sqrt(techs["PHS"].get("efficiency", 0.75))
    phs_soc = phs_max * 0.5

    h2_max = float(p.get("seasonal_h2_twh", 18.0)) * 1e6
    ptg_step = float(p.get("electrolyzer_gw", p.get("seasonal_power_gw", 20.0))) * 250.0
    gud_step = float(p.get("reserve_gw", 35.0)) * 250.0
    eta_ptg = techs["electrolysis"].get("efficiency", 0.5874)
    eta_gud = techs["hydrogen_reconversion_CCGT"].get("efficiency", 0.57)
    h2_soc = h2_max * (float(p.get("h2_init_soc_pct", 65.0)) / 100.0)

    curt = bat_out = phs_out = gud_out = unserved = 0.0
    peak_def_mw = 0.0
    peak_idx = 0
    consec = max_consec = 0

    for i, r in enumerate((demand - ee).tolist()):
        if r < 0:
            consec = 0
            sur = -r
            ch_b = min(sur, bat_step, max(0.0, bat_max - bat_soc) / eta_bat) if bat_max > 0 else 0.0
            bat_soc += ch_b * eta_bat
            sur -= ch_b
            ch_p = min(sur, phs_step, max(0.0, phs_max - phs_soc) / eta_phs) if phs_max > 0 else 0.0
            phs_soc += ch_p * eta_phs
            sur -= ch_p
            ch_h = min(sur, ptg_step, max(0.0, h2_max - h2_soc) / eta_ptg) if h2_max > 0 else 0.0
            h2_soc += ch_h * eta_ptg
            sur -= ch_h
            curt += sur
        elif r > 0:
            def_val = r
            dis_b = min(def_val, bat_step, max(0.0, bat_soc - bat_min) * eta_bat)
            bat_soc -= dis_b / eta_bat
            bat_out += dis_b
            def_val -= dis_b
            dis_p = min(def_val, phs_step, phs_soc * eta_phs)
            phs_soc -= dis_p / eta_phs
            phs_out += dis_p
            def_val -= dis_p
            dis_h = min(def_val, gud_step, h2_soc * eta_gud)
            h2_soc -= dis_h / eta_gud
            gud_out += dis_h
            def_val -= dis_h
            unserved += def_val
            if def_val > 0.01:
                consec += 1
                max_consec = max(max_consec, consec)
                if def_val * 4.0 > peak_def_mw:
                    peak_def_mw = def_val * 4.0
                    peak_idx = i
            else:
                consec = 0
        else:
            consec = 0

    wacc = float(p.get("wacc_pct", 6.0))
    bat_cost = (
        float(p.get("battery_power_gw", 45.0)) * 1e6 * inv_p * (_annuity(wacc, life_p) + fom_b / 100.0)
        + float(p.get("battery_gwh", 100.0)) * 1e6 * inv_e * _annuity(wacc, life_e)
    )
    phs_t = techs["PHS"]
    phs_cost = float(p.get("phs_power_gw", 6.5)) * 1e6 * phs_t["investment"] * (_annuity(wacc, phs_t["lifetime"]) + phs_t["FOM"] / 100.0)
    ptg_t = techs["electrolysis"]
    ptg_cost = float(p.get("electrolyzer_gw", 20.0)) * 1e6 * ptg_t["investment"] * (_annuity(wacc, ptg_t["lifetime"]) + ptg_t["FOM"] / 100.0)
    cav_t = techs["hydrogen storage underground"]
    cav_cost = float(p.get("seasonal_h2_twh", 18.0)) * 1e9 * cav_t["investment"] * (_annuity(wacc, cav_t["lifetime"]) + cav_t["FOM"] / 100.0)
    gud_t = techs["hydrogen_reconversion_CCGT"]
    gud_cost = float(p.get("reserve_gw", 35.0)) * 1e6 * gud_t["investment"] * (_annuity(wacc, gud_t["lifetime"]) + gud_t["FOM"] / 100.0) + gud_out * gud_t.get("VOM", 5.5)

    peak_ts = pl.Series([int(df["start_ms"][peak_idx])]).cast(pl.Datetime("ms")).dt.strftime("%d.%m.%Y %H:%M")[0]
    usable_pct = max(0.0, (float(np.sum(demand)) - unserved) / max(1.0, float(np.sum(demand))) * 100.0)

    return {
        "datentyp": SCEN,
        "szenario": p["name"],
        "wetterjahr": wy,
        "nutzbarer_ee_anteil_pct": _r(usable_pct, 1),
        "abregelung_twh": _r(curt / 1e6, 2),
        "speicher_abgabe_twh": {"batterie": _r(bat_out / 1e6, 2), "phs": _r(phs_out / 1e6, 2), "h2_gud": _r(gud_out / 1e6, 2)},
        "rest_backup_spitze_gw": _r(peak_def_mw / 1000.0, 2),
        "spitzen_zeitpunkt": peak_ts if peak_def_mw > 0 else "Vollständig gedeckt",
        "max_dunkelflaute_dauer_h": _r(max_consec * 0.25, 1),
        "jaehrliche_speicherkosten_mrd_eur": _r((bat_cost + phs_cost + ptg_cost + cav_cost + gud_cost) / 1e9, 2),
    }


def tool_list_saved_scenarios(_: dict) -> dict:
    items = list_all_scenarios()
    return {
        "datentyp": SCEN,
        "szenarien": [
            {
                "scenario_id": s["params"]["scenario_id"],
                "name": s["params"]["name"],
                "zieljahr": s["params"]["target_year"],
                "pv_gw": s["params"]["pv_gw"],
                "wind_onshore_gw": s["params"]["wind_onshore_gw"],
                "wind_offshore_gw": s["params"]["wind_offshore_gw"],
                "ee_anteil_pct": s["result"].get("ee_share_pct"),
            }
            for s in items
        ],
    }


def tool_create_scenario(args: dict) -> dict:
    name = str(args.get("name") or "").strip()
    justification = str(args.get("justification") or "").strip()
    target_year = _check(args, "target_year", SCENARIO_TARGET_YEARS)
    weather_year = _check(args, "weather_year", SCENARIO_WEATHER_YEARS, required=False) or 2023

    existing = {s["params"]["scenario_id"]: s["params"] for s in list_all_scenarios()}
    base_id = args.get("base_scenario_id")
    base = dict(existing.get(base_id) or existing.get("bmwk-2030") or ScenarioInput(scenario_id="tmp", name="tmp").model_dump())

    c_year = _snap_cost_year(target_year)
    default_util = load_all_storage_cost_years()["data"][str(c_year)]["defaultUtilitySharePct"]
    base["utility_battery_share_pct"] = default_util
    base["home_battery_share_pct"] = round(100.0 - default_util, 1)

    for key, (lo, hi, _) in SCENARIO_RANGES.items():
        if args.get(key) is not None:
            v = max(float(lo), min(float(hi), float(args[key])))
            base[key] = round(v, 2)
            if key == "utility_battery_share_pct":
                base["home_battery_share_pct"] = round(100.0 - v, 1)

    base.update(
        scenario_id="ki-" + datetime.now().strftime("%Y%m%d-%H%M%S"),
        name=name or f"{target_year} — KI-Szenario",
        target_year=target_year,
        weather_year=weather_year,
        is_preset=False,
        justification=justification if len(justification) >= 20 else f"KI-Szenario für {target_year}.",
    )
    saved = save_and_run_scenario(ScenarioInput(**base))
    p = saved["params"]
    return {
        "datentyp": SCEN,
        "scenario_id": p["scenario_id"],
        "name": p["name"],
        "zieljahr": p["target_year"],
        "wetterjahr": p["weather_year"],
        "ergebnis": saved["result"],
    }


TOOL_IMPL = {
    "inspect_active_scenario": tool_inspect_active_scenario,
    "get_ontology_overview": tool_get_ontology_overview,
    "query_storage_costs": tool_query_storage_costs,
    "query_historical_generation": tool_query_historical_generation,
    "query_ist_analyse": tool_query_ist_analyse,
    "run_erzeugung_ms4": tool_run_erzeugung_ms4,
    "query_netzlast": tool_query_netzlast,
    "simulate_storage_dunkelflaute": tool_simulate_storage_dunkelflaute,
    "list_saved_scenarios": tool_list_saved_scenarios,
    "create_scenario": tool_create_scenario,
}

HISTORICAL_TOOLS = {"query_historical_generation", "query_ist_analyse"}
TOOL_SCHEMAS: list[dict] = []
SCENARIO_TOOL_SCHEMAS: list[dict] = []


def execute_tool(name: str, args: dict) -> dict:
    impl = TOOL_IMPL.get(name)
    if impl is None:
        return {"error": f"Unbekanntes Tool '{name}'."}
    try:
        return impl(args or {})
    except Exception as exc:
        return {"error": str(exc)}
