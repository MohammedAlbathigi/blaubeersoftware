import { evaluateScenario, fetchNetzlastFromDuckDb } from "../netzlast/netzlastModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";

export type CostYearNumber = number;
export type TechCostParams = Record<string, number>;

export type CostCsvRow = {
  technology: string;
  parameter: string;
  value: number;
  unit: string;
  source: string;
  further_description: string;
  software_status: string;
  cost_component: string;
  formula_hint: string;
};

export type YearCostRecord = {
  year: number;
  csvFile: string;
  defaultUtilitySharePct: number;
  rows?: CostCsvRow[];
  technologies: {
    "utility battery": TechCostParams;
    "home battery": TechCostParams;
    electrolysis: TechCostParams;
    "hydrogen storage underground": TechCostParams;
    hydrogen_reconversion_CCGT: TechCostParams;
    PHS: TechCostParams;
    [key: string]: TechCostParams;
  };
};

export type StorageCostCatalog = {
  years: number[];
  data: Record<string, YearCostRecord>;
};

export type BatteryMixMetrics = {
  utilityWeight: number;
  homeWeight: number;
  invPowerEurKw: number;
  invEnergyEurKwh: number;
  fomPct: number;
  vomEurMwh: number;
  etaOneWay: number;
  etaRteAc: number;
  lifetimePowerY: number;
  lifetimeEnergyY: number;
};

export type StorageScenarioParams = {
  id: string;
  name: string;
  targetYear: number;
  demandTwh: number;
  pvGw: number;
  windOnGw: number;
  windOffGw: number;
  batteryPowerGw: number;
  batteryCapGwh: number;
  utilityBatterySharePct: number;
  homeBatterySharePct: number;
  batteryInitSocPct: number;
  batteryMinSocPct: number;
  phsPowerGw: number;
  phsCapGwh: number;
  electrolyzerGw: number;
  h2CapTwh: number;
  h2InitSocPct: number;
  h2ReconversionGw: number;
  sectorCouplingSharePct: number;
  dsmSharePct: number;
  dsmWindowHours: number;
  dsmReboundFactor: number;
  waccPct: number;
};

export type WeatherYearSeries = {
  weatherYear: number;
  count: number;
  starts: Float64Array;
  ends: Float64Array;
  bioOtherGw: Float64Array;
  hydroGw: Float64Array;
  windOffRefGw: Float64Array;
  windOnRefGw: Float64Array;
  pvRefGw: Float64Array;
  refPvCapGw: number;
  refWindOnCapGw: number;
  refWindOffCapGw: number;
};

export type CostBreakdown = {
  batteryAnnualMioEur: number;
  phsAnnualMioEur: number;
  electrolysisAnnualMioEur: number;
  h2CavernAnnualMioEur: number;
  h2GuDAnnualMioEur: number;
  capexAnnualBnEur: number;
  opexAnnualBnEur: number;
  totalStorageAnnualBnEur: number;
};

export type SimulationResult = {
  count: number;
  demandArr: Float64Array;
  eeRawArr: Float64Array;
  resBeforeFlex: Float64Array;
  resAfterFlex: Float64Array;
  batterySocPct: Float64Array;
  h2SocPct: Float64Array;
  totalDemandTwh: number;
  grossEeTwh: number;
  curtailedTwh: number;
  curtailedPct: number;
  batteryDischargedTwh: number;
  phsDischargedTwh: number;
  h2ProducedTwh: number;
  h2ReconvertedTwh: number;
  unservedDeficitTwh: number;
  usableEeSharePct: number;
  peakBackupGw: number;
  peakBackupIdx: number;
  peakBackupTimestampMs: number;
  max7dDeficitTwh: number;
  maxConsecutiveDeficitHours: number;
  dunkelflauteStartIdx: number;
  batteryMix: BatteryMixMetrics;
  costs: CostBreakdown;
};

