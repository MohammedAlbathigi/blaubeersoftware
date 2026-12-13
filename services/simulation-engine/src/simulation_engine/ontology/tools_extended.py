import calendar
import re
from datetime import datetime, timezone
import numpy as np
from simulation_engine.config import PROCESSED_DIR, RAW_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import get_db
from simulation_engine.domain.generation_ms4 import (
    HISTORICAL_CAPACITY_FALLBACK_MW,
    _compute_year_frame,
    _load_constant_2025_bio_hydro_slots,
    export_ms4_outputs_to_csv,
    get_complete_weather_years,
    load_installed_capacities,
)
from simulation_engine.domain.lineage_service import build_live_lineage_graph
from simulation_engine.domain.scenario_simulator import list_all_scenarios
from simulation_engine.domain.storage_costs_service import (
    SUPPORTED_COST_YEARS,
    load_all_storage_cost_years,
    update_battery_csv_mix,
)
from simulation_engine.ontology import tools as base

MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"

UI_MODULES = {
    "analyse": "Anteil EE (Ist-Analyse)",
    "erzeugung": "Erzeugung",
    "netzlast": "Netzlastmodell",
    "dunkelflaute": "Speicher & Dunkelflaute",
    "scenario-studio": "Szenario-Studio",
    "lineage": "Data Lineage",
    "data-health": "Data Health (TÜV)",
}

PARAM_LABELS: list[tuple[str, str, str]] = [
    ("target_year", "Zieljahr", ""),
    ("weather_year", "Wetterjahr", ""),
    ("base_demand_twh", "Grundverbrauch", "TWh"),
    ("ev_millions", "Elektroautos", "Mio."),
    ("heat_pumps_millions", "Wärmepumpen", "Mio."),
    ("electrolysis_twh", "Elektrolyse / Industrie-H2", "TWh"),
    ("pv_gw", "Photovoltaik", "GW"),
    ("wind_onshore_gw", "Wind Onshore", "GW"),
    ("wind_offshore_gw", "Wind Offshore", "GW"),
    ("biomass_gw", "Biomasse", "GW"),
    ("hydro_gw", "Wasserkraft", "GW"),
    ("utility_battery_share_pct", "Anteil Großbatterien", "%"),
    ("home_battery_share_pct", "Anteil Heimspeicher", "%"),
    ("battery_power_gw", "Batterieleistung", "GW"),
    ("battery_gwh", "Batteriekapazität", "GWh"),
    ("battery_init_soc_pct", "Batterie Start-SoC", "%"),
    ("battery_min_soc_pct", "Batterie Min-SoC (DoD)", "%"),
    ("phs_power_gw", "PHS-Leistung", "GW"),
    ("phs_cap_gwh", "PHS-Kapazität", "GWh"),
    ("electrolyzer_gw", "Elektrolyse-Leistung", "GW"),
    ("seasonal_h2_twh", "H2-Kavernenkapazität", "TWh"),
    ("h2_init_soc_pct", "H2-Startfüllstand 1. Jan", "%"),
    ("reserve_gw", "H2-GuD Reserveleistung", "GW"),
    ("sector_coupling_share_pct", "Sektorkopplungsanteil", "%"),
    ("dsm_share_pct", "DSM-Anteil", "%"),
    ("dsm_window_hours", "DSM-Fenster", "h"),
    ("dsm_rebound_factor", "Rebound-Faktor", ""),
    ("wacc_pct", "WACC Zinssatz", "%"),
]


def _r(v: float, d: int = 2) -> float:
    return round(float(v), d)


def _fmt_ms(ms: float) -> str:
    return datetime.fromtimestamp(float(ms) / 1000.0, tz=timezone.utc).strftime("%d.%m.%Y %H:%M")


