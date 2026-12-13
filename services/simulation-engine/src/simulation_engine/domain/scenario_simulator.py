import json
import math
import numpy as np
from pydantic import BaseModel
from simulation_engine.config import DATA_DIR, PROCESSED_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import get_db
from simulation_engine.domain.storage_costs_service import SUPPORTED_COST_YEARS, load_all_storage_cost_years

SCENARIOS_DIR = DATA_DIR / "04-scenarios"
MS4_PARQUET_PATH = PROCESSED_DIR / "ms4_15min.parquet"


class ScenarioInput(BaseModel):
    scenario_id: str
    name: str
    target_year: int = 2030
    weather_year: int = 2023
    is_preset: bool = False
    justification: str = ""
    base_demand_twh: float = 520.0
    ev_millions: float = 12.0
    heat_pumps_millions: float = 5.5
    electrolysis_twh: float = 45.0
    flexibility_gw: float = 15.0
    pv_gw: float = 215.0
    wind_onshore_gw: float = 115.0
    wind_offshore_gw: float = 30.0
    biomass_gw: float = 8.5
    hydro_gw: float = 5.2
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
        justification="Gesetzlicher EEG-Ausbaupfad 2030 (215 GW PV, 115 GW Wind Onshore, 30 GW Offshore).",
        base_demand_twh=510.0,
        ev_millions=14.0,
        heat_pumps_millions=6.0,
        electrolysis_twh=45.0,
        pv_gw=215.0,
        wind_onshore_gw=115.0,
        wind_offshore_gw=30.0,
        battery_power_gw=65.0,
        battery_gwh=135.0,
        electrolyzer_gw=25.0,
        seasonal_h2_twh=20.0,
        reserve_gw=76.0,
    ),
    ScenarioInput(
        scenario_id="agora-2030",
        name="2030 — Agora Referenz (Big 5)",
        target_year=2030,
        weather_year=2023,
        is_preset=True,
        justification="Agora Klimaneutrales Deutschland: 200 GW PV, 110 GW Wind Onshore, 30 GW Offshore.",
        base_demand_twh=505.0,
        ev_millions=12.0,
        heat_pumps_millions=5.0,
        electrolysis_twh=38.0,
        pv_gw=200.0,
        wind_onshore_gw=110.0,
        wind_offshore_gw=30.0,
        battery_power_gw=45.0,
        battery_gwh=95.0,
        electrolyzer_gw=20.0,
        seasonal_h2_twh=14.0,
        reserve_gw=72.0,
    ),
    ScenarioInput(
        scenario_id="klimaneutral-2045",
        name="2045 — Klimaneutralität (100 % Pfad)",
        target_year=2045,
        weather_year=2023,
        is_preset=True,
        justification="Langfristszenario 2045 mit 400 GW PV, 165 GW Wind Onshore, 70 GW Offshore und H2-Kavernenspeicher.",
        base_demand_twh=530.0,
        ev_millions=36.0,
        heat_pumps_millions=14.5,
        electrolysis_twh=180.0,
        pv_gw=400.0,
        wind_onshore_gw=165.0,
        wind_offshore_gw=70.0,
        biomass_gw=6.5,
        utility_battery_share_pct=70.0,
        home_battery_share_pct=30.0,
        battery_power_gw=140.0,
        battery_gwh=380.0,
        electrolyzer_gw=55.0,
        seasonal_h2_twh=55.0,
        reserve_gw=95.0,
        sector_coupling_share_pct=48.0,
        dsm_share_pct=65.0,
    ),
]


def _annuity(wacc_pct: float, lifetime: float) -> float:
    n = max(1.0, float(lifetime))
    i = max(0.001, float(wacc_pct) / 100.0)
    q = (1.0 + i) ** n
    return (i * q) / (q - 1.0)


