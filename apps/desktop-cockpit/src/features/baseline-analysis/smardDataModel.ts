import * as d3 from "d3";

export type AggregationLevel = "raw" | "hour" | "day" | "week" | "month";
export type SmoothingWindow = "none" | "6h" | "24h" | "7d" | "30d";
export type ChartViewMode = "line" | "stacked" | "histogram";
export type ReferenceBasis = "consumption" | "generation";

export type RenewableCarrierId =
  | "biomass"
  | "hydro"
  | "otherRenewable"
  | "windOffshore"
  | "windOnshore"
  | "pv";

export type RenewableCarrierMeta = {
  id: RenewableCarrierId;
  index: number;
  label: string;
  color: string;
};

export const RENEWABLE_CARRIERS: readonly RenewableCarrierMeta[] = [
  { id: "biomass", index: 0, label: "Biomasse", color: "#16a34a" },
  { id: "hydro", index: 1, label: "Wasserkraft", color: "#0891b2" },
  { id: "otherRenewable", index: 2, label: "Sonstige Erneuerbare", color: "#0d9488" },
  { id: "windOffshore", index: 3, label: "Wind Offshore", color: "#1d4ed8" },
  { id: "windOnshore", index: 4, label: "Wind Onshore", color: "#3b82f6" },
  { id: "pv", index: 5, label: "Photovoltaik", color: "#eab308" },
] as const;

export const AGGREGATION_OPTIONS: readonly { value: AggregationLevel; label: string }[] = [
  { value: "raw", label: "Original (15 Min)" },
  { value: "hour", label: "Stunde" },
  { value: "day", label: "Tag" },
  { value: "week", label: "Woche" },
  { value: "month", label: "Monat" },
];

export const SMOOTHING_OPTIONS: readonly { value: SmoothingWindow; label: string; ms: number }[] = [
  { value: "none", label: "Keine Glättung", ms: 0 },
  { value: "6h", label: "Ø 6 Std.", ms: 6 * 3_600_000 },
  { value: "24h", label: "Ø 24 Std.", ms: 24 * 3_600_000 },
  { value: "7d", label: "Ø 7 Tage", ms: 7 * 86_400_000 },
  { value: "30d", label: "Ø 30 Tage", ms: 30 * 86_400_000 },
];

export const FONT = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

export const formatDate = d3.utcFormat("%d.%m.%Y %H:%M");
export const formatTime = d3.utcFormat("%H:%M");
export const formatTickDate = d3.utcFormat("%d.%m.%y");
export const formatInputDateTime = d3.utcFormat("%Y-%m-%dT%H:%M");
export const formatFileDate = d3.utcFormat("%Y-%m-%d");
export const parseInputDateTime = d3.utcParse("%Y-%m-%dT%H:%M");
export const parseInputDateTimeSec = d3.utcParse("%Y-%m-%dT%H:%M:%S");

export const formatNumber = new Intl.NumberFormat("de-DE", { maximumFractionDigits: 2 });
export const formatPercent = new Intl.NumberFormat("de-DE", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 2,
});

export type DbMetaResponse = {
  loaded: boolean;
  count: number;
  hasConsumption: boolean;
  filledNuclearRows: number;
  skippedRows: number;
  availableYears: number[];
};

export type DbBinaryData = {
  count: number;
  hasConsumption: boolean;
  starts: Float64Array;
  ends: Float64Array;
  renewableCarriers: Float64Array[];
  allRenewable: Float64Array;
  generationTotals: Float64Array;
  consumptionTotals: Float64Array;
  nuclearFilled: Uint8Array;
  skippedRows: number;
  filledNuclearRows: number;
  availableYears: number[];
};

export type AggregatedSeries = {
  count: number;
  times: Float64Array;
  ends: Float64Array;
  coverageEnds: Float64Array;
  segmentIds: Uint32Array;
  isolated: Uint8Array;
  renewableCarriers: Float64Array[];
  allRenewable: Float64Array;
  totals: Float64Array;
  nuclearFilled: Uint8Array;
  prefixTotal: Float64Array;
  prefixAllRenewable: Float64Array;
  prefixCarriers: Float64Array[];
};