# ===========================================================================
# NEU: EXAKTER PARAMETER- & ERGEBNIS-DIFF ZWISCHEN ZWEI SZENARIEN
# ===========================================================================
def tool_diff_two_scenarios(args: dict) -> dict:
    all_scens = list_all_scenarios()
    if len(all_scens) < 2:
        raise RuntimeError("Es sind weniger als 2 Szenarien zum Vergleichen gespeichert.")

    q_low = str(args.get("query") or "").lower()
    active_name = str(args.get("active_scenario_name") or "").strip().lower()

    def score_scen(s: dict) -> tuple[int, int]:
        sid = s["params"]["scenario_id"].lower()
        sname = s["params"]["name"].lower()
        if sid in q_low or sname in q_low:
            return (100, len(sname))
        words = [w for w in re.findall(r"[a-z0-9äöüß]+", sname + " " + sid) if len(w) >= 3 and w not in ("szenario", "vorlage", "basis")]
        hits = sum(3 if not w.isdigit() else 1 for w in set(words) if w in q_low)
        if "ki" in q_low and sid.startswith("ki-"):
            hits += 3
        return (hits, 1 if sname == active_name else 0)

    ranked = sorted(all_scens, key=score_scen, reverse=True)
    scen_a = ranked[0]
    scen_b = next((s for s in ranked[1:] if s["params"]["scenario_id"] != scen_a["params"]["scenario_id"]), all_scens[-1])

    # Falls nur 1 Szenario im Text erkannt wurde -> mit dem aktuell geoeffneten Szenario vergleichen!
    if score_scen(scen_b)[0] == 0 and active_name:
        act = next((s for s in all_scens if s["params"]["name"].strip().lower() == active_name), None)
        if act and act["params"]["scenario_id"] != scen_a["params"]["scenario_id"]:
            scen_b = act

    pa, ra = scen_a["params"], scen_a["result"]
    pb, rb = scen_b["params"], scen_b["result"]

    param_diffs = []
    same_core = []
    for key, label, unit in PARAM_LABELS:
        va = float(pa.get(key, 0.0))
        vb = float(pb.get(key, 0.0))
        if abs(vb - va) > 0.04:
            delta = _r(vb - va, 2)
            sign = "+" if delta > 0 else ""
            u_str = (" " + unit) if unit else ""
            param_diffs.append({
                "parameter": label,
                "szenario_1": f"{_r(va, 2)}{u_str}",
                "szenario_2": f"{_r(vb, 2)}{u_str}",
                "differenz": f"{sign}{delta}{u_str}",
            })
        elif key in ("base_demand_twh", "pv_gw", "wind_onshore_gw", "wind_offshore_gw"):
            same_core.append(f"{label} ({_r(va, 1)} {unit})")

    kpi_specs = [
        ("ee_share_pct", "EE-Anteil", "%"),
        ("lol_hours", "Versorgungslücke", "h"),
        ("total_demand_twh", "Gesamtverbrauch", "TWh"),
        ("curtailment_twh", "Abregelung", "TWh"),
        ("peak_backup_gw", "Reserve-Spitze", "GW"),
        ("storage_supplied_twh", "Lieferung aus Speichern", "TWh"),
        ("total_cost_bn", "Gesamtkosten", "Mrd. EUR/a"),
        ("cost_eur_per_mwh", "Spezifische Systemkosten", "EUR/MWh"),
    ]
    kpi_diffs = []
    for k, label, unit in kpi_specs:
        va = float(ra.get(k, 0.0))
        vb = float(rb.get(k, 0.0))
        delta = _r(vb - va, 2)
        sign = "+" if delta > 0 else ""
        kpi_diffs.append({
            "kennzahl": label,
            "szenario_1": f"{_r(va, 1)} {unit}",
            "szenario_2": f"{_r(vb, 1)} {unit}",
            "differenz": f"{sign}{delta} {unit}",
        })

    return {
        "datentyp": base.SCEN,
        "szenario_1_name": pa["name"],
        "szenario_2_name": pb["name"],
        "anzahl_geaenderter_regler": len(param_diffs),
        "geaenderte_regler": param_diffs,
        "identische_kernparameter": same_core,
        "ergebnis_vergleich": kpi_diffs,
    }


