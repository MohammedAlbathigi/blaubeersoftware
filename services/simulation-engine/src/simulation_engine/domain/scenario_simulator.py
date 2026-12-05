import json
import numpy as np
from pydantic import BaseModel
from simulation_engine.config import DATA_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import get_db


class ScenarioInput(BaseModel):
    scenario_id: str
    name: str
    target_year: int = 2030
    weather_year: int = 2023
    is_preset: bool = False
    justification: str = ""
    # Verbrauch & Flexibilitaet
    base_demand_twh: float = 520.0
    ev_millions: float = 12.0
    heat_pumps_millions: float = 5.5
    electrolysis_twh: float = 45.0
    flexibility_gw: float = 12.0
    # Erneuerbarer Ausbau (GW)
    pv_gw: float = 215.0
    wind_onshore_gw: float = 115.0
    wind_offshore_gw: float = 30.0
    biomass_gw: float = 8.5
    hydro_gw: float = 5.0
    # Speicher & Reserve
    battery_gwh: float = 100.0
    battery_power_gw: float = 45.0
    seasonal_h2_twh: float = 18.0
    seasonal_power_gw: float = 25.0
    reserve_gw: float = 35.0


def _annuity(wacc: float, years: int) -> float:
    q = (1.0 + wacc) ** years
    return (wacc * q) / (q - 1.0)


