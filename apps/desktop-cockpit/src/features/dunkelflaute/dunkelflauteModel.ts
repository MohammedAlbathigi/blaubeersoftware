import { unpackBinaryFromDuckDb, type DbBinaryData, type DbMetaResponse } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";

export type CostYearNumber = 2025 | 2030 | 2040 | 2045 | 2050;

export type TechCostParams = Record<string, number>;

export type YearCostRecord = {
  year: CostYearNumber;
  csvFile: string | null;
  defaultUtilitySharePct: number;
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
  years: CostYearNumber[];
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

// Exakt alle Regler-Parameter laut PDF Abschnitt 1.2 (Seiten 3-4)
export type StorageScenarioParams = {
  id: string;
  name: string;
  targetYear: CostYearNumber;
  // Erzeugung & Nachfrage (aus aktivem Szenario uebernommen, optional feinjustierbar)
  demandTwh: number;
  pvGw: number;
  windOnGw: number;
  windOffGw: number;
  biomassGw: number;
  hydroGw: number;
  // Kurzzeitspeicher (Batterie + Mix)
  batteryPowerGw: number;
  batteryCapGwh: number;
  utilityBatterySharePct: number;
  homeBatterySharePct: number;
  batteryInitSocPct: number;
  batteryMinSocPct: number;
  // Kurzzeitspeicher Optional (Pumpspeicher PHS)
  phsPowerGw: number;
  phsCapGwh: number;
  // Langzeitspeicher (H2)
  electrolyzerGw: number;
  h2CapTwh: number;
  h2InitSocPct: number;
  h2ReconversionGw: number;
  // Flexibilisierung (DSM)
  sectorCouplingSharePct: number;
  dsmSharePct: number;
  dsmWindowHours: number;
  dsmReboundFactor: number;
  // Wirtschaftlichkeit
  waccPct: number;
};

export type NormalizedSeries = {
  count: number;
  label: string;
  starts: Float64Array;
  ends: Float64Array;
  pvPerGw: Float64Array;
  windOnPerGw: Float64Array;
  windOffPerGw: Float64Array;
  hydroPerGw: Float64Array;
  bioPerGw: Float64Array;
  otherEeMwh: Float64Array;
  baseLoadMwh: Float64Array;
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
  // Abschnitt 3.4: Dunkelflauten-Kennzahlen inkl. exaktem Spitzenzeitpunkt & Dauer!
  peakBackupGw: number;
  peakBackupIdx: number;
  peakBackupTimestampMs: number;
  max7dDeficitTwh: number;
  maxConsecutiveDeficitHours: number;
  dunkelflauteStartIdx: number;
  surplusWeekStartIdx: number;
  co2MioTons: number;
  batteryMix: BatteryMixMetrics;
  costs: CostBreakdown;
};

export const HISTORICAL_GW: Record<number, { pv: number; windOn: number; windOff: number; bio: number; hydro: number }> = {
  2019: { pv: 49.0, windOn: 53.9, windOff: 7.5, bio: 8.6, hydro: 5.6 },
  2020: { pv: 53.7, windOn: 54.4, windOff: 7.7, bio: 8.7, hydro: 5.6 },
  2021: { pv: 59.3, windOn: 56.1, windOff: 7.8, bio: 8.8, hydro: 5.6 },
  2022: { pv: 67.5, windOn: 58.1, windOff: 8.1, bio: 8.9, hydro: 5.6 },
  2023: { pv: 82.2, windOn: 61.0, windOff: 8.5, bio: 9.0, hydro: 5.6 },
  2024: { pv: 99.0, windOn: 63.5, windOff: 9.2, bio: 9.0, hydro: 5.6 },
  2025: { pv: 114.0, windOn: 67.0, windOff: 10.5, bio: 9.0, hydro: 5.6 },
  2026: { pv: 118.0, windOn: 68.0, windOff: 10.8, bio: 9.0, hydro: 5.6 },
};

export function snapToCostYear(yr: number): CostYearNumber {
  if (yr <= 2027) return 2025;
  if (yr <= 2034) return 2030;
  if (yr <= 2042) return 2040;
  if (yr <= 2047) return 2045;
  return 2050;
}

// Formel 3.5: Annuitaetenfaktor ANF(i, n)
export function annuityFactor(waccPct: number, lifetimeYears: number): number {
  const n = Math.max(1, lifetimeYears);
  const i = waccPct / 100;
  if (i <= 1e-6) return 1 / n;
  const q = Math.pow(1 + i, n);
  return (i * q) / (q - 1);
}

// Formel 3.1: Dynamische Gewichtung Grossbatterie vs. Heimspeicher
export function computeBatteryMix(yearRec: YearCostRecord, utilitySharePct: number): BatteryMixMetrics {
  const wUtil = Math.max(0, Math.min(1, utilitySharePct / 100));
  const wHome = 1 - wUtil;
  const u = yearRec.technologies["utility battery"];
  const h = yearRec.technologies["home battery"];

  const mix = (key: string, fb: number) => wUtil * (u?.[key] ?? fb) + wHome * (h?.[key] ?? fb);
  const etaOneWay = mix("efficiency", 0.955);

  return {
    utilityWeight: wUtil,
    homeWeight: wHome,
    invPowerEurKw: mix("investment_power", 263.98),
    invEnergyEurKwh: mix("investment_energy", 234.65),
    fomPct: mix("FOM", 0.2512),
    vomEurMwh: mix("VOM", 0.0),
    etaOneWay,
    etaRteAc: etaOneWay * etaOneWay,
    lifetimePowerY: mix("lifetime_power", 10.0),
    lifetimeEnergyY: mix("lifetime_energy", 22.5),
  };
}

export function buildParamsFromStudioScenario(
  rec: ScenarioRecord | undefined,
  catalog: StorageCostCatalog | null
): StorageScenarioParams {
  const p = rec?.params;
  const targetYear = snapToCostYear(p?.target_year ?? 2030);
  const defaultUtil = catalog?.data[String(targetYear)]?.defaultUtilitySharePct ?? (targetYear >= 2045 ? 70.0 : 45.0);

  const sectorTwh = p ? p.ev_millions * 2.6 + p.heat_pumps_millions * 4.5 + p.electrolysis_twh : 180;
  const totalTwh = rec?.result.total_demand_twh ?? (p ? p.base_demand_twh + sectorTwh : 727);
  const utilPct = p?.utility_battery_share_pct ?? defaultUtil;

  return {
    id: p?.scenario_id ?? "preset-2030",
    name: p?.name ?? "2030 Referenz",
    targetYear,
    demandTwh: Math.round(totalTwh),
    pvGw: p?.pv_gw ?? 215,
    windOnGw: p?.wind_onshore_gw ?? 115,
    windOffGw: p?.wind_offshore_gw ?? 30,
    biomassGw: p?.biomass_gw ?? 8.5,
    hydroGw: p?.hydro_gw ?? 5.2,
    batteryPowerGw: p?.battery_power_gw ?? 60,
    batteryCapGwh: p?.battery_gwh ?? 120,
    utilityBatterySharePct: utilPct,
    homeBatterySharePct: p?.home_battery_share_pct ?? Math.round((100 - utilPct) * 10) / 10,
    batteryInitSocPct: p?.battery_init_soc_pct ?? 50,
    batteryMinSocPct: p?.battery_min_soc_pct ?? 10,
    phsPowerGw: p?.phs_power_gw ?? 6.5,
    phsCapGwh: p?.phs_cap_gwh ?? 40,
    electrolyzerGw: p?.electrolyzer_gw ?? p?.seasonal_power_gw ?? 20,
    h2CapTwh: p?.seasonal_h2_twh ?? (targetYear >= 2045 ? 50 : 5),
    h2InitSocPct: p?.h2_init_soc_pct ?? 65,
    h2ReconversionGw: p?.reserve_gw ?? 35,
    sectorCouplingSharePct: p?.sector_coupling_share_pct ?? Math.round(Math.min(65, Math.max(5, (sectorTwh / Math.max(1, totalTwh)) * 100))),
    dsmSharePct: p?.dsm_share_pct ?? 30,
    dsmWindowHours: p?.dsm_window_hours ?? 24,
    dsmReboundFactor: p?.dsm_rebound_factor ?? 1.0,
    waccPct: p?.wacc_pct ?? 6.0,
  };
}

export async function fetchStorageCostCatalog(engineUrl: string): Promise<StorageCostCatalog | null> {
  const res = await fetch(engineUrl + "/storage-costs");
  if (!res.ok) return null;
  return res.json();
}

export async function fetchDuckDbRawForDunkelflaute(engineUrl: string): Promise<DbBinaryData | null> {
  const metaRes = await fetch(engineUrl + "/ist-analyse/meta?nuclear_zero_rule=true");
  if (!metaRes.ok) return null;
  const meta: DbMetaResponse = await metaRes.json();
  if (!meta.loaded || meta.count === 0) return null;
  const binRes = await fetch(engineUrl + "/ist-analyse/binary?nuclear_zero_rule=true");
  if (!binRes.ok) return null;
  return unpackBinaryFromDuckDb(await binRes.arrayBuffer(), meta);
}

export function buildNormalizedSeries(raw: DbBinaryData, yearFilter: number | "all"): NormalizedSeries | null {
  const idx: number[] = [];
  for (let i = 0; i < raw.count; i += 1) {
    const yr = new Date(raw.starts[i]).getUTCFullYear();
    if (yr > 2025) continue;
    if (yearFilter === "all" || yr === yearFilter) idx.push(i);
  }
  if (idx.length === 0) return null;

  const n = idx.length;
  const out: NormalizedSeries = {
    count: n,
    label: yearFilter === "all" ? "Mehrjahres-Stresstest" : "Wetterjahr " + String(yearFilter),
    starts: new Float64Array(n),
    ends: new Float64Array(n),
    pvPerGw: new Float64Array(n),
    windOnPerGw: new Float64Array(n),
    windOffPerGw: new Float64Array(n),
    hydroPerGw: new Float64Array(n),
    bioPerGw: new Float64Array(n),
    otherEeMwh: new Float64Array(n),
    baseLoadMwh: new Float64Array(n),
  };

  for (let k = 0; k < n; k += 1) {
    const i = idx[k];
    const ref = HISTORICAL_GW[new Date(raw.starts[i]).getUTCFullYear()] ?? HISTORICAL_GW[2023];
    out.starts[k] = raw.starts[i];
    out.ends[k] = raw.ends[i];
    out.bioPerGw[k] = raw.renewableCarriers[0][i] / ref.bio;
    out.hydroPerGw[k] = raw.renewableCarriers[1][i] / ref.hydro;
    out.otherEeMwh[k] = raw.renewableCarriers[2][i];
    out.windOffPerGw[k] = raw.renewableCarriers[3][i] / ref.windOff;
    out.windOnPerGw[k] = raw.renewableCarriers[4][i] / ref.windOn;
    out.pvPerGw[k] = raw.renewableCarriers[5][i] / ref.pv;
    out.baseLoadMwh[k] = raw.hasConsumption && raw.consumptionTotals[i] > 0 ? raw.consumptionTotals[i] : raw.generationTotals[i];
  }
  return out;
}

export function runQuarterHourSimulation(
  a: NormalizedSeries,
  p: StorageScenarioParams,
  costYearRec: YearCostRecord
): SimulationResult {
  const n = a.count;
  const dt = 0.25;
  const scale = 35_040 / Math.max(1, n);

  const batMix = computeBatteryMix(costYearRec, p.utilityBatterySharePct);
  const phsTech = costYearRec.technologies.PHS ?? {};
  const ptgTech = costYearRec.technologies.electrolysis ?? {};
  const cavTech = costYearRec.technologies["hydrogen storage underground"] ?? {};
  const gudTech = costYearRec.technologies.hydrogen_reconversion_CCGT ?? {};

  const ee = new Float64Array(n);
  let rawLoad = 0;
  for (let i = 0; i < n; i += 1) {
    ee[i] =
      a.pvPerGw[i] * p.pvGw +
      a.windOnPerGw[i] * p.windOnGw +
      a.windOffPerGw[i] * p.windOffGw +
      a.bioPerGw[i] * p.biomassGw +
      a.hydroPerGw[i] * p.hydroGw +
      a.otherEeMwh[i];
    rawLoad += a.baseLoadMwh[i];
  }

  // Lastprofil + Sektorkopplung + DSM mit variabler Verschiebedauer & Rebound-Faktor
  const target = (p.demandTwh * 1e6) / scale;
  const sec = Math.max(0, Math.min(0.65, p.sectorCouplingSharePct / 100));
  const classicScale = rawLoad > 0 ? (target * (1 - sec)) / rawLoad : 1;
  const w = new Float64Array(n);
  let wSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = new Date(a.starts[i]);
    const hr = d.getUTCHours() + d.getUTCMinutes() / 60;
    w[i] = (1 + 0.55 * Math.cos(((d.getUTCMonth() - 0.5) / 12) * Math.PI * 2)) * (1 + 0.45 * Math.exp(-Math.pow((hr - 18.5) / 2.8, 2)));
    wSum += w[i];
  }

  const dsmFrac = Math.max(0, Math.min(0.9, p.dsmSharePct / 100));
  const fixed = new Float64Array(n);
  const flex = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const s = wSum > 0 ? (w[i] / wSum) * target * sec : 0;
    fixed[i] = a.baseLoadMwh[i] * classicScale + s * (1 - dsmFrac);
    flex[i] = s * dsmFrac;
  }

  const demand = new Float64Array(n);
  const resBefore = new Float64Array(n);
  const blockQuarters = Math.max(4, Math.round(p.dsmWindowHours * 4));

  for (let s0 = 0; s0 < n; s0 += blockQuarters) {
    const s1 = Math.min(n, s0 + blockQuarters);
    let blockFlex = 0;
    let minR = Infinity;
    let maxR = -Infinity;
    for (let i = s0; i < s1; i += 1) {
      resBefore[i] = fixed[i] + flex[i] - ee[i];
      demand[i] = fixed[i];
      blockFlex += flex[i];
      const r = fixed[i] - ee[i];
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
    if (blockFlex > 0) {
      const shiftedTotal = blockFlex * p.dsmReboundFactor;
      const span = Math.max(1, maxR - minR);
      const len = s1 - s0;
      const attr = new Float64Array(len);
      let aSum = 0;
      for (let k = 0; k < len; k += 1) {
        attr[k] = Math.pow(1.05 - (fixed[s0 + k] - ee[s0 + k] - minR) / span, 2.6);
        aSum += attr[k];
      }
      for (let k = 0; k < len; k += 1) {
        demand[s0 + k] += aSum > 0 ? (attr[k] / aSum) * shiftedTotal : shiftedTotal / len;
      }
    }
  }

  // Formel 3.2 & 3.3: Kurzzeitspeicher (Batterie + PHS) & H2-Langzeitspeicher
  const batMaxMwh = p.batteryCapGwh * 1000;
  const batMinSocMwh = batMaxMwh * (p.batteryMinSocPct / 100);
  const batStepMax = p.batteryPowerGw * 1000 * dt;
  const etaBat = batMix.etaOneWay;
  let batSoc = Math.max(batMinSocMwh, batMaxMwh * (p.batteryInitSocPct / 100));

  const phsMaxMwh = p.phsCapGwh * 1000;
  const phsStepMax = p.phsPowerGw * 1000 * dt;
  const etaPhs = Math.sqrt(phsTech.efficiency ?? 0.75);
  let phsSoc = phsMaxMwh * 0.5;

  const h2MaxMwh = p.h2CapTwh * 1e6;
  const ptgStepMax = p.electrolyzerGw * 1000 * dt;
  const gudStepMax = p.h2ReconversionGw * 1000 * dt;
  const etaPtg = ptgTech.efficiency ?? 0.5874;
  const etaGud = gudTech.efficiency ?? 0.57;
  let h2Soc = h2MaxMwh * (p.h2InitSocPct / 100);

  const resAfter = new Float64Array(n);
  const batPct = new Float64Array(n);
  const h2Pct = new Float64Array(n);

  let grossEe = 0;
  let curt = 0;
  let batDischarged = 0;
  let phsDischarged = 0;
  let ptgElecIn = 0;
  let h2Produced = 0;
  let gudElecOut = 0;
  let unservedDeficit = 0;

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

      // 1. Batterie laden
      if (batMaxMwh > 0 && batStepMax > 0) {
        const ch = Math.min(sur, batStepMax, Math.max(0, batMaxMwh - batSoc) / etaBat);
        batSoc += ch * etaBat;
        sur -= ch;
      }
      // 2. Optional PHS laden
      if (phsMaxMwh > 0 && phsStepMax > 0 && sur > 0) {
        const chP = Math.min(sur, phsStepMax, Math.max(0, phsMaxMwh - phsSoc) / etaPhs);
        phsSoc += chP * etaPhs;
        sur -= chP;
      }
      // 3. Elektrolyse (gedeckelt durch h2MaxMwh)
      if (ptgStepMax > 0 && h2MaxMwh > 0 && sur > 0) {
        const chH2 = Math.min(sur, ptgStepMax, Math.max(0, h2MaxMwh - h2Soc) / etaPtg);
        h2Soc += chH2 * etaPtg;
        ptgElecIn += chH2;
        h2Produced += chH2 * etaPtg;
        sur -= chH2;
      }

      curt += sur;
      resAfter[i] = -sur;
    } else if (r > 0) {
      let def = r;

      // 1. Batterie entladen (unter Beachtung von batteryMinSocPct / DoD-Schutz!)
      if (batMaxMwh > 0 && batStepMax > 0 && batSoc > batMinSocMwh) {
        const dis = Math.min(def, batStepMax, (batSoc - batMinSocMwh) * etaBat);
        batSoc -= dis / etaBat;
        batDischarged += dis;
        def -= dis;
      }
      // 2. Optional PHS entladen
      if (phsMaxMwh > 0 && phsStepMax > 0 && phsSoc > 0 && def > 0) {
        const disP = Math.min(def, phsStepMax, phsSoc * etaPhs);
        phsSoc -= disP / etaPhs;
        phsDischarged += disP;
        def -= disP;
      }
      // 3. H2-Rueckverstromung (GuD/CCGT, gedeckelt durch h2ReconversionGw & SoC_H2)
      if (gudStepMax > 0 && h2Soc > 0 && def > 0) {
        const disH2 = Math.min(def, gudStepMax, h2Soc * etaGud);
        h2Soc -= disH2 / etaGud;
        gudElecOut += disH2;
        def -= disH2;
      }

      resAfter[i] = def;
      unservedDeficit += def;

      if (def > 0.01) {
        curConsec += 1;
        if (curConsec > maxConsec) maxConsec = curConsec;
      } else {
        curConsec = 0;
      }

      const defMw = def / dt;
      if (defMw > peakBackupMw) {
        peakBackupMw = defMw;
        peakBackupIdx = i;
      }
    } else {
      curConsec = 0;
      resAfter[i] = 0;
    }

    batPct[i] = batMaxMwh > 0 ? (batSoc / batMaxMwh) * 100 : 0;
    h2Pct[i] = h2MaxMwh > 0 ? (h2Soc / h2MaxMwh) * 100 : 0;
  }

  // Kritischstes 7-Tage-Energiedefizit (672 Viertelstunden)
  const win = Math.min(n, 672);
  let sum = 0;
  for (let i = 0; i < win; i += 1) sum += Math.max(0, resAfter[i]);
  let max7dMwh = sum;
  let dfIdx = 0;

  let surSum = 0;
  for (let i = 0; i < win; i += 1) surSum += resAfter[i];
  let minSur = surSum;
  let surIdx = 0;

  for (let i = win; i < n; i += 1) {
    sum += Math.max(0, resAfter[i]) - Math.max(0, resAfter[i - win]);
    if (sum > max7dMwh) {
      max7dMwh = sum;
      dfIdx = i - win + 1;
    }
    surSum += resAfter[i] - resAfter[i - win];
    if (surSum < minSur) {
      minSur = surSum;
      surIdx = i - win + 1;
    }
  }

  // Formel 3.5: Wirtschaftlichkeit (CAPEX + OPEX ueber Annuitaetenfaktor ANF)
  const batPkW = p.batteryPowerGw * 1e6;
  const batEkWh = p.batteryCapGwh * 1e6;
  const batCapex =
    batPkW * batMix.invPowerEurKw * annuityFactor(p.waccPct, batMix.lifetimePowerY) +
    batEkWh * batMix.invEnergyEurKwh * annuityFactor(p.waccPct, batMix.lifetimeEnergyY);
  const batOpex =
    batPkW * batMix.invPowerEurKw * (batMix.fomPct / 100) + batDischarged * scale * batMix.vomEurMwh;

  const phsPkW = p.phsPowerGw * 1e6;
  const phsInv = phsTech.investment ?? 2888.53;
  const phsCapex = phsPkW * phsInv * annuityFactor(p.waccPct, phsTech.lifetime ?? 80);
  const phsOpex = phsPkW * phsInv * ((phsTech.FOM ?? 1.0) / 100) + phsDischarged * scale * (phsTech.VOM ?? 0);

  const ptgPkW = p.electrolyzerGw * 1e6;
  const ptgInv = ptgTech.investment ?? 1650;
  const ptgCapex = ptgPkW * ptgInv * annuityFactor(p.waccPct, ptgTech.lifetime ?? 25);
  const ptgOpex = ptgPkW * ptgInv * ((ptgTech.FOM ?? 3.5) / 100) + ptgElecIn * scale * (ptgTech.VOM ?? 0);

  const cavEkWh = p.h2CapTwh * 1e9;
  const cavInv = cavTech.investment ?? 2.8;
  const cavCapex = cavEkWh * cavInv * annuityFactor(p.waccPct, cavTech.lifetime ?? 100);
  const cavOpex = cavEkWh * cavInv * ((cavTech.FOM ?? 0) / 100) + h2Produced * scale * (cavTech.VOM ?? 0);

  const gudPkW = p.h2ReconversionGw * 1e6;
  const gudInv = gudTech.investment ?? 1050;
  const gudCapex = gudPkW * gudInv * annuityFactor(p.waccPct, gudTech.lifetime ?? 25);
  const gudOpex = gudPkW * gudInv * ((gudTech.FOM ?? 3.2) / 100) + gudElecOut * scale * (gudTech.VOM ?? 5.5);

  const capexAnnualEur = batCapex + phsCapex + ptgCapex + cavCapex + gudCapex;
  const opexAnnualEur = batOpex + phsOpex + ptgOpex + cavOpex + gudOpex;

  let totalDemand = 0;
  for (let i = 0; i < n; i += 1) totalDemand += demand[i];
  const unservedTwh = (unservedDeficit * scale) / 1e6;

  return {
    count: n,
    demandArr: demand,
    eeRawArr: ee,
    resBeforeFlex: resBefore,
    resAfterFlex: resAfter,
    batterySocPct: batPct,
    h2SocPct: h2Pct,
    totalDemandTwh: (totalDemand * scale) / 1e6,
    grossEeTwh: (grossEe * scale) / 1e6,
    curtailedTwh: (curt * scale) / 1e6,
    curtailedPct: grossEe > 0 ? (curt / grossEe) * 100 : 0,
    batteryDischargedTwh: (batDischarged * scale) / 1e6,
    phsDischargedTwh: (phsDischarged * scale) / 1e6,
    h2ProducedTwh: (h2Produced * scale) / 1e6,
    h2ReconvertedTwh: (gudElecOut * scale) / 1e6,
    unservedDeficitTwh: unservedTwh,
    usableEeSharePct: totalDemand > 0 ? (Math.max(0, totalDemand - unservedDeficit) / totalDemand) * 100 : 0,
    peakBackupGw: peakBackupMw / 1000,
    peakBackupIdx,
    peakBackupTimestampMs: a.starts[peakBackupIdx] ?? a.starts[0],
    max7dDeficitTwh: max7dMwh / 1e6,
    maxConsecutiveDeficitHours: maxConsec * dt,
    dunkelflauteStartIdx: dfIdx,
    surplusWeekStartIdx: surIdx,
    co2MioTons: (unservedTwh * (p.targetYear >= 2045 ? 0 : 380)) / 1000,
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