def _load_normalized_profiles(weather_year: int) -> dict[str, np.ndarray]:
    def norm_cf(arr: np.ndarray, target_flh: float) -> np.ndarray:
        s = float(np.sum(arr))
        return (arr / s) * target_flh if s > 0 else np.zeros_like(arr)

    # 1. 2020-2025 direkt mit zeitgleicher Erzeugung & Netzlast aus smard_15min.parquet
    if SMARD_PARQUET_PATH.exists() and weather_year >= 2020:
        with get_db() as con:
            rows = con.execute(
                """
                SELECT start_ms, pv_mwh, wind_onshore_mwh, wind_offshore_mwh,
                       biomass_mwh, hydro_mwh, consumption_mwh
                FROM timeseries_smard_15min
                WHERE year = ? AND consumption_mwh > 0
                ORDER BY start_ms
                """,
                [weather_year],
            ).fetchnumpy()
        if len(rows["pv_mwh"]) > 1000:
            load_raw = rows["consumption_mwh"]
            return {
                "starts": rows["start_ms"],
                "pv": norm_cf(rows["pv_mwh"], 930.0),
                "wind_on": norm_cf(rows["wind_onshore_mwh"], 2150.0),
                "wind_off": norm_cf(rows["wind_offshore_mwh"], 3750.0),
                "bio_hydro": norm_cf(rows["biomass_mwh"] + rows["hydro_mwh"], 5200.0),
                "load_norm": load_raw / float(np.sum(load_raw)),
            }

    # 2. 2016-2019 echte Wetterjahre aus ms4_15min.parquet + reales SMARD-Lastprofil 2023/2025!
    if MS4_PARQUET_PATH.exists():
        with get_db() as con:
            gen_r = con.execute(
                """
                SELECT start_ms, pv_mwh, wind_onshore_mwh, wind_offshore_mwh
                FROM read_parquet(?)
                WHERE year = ?
                ORDER BY start_ms
                """,
                [MS4_PARQUET_PATH.as_posix(), weather_year],
            ).fetchnumpy()
            load_r = (
                con.execute(
                    "SELECT consumption_mwh FROM timeseries_smard_15min WHERE year = 2023 AND consumption_mwh > 0 ORDER BY start_ms"
                ).fetchnumpy()
                if SMARD_PARQUET_PATH.exists()
                else {"consumption_mwh": np.array([])}
            )
        n_g = len(gen_r["pv_mwh"])
        if n_g > 1000:
            flh_scale = 0.94 if weather_year in (2016, 2017) else 1.0
            bh = np.ones(n_g, dtype=np.float64) * (5200.0 / n_g)
            l_arr = np.resize(load_r["consumption_mwh"], n_g) if len(load_r["consumption_mwh"]) > 1000 else np.ones(n_g)
            return {
                "starts": gen_r["start_ms"],
                "pv": norm_cf(gen_r["pv_mwh"], 930.0 * flh_scale),
                "wind_on": norm_cf(gen_r["wind_onshore_mwh"], 2150.0 * flh_scale),
                "wind_off": norm_cf(gen_r["wind_offshore_mwh"], 3750.0 * flh_scale),
                "bio_hydro": bh,
                "load_norm": l_arr / float(np.sum(l_arr)),
            }

    n_default = 35040
    t = np.arange(n_default, dtype=np.float64)
    day_pos = (t % 96) / 96.0
    year_pos = t / n_default
    pv = np.maximum(0.0, np.sin(np.pi * (day_pos - 0.25) * 2.0)) * (0.35 + 0.65 * np.sin(np.pi * year_pos))
    w_on = np.maximum(0.05, 0.4 + 0.35 * np.cos(2 * np.pi * year_pos))
    w_off = np.maximum(0.1, 0.55 + 0.25 * np.cos(2 * np.pi * year_pos))
    load = 1.0 + 0.18 * np.cos(2 * np.pi * year_pos) + 0.15 * np.sin(2 * np.pi * (day_pos - 0.3))
    return {
        "starts": 1672531200000.0 + t * 900000.0,
        "pv": (pv / np.sum(pv)) * 930.0,
        "wind_on": (w_on / np.sum(w_on)) * 2150.0,
        "wind_off": (w_off / np.sum(w_off)) * 3750.0,
        "bio_hydro": np.ones(n_default) * (5200.0 / n_default),
        "load_norm": load / np.sum(load),
    }