# ===========================================================================
# 1. ANTEIL EE: Histogramm-Verteilung
# ===========================================================================
def tool_query_ist_histogram(args: dict) -> dict:
    year = args.get("year")
    basis = str(args.get("basis") or "verbrauch").lower()
    denom = "generation_total_mwh" if basis.startswith("erz") else "consumption_mwh"
    if not SMARD_PARQUET_PATH.exists():
        raise FileNotFoundError("smard_15min.parquet fehlt.")

    where = f"WHERE consumption_mwh > 0 AND {denom} > 0" + (f" AND year = {int(year)}" if year else "")
    sql = f"""
        WITH q AS (
            SELECT all_renewable_mwh / {denom} * 100 AS pct
            FROM read_parquet('{SMARD_PARQUET_PATH.as_posix()}') {where}
        )
        SELECT LEAST(20, CAST(FLOOR(pct / 5) AS INTEGER)) AS bin, COUNT(*) AS n FROM q GROUP BY bin ORDER BY bin
    """
    with get_db() as con:
        rows = con.execute(sql).fetchall()

    total = sum(int(r[1]) for r in rows) or 1
    bins = {int(r[0]): int(r[1]) for r in rows}
    n_ge80 = sum(v for k, v in bins.items() if k >= 16)
    n_ge100 = bins.get(20, 0)
    n_lt20 = sum(v for k, v in bins.items() if k < 4)
    return {
        "datentyp": base.HIST,
        "jahr": int(year) if year else "alle (2020–2026)",
        "bezug": "Gesamtstromerzeugung" if denom == "generation_total_mwh" else "Gesamtstromverbrauch",
        "viertelstunden_gesamt": total,
        "zeitanteil_ueber_80_pct": _r(n_ge80 / total * 100, 2),
        "stunden_ueber_80_pct": _r(n_ge80 * 0.25, 1),
        "zeitanteil_ueber_100_pct": _r(n_ge100 / total * 100, 2),
        "stunden_ueber_100_pct": _r(n_ge100 * 0.25, 1),
        "zeitanteil_unter_20_pct": _r(n_lt20 / total * 100, 2),
    }


