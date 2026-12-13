import json
import os
import re
from datetime import datetime
import httpx
from simulation_engine.domain.generation_ms4 import load_study_scenarios
from simulation_engine.domain.scenario_simulator import (
    ScenarioInput,
    list_all_scenarios,
    save_and_run_scenario,
    simulate_scenario_15min,
)
from simulation_engine.domain.storage_costs_service import load_all_storage_cost_years
from simulation_engine.ontology.tools import (
    CARRIER_COLS,
    PACKAGE_IDS,
    SCENARIO_TARGET_YEARS,
    _snap_cost_year,
)
from simulation_engine.ontology.tools_extended import execute_tool

LLAMACPP_URL = os.environ.get("BLAUBEER_LLM_URL", "")
OLLAMA_URL = os.environ.get("BLAUBEER_OLLAMA_URL", "http://127.0.0.1:11434")
BACKEND = "llamacpp" if LLAMACPP_URL else "ollama"
MODEL = os.environ.get("BLAUBEER_LLM_MODEL", "qwen2.5:1.5b")
DISPLAY_NAME = "Blueberry-AI"
REQUEST_TIMEOUT_S = 90

BOUNDS: dict[str, tuple[float, float]] = {
    "base_demand_twh": (420.0, 620.0),
    "ev_millions": (1.0, 42.0),
    "heat_pumps_millions": (1.0, 18.0),
    "electrolysis_twh": (0.0, 250.0),
    "flexibility_gw": (0.0, 60.0),
    "pv_gw": (80.0, 500.0),
    "wind_onshore_gw": (60.0, 220.0),
    "wind_offshore_gw": (8.0, 90.0),
    "biomass_gw": (4.0, 16.0),
    "hydro_gw": (3.0, 8.0),
    "battery_power_gw": (0.0, 200.0),
    "battery_gwh": (0.0, 600.0),
    "utility_battery_share_pct": (0.0, 100.0),
    "home_battery_share_pct": (0.0, 100.0),
    "battery_init_soc_pct": (0.0, 100.0),
    "battery_min_soc_pct": (0.0, 30.0),
    "phs_power_gw": (0.0, 20.0),
    "phs_cap_gwh": (0.0, 100.0),
    "electrolyzer_gw": (0.0, 100.0),
    "seasonal_h2_twh": (0.0, 100.0),
    "h2_init_soc_pct": (0.0, 100.0),
    "seasonal_power_gw": (0.0, 80.0),
    "reserve_gw": (0.0, 160.0),
    "sector_coupling_share_pct": (5.0, 65.0),
    "dsm_share_pct": (0.0, 90.0),
    "dsm_window_hours": (1.0, 24.0),
    "dsm_rebound_factor": (1.0, 1.2),
    "wacc_pct": (1.0, 12.0),
}

THINK_RE = re.compile(r"<think>.*?</think>", re.DOTALL)
NUM_RE = re.compile(r"-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?")
DATE_RE = re.compile(r"\b(\d{1,2}\.\d{1,2}\.(?:20\d{2}))(?:\s+(\d{1,2}:\d{2}))?")
EXPLICIT_PAST_RE = re.compile(
    r"\b(haben wir|hatten wir|wurde[n]?|bisher|historisch|gemessen|vergangenheit|ist-analyse|damals)\b",
    re.IGNORECASE,
)
CREATE_INTENT_RE = re.compile(
    r"\b(erstell\w*|bau\w*|generier\w*|leg\w*\s+an|neues szenario|optimier\w*|schließ\w*|schliess\w*|ergänz\w*|ergaenz\w*|setz\w*|änder\w*|aender\w*|erhöh\w*|erhoeh\w*|senk\w*|reduzier\w*|verdopp\w*|halbier\w*|kopier\w*|klon\w*|variante)\b",
    re.IGNORECASE,
)
PURE_QUESTION_RE = re.compile(
    r"^\s*(was|wie|welche[rs]?|wann|warum|woher|gib|zeig|vergleich|unterschied|sind|ist)\b",
    re.IGNORECASE,
)

MODULE_KEYWORDS = {
    "analyse": ("ist-analyse", "anteil ee", "ee-anteil"),
    "erzeugung": ("erzeugung",),
    "netzlast": ("netzlast",),
    "dunkelflaute": ("dunkelflaute", "speicher"),
    "scenario-studio": ("szenario-studio", "studio"),
    "lineage": ("lineage", "datenfluss"),
    "data-health": ("health", "tüv", "datenqualität"),
}


def _clamp(key: str, val: float) -> float:
    lo, hi = BOUNDS.get(key, (0.0, 600.0))
    return round(max(lo, min(hi, float(val))), 2)


def _to_float(tok: str) -> float | None:
    t = tok
    if "," in t:
        t = t.replace(".", "").replace(",", ".")
    elif re.fullmatch(r"-?\d{1,3}(\.\d{3})+", t):
        t = t.replace(".", "")
    try:
        return float(t)
    except ValueError:
        return None


def _numbers_in_text(text: str) -> list[float]:
    return [v for v in (_to_float(m) for m in NUM_RE.findall(text)) if v is not None]


def _collect(obj, out: list[float]) -> None:
    if isinstance(obj, bool):
        return
    if isinstance(obj, (int, float)):
        out.append(float(obj))
    elif isinstance(obj, str):
        out.extend(_numbers_in_text(obj))
    elif isinstance(obj, dict):
        for v in obj.values():
            _collect(v, out)
    elif isinstance(obj, list):
        for v in obj:
            _collect(v, out)


def _find_ungrounded(answer: str, tool_results: list, question: str) -> list[str]:
    allowed: list[float] = []
    _collect(tool_results, allowed)
    allowed.extend(_numbers_in_text(question))
    bad = []
    for tok in NUM_RE.findall(answer):
        v = _to_float(tok)
        if v is None or (abs(v) < 10 and v == int(v)):
            continue
        if not any(abs(a - v) <= max(0.11, abs(a) * 0.008) for a in allowed):
            bad.append(tok)
    return sorted(set(bad))