def _load_normalized_profiles(weather_year: int) -> tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
    steps = 35040
    if SMARD_PARQUET_PATH.exists():
        with get_db() as con:
            cols = con.execute(
                """
                SELECT pv_mwh, wind_onshore_mwh, wind_offshore_mwh, consumption_mwh, generation_total_mwh
                FROM timeseries_smard_15min
                WHERE year = ?
                ORDER BY start_ms
                """,
                [weather_year],
            ).fetchnumpy()

        n = len(cols["pv_mwh"])
        if n >= 8000:
            pv = np.asarray(cols["pv_mwh"], dtype=np.float64)
            won = np.asarray(cols["wind_onshore_mwh"], dtype=np.float64)
            woff = np.asarray(cols["wind_offshore_mwh"], dtype=np.float64)
            load = np.asarray(cols["consumption_mwh"], dtype=np.float64)
            if np.max(load) <= 0:
                load = np.asarray(cols["generation_total_mwh"], dtype=np.float64)

            # Auf exakt 35.040 Viertelstunden (365 Tage) bringen (Schalttag am Jahresende kappen)
            if n >= steps:
                pv, won, woff, load = pv[:steps], won[:steps], woff[:steps], load[:steps]
            else:
                reps = (steps // n) + 1
                pv = np.tile(pv, reps)[:steps]
                won = np.tile(won, reps)[:steps]
                woff = np.tile(woff, reps)[:steps]
                load = np.tile(load, reps)[:steps]

            # Normierung auf realistische Volllaststunden (PV ~980h, Wind On ~2150h, Wind Off ~3800h)
            pv_cf = (pv / max(np.sum(pv), 1.0)) * (980.0 * 4.0)
            won_cf = (won / max(np.sum(won), 1.0)) * (2150.0 * 4.0)
            woff_cf = (woff / max(np.sum(woff), 1.0)) * (3800.0 * 4.0)
            load_norm = load / max(np.mean(load), 1.0)
            return np.clip(pv_cf, 0.0, 1.0), np.clip(won_cf, 0.0, 1.0), np.clip(woff_cf, 0.0, 1.0), load_norm

    # Synthetisches Fallback-Wetterjahr falls Jahr nicht in SMARD enthalten
    t_h = np.arange(steps, dtype=np.float64) * 0.25
    day_a = 2.0 * np.pi * (t_h % 24.0) / 24.0
    yr_a = 2.0 * np.pi * (t_h % 8760.0) / 8760.0
    pv_cf = np.clip((0.62 - 0.44 * np.cos(yr_a)) * np.maximum(0.0, np.sin(day_a - np.pi / 2.0)), 0.0, 0.9)
    won_cf = np.clip(0.26 + 0.16 * np.cos(yr_a + 0.2) + 0.14 * np.sin(t_h / 31.0), 0.02, 0.85)
    woff_cf = np.clip(0.45 + 0.15 * np.cos(yr_a + 0.1) + 0.14 * np.sin(t_h / 43.0), 0.05, 0.92)
    pv_cf[1800:2600] *= 0.15
    won_cf[1800:2600] = 0.03
    woff_cf[1800:2600] = 0.06
    load_norm = 1.0 + 0.15 * np.cos(yr_a) + 0.12 * np.sin(day_a - 1.1)
    return pv_cf, won_cf, woff_cf, load_norm / np.mean(load_norm)


def simulate_scenario(sc: ScenarioInput) -> dict:
    steps = 35040
    dt = 0.25
    pv_cf, won_cf, woff_cf, load_shape = _load_normalized_profiles(sc.weather_year)

    # 1. Gesamtstromverbrauch inkl. Sektorkopplung (E-Autos ~2,6 MWh/a, Waermepumpe ~4,5 MWh/a)
    ev_twh = sc.ev_millions * 2.6
    hp_twh = sc.heat_pumps_millions * 4.5
    total_demand_twh = sc.base_demand_twh + ev_twh + hp_twh + sc.electrolysis_twh

    # Waermepumpen erhoehen die Winterspitze, Flexibilitaet (DSM) daempft Tagesschwankungen
    yr_angle = 2.0 * np.pi * (np.arange(steps) / steps)
    hp_winter_shape = 1.0 + 0.55 * np.cos(yr_angle)
    damping = max(0.35, 1.0 - (sc.flexibility_gw / 90.0))
    effective_shape = 1.0 + (load_shape * (0.85 + 0.15 * hp_winter_shape) - 1.0) * damping
    effective_shape /= np.mean(effective_shape)

    demand_mwh = effective_shape * ((total_demand_twh * 1e6) / steps)

    # 2. Erneuerbare Viertelstunden-Erzeugung in MWh
    pv_mwh = sc.pv_gw * 1000.0 * pv_cf * dt
    won_mwh = sc.wind_onshore_gw * 1000.0 * won_cf * dt
    woff_mwh = sc.wind_offshore_gw * 1000.0 * woff_cf * dt
    bio_mwh = np.full(steps, sc.biomass_gw * 1000.0 * 0.68 * dt)
    hydro_mwh = np.full(steps, sc.hydro_gw * 1000.0 * 0.48 * dt)
    ee_mwh = pv_mwh + won_mwh + woff_mwh + bio_mwh + hydro_mwh

    residual_list = (demand_mwh - ee_mwh).tolist()

    # 3. Schnelle zustandsbehaftete Speicherkaskade (Batterie -> Saisonalspeicher -> Reserve)
    st_cap = sc.battery_gwh * 1000.0
    st_step = sc.battery_power_gw * 1000.0 * dt
    st_eff = 0.92

    lt_cap = sc.seasonal_h2_twh * 1e6
    lt_step = sc.seasonal_power_gw * 1000.0 * dt
    lt_eff = 0.62

    res_step = sc.reserve_gw * 1000.0 * dt

    cur_st = 0.5 * st_cap
    cur_lt = 0.55 * lt_cap

    curtail_sum = 0.0
    backup_sum = 0.0
    unserved_sum = 0.0
    lol_intervals = 0
    peak_backup_mwh = 0.0
    running_def = 0.0
    max_def_mwh = 0.0
    st_discharged_sum = 0.0
    lt_discharged_sum = 0.0

    for r in residual_list:
        if r < 0.0:
            surplus = -r
            running_def = max(0.0, running_def - surplus)

            st_in = min(surplus, st_step, (st_cap - cur_st) / st_eff)
            cur_st += st_in * st_eff
            surplus -= st_in

            lt_in = min(surplus, lt_step, (lt_cap - cur_lt) / lt_eff)
            cur_lt += lt_in * lt_eff
            surplus -= lt_in

            curtail_sum += surplus
        else:
            deficit = r
            running_def += deficit
            if running_def > max_def_mwh:
                max_def_mwh = running_def

            st_out = min(deficit, st_step, cur_st * st_eff)
            cur_st -= st_out / st_eff
            st_discharged_sum += st_out
            deficit -= st_out

            lt_out = min(deficit, lt_step, cur_lt * lt_eff)
            cur_lt -= lt_out / lt_eff
            lt_discharged_sum += lt_out
            deficit -= lt_out

            b_out = min(deficit, res_step)
            backup_sum += b_out
            if b_out > peak_backup_mwh:
                peak_backup_mwh = b_out
            deficit -= b_out

            if deficit > 0.01:
                unserved_sum += deficit
                lol_intervals += 1

    # 4. Wirtschaftlichkeit (CAPEX-Annuitaeten + OPEX in Mrd. EUR/a)
    wacc = 0.05
    capex_eur = (
        sc.pv_gw * 1e6 * 620.0 * _annuity(wacc, 25)
        + sc.wind_onshore_gw * 1e6 * 1350.0 * _annuity(wacc, 25)
        + sc.wind_offshore_gw * 1e6 * 2650.0 * _annuity(wacc, 25)
        + sc.biomass_gw * 1e6 * 2800.0 * _annuity(wacc, 25)
        + sc.battery_gwh * 1e6 * 210.0 * _annuity(wacc, 15)
        + sc.seasonal_power_gw * 1e6 * 1150.0 * _annuity(wacc, 20)
        + sc.reserve_gw * 1e6 * 920.0 * _annuity(wacc, 30)
    )
    capex_bn = capex_eur / 1e9
    backup_twh = backup_sum / 1e6
    opex_bn = capex_bn * 0.22 + (backup_twh * 1e6 * 145.0) / 1e9
    total_cost_bn = capex_bn + opex_bn

    total_dem_mwh = float(np.sum(demand_mwh))
    clean_covered_mwh = max(0.0, total_dem_mwh - backup_sum - unserved_sum)
    ee_share_pct = min(100.0, (clean_covered_mwh / max(total_dem_mwh, 1.0)) * 100.0)

    # 3 Scores (0-100) fuer das Radar-Chart "Magisches Dreieck"
    climate_score = round(min(100.0, (ee_share_pct / 80.0) * 82.0 if sc.target_year <= 2030 else ee_share_pct), 1)
    security_score = round(max(0.0, 100.0 - (lol_intervals * 0.25) * 4.0), 1)
    cost_per_mwh = (total_cost_bn * 1e9) / max(total_dem_mwh, 1.0)
    economy_score = round(max(10.0, min(100.0, 130.0 - cost_per_mwh * 0.65)), 1)

    return {
        "total_demand_twh": round(total_demand_twh, 1),
        "ee_share_pct": round(ee_share_pct, 1),
        "curtailment_twh": round(curtail_sum / 1e6, 1),
        "backup_twh": round(backup_twh, 1),
        "unserved_gwh": round(unserved_sum / 1e3, 2),
        "lol_hours": round(lol_intervals * dt, 2),
        "peak_backup_gw": round((peak_backup_mwh / dt) / 1000.0, 1),
        "max_dunkelflaute_twh": round(max_def_mwh / 1e6, 2),
        "storage_supplied_twh": round((st_discharged_sum + lt_discharged_sum) / 1e6, 1),
        "capex_bn": round(capex_bn, 2),
        "opex_bn": round(opex_bn, 2),
        "total_cost_bn": round(total_cost_bn, 2),
        "cost_eur_per_mwh": round(cost_per_mwh, 1),
        "generation_split_twh": {
            "pv": round(float(np.sum(pv_mwh)) / 1e6, 1),
            "wind_onshore": round(float(np.sum(won_mwh)) / 1e6, 1),
            "wind_offshore": round(float(np.sum(woff_mwh)) / 1e6, 1),
            "bio_hydro": round(float(np.sum(bio_mwh) + np.sum(hydro_mwh)) / 1e6, 1),
        },
        "triangle_scores": {
            "climate": climate_score,
            "security": security_score,
            "economy": economy_score,
        },
    }


DEFAULT_PRESETS: list[ScenarioInput] = [
    ScenarioInput(
        scenario_id="bmwk-2030",
        name="2030 — BMWK / EEG Zielpfad",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="Gesetzlicher Ausbaupfad nach EEG 2023 (215 GW PV, 115 GW Wind Onshore, 30 GW Offshore bei ~750 TWh Bruttostromverbrauch).",
        base_demand_twh=530.0,
        ev_millions=14.0,
        heat_pumps_millions=6.0,
        electrolysis_twh=45.0,
        flexibility_gw=12.0,
        pv_gw=215.0,
        wind_onshore_gw=115.0,
        wind_offshore_gw=30.0,
        battery_gwh=100.0,
        battery_power_gw=45.0,
        seasonal_h2_twh=15.0,
        seasonal_power_gw=22.0,
        reserve_gw=38.0,
    ),
    ScenarioInput(
        scenario_id="agora-2030",
        name="2030 — Agora Referenz (Big 5)",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="Stuetzjahr 2030 angelehnt an Agora Klimaneutrales Deutschland mit moderaterem Verbrauch durch Effizienz und hoher Lastflexibilitaet.",
        base_demand_twh=505.0,
        ev_millions=12.0,
        heat_pumps_millions=5.0,
        electrolysis_twh=38.0,
        flexibility_gw=20.0,
        pv_gw=200.0,
        wind_onshore_gw=110.0,
        wind_offshore_gw=30.0,
        battery_gwh=95.0,
        battery_power_gw=42.0,
        seasonal_h2_twh=14.0,
        seasonal_power_gw=20.0,
        reserve_gw=35.0,
    ),
    ScenarioInput(
        scenario_id="agora-2045",
        name="2045 — Klimaneutralitaet",
        target_year=2045,
        weather_year=2023,
        is_preset=True,
        justification="Langfristszenario 2045 mit vollstaendiger Elektrifizierung von Verkehr, Waerme und H2-Industrie sowie H2-Langzeitspeichern.",
        base_demand_twh=540.0,
        ev_millions=36.0,
        heat_pumps_millions=14.0,
        electrolysis_twh=180.0,
        flexibility_gw=42.0,
        pv_gw=400.0,
        wind_onshore_gw=160.0,
        wind_offshore_gw=70.0,
        battery_gwh=240.0,
        battery_power_gw=95.0,
        seasonal_h2_twh=55.0,
        seasonal_power_gw=50.0,
        reserve_gw=60.0,
    ),
]


def save_and_run_scenario(sc: ScenarioInput) -> dict:
    result = simulate_scenario(sc)
    params_str = json.dumps(sc.model_dump(), ensure_ascii=False)
    result_str = json.dumps(result, ensure_ascii=False)

    with get_db() as con:
        con.execute("DELETE FROM scenarios WHERE scenario_id = ?", [sc.scenario_id])
        con.execute(
            """
            INSERT INTO scenarios (scenario_id, name, target_year, is_preset, params_json, result_json)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            [sc.scenario_id, sc.name, sc.target_year, sc.is_preset, params_str, result_str],
        )

        # Data Lineage aktualisieren
        con.execute("DELETE FROM lineage_nodes WHERE node_id = ?", ["scen_" + sc.scenario_id])
        con.execute("DELETE FROM lineage_edges WHERE target_id = ?", ["scen_" + sc.scenario_id])
        con.execute(
            "INSERT INTO lineage_nodes (node_id, label, node_type, row_count) VALUES (?, ?, ?, ?)",
            ["scen_" + sc.scenario_id, sc.name, "SCENARIO_RUN", 35040],
        )
        con.execute(
            "INSERT INTO lineage_edges VALUES ('parquet_smard', ?, '15-Min Dispatch Simulation')",
            ["scen_" + sc.scenario_id],
        )

    # JSON-Snapshot zusaetzlich in workspace-data/04-scenarios ablegen
    scen_dir = DATA_DIR / "04-scenarios"
    scen_dir.mkdir(parents=True, exist_ok=True)
    (scen_dir / (sc.scenario_id + ".json")).write_text(
        json.dumps({"params": sc.model_dump(), "result": result}, indent=2, ensure_ascii=False),
        encoding="utf-8",
    )

    return {"params": sc.model_dump(), "result": result}


def ensure_default_scenarios() -> None:
    with get_db() as con:
        existing_count = con.execute("SELECT COUNT(*) FROM scenarios").fetchone()[0]
    if existing_count == 0:
        for preset in DEFAULT_PRESETS:
            save_and_run_scenario(preset)


def list_all_scenarios() -> list[dict]:
    ensure_default_scenarios()
    with get_db() as con:
        rows = con.execute(
            "SELECT params_json, result_json FROM scenarios ORDER BY is_preset DESC, target_year ASC, name ASC"
        ).fetchall()
    return [{"params": json.loads(r[0]), "result": json.loads(r[1])} for r in rows]


def delete_scenario_by_id(scenario_id: str) -> None:
    with get_db() as con:
        con.execute("DELETE FROM scenarios WHERE scenario_id = ? AND is_preset = FALSE", [scenario_id])