# ===========================================================================
# 2. ANTEIL EE: Einzelne Viertelstunde
# ===========================================================================
def tool_inspect_timestamp(args: dict) -> dict:
    raw = str(args.get("timestamp") or "").strip()
    dt = None
    for fmt in ("%d.%m.%Y %H:%M", "%d.%m.%Y", "%Y-%m-%d %H:%M", "%Y-%m-%d"):
        try:
            dt = datetime.strptime(raw, fmt)
            break
        except ValueError:
            continue
    if dt is None:
        raise ValueError("Zeitstempel nicht erkannt. Format: TT.MM.JJJJ HH:MM")

    target_ms = calendar.timegm(dt.timetuple()) * 1000
    cols = "start_ms, pv_mwh, wind_onshore_mwh, wind_offshore_mwh, biomass_mwh, hydro_mwh, other_ee_mwh"

    if dt.year >= 2020 and SMARD_PARQUET_PATH.exists():
        sql = (
            f"SELECT {cols}, all_renewable_mwh, consumption_mwh, generation_total_mwh "
            f"FROM read_parquet('{SMARD_PARQUET_PATH.as_posix()}') ORDER BY ABS(start_ms - ?) LIMIT 1"
        )
        with get_db() as con:
            r = con.execute(sql, [target_ms]).fetchone()
        if r is None:
            raise RuntimeError("Kein Datensatz gefunden.")
        ee, cons, gen = float(r[7]), float(r[8] or 0), float(r[9] or 0)
        return {
            "datentyp": base.HIST,
            "zeitpunkt": _fmt_ms(r[0]),
            "ee_einspeisung_gw": _r(ee * 4 / 1000, 2),
            "verbrauch_netzlast_gw": _r(cons * 4 / 1000, 2),
            "ee_anteil_am_verbrauch_pct": _r(ee / cons * 100, 2) if cons > 0 else None,
            "je_traeger_gw": {
                "pv": _r(r[1] * 4 / 1000, 2), "wind_onshore": _r(r[2] * 4 / 1000, 2), "wind_offshore": _r(r[3] * 4 / 1000, 2),
                "biomasse": _r(r[4] * 4 / 1000, 2), "wasserkraft": _r(r[5] * 4 / 1000, 2), "sonstige_ee": _r(r[6] * 4 / 1000, 2),
            },
        }

    sql = f"SELECT {cols} FROM read_parquet('{MS4_PARQUET_PATH.as_posix()}') ORDER BY ABS(start_ms - ?) LIMIT 1"
    with get_db() as con:
        r = con.execute(sql, [target_ms]).fetchone()
    if r is None:
        raise RuntimeError("Kein Datensatz gefunden.")
    ee = sum(float(x) for x in r[1:])
    return {
        "datentyp": base.HIST,
        "zeitpunkt": _fmt_ms(r[0]),
        "ee_einspeisung_gw": _r(ee * 4 / 1000, 2),
        "je_traeger_gw": {
            "pv": _r(r[1] * 4 / 1000, 2), "wind_onshore": _r(r[2] * 4 / 1000, 2), "wind_offshore": _r(r[3] * 4 / 1000, 2),
            "biomasse": _r(r[4] * 4 / 1000, 2), "wasserkraft": _r(r[5] * 4 / 1000, 2), "sonstige_ee": _r(r[6] * 4 / 1000, 2),
        },
    }


# ===========================================================================
# 3. ERZEUGUNG: CSV-Export
# ===========================================================================
def tool_export_generation_csv(args: dict) -> dict:
    rec = base._find_scenario_record(args.get("scenario_name") or args.get("scenario_id"))
    wy = args.get("weather_year") or "all"
    info = export_ms4_outputs_to_csv(rec["params"]["scenario_id"], wy)
    return {
        "datentyp": base.SCEN,
        "aktion": "CSV-Export ausgeführt",
        "szenario": rec["params"]["name"],
        "wetterjahr": wy,
        "zeilen": info.get("rows_exported"),
        "datei": info.get("output1_file"),
    }


# ===========================================================================
# 4. NETZLASTMODELL: Vergleich gegen Basis 2025
# ===========================================================================
def tool_compare_netzlast_scenarios(args: dict) -> dict:
    profile, _ = base._load_netzlast()
    base_twh = float(np.sum(profile)) / 1e6
    peak_idx = int(np.argmax(profile))
    peak_ts = _fmt_ms(calendar.timegm(datetime(2025, 1, 1).timetuple()) * 1000 + peak_idx * 900_000)
    base_peak_gw = float(np.max(profile)) * 4 / 1000

    def eval_rec(rec: dict) -> dict:
        twh = float(rec["result"].get("total_demand_twh") or base_twh)
        sf = twh / base_twh
        return {"name": rec["params"]["name"], "verbrauch_twh": _r(twh), "skalierungsfaktor": _r(sf, 4), "spitzenlast_gw": _r(base_peak_gw * sf)}

    main = eval_rec(base._find_scenario_record(args.get("scenario_name")))
    cmp = {"name": "Basis 2025 (gemessen)", "verbrauch_twh": _r(base_twh), "skalierungsfaktor": 1.0, "spitzenlast_gw": _r(base_peak_gw)}
    return {
        "datentyp": base.SCEN,
        "szenario": main,
        "vergleich": cmp,
        "differenz_verbrauch_twh": _r(main["verbrauch_twh"] - cmp["verbrauch_twh"]),
        "differenz_spitzenlast_gw": _r(main["spitzenlast_gw"] - cmp["spitzenlast_gw"]),
        "zeitpunkt_jahreshoechstlast": peak_ts,
    }