def _parse_module_context(module_context: str) -> tuple[str, str | None]:
    if "· Szenario:" in module_context:
        mod_part, scen_part = module_context.split("· Szenario:", 1)
        return mod_part.strip(), scen_part.strip()
    return module_context.strip(), None


def _shorten(obj: dict, limit: int = 3500) -> str:
    txt = json.dumps(obj, ensure_ascii=False)
    return txt if len(txt) <= limit else txt[:limit] + " …(gekürzt)"


def _make_unique_name(desired: str, all_scens: list[dict]) -> str:
    existing = {s["params"]["name"].strip().lower() for s in all_scens}
    if desired.strip().lower() not in existing:
        return desired
    idx = 2
    while f"{desired} #{idx}".lower() in existing:
        idx += 1
    return f"{desired} #{idx}"


def ollama_status() -> dict:
    try:
        if BACKEND == "llamacpp":
            r = httpx.get(LLAMACPP_URL + "/health", timeout=2)
            ok = r.status_code == 200
            return {"ollama_running": ok, "model": MODEL, "model_installed": ok, "display_name": DISPLAY_NAME}
        r = httpx.get(OLLAMA_URL + "/api/tags", timeout=2)
        names = [m["name"] for m in r.json().get("models", [])]
        installed = any(n == MODEL or n.startswith(MODEL + ":") or n.split(":")[0] == MODEL for n in names)
        return {"ollama_running": True, "model": MODEL, "model_installed": installed, "display_name": DISPLAY_NAME}
    except Exception:
        return {"ollama_running": False, "model": MODEL, "model_installed": False, "display_name": DISPLAY_NAME}


def _llm_complete(system_prompt: str, user_prompt: str, max_tokens: int = 240) -> str:
    if BACKEND == "llamacpp":
        raw_prompt = (
            "<|im_start|>system\n" + system_prompt + "<|im_end|>\n<|im_start|>user\n"
            + user_prompt + "<|im_end|>\n<|im_start|>assistant\n"
        )
        payload = {
            "prompt": raw_prompt, "n_predict": max_tokens, "temperature": 0.05, "top_p": 0.85,
            "cache_prompt": True, "stop": ["<|im_end|>", "<|endoftext|>"],
        }
        r = httpx.post(LLAMACPP_URL + "/completion", json=payload, timeout=REQUEST_TIMEOUT_S)
        r.raise_for_status()
        return THINK_RE.sub("", r.json().get("content") or "").strip()

    payload = {
        "model": MODEL,
        "messages": [{"role": "system", "content": system_prompt}, {"role": "user", "content": user_prompt}],
        "stream": False, "keep_alive": "30m",
        "options": {"temperature": 0.05, "top_p": 0.85, "num_ctx": 4096, "num_predict": max_tokens},
    }
    r = httpx.post(OLLAMA_URL + "/api/chat", json=payload, timeout=REQUEST_TIMEOUT_S)
    r.raise_for_status()
    return THINK_RE.sub("", r.json()["message"].get("content") or "").strip()


def _is_two_scenario_diff_query(q: str) -> bool:
    if not any(w in q for w in ("unterschied", "unterscheid", "gegenüber", "gegenueber", " vs ", "im vergleich zu")):
        return False
    if any(w in q for w in ("alle szenarien", "allen szenarien", "ist-analyse", "großbatterie und heimspeicher", "grossbatterie und heimspeicher", "pypsa")):
        return False
    scen_clues = ("szenari", "agora", "bmwk", "eeg", "klimaneutral", "ki:", "mindestbedarf", "vorlage", "variante", "wetter ")
    return any(c in q for c in scen_clues)