export function snapToCostYear(yr: number, availableYears: number[] = [2025, 2030, 2040, 2045, 2050]): number {
  return availableYears.reduce((best, cur) => (Math.abs(cur - yr) < Math.abs(best - yr) ? cur : best), availableYears[0]);
}

export function annuityFactor(waccPct: number, lifetimeYears: number): number {
  const n = Math.max(1, lifetimeYears);
  const i = waccPct / 100;
  if (i <= 1e-6) return 1 / n;
  const q = Math.pow(1 + i, n);
  return (i * q) / (q - 1);
}

/** Berechnet alle battery-Parameter exakt aus utility battery & home battery der geladenen CSV (0 % Fallback). */
export function computeBatteryMix(yearRec: YearCostRecord, utilitySharePct: number): BatteryMixMetrics {
  const wUtil = Math.max(0, Math.min(1, utilitySharePct / 100));
  const wHome = 1 - wUtil;
  const u = yearRec.technologies["utility battery"];
  const h = yearRec.technologies["home battery"];

  const mix = (key: string) => wUtil * u[key] + wHome * h[key];
  const etaOneWay = mix("efficiency");

  return {
    utilityWeight: wUtil,
    homeWeight: wHome,
    invPowerEurKw: mix("investment_power"),
    invEnergyEurKwh: mix("investment_energy"),
    fomPct: mix("FOM"),
    vomEurMwh: mix("VOM"),
    etaOneWay,
    etaRteAc: etaOneWay * etaOneWay,
    lifetimePowerY: mix("lifetime_power"),
    lifetimeEnergyY: mix("lifetime_energy"),
  };
}

export function buildParamsFromStudioScenario(
  rec: ScenarioRecord | undefined,
  catalog: StorageCostCatalog
): StorageScenarioParams {
  const p = rec?.params;
  const targetYear = snapToCostYear(p?.target_year ?? 2030, catalog.years);
  const defaultUtil = catalog.data[String(targetYear)].defaultUtilitySharePct;

  const sectorTwh = p ? p.ev_millions * 2.6 + p.heat_pumps_millions * 4.5 + p.electrolysis_twh : 0;
  const totalTwh = rec?.result.total_demand_twh ?? (p ? p.base_demand_twh + sectorTwh : 600);
  const utilPct = p?.utility_battery_share_pct ?? defaultUtil;

  return {
    id: p?.scenario_id ?? "studio",
    name: p?.name ?? "Szenario",
    targetYear,
    demandTwh: totalTwh,
    pvGw: p?.pv_gw ?? 215,
    windOnGw: p?.wind_onshore_gw ?? 115,
    windOffGw: p?.wind_offshore_gw ?? 30,
    batteryPowerGw: p?.battery_power_gw ?? 60,
    batteryCapGwh: p?.battery_gwh ?? 120,
    utilityBatterySharePct: utilPct,
    homeBatterySharePct: p?.home_battery_share_pct ?? Math.round((100 - utilPct) * 10) / 10,
    batteryInitSocPct: p?.battery_init_soc_pct ?? 50,
    batteryMinSocPct: p?.battery_min_soc_pct ?? 10,
    phsPowerGw: p?.phs_power_gw ?? 6.5,
    phsCapGwh: p?.phs_cap_gwh ?? 40,
    electrolyzerGw: p?.electrolyzer_gw ?? p?.seasonal_power_gw ?? 25,
    h2CapTwh: p?.seasonal_h2_twh ?? 20,
    h2InitSocPct: p?.h2_init_soc_pct ?? 65,
    h2ReconversionGw: p?.reserve_gw ?? 55,
    sectorCouplingSharePct: p?.sector_coupling_share_pct ?? 24,
    dsmSharePct: p?.dsm_share_pct ?? 30,
    dsmWindowHours: p?.dsm_window_hours ?? 24,
    dsmReboundFactor: p?.dsm_rebound_factor ?? 1.0,
    waccPct: p?.wacc_pct ?? 6.0,
  };
}