# ===========================================================================
# 5. SPEICHER & DUNKELFLAUTE: RLDC, 7-Tage-Fenster, Mehrjahres-Stresstest
# ===========================================================================
def _dispatch(rec: dict, wy: int) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    p = rec["params"]
    c_year = base._snap_cost_year(int(p.get("target_year", 2030)))
    cost_rec = load_all_storage_cost_years()["data"][str(c_year)]
    t = cost_rec["technologies"]
    w_u = float(p.get("utility_battery_share_pct", cost_rec["defaultUtilitySharePct"])) / 100.0
    eta_bat = w_u * t["utility battery"].get("efficiency", 0.955) + (1 - w_u) * t["home battery"].get("efficiency", 0.955)
    eta_phs = float(t["PHS"].get("efficiency", 0.75)) ** 0.5
    eta_ptg = t["electrolysis"].get("efficiency", 0.5874)
    eta_gud = t["hydrogen_reconversion_CCGT"].get("efficiency", 0.57)

    caps = load_installed_capacities()
    cap25 = caps.get(2025, HISTORICAL_CAPACITY_FALLBACK_MW[2025])
    p_neu = {
        "pv": float(p["pv_gw"]) * 1000, "wind_onshore": float(p["wind_onshore_gw"]) * 1000,
        "wind_offshore": float(p["wind_offshore_gw"]) * 1000,
        "biomass": cap25["biomass"], "hydro": cap25["hydro"], "other_ee": cap25["other_ee"],
    }
    _, df = _compute_year_frame(wy, p_neu, caps.get(wy, cap25), cap25, _load_constant_2025_bio_hydro_slots())
    ee = df["ee_total_mwh"].to_numpy()
    starts = df["start_ms"].to_numpy()
    n = len(ee)

    profile, _ = base._load_netzlast()
    prof = np.resize(profile, n)
    total_twh = float(rec["result"].get("total_demand_twh") or 720.0)
    demand = prof * (total_twh * 1e6 / max(1.0, float(np.sum(prof))))
    res_before = demand - ee

    bat_max = float(p.get("battery_gwh", 100)) * 1000
    bat_min = bat_max * float(p.get("battery_min_soc_pct", 10)) / 100
    bat_step = float(p.get("battery_power_gw", 45)) * 250
    bat = max(bat_min, bat_max * float(p.get("battery_init_soc_pct", 50)) / 100)
    phs_max = float(p.get("phs_cap_gwh", 40)) * 1000
    phs_step = float(p.get("phs_power_gw", 6.5)) * 250
    phs = phs_max * 0.5
    h2_max = float(p.get("seasonal_h2_twh", 18)) * 1e6
    ptg_step = float(p.get("electrolyzer_gw", p.get("seasonal_power_gw", 20))) * 250
    gud_step = float(p.get("reserve_gw", 35)) * 250
    h2 = h2_max * float(p.get("h2_init_soc_pct", 65)) / 100

    res_after = np.zeros(n)
    for i, r in enumerate(res_before.tolist()):
        if r < 0:
            s = -r
            c = min(s, bat_step, max(0.0, bat_max - bat) / eta_bat) if bat_max > 0 else 0.0
            bat += c * eta_bat
            s -= c
            c = min(s, phs_step, max(0.0, phs_max - phs) / eta_phs) if phs_max > 0 else 0.0
            phs += c * eta_phs
            s -= c
            c = min(s, ptg_step, max(0.0, h2_max - h2) / eta_ptg) if h2_max > 0 else 0.0
            h2 += c * eta_ptg
            s -= c
            res_after[i] = -s
        elif r > 0:
            d = r
            x = min(d, bat_step, max(0.0, bat - bat_min) * eta_bat)
            bat -= x / eta_bat
            d -= x
            x = min(d, phs_step, phs * eta_phs)
            phs -= x / eta_phs
            d -= x
            x = min(d, gud_step, h2 * eta_gud)
            h2 -= x / eta_gud
            d -= x
            res_after[i] = d
    return starts, res_before, res_after


