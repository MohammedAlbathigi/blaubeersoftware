from simulation_engine.domain.storage_costs_service import (
    UpdateBatteryMixRequest,
    load_all_storage_cost_years,
    update_battery_csv_mix,
)
import argparse
from contextlib import asynccontextmanager
import httpx
import numpy as np
import polars as pl
import uvicorn
from fastapi import FastAPI, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel
from simulation_engine.config import RAW_DIR, SMARD_PARQUET_PATH
from simulation_engine.database.db_manager import get_db, init_database
from simulation_engine.domain.generation_ms4 import (
    evaluate_ms4_scenario,
    export_ms4_outputs_to_csv,
    get_ms4_year_binary,
    load_study_scenarios,
)
from simulation_engine.domain.lineage_service import build_live_lineage_graph
from simulation_engine.domain.scenario_simulator import (
    ScenarioInput,
    delete_scenario_by_id,
    ensure_default_scenarios,
    list_all_scenarios,
    save_and_run_scenario,
)
from simulation_engine.ingestion.smard_pipeline import run_smard_ingestion
from simulation_engine.ontology.agent import ollama_status, run_agent

REQUIRED_PARQUET_COLS = {"start_ms", "end_ms", "nuclear_filled", "generation_total_mwh", "consumption_mwh"}


def _parquet_is_up_to_date() -> bool:
    if not SMARD_PARQUET_PATH.exists():
        return False
    schema_cols = set(pl.read_parquet_schema(SMARD_PARQUET_PATH).keys())
    return REQUIRED_PARQUET_COLS.issubset(schema_cols)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_database()
    if not _parquet_is_up_to_date():
        run_smard_ingestion()
    ensure_default_scenarios()
    yield