export async function fetchStorageCostCatalog(engineUrl: string): Promise<StorageCostCatalog> {
  const res = await fetch(engineUrl + "/storage-costs");
  if (!res.ok) throw new Error("costs_<Jahr>_software_speicher.csv konnten nicht geladen werden.");
  return res.json();
}

export async function fetchAvailableWeatherYearsAndRef(engineUrl: string): Promise<{
  years: number[];
  refPvGw: number;
  refWindOnGw: number;
  refWindOffGw: number;
}> {
  const res = await fetch(engineUrl + "/ms4/evaluate?scenario_id=mittel_2030");
  const data = await res.json();
  if (!data.ready) throw new Error(data.message || "SMARD-Erzeugungsdaten fehlen.");
  const mw = data.detail.p_neu_mw;
  return {
    years: data.available_weather_years,
    refPvGw: mw.pv / 1000,
    refWindOnGw: mw.wind_onshore / 1000,
    refWindOffGw: mw.wind_offshore / 1000,
  };
}

export async function fetchRealWeatherYearSeries(
  engineUrl: string,
  weatherYear: number,
  refCaps: { refPvGw: number; refWindOnGw: number; refWindOffGw: number }
): Promise<WeatherYearSeries> {
  const res = await fetch(engineUrl + "/ms4/binary?scenario_id=mittel_2030&weather_year=" + String(weatherYear));
  if (!res.ok) throw new Error("Zeitreihe fuer Wetterjahr " + String(weatherYear) + " konnte nicht geladen werden.");
  const buf = await res.arrayBuffer();
  const count = Math.floor(buf.byteLength / 56);
  const f64 = count * 8;
  return {
    weatherYear,
    count,
    starts: new Float64Array(buf, 0 * f64, count),
    ends: new Float64Array(buf, 1 * f64, count),
    bioOtherGw: new Float64Array(buf, 2 * f64, count),
    hydroGw: new Float64Array(buf, 3 * f64, count),
    windOffRefGw: new Float64Array(buf, 4 * f64, count),
    windOnRefGw: new Float64Array(buf, 5 * f64, count),
    pvRefGw: new Float64Array(buf, 6 * f64, count),
    refPvCapGw: refCaps.refPvGw,
    refWindOnCapGw: refCaps.refWindOnGw,
    refWindOffCapGw: refCaps.refWindOffGw,
  };
}

export async function fetchRealNetzlastMwh(engineUrl: string): Promise<Float64Array> {
  const parsed = await fetchNetzlastFromDuckDb(engineUrl);
  if (!parsed || parsed.count === 0) throw new Error("01_Netzlast.csv konnte nicht geladen werden.");
  return evaluateScenario(parsed, { preset: "2025", targetTwh: parsed.meta.baseYearTwh }, "").seriesMwh;
}