def tool_analyze_rldc_and_multiyear_stress(args: dict) -> dict:
    rec = base._find_scenario_record(args.get("scenario_name"))
    p = rec["params"]
    wy = int(args.get("weather_year") or p.get("weather_year", 2023))
    starts, before, after = _dispatch(rec, wy)

    gw_b = np.sort(before * 4 / 1000)[::-1]
    gw_a = np.sort(after * 4 / 1000)[::-1]
    n = len(gw_a)
    deficit = np.maximum(after, 0.0)
    win = min(672, n)
    csum = np.concatenate([[0.0], np.cumsum(deficit)])
    sums = csum[win:] - csum[:-win]
    s_idx = int(np.argmax(sums))

    result = {
        "datentyp": base.SCEN,
        "szenario": p["name"],
        "wetterjahr": wy,
        "backup_spitze_vor_flex_gw": _r(gw_b[0]),
        "backup_spitze_nach_flex_gw": _r(max(0.0, gw_a[0])),
        "reduktion_spitze_durch_flex_gw": _r(gw_b[0] - max(0.0, gw_a[0])),
        "schlimmste_7_tage": {
            "start": _fmt_ms(starts[s_idx]),
            "ende": _fmt_ms(starts[min(n - 1, s_idx + win - 1)]),
            "restdefizit_twh": _r(float(sums[s_idx]) / 1e6, 3),
        },
    }

    if args.get("multiyear", True):
        valid = [y for y in get_complete_weather_years(load_installed_capacities()) if 2016 <= y <= 2025]
        stress = []
        for y in valid:
            _, _, a_y = _dispatch(rec, y)
            d_y = np.maximum(a_y, 0.0)
            stress.append({"wetterjahr": y, "restdefizit_twh": _r(float(np.sum(d_y)) / 1e6, 2), "backup_spitze_gw": _r(float(np.max(d_y)) * 4 / 1000)})
        worst = max(stress, key=lambda s: s["restdefizit_twh"]) if stress else None
        result["mehrjahres_stresstest"] = stress
        result["kritischstes_wetterjahr"] = worst["wetterjahr"] if worst else None
    return result


# ===========================================================================
# 6. SZENARIO-STUDIO: Ranking aller gespeicherten Szenarien
# ===========================================================================
def tool_compare_all_saved_scenarios(args: dict) -> dict:
    min_ee = float(args.get("min_ee_pct") or 80)
    rows = []
    for s in list_all_scenarios():
        r = s["result"]
        rows.append({
            "scenario_id": s["params"]["scenario_id"],
            "name": s["params"]["name"],
            "zieljahr": s["params"]["target_year"],
            "ee_anteil_pct": r.get("ee_share_pct"),
            "versorgungsluecke_h": r.get("lol_hours"),
            "gesamtkosten_mrd_eur": r.get("total_cost_bn"),
            "magisches_dreieck": r.get("triangle_scores"),
        })
    rows.sort(key=lambda x: (x["gesamtkosten_mrd_eur"] or 1e9))
    eligible = [x for x in rows if (x["ee_anteil_pct"] or 0) >= min_ee and (x["versorgungsluecke_h"] or 0) == 0]
    best = min(eligible, key=lambda x: x["gesamtkosten_mrd_eur"] or 1e9) if eligible else None
    return {
        "datentyp": base.SCEN,
        "empfehlung_guenstigstes_zielkonformes": best,
        "szenarien_rangliste": rows,
    }