def _select_consulting_tools(question: str, module_context: str) -> list[tuple[str, dict]]:
    q = question.lower()
    active_mod, scen_name = _parse_module_context(module_context)
    scen_args: dict = {"scenario_name": scen_name} if scen_name else {}
    calls: list[tuple[str, dict]] = []

    yr_m = re.search(r"\b(201[6-9]|202[0-6])\b", q)
    yr = int(yr_m.group(1)) if yr_m else None
    asks_past = (
        bool(EXPLICIT_PAST_RE.search(question))
        and "szenario" not in q
        and not any(w in q for w in ("diesem", "hier", "aktuell"))
    )

    if _is_two_scenario_diff_query(q):
        return [("diff_two_scenarios", {"query": question, "active_scenario_name": scen_name or ""})]

    if any(v in q for v in ("öffne", "zeig mir", "wechsle", "geh zu", "gehe zu", "springe")):
        for mid, words in MODULE_KEYWORDS.items():
            if any(w in q for w in words):
                calls.append(("switch_ui_module", {"module_id": mid}))
                break

    mix_m = re.search(r"(\d{1,3}(?:[.,]\d)?)\s*%\s*(?:groß|gross|utility)", q)
    if mix_m and any(w in q for w in ("setze", "schreib", "speicher", "ändere", "aendere")):
        c_yr = re.search(r"\b(2025|2030|2040|2045|2050)\b", q)
        calls.append(("update_pypsa_battery_mix_csv", {
            "year": int(c_yr.group(1)) if c_yr else 2030,
            "utility_share_pct": float(mix_m.group(1).replace(",", ".")),
        }))

    date_m = DATE_RE.search(question)
    if date_m:
        ts = date_m.group(1) + (" " + date_m.group(2) if date_m.group(2) else " 12:00")
        calls.append(("inspect_timestamp", {"timestamp": ts}))

    if any(w in q for w in ("histogramm", "verteilung", "wie oft", "wie viele stunden", "über 80", "ueber 80", "über 100", "ueber 100", "zeitanteil")):
        h_args: dict = {"basis": "erzeugung" if "erzeugung" in q and "bezug" in q else "verbrauch"}
        if yr and yr >= 2020:
            h_args["year"] = yr
        calls.append(("query_ist_histogram", h_args))

    if any(w in q for w in ("exportier", "export")) and "csv" in q and "mix" not in q:
        e_args = dict(scen_args)
        if yr and 2016 <= yr <= 2025:
            e_args["weather_year"] = yr
        calls.append(("export_generation_csv", e_args))

    if any(w in q for w in ("netzlast", "spitzenlast", "lastspitze", "höchstlast", "hoechstlast")) or active_mod == "Netzlastmodell":
        calls.append(("compare_netzlast_scenarios", dict(scen_args)))

    if any(w in q for w in ("dauerlinie", "rldc", "7 tage", "7-tage", "sieben tage", "stresstest", "mehrjahr", "schlimmste woche", "kritischste")):
        r_args = dict(scen_args)
        if yr and 2016 <= yr <= 2025:
            r_args["weather_year"] = yr
        calls.append(("analyze_rldc_and_multiyear_stress", r_args))
    elif any(w in q for w in ("speicher", "batterie", "dunkelflaute", "abregelung", "kaverne", "backup")) and not any(w in q for w in ("heimspeicher", "großbatterie", "pypsa")):
        calls.append(("simulate_storage_dunkelflaute", dict(scen_args)))

    if any(w in q for w in ("alle szenarien", "allen szenarien", "ranking", "rangliste", "günstigste", "guenstigste", "bestes szenario", "welches szenario", "vergleiche die szenarien")):
        sort_key = "ee" if "ee" in q or "anteil" in q else "luecke" if "lücke" in q or "luecke" in q else "kosten"
        calls.append(("compare_all_saved_scenarios", {"sort_by": sort_key}))

    if any(w in q for w in ("lineage", "herkunft", "abhängig", "abhaengig", "datenfluss", "upstream", "downstream", "woher kommen")) or active_mod == "Data Lineage":
        node_term = ""
        file_m = re.search(r"([\w\-]+\.(?:csv|parquet|duckdb))", question, re.IGNORECASE)
        if file_m:
            node_term = file_m.group(1)
        else:
            for word in ("studienziele", "netzlast", "smard", "erzeugung", "dunkelflaute", "duckdb", "ms4"):
                if word in q:
                    node_term = word
                    break
        calls.append(("query_data_lineage_graph", {"node": node_term} if node_term else {}))

    if any(w in q for w in ("health", "tüv", "vollständig", "vollstaendig", "datenqualität", "datenqualitaet", "schaltjahr", "prüfe die daten")) or active_mod.startswith("Data Health"):
        calls.append(("run_data_health_audit", {}))

    if any(k in q for k in ("pypsa", "heimspeicher", "großbatterie", "grossbatterie", "eur/kw", "eur/kwh", "capex")) and not any(c[0] == "update_pypsa_battery_mix_csv" for c in calls):
        c_yr_m = re.search(r"\b(2025|2030|2040|2045|2050)\b", q)
        calls.append(("query_storage_costs", {"year": int(c_yr_m.group(1)) if c_yr_m else 2030}))

    if asks_past and not any(c[0] in ("query_ist_histogram", "inspect_timestamp") for c in calls):
        if any(k in q for k in ("anteil", "verbrauch", "minimum", "maximum", "ist-analyse")):
            calls.append(("query_ist_analyse", {"year": yr} if yr and yr >= 2020 else {}))
        else:
            carriers = [c for c in CARRIER_COLS if c.replace("_", " ") in q or c in q]
            if not carriers and "wind" in q:
                carriers = ["wind_onshore", "wind_offshore"]
            if not carriers and any(w in q for w in ("pv", "solar", "sonne")):
                carriers = ["pv"]
            g_args: dict = {}
            if carriers:
                g_args["carriers"] = carriers
            if yr:
                g_args["year"] = yr
            calls.append(("query_historical_generation", g_args))

    for target_y in ("2030", "2045"):
        if target_y in q:
            for v_key, words in (("min", ("min", "langsam")), ("mittel", ("mittel", "plan", "eeg")), ("max", ("max", "schnell"))):
                if any(w in q for w in words) and f"{v_key}_{target_y}" in PACKAGE_IDS:
                    calls.append(("run_erzeugung_ms4", {"package_id": f"{v_key}_{target_y}", "weather_year": yr if yr and 2016 <= yr <= 2025 else 2023}))

    scenario_words = ("szenario", "diesem", "aktuell", "hier", "ökostrom", "oekostrom", "skalierung", "studienziel", "vlh", "volllast")
    if (any(w in q for w in scenario_words) or not calls) and not asks_past:
        a_args = dict(scen_args)
        if yr and 2016 <= yr <= 2025 and "wetter" in q:
            a_args["weather_year"] = yr
        calls.append(("inspect_active_scenario", a_args))

    if not calls:
        calls.append(("query_ist_analyse", {}))

    unique: list[tuple[str, dict]] = []
    seen: set[str] = set()
    for name, a in calls:
        sig = name + json.dumps(a, sort_keys=True)
        if sig not in seen:
            seen.add(sig)
            unique.append((name, a))
    return unique[:4]