export type ChartModel = {
  series: AggregatedSeries;
  shares: Float64Array;
  yAxisMax: number;
  selectedRenewable: Float64Array;
  smoothedShares: Float64Array | null;
  activeCarrierIndices: number[];
  treeSize: number;
  minTree: Int32Array;
  maxTree: Int32Array;
};

export type Extremes = { min: number; max: number };

export type ViewportSummary = {
  visibleMin: number;
  visibleMax: number;
  visibleStart: number;
  visibleEnd: number;
  zoomFactor: number;
  isZoomed: boolean;
  pointCount: number;
  weightedShare: number;
  selectedRenewableMwh: number;
  allRenewableMwh: number;
  totalMwh: number;
  minShare: number | null;
  minTime: number | null;
  maxShare: number | null;
  maxTime: number | null;
  carrierMwh: number[];
  carrierShareOfTotal: number[];
};

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function formatEnergyAuto(mwh: number): string {
  const abs = Math.abs(mwh);
  if (abs >= 1_000_000) return formatNumber.format(mwh / 1_000_000) + " TWh";
  if (abs >= 10_000) return formatNumber.format(mwh / 1_000) + " GWh";
  return formatNumber.format(mwh) + " MWh";
}

export function formatCsvDecimal(value: number): string {
  return value.toFixed(2).replace(".", ",");
}

