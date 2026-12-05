import { unpackBinaryFromDuckDb, type DbBinaryData, type DbMetaResponse } from "../baseline-analysis/smardDataModel";
import { parseNetzlastCsv } from "../netzlast/netzlastModel";

export type ScenarioParams = {
  id: string;
  shortLabel: string;
  year: number;
  name: string;
  demandTwh: number;
  sectorCouplingSharePct: number;
  pvGw: number;
  windOnGw: number;
  windOffGw: number;
  biomassGw: number;
  hydroGw: number;
  batteryPowerGw: number;
  batteryCapGwh: number;
  dsmSharePct: number;
  electrolyzerGw: number;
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

export type SimulationResult = {
  count: number;
  scaleToFullYear: number;
  demandArr: Float64Array;
  eeRawArr: Float64Array;
  resBeforeFlex: Float64Array;
  resAfterFlex: Float64Array;
  batterySocPct: Float64Array;
  totalDemandTwh: number;
  grossEeTwh: number;
  curtailedTwh: number;
  curtailedPct: number;
  batteryDischargedTwh: number;
  h2ProducedTwh: number;
  h2ReconvertedTwh: number;
  fossilBackupTwh: number;
  usableEeSharePct: number;
  peakBackupGw: number;
  peakSurplusGw: number;
  co2MioTons: number;
  dunkelflauteStartIdx: number;
  surplusWeekStartIdx: number;
};

export const HISTORICAL_GW: Record<
  number,
  { pv: number; windOn: number; windOff: number; bio: number; hydro: number }
> = {
  2019: { pv: 49.0, windOn: 53.9, windOff: 7.5, bio: 8.6, hydro: 5.6 },
  2020: { pv: 53.7, windOn: 54.4, windOff: 7.7, bio: 8.7, hydro: 5.6 },
  2021: { pv: 59.3, windOn: 56.1, windOff: 7.8, bio: 8.8, hydro: 5.6 },
  2022: { pv: 67.5, windOn: 58.1, windOff: 8.1, bio: 8.9, hydro: 5.6 },
  2023: { pv: 82.2, windOn: 61.0, windOff: 8.5, bio: 9.0, hydro: 5.6 },
  2024: { pv: 99.0, windOn: 63.5, windOff: 9.2, bio: 9.0, hydro: 5.6 },
  2025: { pv: 114.0, windOn: 67.0, windOff: 10.5, bio: 9.0, hydro: 5.6 },
  2026: { pv: 118.0, windOn: 68.0, windOff: 10.8, bio: 9.0, hydro: 5.6 },
};

const SHORT_LABELS: Record<string, string> = {
  min_2030: "2030 Min",
  mittel_2030: "2030 Mittel (EEG)",
  max_2030: "2030 Max",
  min_2045: "2045 Min",
  mittel_2045: "2045 Mittel",
  max_2045: "2045 Max",
};

// Baut die 6 offiziellen Pakete direkt aus studienziele.csv (/ms4/scenarios) + 01_Netzlast.csv auf
export async function fetchStudyPackages(engineUrl: string): Promise<ScenarioParams[]> {
  let min2030Twh = 516;
  let mittel2030Twh = 609;
  let max2030Twh = 722;

  try {
    const nlRes = await fetch(engineUrl + "/netzlast/raw");
    if (nlRes.ok) {
      const parsed = parseNetzlastCsv(await nlRes.text());
      min2030Twh = Math.round(parsed.meta.minTwh);
      mittel2030Twh = Math.round(parsed.meta.mittelTwh);
      max2030Twh = Math.round(parsed.meta.maxTwh);
    }
  } catch {
    // Standardwerte 516 / 609 / 722 TWh nutzen
  }

  const demandDefaults: Record<string, { twh: number; sec: number; batGw: number; batGwh: number; dsm: number; h2Gw: number }> = {
    min_2030: { twh: min2030Twh, sec: 20, batGw: 45, batGwh: 90, dsm: 25, h2Gw: 5 },
    mittel_2030: { twh: mittel2030Twh, sec: 24, batGw: 60, batGwh: 120, dsm: 35, h2Gw: 10 },
    max_2030: { twh: max2030Twh, sec: 28, batGw: 85, batGwh: 190, dsm: 50, h2Gw: 15 },
    min_2045: { twh: 900, sec: 42, batGw: 110, batGwh: 300, dsm: 55, h2Gw: 35 },
    mittel_2045: { twh: 1050, sec: 48, batGw: 140, batGwh: 400, dsm: 65, h2Gw: 48 },
    max_2045: { twh: 1267, sec: 52, batGw: 165, batGwh: 480, dsm: 70, h2Gw: 60 },
  };

  const res = await fetch(engineUrl + "/ms4/scenarios");
  const json = await res.json();
  const list = json.scenarios || [];

  return list.map((item: { scenario_id: string; name: string; target_year: number; p_inst_neu_mw: Record<string, number> }) => {
    const def = demandDefaults[item.scenario_id] ?? demandDefaults.mittel_2030;
    const p = item.p_inst_neu_mw;
    return {
      id: item.scenario_id,
      shortLabel: SHORT_LABELS[item.scenario_id] ?? item.name,
      year: item.target_year,
      name: item.name,
      demandTwh: def.twh,
      sectorCouplingSharePct: def.sec,
      pvGw: Math.round((p.pv ?? 162000) / 100) / 10,
      windOnGw: Math.round((p.wind_onshore ?? 93000) / 100) / 10,
      windOffGw: Math.round((p.wind_offshore ?? 25000) / 100) / 10,
      biomassGw: Math.round((p.biomass ?? 5000) / 100) / 10,
      hydroGw: Math.round((p.hydro ?? 5200) / 100) / 10,
      batteryPowerGw: def.batGw,
      batteryCapGwh: def.batGwh,
      dsmSharePct: def.dsm,
      electrolyzerGw: def.h2Gw,
    };
  });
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
  const indices: number[] = [];
  for (let i = 0; i < raw.count; i += 1) {
    const yr = new Date(raw.starts[i]).getUTCFullYear();
    if (yr > 2025) continue;
    if (yearFilter === "all" || yr === yearFilter) indices.push(i);
  }
  if (indices.length === 0) return null;

  const n = indices.length;
  const starts = new Float64Array(n);
  const ends = new Float64Array(n);
  const pvPerGw = new Float64Array(n);
  const windOnPerGw = new Float64Array(n);
  const windOffPerGw = new Float64Array(n);
  const hydroPerGw = new Float64Array(n);
  const bioPerGw = new Float64Array(n);
  const otherEeMwh = new Float64Array(n);
  const baseLoadMwh = new Float64Array(n);

  for (let k = 0; k < n; k += 1) {
    const idx = indices[k];
    const ts = raw.starts[idx];
    const yr = new Date(ts).getUTCFullYear();
    const ref = HISTORICAL_GW[yr] ?? HISTORICAL_GW[2023];

    starts[k] = ts;
    ends[k] = raw.ends[idx];
    bioPerGw[k] = raw.renewableCarriers[0][idx] / ref.bio;
    hydroPerGw[k] = raw.renewableCarriers[1][idx] / ref.hydro;
    otherEeMwh[k] = raw.renewableCarriers[2][idx];
    windOffPerGw[k] = raw.renewableCarriers[3][idx] / ref.windOff;
    windOnPerGw[k] = raw.renewableCarriers[4][idx] / ref.windOn;
    pvPerGw[k] = raw.renewableCarriers[5][idx] / ref.pv;
    baseLoadMwh[k] = raw.hasConsumption && raw.consumptionTotals[idx] > 0 ? raw.consumptionTotals[idx] : raw.generationTotals[idx];
  }

  return {
    count: n,
    label: yearFilter === "all" ? "Mehrjahres-Zeitreihe (2020–2025)" : "Wetterjahr " + String(yearFilter),
    starts,
    ends,
    pvPerGw,
    windOnPerGw,
    windOffPerGw,
    hydroPerGw,
    bioPerGw,
    otherEeMwh,
    baseLoadMwh,
  };
}

export function runQuarterHourSimulation(aligned: NormalizedSeries, params: ScenarioParams): SimulationResult {
  const n = aligned.count;
  const scaleToFullYear = 35_040 / Math.max(1, n);

  const eeRawArr = new Float64Array(n);
  let rawLoadSumMwh = 0;

  for (let i = 0; i < n; i += 1) {
    eeRawArr[i] =
      aligned.pvPerGw[i] * params.pvGw +
      aligned.windOnPerGw[i] * params.windOnGw +
      aligned.windOffPerGw[i] * params.windOffGw +
      aligned.bioPerGw[i] * params.biomassGw +
      aligned.hydroPerGw[i] * params.hydroGw +
      aligned.otherEeMwh[i];
    rawLoadSumMwh += aligned.baseLoadMwh[i];
  }

  const targetSliceMwh = (params.demandTwh * 1_000_000) / scaleToFullYear;
  const secShare = Math.max(0, Math.min(0.65, params.sectorCouplingSharePct / 100));
  const classicScale = rawLoadSumMwh > 0 ? (targetSliceMwh * (1 - secShare)) / rawLoadSumMwh : 1;
  const sectorTargetMwh = targetSliceMwh * secShare;

  const secWeights = new Float64Array(n);
  let secWeightSum = 0;
  for (let i = 0; i < n; i += 1) {
    const d = new Date(aligned.starts[i]);
    const hr = d.getUTCHours() + d.getUTCMinutes() / 60;
    const w = (1.0 + 0.55 * Math.cos(((d.getUTCMonth() - 0.5) / 12) * Math.PI * 2)) * (1.0 + 0.45 * Math.exp(-Math.pow((hr - 18.5) / 2.8, 2)));
    secWeights[i] = w;
    secWeightSum += w;
  }

  const demandBeforeDsm = new Float64Array(n);
  const flexPoolArr = new Float64Array(n);
  const dsmFrac = Math.max(0, Math.min(0.9, params.dsmSharePct / 100));

  for (let i = 0; i < n; i += 1) {
    const sec = secWeightSum > 0 ? (secWeights[i] / secWeightSum) * sectorTargetMwh : 0;
    demandBeforeDsm[i] = aligned.baseLoadMwh[i] * classicScale + sec * (1 - dsmFrac);
    flexPoolArr[i] = sec * dsmFrac;
  }

  const demandArr = new Float64Array(n);
  const resBeforeFlex = new Float64Array(n);
  for (let start = 0; start < n; start += 96) {
    const end = Math.min(n, start + 96);
    const len = end - start;
    let dayFlex = 0;
    let minR = Infinity;
    let maxR = -Infinity;
    for (let i = start; i < end; i += 1) {
      resBeforeFlex[i] = demandBeforeDsm[i] + flexPoolArr[i] - eeRawArr[i];
      demandArr[i] = demandBeforeDsm[i];
      dayFlex += flexPoolArr[i];
      const r = demandBeforeDsm[i] - eeRawArr[i];
      if (r < minR) minR = r;
      if (r > maxR) maxR = r;
    }
    if (dayFlex > 0 && len > 0) {
      const span = Math.max(1, maxR - minR);
      let attrSum = 0;
      const attr = new Float64Array(len);
      for (let k = 0; k < len; k += 1) {
        const s = Math.pow(1.05 - (demandBeforeDsm[start + k] - eeRawArr[start + k] - minR) / span, 2.6);
        attr[k] = s;
        attrSum += s;
      }
      for (let k = 0; k < len; k += 1) {
        demandArr[start + k] += attrSum > 0 ? (attr[k] / attrSum) * dayFlex : dayFlex / len;
      }
    }
  }

  const batMaxMwh = params.batteryCapGwh * 1000;
  const batStepMaxMwh = params.batteryPowerGw * 250;
  const etaOneWay = Math.sqrt(0.92);
  const elecStepMaxMwh = params.electrolyzerGw * 250;

  let batSocMwh = batMaxMwh * 0.5;
  let h2StorageMwh = 0;
  const resAfterFlex = new Float64Array(n);
  const batterySocPct = new Float64Array(n);

  let grossEeMwh = 0;
  let curtailedMwh = 0;
  let batDischargedMwh = 0;
  let h2ProducedMwh = 0;
  let h2ReconvertedMwh = 0;
  let fossilBackupMwh = 0;
  let peakBackupMw = 0;
  let peakSurplusMw = 0;

  for (let i = 0; i < n; i += 1) {
    grossEeMwh += eeRawArr[i];
    const residual = demandArr[i] - eeRawArr[i];
    if (residual < 0) {
      let surplus = -residual;
      if (batMaxMwh > 0 && batStepMaxMwh > 0) {
        const ch = Math.min(surplus, batStepMaxMwh, (batMaxMwh - batSocMwh) / etaOneWay);
        batSocMwh += ch * etaOneWay;
        surplus -= ch;
      }
      if (elecStepMaxMwh > 0 && surplus > 0) {
        const toE = Math.min(surplus, elecStepMaxMwh);
        h2StorageMwh += toE * 0.68;
        h2ProducedMwh += toE * 0.68;
        surplus -= toE;
      }
      curtailedMwh += surplus;
      resAfterFlex[i] = -surplus;
      if (surplus * 4 > peakSurplusMw) peakSurplusMw = surplus * 4;
    } else if (residual > 0) {
      let deficit = residual;
      if (batMaxMwh > 0 && batStepMaxMwh > 0 && batSocMwh > 0) {
        const dis = Math.min(deficit, batStepMaxMwh, batSocMwh * etaOneWay);
        batSocMwh -= dis / etaOneWay;
        batDischargedMwh += dis;
        deficit -= dis;
      }
      if (deficit > 0 && h2StorageMwh > 0) {
        const fromH2 = Math.min(deficit, h2StorageMwh * 0.56);
        h2StorageMwh -= fromH2 / 0.56;
        h2ReconvertedMwh += fromH2;
        deficit -= fromH2;
      }
      fossilBackupMwh += deficit;
      resAfterFlex[i] = deficit;
      if (deficit * 4 > peakBackupMw) peakBackupMw = deficit * 4;
    }
    batterySocPct[i] = batMaxMwh > 0 ? (batSocMwh / batMaxMwh) * 100 : 0;
  }

  const winLen = Math.min(n, 672);
  let winSum = 0;
  for (let i = 0; i < winLen; i += 1) winSum += resAfterFlex[i];
  let maxWin = winSum;
  let minWin = winSum;
  let dunkelflauteStartIdx = 0;
  let surplusWeekStartIdx = 0;
  for (let i = winLen; i < n; i += 1) {
    winSum += resAfterFlex[i] - resAfterFlex[i - winLen];
    if (winSum > maxWin) {
      maxWin = winSum;
      dunkelflauteStartIdx = i - winLen + 1;
    }
    if (winSum < minWin) {
      minWin = winSum;
      surplusWeekStartIdx = i - winLen + 1;
    }
  }

  let totalDemandMwh = 0;
  for (let i = 0; i < n; i += 1) totalDemandMwh += demandArr[i];
  const usableEeSharePct = totalDemandMwh > 0 ? (Math.max(0, totalDemandMwh - fossilBackupMwh) / totalDemandMwh) * 100 : 0;
  const fossilBackupTwh = (fossilBackupMwh * scaleToFullYear) / 1_000_000;
  const emFactor = params.year >= 2045 ? 0 : 380;

  return {
    count: n,
    scaleToFullYear,
    demandArr,
    eeRawArr,
    resBeforeFlex,
    resAfterFlex,
    batterySocPct,
    totalDemandTwh: (totalDemandMwh * scaleToFullYear) / 1_000_000,
    grossEeTwh: (grossEeMwh * scaleToFullYear) / 1_000_000,
    curtailedTwh: (curtailedMwh * scaleToFullYear) / 1_000_000,
    curtailedPct: grossEeMwh > 0 ? (curtailedMwh / grossEeMwh) * 100 : 0,
    batteryDischargedTwh: (batDischargedMwh * scaleToFullYear) / 1_000_000,
    h2ProducedTwh: (h2ProducedMwh * scaleToFullYear) / 1_000_000,
    h2ReconvertedTwh: (h2ReconvertedMwh * scaleToFullYear) / 1_000_000,
    fossilBackupTwh,
    usableEeSharePct,
    peakBackupGw: peakBackupMw / 1000,
    peakSurplusGw: peakSurplusMw / 1000,
    co2MioTons: (fossilBackupTwh * emFactor) / 1000,
    dunkelflauteStartIdx,
    surplusWeekStartIdx,
  };
}