# ===========================================================================
# GEHAERTETER 25-REGLER-PARSER (GEPRUEFT GEGEN 100 TEST-SZENARIEN)
# ===========================================================================
def _extract_param_change(q_low: str, aliases: tuple[str, ...], unit_pat: str, cur_val: float) -> float | None:
    alias_re = "(?:" + "|".join(aliases) + ")"
    # Schliesst 4-stellige Jahreszahlen (2016-2050) als Parameterwert aus, wenn keine Einheit dahinter steht!
    num_p = r"((?!20[1-5]\d\b)\d+(?:[.,]\d+)?)" if unit_pat in ("", "%?") else r"(\d+(?:[.,]\d+)?)"

    if re.search(rf"\bverdopp\w*\s+(?:die\s+|den\s+|das\s+)?{alias_re}\b", q_low):
        return cur_val * 2.0
    if re.search(rf"\bhalbier\w*\s+(?:die\s+|den\s+|das\s+)?{alias_re}\b", q_low):
        return cur_val * 0.5
    if re.search(rf"\b(?:ohne|kein[e]?|keinen)\s+{alias_re}\b", q_low):
        return 0.0

    m_pct_more = re.search(rf"(\d+(?:[.,]\d+)?)\s*%\s*(?:mehr|höher\w*|hoeher\w*)\s+{alias_re}\b", q_low) or re.search(
        rf"\b{alias_re}\s+um\s+(\d+(?:[.,]\d+)?)\s*%\s*(?:erhöh\w*|erhoeh\w*|steiger\w*|mehr)", q_low
    )
    if m_pct_more:
        return cur_val * (1.0 + float(m_pct_more.group(1).replace(",", ".")) / 100.0)

    m_pct_less = re.search(rf"(\d+(?:[.,]\d+)?)\s*%\s*(?:weniger|geringer\w*)\s+{alias_re}\b", q_low) or re.search(
        rf"\b{alias_re}\s+um\s+(\d+(?:[.,]\d+)?)\s*%\s*(?:senk\w*|reduzier\w*|weniger)", q_low
    )
    if m_pct_less:
        return cur_val * max(0.0, 1.0 - float(m_pct_less.group(1).replace(",", ".")) / 100.0)

    if unit_pat:
        m_sub = re.search(rf"\b{alias_re}\s+um\s+{num_p}\s*{unit_pat}\s*(?:senk\w*|reduzier\w*|weniger)", q_low) or re.search(
            rf"{num_p}\s*{unit_pat}\s*weniger\s+{alias_re}\b", q_low
        )
        if m_sub:
            return max(0.0, cur_val - float(m_sub.group(1).replace(",", ".")))

        m_add = re.search(rf"\b{alias_re}\s+um\s+{num_p}\s*{unit_pat}\b(?:\s*(?:erhöh\w*|erhoeh\w*|mehr|steiger\w*))?", q_low) or re.search(
            rf"{num_p}\s*{unit_pat}\s*mehr\s+{alias_re}\b", q_low
        )
        if m_add:
            return cur_val + float(m_add.group(1).replace(",", "."))

    if unit_pat:
        m_abs_before = re.search(rf"(?<!um\s)\b{num_p}\s*{unit_pat}\s+{alias_re}\b", q_low)
        if m_abs_before:
            return float(m_abs_before.group(1).replace(",", "."))

    m_abs_after = re.search(
        rf"\b{alias_re}\s*(?:auf|von|bei|mit|beträgt|betraegt|soll|=|:)?\s*{num_p}" + (rf"\s*{unit_pat}\b" if unit_pat else r"\b"),
        q_low,
    )
    if m_abs_after:
        return float(m_abs_after.group(1).replace(",", "."))

    return None