export function lowerBound(times: Float64Array, target: number, lo = 0, hi = times.length): number {
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (times[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function upperBound(times: Float64Array, target: number, lo = 0, hi = times.length): number {
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (times[mid] <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function unpackBinaryFromDuckDb(buffer: ArrayBuffer, meta: DbMetaResponse): DbBinaryData {
  const n = meta.count;
  const f64Bytes = n * 8;
  const expectedBytes = 11 * f64Bytes + n;

  if (buffer.byteLength !== expectedBytes) {
    throw new Error("Unerwartete Binärgröße aus DuckDB: " + String(buffer.byteLength));
  }

  return {
    count: n,
    hasConsumption: meta.hasConsumption,
    starts: new Float64Array(buffer, 0 * f64Bytes, n),
    ends: new Float64Array(buffer, 1 * f64Bytes, n),
    renewableCarriers: [
      new Float64Array(buffer, 2 * f64Bytes, n),
      new Float64Array(buffer, 3 * f64Bytes, n),
      new Float64Array(buffer, 4 * f64Bytes, n),
      new Float64Array(buffer, 5 * f64Bytes, n),
      new Float64Array(buffer, 6 * f64Bytes, n),
      new Float64Array(buffer, 7 * f64Bytes, n),
    ],
    allRenewable: new Float64Array(buffer, 8 * f64Bytes, n),
    generationTotals: new Float64Array(buffer, 9 * f64Bytes, n),
    consumptionTotals: new Float64Array(buffer, 10 * f64Bytes, n),
    nuclearFilled: new Uint8Array(buffer, 11 * f64Bytes, n),
    skippedRows: meta.skippedRows,
    filledNuclearRows: meta.filledNuclearRows,
    availableYears: meta.availableYears,
  };
}

function getBucketBounds(ts: number, level: Exclude<AggregationLevel, "raw">): [number, number] {
  if (level === "hour") {
    const s = Math.floor(ts / 3_600_000) * 3_600_000;
    return [s, s + 3_600_000];
  }
  if (level === "day") {
    const s = Math.floor(ts / 86_400_000) * 86_400_000;
    return [s, s + 86_400_000];
  }
  if (level === "week") {
    const dayIndex = Math.floor(ts / 86_400_000);
    const weekdayOffset = (((dayIndex + 3) % 7) + 7) % 7;
    const s = (dayIndex - weekdayOffset) * 86_400_000;
    return [s, s + 7 * 86_400_000];
  }
  const d = new Date(ts);
  return [Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1), Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)];
}

function buildPrefixSums(values: Float64Array): Float64Array {
  const prefix = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i += 1) prefix[i + 1] = prefix[i] + values[i];
  return prefix;
}

export function aggregateSeries(
  raw: DbBinaryData,
  level: AggregationLevel,
  basis: ReferenceBasis
): AggregatedSeries {
  const activeTotals =
    basis === "consumption" && raw.hasConsumption ? raw.consumptionTotals : raw.generationTotals;

  if (level === "raw") {
    const { count } = raw;
    const segmentIds = new Uint32Array(count);
    const isolated = new Uint8Array(count);
    let segmentId = 0;

    for (let i = 0; i < count; i += 1) {
      if (i > 0 && raw.starts[i] > raw.ends[i - 1]) segmentId += 1;
      segmentIds[i] = segmentId;
    }
    for (let i = 0; i < count; i += 1) {
      const hasPrev = i > 0 && segmentIds[i - 1] === segmentIds[i];
      const hasNext = i + 1 < count && segmentIds[i + 1] === segmentIds[i];
      isolated[i] = !hasPrev && !hasNext ? 1 : 0;
    }

    return {
      count,
      times: raw.starts,
      ends: raw.ends,
      coverageEnds: raw.ends,
      segmentIds,
      isolated,
      renewableCarriers: raw.renewableCarriers,
      allRenewable: raw.allRenewable,
      totals: activeTotals,
      nuclearFilled: raw.nuclearFilled,
      prefixTotal: buildPrefixSums(activeTotals),
      prefixAllRenewable: buildPrefixSums(raw.allRenewable),
      prefixCarriers: raw.renewableCarriers.map(buildPrefixSums),
    };
  }

  const bTimes: number[] = [];
  const bEnds: number[] = [];
  const bPeriodStarts: number[] = [];
  const bPeriodEnds: number[] = [];
  const bCarriers: number[][] = RENEWABLE_CARRIERS.map(() => []);
  const bAllRen: number[] = [];
  const bTotals: number[] = [];
  const bNuc: number[] = [];

  let index = 0;
  const rawCount = raw.count;

  while (index < rawCount) {
    const [periodStart, periodEnd] = getBucketBounds(raw.starts[index], level);
    const actualStart = raw.starts[index];
    let actualEnd = raw.ends[index];
    let sumAllRen = 0;
    let sumTot = 0;
    let nucFlag = 0;
    const carrierSums = [0, 0, 0, 0, 0, 0];

    while (index < rawCount && raw.starts[index] < periodEnd) {
      actualEnd = raw.ends[index];
      sumAllRen += raw.allRenewable[index];
      sumTot += activeTotals[index];
      if (raw.nuclearFilled[index] === 1) nucFlag = 1;
      for (let c = 0; c < 6; c += 1) carrierSums[c] += raw.renewableCarriers[c][index];
      index += 1;
    }

    bTimes.push(actualStart);
    bEnds.push(actualEnd);
    bPeriodStarts.push(periodStart);
    bPeriodEnds.push(Math.min(periodEnd, raw.ends[rawCount - 1]));
    bAllRen.push(sumAllRen);
    bTotals.push(sumTot);
    bNuc.push(nucFlag);
    for (let c = 0; c < 6; c += 1) bCarriers[c].push(carrierSums[c]);
  }

  const count = bTimes.length;
  const times = Float64Array.from(bTimes);
  const ends = Float64Array.from(bEnds);
  const coverageEnds = Float64Array.from(bPeriodEnds);
  const allRenewable = Float64Array.from(bAllRen);
  const totals = Float64Array.from(bTotals);
  const nuclearFilled = Uint8Array.from(bNuc);
  const renewableCarriers = bCarriers.map((arr) => Float64Array.from(arr));

  const segmentIds = new Uint32Array(count);
  const isolated = new Uint8Array(count);
  let segmentId = 0;

  for (let i = 0; i < count; i += 1) {
    if (i > 0 && bPeriodStarts[i] > bPeriodEnds[i - 1]) segmentId += 1;
    segmentIds[i] = segmentId;
  }
  for (let i = 0; i < count; i += 1) {
    const hasPrev = i > 0 && segmentIds[i - 1] === segmentIds[i];
    const hasNext = i + 1 < count && segmentIds[i + 1] === segmentIds[i];
    isolated[i] = !hasPrev && !hasNext ? 1 : 0;
  }

  return {
    count,
    times,
    ends,
    coverageEnds,
    segmentIds,
    isolated,
    renewableCarriers,
    allRenewable,
    totals,
    nuclearFilled,
    prefixTotal: buildPrefixSums(totals),
    prefixAllRenewable: buildPrefixSums(allRenewable),
    prefixCarriers: renewableCarriers.map(buildPrefixSums),
  };
}

function computeCenteredSmoothing(
  times: Float64Array,
  selectedRenewable: Float64Array,
  totals: Float64Array,
  fallbackShares: Float64Array,
  windowMs: number
): Float64Array {
  const count = times.length;
  const smoothed = new Float64Array(count);
  const halfWin = windowMs / 2;
  let lo = 0;
  let hi = 0;
  let sumRen = 0;
  let sumTot = 0;

  for (let i = 0; i < count; i += 1) {
    const maxT = times[i] + halfWin;
    const minT = times[i] - halfWin;
    while (hi < count && times[hi] <= maxT) {
      sumRen += selectedRenewable[hi];
      sumTot += totals[hi];
      hi += 1;
    }
    while (lo < hi && times[lo] < minT) {
      sumRen -= selectedRenewable[lo];
      sumTot -= totals[lo];
      lo += 1;
    }
    smoothed[i] = sumTot > 0 ? (sumRen / sumTot) * 100 : fallbackShares[i];
  }
  return smoothed;
}

export function buildChartModel(
  series: AggregatedSeries,
  selectedIds: ReadonlySet<RenewableCarrierId>,
  smoothing: SmoothingWindow
): ChartModel {
  const { count, totals, renewableCarriers, times } = series;
  const activeCarrierIndices = RENEWABLE_CARRIERS.filter((c) => selectedIds.has(c.id)).map((c) => c.index);

  const selectedRenewable = new Float64Array(count);
  const shares = new Float64Array(count);

  for (const cIdx of activeCarrierIndices) {
    const arr = renewableCarriers[cIdx];
    for (let i = 0; i < count; i += 1) selectedRenewable[i] += arr[i];
  }

  let observedMax = 100;
  for (let i = 0; i < count; i += 1) {
    const s = totals[i] > 0 ? (selectedRenewable[i] / totals[i]) * 100 : 0;
    shares[i] = s;
    if (s > observedMax) observedMax = s;
  }

  const yAxisMax = observedMax <= 100.5 ? 100 : Math.min(200, Math.ceil(observedMax / 20) * 20);
  const smoothingMeta = SMOOTHING_OPTIONS.find((opt) => opt.value === smoothing);
  const smoothedShares =
    smoothingMeta && smoothingMeta.ms > 0
      ? computeCenteredSmoothing(times, selectedRenewable, totals, shares, smoothingMeta.ms)
      : null;

  let treeSize = 1;
  while (treeSize < count) treeSize *= 2;
  const minTree = new Int32Array(treeSize * 2).fill(-1);
  const maxTree = new Int32Array(treeSize * 2).fill(-1);

  for (let i = 0; i < count; i += 1) {
    minTree[treeSize + i] = i;
    maxTree[treeSize + i] = i;
  }
  for (let node = treeSize - 1; node > 0; node -= 1) {
    const minL = minTree[node * 2];
    const minR = minTree[node * 2 + 1];
    const maxL = maxTree[node * 2];
    const maxR = maxTree[node * 2 + 1];
    minTree[node] = minL < 0 ? minR : minR < 0 ? minL : shares[minL] <= shares[minR] ? minL : minR;
    maxTree[node] = maxL < 0 ? maxR : maxR < 0 ? maxL : shares[maxL] >= shares[maxR] ? maxL : maxR;
  }

  return { series, shares, yAxisMax, selectedRenewable, smoothedShares, activeCarrierIndices, treeSize, minTree, maxTree };
}

export function queryExtremes(model: ChartModel, from: number, to: number, out: Extremes): void {
  const { shares, minTree, maxTree, treeSize } = model;
  let left = from + treeSize;
  let right = to + treeSize;
  let minIndex = -1;
  let maxIndex = -1;

  while (left < right) {
    if (left % 2 === 1) {
      const cMin = minTree[left];
      const cMax = maxTree[left];
      if (cMin >= 0 && (minIndex < 0 || shares[cMin] < shares[minIndex])) minIndex = cMin;
      if (cMax >= 0 && (maxIndex < 0 || shares[cMax] > shares[maxIndex])) maxIndex = cMax;
      left += 1;
    }
    if (right % 2 === 1) {
      right -= 1;
      const cMin = minTree[right];
      const cMax = maxTree[right];
      if (cMin >= 0 && (minIndex < 0 || shares[cMin] < shares[minIndex])) minIndex = cMin;
      if (cMax >= 0 && (maxIndex < 0 || shares[cMax] > shares[maxIndex])) maxIndex = cMax;
    }
    left = Math.floor(left / 2);
    right = Math.floor(right / 2);
  }
  out.min = minIndex;
  out.max = maxIndex;
}

export function computeViewportSummary(
  currentModel: ChartModel,
  visibleMin: number,
  visibleMax: number,
  zoomFactor: number
): ViewportSummary {
  const { series, activeCarrierIndices } = currentModel;
  const { times, coverageEnds, prefixTotal, prefixAllRenewable, prefixCarriers } = series;

  let visibleStart = lowerBound(times, visibleMin);
  const visibleEnd = upperBound(times, visibleMax);
  if (visibleStart > 0 && coverageEnds[visibleStart - 1] > visibleMin) visibleStart -= 1;

  const pointCount = Math.max(0, visibleEnd - visibleStart);
  const totalMwh = pointCount > 0 ? prefixTotal[visibleEnd] - prefixTotal[visibleStart] : 0;
  const allRenewableMwh = pointCount > 0 ? prefixAllRenewable[visibleEnd] - prefixAllRenewable[visibleStart] : 0;

  const carrierMwh = RENEWABLE_CARRIERS.map((_, cIdx) =>
    pointCount > 0 ? prefixCarriers[cIdx][visibleEnd] - prefixCarriers[cIdx][visibleStart] : 0
  );

  let selectedRenewableMwh = 0;
  for (const cIdx of activeCarrierIndices) selectedRenewableMwh += carrierMwh[cIdx];

  const weightedShare = totalMwh > 0 ? (selectedRenewableMwh / totalMwh) * 100 : 0;
  const carrierShareOfTotal = carrierMwh.map((val) => (totalMwh > 0 ? (val / totalMwh) * 100 : 0));

  let minShare: number | null = null;
  let minTime: number | null = null;
  let maxShare: number | null = null;
  let maxTime: number | null = null;

  if (pointCount > 0) {
    const ext: Extremes = { min: -1, max: -1 };
    queryExtremes(currentModel, visibleStart, visibleEnd, ext);
    if (ext.min >= 0) {
      minShare = currentModel.shares[ext.min];
      minTime = times[ext.min];
    }
    if (ext.max >= 0) {
      maxShare = currentModel.shares[ext.max];
      maxTime = times[ext.max];
    }
  }

  return {
    visibleMin,
    visibleMax,
    visibleStart,
    visibleEnd,
    zoomFactor,
    isZoomed: zoomFactor > 1.001,
    pointCount,
    weightedShare,
    selectedRenewableMwh,
    allRenewableMwh,
    totalMwh,
    minShare,
    minTime,
    maxShare,
    maxTime,
    carrierMwh,
    carrierShareOfTotal,
  };
}