def simulate_scenario_15min(p: ScenarioInput) -> dict:
    prof = _load_normalized_profiles(p.weather_year)
    n = len(prof["pv"])
    dt = 0.25

    c_year = min(SUPPORTED_COST_YEARS, key=lambda y: abs(y - p.target_year))
    cost_rec = load_all_storage_cost_years()["data"][str(c_year)]
    techs = cost_rec["technologies"]

    w_u = max(0.0, min(1.0, p.utility_battery_share_pct / 100.0))
    w_h = 1.0 - w_u
    u_b, h_b = techs["utility battery"], techs["home battery"]
    inv_p_bat = w_u * u_b["investment_power"] + w_h * h_b["investment_power"]
    inv_e_bat = w_u * u_b["investment_energy"] + w_h * h_b["investment_energy"]
    fom_bat = w_u * u_b.get("FOM", 0.2512) + w_h * h_b.get("FOM", 0.2512)
    eta_bat = w_u * u_b.get("efficiency", 0.955) + w_h * h_b.get("efficiency", 0.955)
    life_p_bat = w_u * u_b.get("lifetime_power", 10.0) + w_h * h_b.get("lifetime_power", 10.0)
    life_e_bat = w_u * u_b.get("lifetime_energy", 22.5) + w_h * h_b.get("lifetime_energy", 22.5)

    sector_calc_twh = p.ev_millions * 2.6 + p.heat_pumps_millions * 4.5 + p.electrolysis_twh
    total_demand_twh = p.base_demand_twh + sector_calc_twh
    total_mwh = total_demand_twh * 1e6

    gen_pv = p.pv_gw * 1000.0 * prof["pv"]
    gen_won = p.wind_onshore_gw * 1000.0 * prof["wind_on"]
    gen_woff = p.wind_offshore_gw * 1000.0 * prof["wind_off"]
    gen_bh = (p.biomass_gw + p.hydro_gw) * 1000.0 * prof["bio_hydro"]
    ee_raw = gen_pv + gen_won + gen_woff + gen_bh

    sec_share = max(0.05, min(0.65, p.sector_coupling_share_pct / 100.0))
    dsm_frac = max(0.0, min(0.9, p.dsm_share_pct / 100.0))
    classic_load = prof["load_norm"] * (total_mwh * (1.0 - sec_share))

    hours = ((prof["starts"] / 3600000.0) % 24.0)
    months = ((prof["starts"] / (86400000.0 * 30.4375)) % 12.0)
    sec_w = (1.0 + 0.55 * np.cos((months - 0.5) / 12.0 * 2.0 * np.pi)) * (1.0 + 0.45 * np.exp(-((hours - 18.5) / 2.8) ** 2))
    sec_profile = (sec_w / np.sum(sec_w)) * (total_mwh * sec_share)

    fixed_load = classic_load + sec_profile * (1.0 - dsm_frac)
    flex_pool = sec_profile * dsm_frac
    demand = np.copy(fixed_load)

    # Water-Filling DSM (glattet Residuallast ohne kuenstliche Synchronisations-Spitzen)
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

    bat_max = p.battery_gwh * 1000.0
    bat_min = bat_max * (p.battery_min_soc_pct / 100.0)
    bat_step = p.battery_power_gw * 1000.0 * dt
    bat_soc = max(bat_min, bat_max * (p.battery_init_soc_pct / 100.0))

    phs_max = p.phs_cap_gwh * 1000.0
    phs_step = p.phs_power_gw * 1000.0 * dt
    eta_phs = math.sqrt(techs["PHS"].get("efficiency", 0.75))
    phs_soc = phs_max * 0.5

    h2_max = p.seasonal_h2_twh * 1e6
    ptg_gw = p.electrolyzer_gw if p.electrolyzer_gw > 0 else p.seasonal_power_gw
    ptg_step = ptg_gw * 1000.0 * dt
    reserve_step = p.reserve_gw * 1000.0 * dt
    eta_ptg = techs["electrolysis"].get("efficiency", 0.5874)
    eta_gud = techs["hydrogen_reconversion_CCGT"].get("efficiency", 0.57)
    h2_soc = h2_max * (p.h2_init_soc_pct / 100.0)

    curt = bat_out = phs_out = green_h2_out = backup_fuel_out = unserved = 0.0
    lol_q = 0
    peak_backup_mw = 0.0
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
            if reserve_step > 0 and def_val > 0:
                total_gud = min(def_val, reserve_step)
                if total_gud * 4.0 > peak_backup_mw:
                    peak_backup_mw = total_gud * 4.0
                from_green_h2 = min(total_gud, h2_soc * eta_gud) if h2_soc > 0 else 0.0
                if from_green_h2 > 0:
                    h2_soc -= from_green_h2 / eta_gud
                    green_h2_out += from_green_h2
                backup_fuel_out += total_gud - from_green_h2
                def_val -= total_gud
            if def_val > 0.05:
                unserved += def_val
                lol_q += 1
                cur_def_run += def_val
                if cur_def_run > max_def_run:
                    max_def_run = cur_def_run
            else:
                cur_def_run = 0.0
        else:
            cur_def_run = 0.0

    anf_ee = _annuity(p.wacc_pct, 25.0)
    ee_capex_eur = (p.pv_gw * 620e6 + p.wind_onshore_gw * 1350e6 + p.wind_offshore_gw * 2700e6) * anf_ee
    ee_opex_eur = (p.pv_gw * 12e6 + p.wind_onshore_gw * 32e6 + p.wind_offshore_gw * 68e6)

    bat_capex = (
        p.battery_power_gw * 1e6 * inv_p_bat * _annuity(p.wacc_pct, life_p_bat)
        + p.battery_gwh * 1e6 * inv_e_bat * _annuity(p.wacc_pct, life_e_bat)
    )
    bat_opex = p.battery_power_gw * 1e6 * inv_p_bat * (fom_bat / 100.0)

    phs_t = techs["PHS"]
    phs_capex = p.phs_power_gw * 1e6 * phs_t["investment"] * _annuity(p.wacc_pct, phs_t["lifetime"])
    phs_opex = p.phs_power_gw * 1e6 * phs_t["investment"] * (phs_t["FOM"] / 100.0)

    ptg_t = techs["electrolysis"]
    ptg_capex = ptg_gw * 1e6 * ptg_t["investment"] * _annuity(p.wacc_pct, ptg_t["lifetime"])
    ptg_opex = ptg_gw * 1e6 * ptg_t["investment"] * (ptg_t["FOM"] / 100.0)

    cav_t = techs["hydrogen storage underground"]
    cav_capex = p.seasonal_h2_twh * 1e9 * cav_t["investment"] * _annuity(p.wacc_pct, cav_t["lifetime"])

    gud_t = techs["hydrogen_reconversion_CCGT"]
    gud_capex = p.reserve_gw * 1e6 * gud_t["investment"] * _annuity(p.wacc_pct, gud_t["lifetime"])
    gud_opex = (
        p.reserve_gw * 1e6 * gud_t["investment"] * (gud_t["FOM"] / 100.0)
        + (green_h2_out + backup_fuel_out) * gud_t.get("VOM", 5.5)
        + backup_fuel_out * 95.0
    )

    capex_bn = (ee_capex_eur + bat_capex + phs_capex + ptg_capex + cav_capex + gud_capex) / 1e9
    opex_bn = (ee_opex_eur + bat_opex + phs_opex + ptg_opex + gud_opex) / 1e9
    total_cost_bn = capex_bn + opex_bn

    total_actual_mwh = float(np.sum(demand))
    ee_share_pct = max(0.0, min(100.0, ((total_actual_mwh - backup_fuel_out - unserved) / max(1.0, total_actual_mwh)) * 100.0))
    lol_hours = lol_q * dt
    cost_per_mwh = (total_cost_bn * 1000.0) / max(1.0, total_actual_mwh / 1e6)

    target_goal = 95.0 if p.target_year >= 2045 else 80.0
    climate_score = min(100.0, (ee_share_pct / target_goal) * 85.0 + (15.0 if ee_share_pct >= target_goal else 0.0))
    security_score = max(0.0, 100.0 - lol_hours * 8.0)
    economy_score = max(10.0, min(100.0, 118.0 - (cost_per_mwh - 55.0) * 0.65))

    return {
        "total_demand_twh": round(total_actual_mwh / 1e6, 1),
        "ee_share_pct": round(ee_share_pct, 1),
        "curtailment_twh": round(curt / 1e6, 1),
        "backup_twh": round((green_h2_out + backup_fuel_out) / 1e6, 1),
        "unserved_gwh": round(unserved / 1e3, 2),
        "lol_hours": round(lol_hours, 2),
        "peak_backup_gw": round(peak_backup_mw / 1000.0, 1),
        "max_dunkelflaute_twh": round(max_def_run / 1e6, 2),
        "storage_supplied_twh": round((bat_out + phs_out + green_h2_out) / 1e6, 1),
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