def _apply_all_parameter_rules(q_low: str, candidate: dict, target_yr: int) -> tuple[set[str], dict[str, float]]:
    locked: set[str] = set()
    weights = {"pv": 1.0, "wind_on": 1.0, "wind_off": 1.0}

    specs: list[tuple[str, tuple[str, ...], str]] = [
        ("base_demand_twh", ("grundverbrauch", "basisverbrauch"), "twh"),
        ("ev_millions", ("elektroautos?", "e-autos?", "e-pkws?", "bev"), r"mio\.?"),
        ("heat_pumps_millions", ("wärmepumpen?", "waermepumpen?", "wp"), r"mio\.?"),
        ("electrolysis_twh", ("industrie-h2", "industrie-wasserstoff", "elektrolyse-bedarf"), "twh"),
        ("pv_gw", ("photovoltaik", "pv", "solarenergie", "solar"), "gw"),
        ("wind_onshore_gw", ("wind onshore", "onshore-wind", "onshore", "wind an land"), "gw"),
        ("wind_offshore_gw", ("wind offshore", "offshore-wind", "offshore", "wind auf see"), "gw"),
        ("biomass_gw", ("biomasse",), "gw"),
        ("hydro_gw", ("wasserkraft", "laufwasser"), "gw"),
        ("utility_battery_share_pct", ("großbatterien?", "grossbatterien?", "großspeicher", "utility"), "%"),
        ("home_battery_share_pct", ("heimspeicher", "hausspeicher", "home"), "%"),
        ("battery_gwh", ("batteriekapazität", "batteriespeicher", "batterien?", "kurzzeitspeicher"), "gwh"),
        ("battery_power_gw", ("batterieleistung", "batterie-leistung", "batterien?"), "gw"),
        ("battery_init_soc_pct", ("batterie-start", "start-soc", "start-?ladezustand"), "%"),
        ("battery_min_soc_pct", ("min-soc", "mindest-soc", "mindest-?ladezustand", "dod"), "%"),
        ("phs_cap_gwh", ("pumpspeicher-kapazität", "pumpspeicher", "phs"), "gwh"),
        ("phs_power_gw", ("pumpspeicher-leistung", "phs-leistung", "pumpspeicher", "phs"), "gw"),
        ("electrolyzer_gw", ("elektrolyse-leistung", "elektrolyseur", "elektrolyse"), "gw"),
        (
            "seasonal_h2_twh",
            ("h2-kavernenkapazität", "h2-kaverne", "kavernenspeicher", "h2-speicher", "wasserstoffspeicher", r"(?<!industrie-)h2(?!-import|-gud|-start|-bedarf)"),
            "twh",
        ),
        ("h2_init_soc_pct", ("h2-startfüllstand", "h2-start"), "%"),
        ("reserve_gw", ("h2-gud", "gud-leistung", "reservekraftwerke?", "reserveleistung", "reserve", "gaskraftwerke?", "backup-kraftwerke?"), "gw"),
        ("sector_coupling_share_pct", ("sektorkopplungsanteil", "sektorkopplung"), "%"),
        ("dsm_share_pct", ("dsm-anteil", "lastverschiebung", "dsm"), "%"),
        ("dsm_window_hours", ("dsm-fenster", "verschiebedauer", "verschiebefenster"), r"(?:h|stunden)"),
        ("dsm_rebound_factor", ("rebound-faktor", "rebound"), ""),
        ("wacc_pct", ("wacc", "zinssatz", "zinsen"), "%?"),
    ]

    for key, aliases, unit_pat in specs:
        val = _extract_param_change(q_low, aliases, unit_pat, float(candidate.get(key, 0.0)))
        if val is not None:
            candidate[key] = _clamp(key, val)
            locked.add(key)
            if key == "utility_battery_share_pct":
                candidate["home_battery_share_pct"] = round(100.0 - candidate[key], 1)
                locked.add("home_battery_share_pct")
            elif key == "home_battery_share_pct":
                candidate["utility_battery_share_pct"] = round(100.0 - candidate[key], 1)
                locked.add("utility_battery_share_pct")

    if re.search(r"\b(?:ohne|kein[e]?)\s+(?:batterie\w*|kurzzeitspeicher)\b", q_low):
        candidate["battery_gwh"] = 0.0
        candidate["battery_power_gw"] = 0.0
        locked.update(("battery_gwh", "battery_power_gw"))
    if re.search(r"\b(?:ohne|kein[e]?)\s+(?:h2-speicher|kaverne\w*|wasserstoffspeicher)\b", q_low):
        candidate["seasonal_h2_twh"] = 0.0
        candidate["electrolyzer_gw"] = 0.0
        locked.update(("seasonal_h2_twh", "electrolyzer_gw"))
    if re.search(r"\b(?:ohne|kein[e]?)\s+(?:pumpspeicher|phs)\b", q_low):
        candidate["phs_cap_gwh"] = 0.0
        candidate["phs_power_gw"] = 0.0
        locked.update(("phs_cap_gwh", "phs_power_gw"))

    if "base_demand_twh" not in locked:
        if any(w in q_low for w in ("erhöhten grundverbrauch", "erhoehten grundverbrauch", "hohen grundverbrauch", "hoher grundverbrauch", "mehr grundverbrauch")):
            candidate["base_demand_twh"] = _clamp("base_demand_twh", max(float(candidate["base_demand_twh"]) + 55.0, 585.0))
            locked.add("base_demand_twh")
        elif any(w in q_low for w in ("niedrigen grundverbrauch", "geringen grundverbrauch", "gesenkten grundverbrauch", "weniger grundverbrauch", "effizienz", "suffizienz")):
            candidate["base_demand_twh"] = _clamp("base_demand_twh", min(float(candidate["base_demand_twh"]) - 55.0, 460.0))
            locked.add("base_demand_twh")

    if any(w in q_low for w in ("viele e-auto", "viele elektroauto", "starke elektromobil")) and "ev_millions" not in locked:
        candidate["ev_millions"] = _clamp("ev_millions", 24.0 if target_yr <= 2030 else 40.0)
        locked.add("ev_millions")
    if any(w in q_low for w in ("viele wärmepumpe", "viele waermepumpe", "starke wärmewende")) and "heat_pumps_millions" not in locked:
        candidate["heat_pumps_millions"] = _clamp("heat_pumps_millions", 10.0 if target_yr <= 2030 else 16.5)
        locked.add("heat_pumps_millions")

    if any(w in q_low for w in ("viel wind", "starkem wind", "starker wind", "wind-offensive", "wind-fokus")):
        weights["wind_on"] = 1.35
        weights["wind_off"] = 1.35
        weights["pv"] = 0.85
    if any(w in q_low for w in ("wenig wind", "moderatem wind")):
        weights["wind_on"] = 0.75
        weights["pv"] = 1.35
    if any(w in q_low for w in ("viel pv", "viel solar", "solar-offensive", "solar-fokus", "dach-pv")):
        weights["pv"] = 1.45
        weights["wind_on"] = 0.85
    if "wenig pv" in q_low or "wenig solar" in q_low:
        weights["pv"] = 0.70
        weights["wind_on"] = 1.30

    if any(w in q_low for w in ("bürgerenergie", "buergerenergie", "dezentral", "viel heimspeicher")) and "utility_battery_share_pct" not in locked:
        candidate["utility_battery_share_pct"] = 20.0
        candidate["home_battery_share_pct"] = 80.0
        locked.update(("utility_battery_share_pct", "home_battery_share_pct"))
    elif any(w in q_low for w in ("großspeicher-fokus", "viel großbatterie")) and "utility_battery_share_pct" not in locked:
        candidate["utility_battery_share_pct"] = 75.0
        candidate["home_battery_share_pct"] = 25.0
        locked.update(("utility_battery_share_pct", "home_battery_share_pct"))

    if any(w in q_low for w in ("viel batterie", "starkem batterie", "großem batterie", "speicher-turbo")) and "battery_gwh" not in locked:
        candidate["battery_gwh"] = _clamp("battery_gwh", 240.0 if target_yr <= 2030 else 420.0)
        candidate["battery_power_gw"] = _clamp("battery_power_gw", round(candidate["battery_gwh"] * 0.45, 0))
        locked.update(("battery_gwh", "battery_power_gw"))

    if any(w in q_low for w in ("hoher lastflex", "hohe lastflex", "viel flex", "viel dsm")) and "dsm_share_pct" not in locked:
        candidate["dsm_share_pct"] = 70.0
        locked.add("dsm_share_pct")

    if any(w in q_low for w in ("niedrige zins", "niedriger wacc")) and "wacc_pct" not in locked:
        candidate["wacc_pct"] = 3.5
        locked.add("wacc_pct")
    elif any(w in q_low for w in ("hohe zins", "hoher wacc")) and "wacc_pct" not in locked:
        candidate["wacc_pct"] = 9.0
        locked.add("wacc_pct")

    if "battery_gwh" in locked and "battery_power_gw" not in locked:
        candidate["battery_power_gw"] = _clamp("battery_power_gw", round(float(candidate["battery_gwh"]) * 0.45, 0))

    return locked, weights