export function runQuarterHourSimulation(
  gen: WeatherYearSeries,
  rawNetzlastMwh: Float64Array,
  p: StorageScenarioParams,
  costRec: YearCostRecord
): SimulationResult {
  const n = gen.count;
  const dt = 0.25;

  const batMix = computeBatteryMix(costRec, p.utilityBatterySharePct);
  const phsTech = costRec.technologies.PHS;
  const ptgTech = costRec.technologies.electrolysis;
  const cavTech = costRec.technologies["hydrogen storage underground"];
  const gudTech = costRec.technologies.hydrogen_reconversion_CCGT;

  // 1. Echte 15-Min-Erzeugung (GW * 250 = MWh je Viertelstunde)
  const pvRatio = p.pvGw / gen.refPvCapGw;
  const wonRatio = p.windOnGw / gen.refWindOnCapGw;
  const woffRatio = p.windOffGw / gen.refWindOffCapGw;

  const ee = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const totalGw =
      gen.pvRefGw[i] * pvRatio +
      gen.windOnRefGw[i] * wonRatio +
      gen.windOffRefGw[i] * woffRatio +
      gen.bioOtherGw[i] +
      gen.hydroGw[i];
    ee[i] = totalGw * 250.0;
  }

  // 2. Echte 15-Min-Netzlast aus 01_Netzlast.csv + Water-Filling DSM
  let rawLoadSum = 0;
  for (let i = 0; i < n; i += 1) rawLoadSum += rawNetzlastMwh[i % rawNetzlastMwh.length];

  const targetMwh = p.demandTwh * 1e6;
  const sec = Math.max(0.05, Math.min(0.65, p.sectorCouplingSharePct / 100));
  const classicScale = (targetMwh * (1 - sec)) / rawLoadSum;

  const w = new Float64Array(n);
  let wSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = new Date(gen.starts[i]);
    const hr = d.getUTCHours() + d.getUTCMinutes() / 60;
    w[i] = (1 + 0.55 * Math.cos(((d.getUTCMonth() - 0.5) / 12) * Math.PI * 2)) * (1 + 0.45 * Math.exp(-Math.pow((hr - 18.5) / 2.8, 2)));
    wSum += w[i];
  }

  const dsmFrac = Math.max(0, Math.min(0.9, p.dsmSharePct / 100));
  const fixed = new Float64Array(n);
  const flex = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const baseVal = rawNetzlastMwh[i % rawNetzlastMwh.length] * classicScale;
    const secVal = (w[i] / wSum) * targetMwh * sec;
    fixed[i] = baseVal + secVal * (1 - dsmFrac);
    flex[i] = secVal * dsmFrac;
  }

  const demand = new Float64Array(n);
  const resBefore = new Float64Array(n);
  const blockQ = Math.max(4, Math.round(p.dsmWindowHours * 4));

  for (let s0 = 0; s0 < n; s0 += blockQ) {
    const s1 = Math.min(n, s0 + blockQ);
    let blockFlex = 0;
    let loW = Infinity;
    let hiW = -Infinity;
    for (let i = s0; i < s1; i += 1) {
      resBefore[i] = fixed[i] + flex[i] - ee[i];
      demand[i] = fixed[i];
      blockFlex += flex[i];
      const r = fixed[i] - ee[i];
      if (r < loW) loW = r;
      if (r > hiW) hiW = r;
    }
    if (blockFlex > 0) {
      const shifted = blockFlex * p.dsmReboundFactor;
      hiW += shifted / Math.max(1, s1 - s0) + 1;
      for (let it = 0; it < 14; it += 1) {
        const mid = 0.5 * (loW + hiW);
        let acc = 0;
        for (let i = s0; i < s1; i += 1) acc += Math.max(0, mid - (fixed[i] - ee[i]));
        if (acc < shifted) loW = mid;
        else hiW = mid;
      }
      for (let i = s0; i < s1; i += 1) demand[i] += Math.max(0, hiW - (fixed[i] - ee[i]));
    }
  }

  // 3. Speicher-Kaskade exakt mit den CSV-Wirkungsgraden
  const batMaxMwh = p.batteryCapGwh * 1000;
  const batMinMwh = batMaxMwh * (p.batteryMinSocPct / 100);
  const batStepMax = p.batteryPowerGw * 1000 * dt;
  const etaBat = batMix.etaOneWay;
  let batSoc = Math.max(batMinMwh, batMaxMwh * (p.batteryInitSocPct / 100));

  const phsMaxMwh = p.phsCapGwh * 1000;
  const phsStepMax = p.phsPowerGw * 1000 * dt;
  const etaPhs = Math.sqrt(phsTech.efficiency);
  let phsSoc = phsMaxMwh * 0.5;

  const h2MaxMwh = p.h2CapTwh * 1e6;
  const ptgStepMax = p.electrolyzerGw * 1000 * dt;
  const gudStepMax = p.h2ReconversionGw * 1000 * dt;
  const etaPtg = ptgTech.efficiency;
  const etaGud = gudTech.efficiency;
  let h2Soc = h2MaxMwh * (p.h2InitSocPct / 100);

  const resAfter = new Float64Array(n);
  const batPct = new Float64Array(n);
  const h2Pct = new Float64Array(n);

  let grossEe = 0;
  let curt = 0;
  let batDis = 0;
  let phsDis = 0;
  let ptgElecIn = 0;
  let h2In = 0;
  let gudElecOut = 0;
  let unserved = 0;
  let peakBackupMw = 0;
  let peakBackupIdx = 0;
  let curConsec = 0;
  let maxConsec = 0;

  for (let i = 0; i < n; i += 1) {
    grossEe += ee[i];
    const r = demand[i] - ee[i];
    if (r < 0) {
      curConsec = 0;
      let sur = -r;
      if (batMaxMwh > 0 && batStepMax > 0) {
        const ch = Math.min(sur, batStepMax, Math.max(0, batMaxMwh - batSoc) / etaBat);
        batSoc += ch * etaBat;
        sur -= ch;
      }
      if (phsMaxMwh > 0 && phsStepMax > 0 && sur > 0) {
        const chP = Math.min(sur, phsStepMax, Math.max(0, phsMaxMwh - phsSoc) / etaPhs);
        phsSoc += chP * etaPhs;
        sur -= chP;
      }
      if (ptgStepMax > 0 && h2MaxMwh > 0 && sur > 0) {
        const chH2 = Math.min(sur, ptgStepMax, Math.max(0, h2MaxMwh - h2Soc) / etaPtg);
        h2Soc += chH2 * etaPtg;
        ptgElecIn += chH2;
        h2In += chH2 * etaPtg;
        sur -= chH2;
      }
      curt += sur;
      resAfter[i] = -sur;
    } else if (r > 0) {
      let def = r;
      if (batMaxMwh > 0 && batStepMax > 0 && batSoc > batMinMwh) {
        const dis = Math.min(def, batStepMax, (batSoc - batMinMwh) * etaBat);
        batSoc -= dis / etaBat;
        batDis += dis;
        def -= dis;
      }
      if (phsMaxMwh > 0 && phsStepMax > 0 && phsSoc > 0 && def > 0) {
        const disP = Math.min(def, phsStepMax, phsSoc * etaPhs);
        phsSoc -= disP / etaPhs;
        phsDis += disP;
        def -= disP;
      }
      if (gudStepMax > 0 && h2Soc > 0 && def > 0) {
        const disH2 = Math.min(def, gudStepMax, h2Soc * etaGud);
        h2Soc -= disH2 / etaGud;
        gudElecOut += disH2;
        def -= disH2;
      }
      resAfter[i] = def;
      unserved += def;
      if (def > 0.05) {
        curConsec += 1;
        if (curConsec > maxConsec) maxConsec = curConsec;
        if (def / dt > peakBackupMw) {
          peakBackupMw = def / dt;
          peakBackupIdx = i;
        }
      } else {
        curConsec = 0;
      }
    } else {
      curConsec = 0;
    }
    batPct[i] = batMaxMwh > 0 ? (batSoc / batMaxMwh) * 100 : 0;
    h2Pct[i] = h2MaxMwh > 0 ? (h2Soc / h2MaxMwh) * 100 : 0;
  }

  const win = Math.min(n, 672);
  let sum = 0;
  for (let i = 0; i < win; i += 1) sum += Math.max(0, resAfter[i]);
  let max7dMwh = sum;
  let dfIdx = 0;
  for (let i = win; i < n; i += 1) {
    sum += Math.max(0, resAfter[i]) - Math.max(0, resAfter[i - win]);
    if (sum > max7dMwh) {
      max7dMwh = sum;
      dfIdx = i - win + 1;
    }
  }

  // 4. Speicherkosten EXAKT nach formula_hint der CSV (0 % Fallback!)
  const batPkW = p.batteryPowerGw * 1e6;
  const batEkWh = p.batteryCapGwh * 1e6;
  const batCapex =
    batPkW * batMix.invPowerEurKw * annuityFactor(p.waccPct, batMix.lifetimePowerY) +
    batEkWh * batMix.invEnergyEurKwh * annuityFactor(p.waccPct, batMix.lifetimeEnergyY);
  const batOpex = batPkW * batMix.invPowerEurKw * (batMix.fomPct / 100) + batDis * batMix.vomEurMwh;

  const phsPkW = p.phsPowerGw * 1e6;
  const phsCapex = phsPkW * phsTech.investment * annuityFactor(p.waccPct, phsTech.lifetime);
  const phsOpex = phsPkW * phsTech.investment * (phsTech.FOM / 100) + phsDis * phsTech.VOM;

  const ptgPkW = p.electrolyzerGw * 1e6;
  const ptgCapex = ptgPkW * ptgTech.investment * annuityFactor(p.waccPct, ptgTech.lifetime);
  const ptgOpex = ptgPkW * ptgTech.investment * (ptgTech.FOM / 100) + ptgElecIn * ptgTech.VOM;

  const cavEkWh = p.h2CapTwh * 1e9;
  const cavCapex = cavEkWh * cavTech.investment * annuityFactor(p.waccPct, cavTech.lifetime);
  const cavOpex = cavEkWh * cavTech.investment * (cavTech.FOM / 100) + h2In * cavTech.VOM;

  const gudPkW = p.h2ReconversionGw * 1e6;
  const gudCapex = gudPkW * gudTech.investment * annuityFactor(p.waccPct, gudTech.lifetime);
  const gudOpex = gudPkW * gudTech.investment * (gudTech.FOM / 100) + gudElecOut * gudTech.VOM;

  const capexAnnualEur = batCapex + phsCapex + ptgCapex + cavCapex + gudCapex;
  const opexAnnualEur = batOpex + phsOpex + ptgOpex + cavOpex + gudOpex;

  let totalDemand = 0;
  for (let i = 0; i < n; i += 1) totalDemand += demand[i];

  return {
    count: n,
    demandArr: demand,
    eeRawArr: ee,
    resBeforeFlex: resBefore,
    resAfterFlex: resAfter,
    batterySocPct: batPct,
    h2SocPct: h2Pct,
    totalDemandTwh: totalDemand / 1e6,
    grossEeTwh: grossEe / 1e6,
    curtailedTwh: curt / 1e6,
    curtailedPct: grossEe > 0 ? (curt / grossEe) * 100 : 0,
    batteryDischargedTwh: batDis / 1e6,
    phsDischargedTwh: phsDis / 1e6,
    h2ProducedTwh: h2In / 1e6,
    h2ReconvertedTwh: gudElecOut / 1e6,
    unservedDeficitTwh: unserved / 1e6,
    usableEeSharePct: totalDemand > 0 ? (Math.max(0, totalDemand - unserved) / totalDemand) * 100 : 0,
    peakBackupGw: peakBackupMw / 1000,
    peakBackupIdx,
    peakBackupTimestampMs: gen.starts[peakBackupIdx] ?? gen.starts[0],
    max7dDeficitTwh: max7dMwh / 1e6,
    maxConsecutiveDeficitHours: maxConsec * dt,
    dunkelflauteStartIdx: dfIdx,
    batteryMix: batMix,
    costs: {
      batteryAnnualMioEur: (batCapex + batOpex) / 1e6,
      phsAnnualMioEur: (phsCapex + phsOpex) / 1e6,
      electrolysisAnnualMioEur: (ptgCapex + ptgOpex) / 1e6,
      h2CavernAnnualMioEur: (cavCapex + cavOpex) / 1e6,
      h2GuDAnnualMioEur: (gudCapex + gudOpex) / 1e6,
      capexAnnualBnEur: capexAnnualEur / 1e9,
      opexAnnualBnEur: opexAnnualEur / 1e9,
      totalStorageAnnualBnEur: (capexAnnualEur + opexAnnualEur) / 1e9,
    },
  };
}