# ===========================================================================
# 7. DATA LINEAGE & 8. DATA HEALTH & UI-ACTIONS
# ===========================================================================
def tool_query_data_lineage_graph(args: dict) -> dict:
    g = build_live_lineage_graph()
    nodes = {n["id"]: n for n in g["nodes"]}
    edges = g["edges"]
    term = str(args.get("node") or "").strip().lower()
    if not term:
        return {"datentyp": "DATA_LINEAGE", "anzahl_knoten": len(nodes), "knoten": [n["title"] for n in g["nodes"]]}
    match = next((n for n in g["nodes"] if term in n["id"].lower() or term in n["title"].lower() or any(term in f.lower() for f in n.get("files", []))), None)
    if match is None:
        raise ValueError(f"Kein Knoten zu '{term}'.")

    def walk(start: str, forward: bool) -> list[str]:
        seen, stack = [], [start]
        while stack:
            cur = stack.pop()
            for e in edges:
                a, b = (e["from"], e["to"]) if forward else (e["to"], e["from"])
                if a == cur and b not in seen:
                    seen.append(b)
                    stack.append(b)
        return seen

    return {
        "datentyp": "DATA_LINEAGE",
        "knoten": match["title"],
        "umfang": match["subtitle"],
        "upstream_quellen": [nodes[i]["title"] for i in walk(match["id"], False) if i in nodes],
        "downstream_abhaengige": [nodes[i]["title"] for i in walk(match["id"], True) if i in nodes],
    }


def tool_run_data_health_audit(_: dict) -> dict:
    checks: list[dict] = []
    for label, path in (("ms4_15min.parquet", MS4_PARQUET_PATH), ("smard_15min.parquet", SMARD_PARQUET_PATH)):
        if not path.exists():
            checks.append({"pruefung": label, "status": "FEHLT"})
        else:
            with get_db() as con:
                cnt = con.execute(f"SELECT COUNT(*) FROM read_parquet('{path.as_posix()}')").fetchone()[0]
            checks.append({"pruefung": label, "status": "OK", "zeilen": int(cnt)})
    return {"datentyp": "DATA_HEALTH", "pruefungen": checks}


def tool_switch_ui_module(args: dict) -> dict:
    mid = str(args.get("module_id") or "").strip()
    if mid not in UI_MODULES:
        raise ValueError(f"Unbekanntes Modul '{mid}'.")
    return {"datentyp": "UI_ACTION", "ui_action": {"type": "open_module", "module_id": mid, "label": UI_MODULES[mid]}}


def tool_update_pypsa_battery_mix_csv(args: dict) -> dict:
    year = int(args.get("year") or 2030)
    share = float(args.get("utility_share_pct"))
    info = update_battery_csv_mix(year, share)
    return {"datentyp": base.COSTS, "aktion": "Batterie-Mix in CSV geschrieben", "jahr": year, "grossbatterie_pct": _r(share, 1), "datei": info.get("updated_in_raw") or info.get("exported_to")}


EXT_IMPL = {
    "diff_two_scenarios": tool_diff_two_scenarios,
    "query_ist_histogram": tool_query_ist_histogram,
    "inspect_timestamp": tool_inspect_timestamp,
    "export_generation_csv": tool_export_generation_csv,
    "compare_netzlast_scenarios": tool_compare_netzlast_scenarios,
    "analyze_rldc_and_multiyear_stress": tool_analyze_rldc_and_multiyear_stress,
    "compare_all_saved_scenarios": tool_compare_all_saved_scenarios,
    "query_data_lineage_graph": tool_query_data_lineage_graph,
    "run_data_health_audit": tool_run_data_health_audit,
    "switch_ui_module": tool_switch_ui_module,
    "update_pypsa_battery_mix_csv": tool_update_pypsa_battery_mix_csv,
}


def execute_tool(name: str, args: dict) -> dict:
    impl = EXT_IMPL.get(name)
    if impl is None:
        return base.execute_tool(name, args)
    try:
        return impl(args or {})
    except Exception as exc:
        return {"error": str(exc)}