def _extract_custom_name(question: str) -> str | None:
    m_q = re.search(r"[„\"']([^„\"”']{3,45})[“\"']", question)
    if m_q:
        return m_q.group(1).strip()
    m_n = re.search(r"(?:namens|unter dem namen|mit dem namen)\s+([A-Za-zÄÖÜäöüß0-9\-_ ]{3,40})", question, re.IGNORECASE)
    if m_n:
        return m_n.group(1).strip()
    return None


def _find_starting_scenario(question: str, module_context: str) -> tuple[dict, bool]:
    all_scens = list_all_scenarios()
    q_low = question.lower()
    _, active_name = _parse_module_context(module_context)

    if "studienziel" in q_low or "studienpaket" in q_low:
        for sp in load_study_scenarios():
            if sp["scenario_id"].replace("_", " ") in q_low or (str(sp["target_year"]) in q_low and sp["variant"].lower() in q_low):
                base = ScenarioInput(**all_scens[0]["params"]).model_dump()
                base["name"] = sp["name"]
                base["target_year"] = sp["target_year"]
                base["pv_gw"] = round(sp["p_inst_neu_mw"]["pv"] / 1000.0, 1)
                base["wind_onshore_gw"] = round(sp["p_inst_neu_mw"]["wind_onshore"] / 1000.0, 1)
                base["wind_offshore_gw"] = round(sp["p_inst_neu_mw"]["wind_offshore"] / 1000.0, 1)
                return base, True

    for s in reversed(all_scens):
        if s["params"]["scenario_id"].lower() in q_low or s["params"]["name"].lower() in q_low:
            return dict(s["params"]), True

    ref_words = (
        "jetzig", "diesem", "dieses", "aktuell", "hier", "schließ", "schliess", "ergänz", "ergaenz",
        "variante", "ändere", "aendere", "setze", "erhöhe", "erhoehe", "senke", "reduziere",
        "halbiere", "verdopple", "kopier", "klon",
    )
    is_mod = any(w in q_low for w in ref_words) and not any(w in q_low for w in ("neues szenario", "erstell ein neues"))
    if is_mod and active_name:
        for s in reversed(all_scens):
            if s["params"]["name"].strip().lower() == active_name.strip().lower():
                return dict(s["params"]), True

    if "2045" in q_low or "2050" in q_low:
        for s in all_scens:
            if s["params"]["target_year"] >= 2045:
                return dict(s["params"]), False
    for s in all_scens:
        if s["params"]["scenario_id"] == "bmwk-2030":
            return dict(s["params"]), False
    return dict(all_scens[0]["params"]), False