app = FastAPI(title="Blaubeer Python Engine", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health_check():
    return {"status": "ok", "smard_loaded": SMARD_PARQUET_PATH.exists()}


@app.post("/ingest-smard")
def trigger_smard_ingest():
    return run_smard_ingestion()


# --- 1. IST-ANALYSE ---
@app.get("/ist-analyse/meta")
def get_ist_analyse_meta(nuclear_zero_rule: bool = Query(default=True)):
    if not SMARD_PARQUET_PATH.exists():
        return {"loaded": False}
    where_clause = "" if nuclear_zero_rule else "WHERE nuclear_filled = 0"
    with get_db() as con:
        count_row = con.execute(
            "SELECT COUNT(*), COALESCE(MAX(consumption_mwh), 0), COALESCE(SUM(nuclear_filled), 0) "
            "FROM timeseries_smard_15min " + where_clause
        ).fetchone()
        years_rows = con.execute(
            "SELECT DISTINCT year FROM timeseries_smard_15min " + where_clause + " ORDER BY year"
        ).fetchall()
    return {
        "loaded": True,
        "count": int(count_row[0]),
        "hasConsumption": bool(count_row[1] > 0),
        "filledNuclearRows": 0,
        "skippedRows": 0,
        "availableYears": [int(r[0]) for r in years_rows],
    }


@app.get("/ist-analyse/binary")
def get_ist_analyse_binary(nuclear_zero_rule: bool = Query(default=True)):
    where_clause = "" if nuclear_zero_rule else "WHERE nuclear_filled = 0"
    with get_db() as con:
        cols = con.execute(
            """
            SELECT start_ms, end_ms, biomass_mwh, hydro_mwh, other_ee_mwh,
                   wind_offshore_mwh, wind_onshore_mwh, pv_mwh,
                   all_renewable_mwh, generation_total_mwh, consumption_mwh, nuclear_filled
            FROM timeseries_smard_15min
            """
            + where_clause
            + " ORDER BY start_ms"
        ).fetchnumpy()

    float_keys = [
        "start_ms", "end_ms", "biomass_mwh", "hydro_mwh", "other_ee_mwh",
        "wind_offshore_mwh", "wind_onshore_mwh", "pv_mwh",
        "all_renewable_mwh", "generation_total_mwh", "consumption_mwh",
    ]
    chunks = [np.ascontiguousarray(cols[k], dtype="<f8").tobytes() for k in float_keys]
    chunks.append(np.ascontiguousarray(cols["nuclear_filled"], dtype=np.uint8).tobytes())
    return Response(content=b"".join(chunks), media_type="application/octet-stream")


# --- 2. ERZEUGUNG (MS4) ---
@app.get("/ms4/scenarios")
def get_ms4_scenarios():
    try:
        return {"scenarios": load_study_scenarios()}
    except Exception as exc:
        return {"scenarios": [], "error": str(exc)}


@app.get("/ms4/evaluate")
def get_ms4_evaluation(
    scenario_id: str = Query(default="mittel_2030"),
    weather_year: int | None = Query(default=None),
):
    try:
        return evaluate_ms4_scenario(scenario_id, weather_year)
    except Exception as exc:
        return {"ready": False, "message": str(exc)}


@app.get("/ms4/binary")
def get_ms4_binary(
    scenario_id: str = Query(default="mittel_2030"),
    weather_year: int = Query(default=2016),
):
    payload = get_ms4_year_binary(scenario_id, weather_year)
    return Response(content=payload, media_type="application/octet-stream")


@app.post("/ms4/export-csv")
def post_ms4_export(
    scenario_id: str = Query(default="mittel_2030"),
    weather_year: str = Query(default="all"),
):
    return export_ms4_outputs_to_csv(scenario_id, weather_year)


# --- 3. NETZLASTMODELL ---
@app.get("/netzlast/raw")
def get_netzlast_raw_csv():
    if RAW_DIR.exists():
        matches = [f for f in sorted(RAW_DIR.glob("*.csv")) if "netzlast" in f.name.lower()]
        if matches:
            return FileResponse(path=matches[0], media_type="text/csv; charset=utf-8")
    return Response(status_code=404, content="01_Netzlast.csv nicht in 01-raw gefunden")


# --- 4. SZENARIO-STUDIO ---
@app.get("/scenarios")
def get_scenarios():
    return {"scenarios": list_all_scenarios()}


@app.post("/scenarios/simulate")
def post_simulate_scenario(payload: ScenarioInput):
    return save_and_run_scenario(payload)


@app.delete("/scenarios/{scenario_id}")
def remove_scenario(scenario_id: str):
    delete_scenario_by_id(scenario_id)
    return {"status": "deleted"}


# --- 5. DATA LINEAGE ---
@app.get("/platform/lineage")
def get_platform_lineage():
    return build_live_lineage_graph()


# --- 6. LOKALER KI-ASSISTENT ---
class AgentRequest(BaseModel):
    question: str
    history: list[dict] = []
    think: bool = False
    module_context: str = ""
    mode: str = "beratung"


@app.get("/agent/status")
def get_agent_status():
    return ollama_status()


@app.post("/agent/chat")
def post_agent_chat(req: AgentRequest):
    try:
        return run_agent(
            req.question,
            req.history,
            req.think,
            module_context=req.module_context,
            mode=req.mode,
        )
    except httpx.ConnectError:
        return {"error": "Sprachmodell nicht erreichbar. Läuft Ollama bzw. der gebündelte llama-server?"}
    except httpx.ReadTimeout:
        return {"error": "Das Sprachmodell hat zu lange gebraucht. Probiere qwen3:4b oder deaktiviere den Denkmodus."}
    except Exception as exc:
        return {"error": str(exc)}

@app.get("/storage-costs")
def get_storage_costs():
    return load_all_storage_cost_years()


@app.post("/storage-costs/update-csv")
def post_update_storage_csv(req: UpdateBatteryMixRequest):
    return update_battery_csv_mix(req.year, req.utility_share_pct)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8000)
    args = parser.parse_args()
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")