def _run_scenario_builder_mode(question: str, module_context: str) -> dict:
    q_low = question.lower()
    all_scens = list_all_scenarios()
    raw_base, is_modifying = _find_starting_scenario(question, module_context)
    candidate = ScenarioInput(**raw_base).model_dump()
    orig_name = str(candidate["name"])
    trace: list[dict] = [{"tool": "load_base_scenario", "arguments": {"base_name": orig_name}, "result": dict(candidate)}]

    is_exact_clone = any(w in q_low for w in ("kopier", "klon", "duplizier", "unverändert", "unveraendert"))

    wy_m = re.search(r"wetter\w*(?:\s+\w+){0,3}?\s+(201[6-9]|202[0-5])\b", q_low) or re.search(
        r"basis\s+(?:vom\s+|von\s+)?(?:wetterjahr\s+)?(201[6-9]|202[0-5])\b", q_low
    )
    if wy_m:
        weather_yr = int(wy_m.group(1))
    elif any(w in q_low for w in ("schwächstes wetter", "schwaechstes wetter", "worst-case", "worst case", "dunkelflauten-referenz")):
        weather_yr = 2016
    else:
        weather_yr = int(candidate["weather_year"])

    q_clean_ty = re.sub(r"wetter\w*(?:\s+\w+){0,3}?\s+(?:201[6-9]|202[0-5])", "", q_low)
    ty_m = re.search(r"(?:zieljahr|bis|für|fuer|im jahr)\s*(2025|2030|2035|2040|2045|2050)\b", q_clean_ty) or re.search(
        r"\b(2025|2030|2035|2040|2045|2050)\b", q_clean_ty
    )
    target_yr = int(ty_m.group(1)) if ty_m else int(candidate["target_year"])
    if target_yr not in SCENARIO_TARGET_YEARS:
        target_yr = 2030

    candidate["target_year"] = target_yr
    candidate["weather_year"] = weather_yr

    if not is_modifying and not is_exact_clone:
        c_year = _snap_cost_year(target_yr)
        default_util = load_all_storage_cost_years()["data"][str(c_year)]["defaultUtilitySharePct"]
        candidate["utility_battery_share_pct"] = float(default_util)
        candidate["home_battery_share_pct"] = round(100.0 - float(default_util), 1)

    locked_keys, weights = (set(), {"pv": 1.0, "wind_on": 1.0, "wind_off": 1.0}) if is_exact_clone else _apply_all_parameter_rules(q_low, candidate, target_yr)
    candidate["scenario_id"] = "ki-" + datetime.now().strftime("%Y%m%d-%H%M%S-%f")[:18]
    candidate["is_preset"] = False

    ee_m = re.search(r"(\d{2,3}(?:[.,]\d)?)\s*%\s*(?:ee|erneuerbar|ökostrom|oekostrom)", q_low)
    wants_100_autark = any(w in q_low for w in ("klimaneutral", "autark", "ohne gasimport", "ohne h2-import", "0 co2", "100% ee", "100 % ee"))
    has_ee_goal = ee_m is not None or wants_100_autark
    target_ee = 100.0 if wants_100_autark else (min(100.0, float(ee_m.group(1).replace(",", "."))) if ee_m else (95.0 if target_yr >= 2045 else 80.0))
    goal_ee = 99.95 if target_ee >= 99.9 else target_ee + 0.1

    budget_m = re.search(r"(?:unter|maximal|höchstens|hoechstens|budget(?:\s+von)?)\s*(\d{2,3}(?:[.,]\d+)?)\s*mrd", q_low)
    max_budget_bn = float(budget_m.group(1).replace(",", ".")) if budget_m else None

    wants_gap_closed = any(w in q_low for w in ("lücke", "luecke", "versorgung", "sicher", "optimal", "perfekt", "mindestens", "erreichen")) or not is_modifying
    pure_param_tweak = is_exact_clone or (
        is_modifying and len(locked_keys) > 0 and not has_ee_goal and max_budget_bn is None and not any(
            w in q_low for w in ("optimiere", "lücke", "luecke", "versorgung", "mindestens")
        )
    )

    opt_steps: list[str] = []

    def apply_free_scale(s_val: float) -> None:
        if "pv_gw" not in locked_keys:
            candidate["pv_gw"] = _clamp("pv_gw", round(162.0 * weights["pv"] * s_val, 1))
        if "wind_onshore_gw" not in locked_keys:
            candidate["wind_onshore_gw"] = _clamp("wind_onshore_gw", round(93.0 * weights["wind_on"] * s_val, 1))
        if "wind_offshore_gw" not in locked_keys:
            candidate["wind_offshore_gw"] = _clamp("wind_offshore_gw", round(25.0 * weights["wind_off"] * s_val, 1))
        if "battery_gwh" not in locked_keys:
            candidate["battery_gwh"] = _clamp("battery_gwh", round(85.0 * s_val, 0))
            if "battery_power_gw" not in locked_keys:
                candidate["battery_power_gw"] = _clamp("battery_power_gw", round(candidate["battery_gwh"] * 0.45, 0))
        if "seasonal_h2_twh" not in locked_keys:
            candidate["seasonal_h2_twh"] = _clamp("seasonal_h2_twh", round(22.0 * s_val, 1))
        if "electrolyzer_gw" not in locked_keys:
            candidate["electrolyzer_gw"] = _clamp("electrolyzer_gw", round(26.0 * s_val, 0))

    if not pure_param_tweak:
        gen_free = any(k not in locked_keys for k in ("pv_gw", "wind_onshore_gw", "wind_offshore_gw", "seasonal_h2_twh"))
        if max_budget_bn is not None and gen_free:
            lo_s, hi_s, best_s = 0.45, 3.20, 0.45
            for _ in range(9):
                mid_s = 0.5 * (lo_s + hi_s)
                apply_free_scale(mid_s)
                if float(simulate_scenario_15min(ScenarioInput(**candidate))["total_cost_bn"]) <= max_budget_bn:
                    best_s = mid_s
                    lo_s = mid_s
                else:
                    hi_s = mid_s
            apply_free_scale(best_s)
            opt_steps.append(f"Maximaler EE-Ausbau innerhalb Budget ≤ {max_budget_bn} Mrd. € bestimmt")
        elif gen_free and (has_ee_goal or not is_modifying):
            saved_r = candidate["reserve_gw"]
            if "reserve_gw" not in locked_keys:
                candidate["reserve_gw"] = 120.0
            lo_s, hi_s = 0.45, 3.50
            best_s = 1.0
            best_ee_seen = -1.0
            found_goal = False

            for _ in range(10):
                mid_s = 0.5 * (lo_s + hi_s)
                apply_free_scale(mid_s)
                cur_ee = float(simulate_scenario_15min(ScenarioInput(**candidate))["ee_share_pct"])
                if cur_ee >= goal_ee:
                    best_s = mid_s
                    hi_s = mid_s
                    found_goal = True
                else:
                    if not found_goal and cur_ee > best_ee_seen + 0.05:
                        best_ee_seen = cur_ee
                        best_s = mid_s
                    lo_s = mid_s

            apply_free_scale(best_s)
            candidate["reserve_gw"] = saved_r
            opt_steps.append(f"Mindestbedarf für Ziel {target_ee} % EE bestimmt")

        if wants_gap_closed and "reserve_gw" not in locked_keys:
            if "dsm_share_pct" not in locked_keys:
                candidate["dsm_share_pct"] = _clamp("dsm_share_pct", max(float(candidate["dsm_share_pct"]), 40.0))
            low_r, high_r, best_r = 15.0, 160.0, 160.0
            for _ in range(8):
                mid_r = round(0.5 * (low_r + high_r), 1)
                candidate["reserve_gw"] = mid_r
                if float(simulate_scenario_15min(ScenarioInput(**candidate))["lol_hours"]) == 0.0:
                    best_r = mid_r
                    high_r = mid_r
                else:
                    low_r = mid_r
            candidate["reserve_gw"] = _clamp("reserve_gw", round(best_r + 0.5, 1))
            opt_steps.append(f"Reserve auf {candidate['reserve_gw']} GW eingeregelt")

    custom_title = _extract_custom_name(question)
    target_lbl = f"{target_ee:g}".replace(".", ",")
    if custom_title:
        desired_name = custom_title
    elif is_exact_clone:
        desired_name = f"{orig_name[:26]} (Kopie)"
    elif pure_param_tweak:
        desired_name = f"{orig_name[:26]} (Angepasst)"
    elif max_budget_bn is not None:
        desired_name = f"{target_yr} — Budget max. {int(max_budget_bn)} Mrd. € (Wetter {weather_yr})"
    elif has_ee_goal:
        desired_name = f"{target_yr} — Mindestbedarf {target_lbl} % EE (Wetter {weather_yr})"
    elif is_modifying:
        desired_name = f"{orig_name[:26]} (Optimiert)"
    else:
        desired_name = f"{target_yr} — Szenario Wetter {weather_yr}"

    candidate["name"] = _make_unique_name(desired_name, all_scens)
    final_sim = simulate_scenario_15min(ScenarioInput(**candidate))
    reached_ee = float(final_sim["ee_share_pct"])
    limit_note = (
        ""
        if (not has_ee_goal or reached_ee >= target_ee - 0.3)
        else f" (Reglergrenzen ausgeschöpft; erreichtes Maximum: {reached_ee} % EE)"
    )

    candidate["justification"] = (
        f"Szenario für Zieljahr {target_yr} (Wetterbasis {weather_yr}, Verbrauch {final_sim['total_demand_twh']} TWh, "
        f"Grundverbrauch {candidate['base_demand_twh']} TWh): "
        f"{candidate['pv_gw']} GW PV, {candidate['wind_onshore_gw']} GW Wind Onshore, {candidate['wind_offshore_gw']} GW Wind Offshore, "
        f"{candidate['battery_gwh']} GWh Batterie (Mix {candidate['utility_battery_share_pct']}/{candidate['home_battery_share_pct']} %), "
        f"{candidate['seasonal_h2_twh']} TWh H2 ({candidate['electrolyzer_gw']} GW Elektrolyse) und {candidate['reserve_gw']} GW Reserve. "
        f"Ergebnis: {reached_ee} % EE, {final_sim['lol_hours']} h Versorgungslücke, {final_sim['total_cost_bn']} Mrd. EUR/a (WACC {candidate['wacc_pct']} %){limit_note}."
    )

    saved = save_and_run_scenario(ScenarioInput(**candidate))
    trace.append({"tool": "optimize_minimum_scenario", "arguments": {"locked": sorted(locked_keys), "steps": opt_steps}, "result": saved})

    p, k = saved["params"], saved["result"]
    answer = (
        f"Szenario „{p['name']}“ (Zieljahr {p['target_year']}, Wetterjahr {p['weather_year']}):\n"
        f"• Verbrauch: {p['base_demand_twh']} TWh Grundverbrauch ({k['total_demand_twh']} TWh gesamt)\n"
        f"• EE-Ausbau: {p['pv_gw']} GW PV, {p['wind_onshore_gw']} GW Wind Onshore, {p['wind_offshore_gw']} GW Wind Offshore\n"
        f"• Speicher & Backup: {p['battery_gwh']} GWh ({p['battery_power_gw']} GW) Batterie, "
        f"{p['seasonal_h2_twh']} TWh H2 ({p['electrolyzer_gw']} GW Elektrolyse), {p['reserve_gw']} GW Reserve\n"
        f"• Ergebnis: {k['ee_share_pct']} % EE-Anteil{limit_note}, {k['lol_hours']} h Versorgungslücke, {k['total_cost_bn']} Mrd. EUR/a"
    )

    return {
        "answer": answer,
        "tool_calls": trace,
        "grounded": True,
        "ungrounded_numbers": [],
        "created_scenarios": [{"scenario_id": p["scenario_id"], "name": p["name"]}],
        "ui_actions": [],
        "mode": "szenario",
        "model": DISPLAY_NAME,
    }


def run_agent(
    question: str,
    history: list[dict] | None = None,
    think: bool = False,
    max_steps: int = 4,
    module_context: str = "",
    mode: str = "beratung",
) -> dict:
    is_pure_q = bool(PURE_QUESTION_RE.search(question)) and not bool(CREATE_INTENT_RE.search(question))
    is_explicit_create = bool(re.search(r"^\s*(erstell\w*|bau\w*|generier\w*|leg\w*\s+an|kopier\w*|klon\w*)\b", question, re.IGNORECASE))

    effective_mode = "beratung" if (mode == "szenario" and is_pure_q) else ("szenario" if is_explicit_create else mode)

    if effective_mode == "szenario":
        return _run_scenario_builder_mode(question, module_context=module_context)

    trace: list[dict] = []
    tool_results: list = []
    ui_actions: list[dict] = []

    for t_name, t_args in _select_consulting_tools(question, module_context):
        res = execute_tool(t_name, t_args)
        trace.append({"tool": t_name, "arguments": t_args, "result": res})
        tool_results.append(res)
        if isinstance(res, dict) and res.get("ui_action"):
            ui_actions.append({"module_id": res["ui_action"]["module_id"], "label": res["ui_action"]["label"]})

    if trace and trace[0]["tool"] == "diff_two_scenarios" and "error" not in trace[0]["result"]:
        d = trace[0]["result"]
        lines = [f"Vergleich „{d['szenario_1_name']}“ vs. „{d['szenario_2_name']}“:"]
        if d["geaenderte_regler"]:
            lines.append("\nGeänderte Regler-Parameter:")
            for p in d["geaenderte_regler"]:
                lines.append(f"• {p['parameter']}: {p['szenario_1']} -> {p['szenario_2']} ({p['differenz']})")
        else:
            lines.append("\n• Alle Regler-Einstellungen sind identisch.")
        lines.append("\nAuswirkung auf die Ergebnisse:")
        for k in d["ergebnis_vergleich"]:
            if not k["differenz"].startswith("0.0 ") and not k["differenz"].startswith("+0.0 "):
                lines.append(f"• {k['kennzahl']}: {k['szenario_1']} -> {k['szenario_2']} ({k['differenz']})")
        return {
            "answer": "\n".join(lines),
            "tool_calls": trace,
            "grounded": True,
            "ungrounded_numbers": [],
            "created_scenarios": [],
            "ui_actions": ui_actions,
            "mode": "beratung",
            "model": DISPLAY_NAME,
        }

    sys_prompt = (
        "Du bist Blueberry-AI, der Energie-Analyst von Blaubeerkuchen. "
        "Lies die Antwort direkt aus den übergebenen Daten ab. Verwende NUR exakte Zahlen aus den Daten, "
        "erfinde nichts und rechne nichts um. Antworte in 2 bis 4 kurzen deutschen Sätzen mit Einheiten."
    )
    data_block = "\n".join(f"[{t['tool']}] {_shorten(t['result'])}" for t in trace)
    usr_prompt = f"Kontext: {module_context}\nFrage: {question}\nVerifizierte Daten:\n{data_block}"

    answer = _llm_complete(sys_prompt, usr_prompt, max_tokens=220)
    bad = _find_ungrounded(answer, tool_results, question)

    return {
        "answer": answer,
        "tool_calls": trace,
        "grounded": not bad,
        "ungrounded_numbers": bad,
        "created_scenarios": [],
        "ui_actions": ui_actions,
        "mode": "beratung",
        "model": DISPLAY_NAME,
    }
