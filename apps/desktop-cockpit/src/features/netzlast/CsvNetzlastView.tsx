import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import * as d3 from "d3";
import ScenarioBadge from "../../components/layout/ScenarioBadge";
import { FONT } from "../baseline-analysis/smardDataModel";
import type { ScenarioRecord } from "../scenario-studio/ScenarioStudioView";
import { strokeTimeSeries, type UnitMode } from "./netzlastModel";

type Variant = "Min" | "Mittel" | "Max";
type Summary = { zieljahr: number; basisjahr: number; szenario: Variant; intervalle: number; gesamt_twh: number; ev_anteil: number; flex_anteil: number; lastspitze_gw: number; zeitstempel_geprueft: boolean };
const COMPONENTS = { gesamt_mwh: "Gesamtverbrauch", ev_mwh: "EV-Verbrauch", rest_mwh: "Restverbrauch", ev_flex_mwh: "EV flexibel", ev_unflex_mwh: "EV unflexibel" } as const;
type Component = keyof typeof COMPONENTS;
type Profile = { kennzahlen: Summary } & Record<Component, Float64Array>;
const variants: Variant[] = ["Min", "Mittel", "Max"];
const options = [2030, 2045].flatMap(y => variants.map(s => ({ year: y, scenario: s, id: `${y}_${s}`, label: `${y} ${s}` })));
const M = { left: 72, right: 32, top: 26, bottom: 38 };
const shortDate = d3.utcFormat("%d.%m. %H:%M");
const fullDate = d3.utcFormat("%d.%m.%Y %H:%M");
const f2 = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const CARD: CSSProperties = { background: "#ffffff", borderRadius: 10, border: "1px solid #e2e8f0", padding: "10px 14px" };
const BTN: CSSProperties = { padding: "4px 9px", fontSize: 11.5, fontFamily: FONT, borderRadius: 6, border: "1px solid #cbd5e1", background: "#fff", color: "#1e293b", cursor: "pointer" };
const TAB: CSSProperties = { ...BTN, background: "#eff6ff", borderColor: "#93c5fd", color: "#1d4ed8", fontWeight: 700 };
const sum = (values: Float64Array) => values.reduce((a,b) => a+b, 0);
const peak = (values: Float64Array) => values.reduce((a,b) => Math.max(a,b), 0);
const intervals = (year: number) => (Date.UTC(year+1,0,1)-Date.UTC(year,0,1))/900000;

async function json(url: string, signal: AbortSignal) {
  const res = await fetch(url, { signal });
  const body = await res.json();
  if (!res.ok) throw new Error(typeof body?.detail === "string" ? body.detail : `HTTP ${res.status}`);
  return body;
}

// Read the same endpoint used by the scenario simulator. Never scale the CSV twice.
export async function fetchCsvNetzlast(engineUrl: string, year: number, basis: number, variant: Variant, ev: number | undefined, flex: number | undefined, signal: AbortSignal): Promise<Profile> {
  const q = new URLSearchParams({ zieljahr: String(year), basisjahr: String(basis), szenario: variant });
  if (ev !== undefined) q.set("ev_anteil", String(ev));
  if (flex !== undefined) q.set("flex_anteil", String(flex));
  const raw = await json(engineUrl + "/verbrauch/profil?" + q, signal);
  const k: Summary = raw.kennzahlen;
  if (!k || k.zieljahr !== year || k.basisjahr !== basis || k.szenario !== variant || k.intervalle !== intervals(basis)) throw new Error("Verbrauchsprofil: falsches Szenario oder Intervallzahl.");
  const arrays = {} as Record<Component, Float64Array>;
  for (const name of Object.keys(COMPONENTS) as Component[]) {
    const values = raw[name];
    if (!Array.isArray(values) || values.length !== k.intervalle || values.some(v => typeof v !== "number" || !Number.isFinite(v) || v < 0)) throw new Error("Ungültige Verbrauchswerte: " + name);
    arrays[name] = Float64Array.from(values);
  }
  for (let i=0; i<k.intervalle; i++) {
    if (Math.abs(arrays.gesamt_mwh[i]-arrays.ev_mwh[i]-arrays.rest_mwh[i]) > 1e-6 || Math.abs(arrays.ev_mwh[i]-arrays.ev_flex_mwh[i]-arrays.ev_unflex_mwh[i]) > 1e-6) throw new Error("Energiebilanz verletzt, Intervall " + i);
  }
  if (!Number.isFinite(k.gesamt_twh) || !Number.isFinite(k.lastspitze_gw) || Math.abs(sum(arrays.gesamt_mwh)/1e6-k.gesamt_twh)>1e-6 || Math.abs(peak(arrays.gesamt_mwh)*.004-k.lastspitze_gw)>1e-6) throw new Error("Kennzahlen stimmen nicht mit Zeitreihe überein.");
  return { kennzahlen: k, ...arrays };
}

export default function CsvNetzlastView({ engineUrl, scenario, onEditInStudio }: { engineUrl: string; scenario: ScenarioRecord; onEditInStudio: () => void }) {
  const p = scenario.params;
  const saved = scenario.result.verbrauch;
  const year = p.target_year, basis = p.verbrauch_basisjahr ?? p.weather_year;
  const variant = p.verbrauch_szenario!;
  // Use the effective shares from the saved simulation, not changing defaults.
  const ev = saved?.ev_anteil ?? p.verbrauch_ev_anteil ?? undefined;
  const flex = saved?.flex_anteil ?? p.verbrauch_flex_anteil ?? undefined;
  const key = `${year}_${variant}`;
  const mainKey = `${engineUrl}|${p.scenario_id}|${basis}|${key}|${ev}|${flex}|${scenario.result.total_demand_twh}|${saved?.lastspitze_gw}`;
  const [mainState,setMain] = useState<{key:string; data?:Profile; error?:string} | null>(null);
  const [compareId,setCompareId] = useState("2030_Min");
  const [compareState,setCompare] = useState<{key:string; data?:Profile; error?:string} | null>(null);
  const [summaries,setSummaries] = useState<{key:string; rows:Summary[]; errors:string[]} | null>(null);
  const [component,setComponent] = useState<Component>("gesamt_mwh");
  const [unitMode,setUnitMode] = useState<UnitMode>("powerGw");
  const [tab,setTab] = useState<"timeseries"|"comparison">("timeseries");
  const [winQ,setWinQ] = useState(672);
  const [start,setStart] = useState(0);
  const [hover,setHover] = useState<{x:number;y:number;w:number;h:number}|null>(null);
  const canvasRef=useRef<HTMLCanvasElement>(null), wrapRef=useRef<HTMLDivElement>(null);
  const cmp = options.find(o=>o.id===compareId)!;
  const cmpKey = `${engineUrl}|${basis}|${compareId}`;
  const summaryKey = `${engineUrl}|${basis}`;
  const main = mainState?.key===mainKey ? mainState.data : undefined;
  const comparison = compareState?.key===cmpKey ? compareState.data : undefined;
  const currentSummaries = summaries?.key===summaryKey ? summaries : undefined;

  useEffect(()=>{
    const controller=new AbortController();
    if (!saved) { setMain({key:mainKey,error:"CSV-Szenario besitzt kein gespeichertes Verbrauchsergebnis. Bitte im Szenario-Studio neu simulieren."}); return; }
    fetchCsvNetzlast(engineUrl,year,basis,variant,ev,flex,controller.signal).then(data=>{
      if (Math.abs(data.kennzahlen.gesamt_twh-scenario.result.total_demand_twh)>0.01 || Math.abs(data.kennzahlen.lastspitze_gw-saved.lastspitze_gw)>1e-5) throw new Error("CSV-Daten stimmen nicht mehr mit der gespeicherten Simulation überein. Bitte neu simulieren.");
      if (!controller.signal.aborted) { setMain({key:mainKey,data}); const arr=data.gesamt_mwh; let idx=0; for(let i=1;i<arr.length;i++) if(arr[i]>arr[idx]) idx=i; setStart(Math.max(0,Math.min(arr.length-672,idx-336))); }
    }).catch(err=>{if(!controller.signal.aborted)setMain({key:mainKey,error:String(err)});});
    return ()=>controller.abort();
  },[mainKey]);
  useEffect(()=>{
    const controller=new AbortController();
    fetchCsvNetzlast(engineUrl,cmp.year,basis,cmp.scenario,undefined,undefined,controller.signal).then(data=>{if(!controller.signal.aborted)setCompare({key:cmpKey,data});}).catch(err=>{if(!controller.signal.aborted)setCompare({key:cmpKey,error:String(err)});});
    return ()=>controller.abort();
  },[cmpKey]);
  useEffect(()=>{
    const controller=new AbortController();
    Promise.allSettled([2030,2045].map(async y=>{
      const r=await json(engineUrl+"/verbrauch/validierung?zieljahr="+y,controller.signal);
      if(!Array.isArray(r.szenarien))throw new Error("Ungültige Validierungsantwort " + y);
      const rows:Summary[]=r.szenarien.filter((s:Summary)=>s.basisjahr===basis);
      if(rows.length!==3||!variants.every(v=>rows.some(s=>s.szenario===v))||rows.some(s=>s.zieljahr!==y||s.intervalle!==intervals(basis)||!Number.isFinite(s.gesamt_twh)||!Number.isFinite(s.lastspitze_gw)))throw new Error("Unvollständige Szenarien " + y);
      return rows;
    })).then(results=>{if(!controller.signal.aborted)setSummaries({key:summaryKey,rows:results.flatMap(r=>r.status==="fulfilled"?r.value:[]),errors:results.flatMap(r=>r.status==="rejected"?[String(r.reason)]:[])});});
    return ()=>controller.abort();
  },[summaryKey]);

  const values=main?.[component], cmpValues=comparison?.[component];
  const count=values?.length??0, win=Math.min(count,winQ), s0=Math.max(0,Math.min(start,count-win));
  const unit=unitMode==="powerGw"?.004:1, unitName=unitMode==="powerGw"?" GW":" MWh";
  const timeAt=(i:number)=>new Date(Date.UTC(basis,0,1)+i*900000);
  const bars=useMemo(()=>options.flatMap(o=>{const s=currentSummaries?.rows.find(r=>r.zieljahr===o.year&&r.szenario===o.scenario);return s?[{...o,k:s}]:[];}),[currentSummaries]);
  const activePeak=useMemo(()=>{let idx=0;if(values)for(let i=1;i<values.length;i++)if(values[i]>values[idx])idx=i;return idx;},[values]);
  useEffect(()=>{
    const canvas=canvasRef.current, wrap=wrapRef.current;
    if(!canvas||!wrap||!values)return;
    const ctx=canvas.getContext("2d");if(!ctx)return;
    const draw=()=>{
      const r=wrap.getBoundingClientRect(), w=Math.max(250,r.width), h=Math.max(150,r.height), dpr=Math.min(2,window.devicePixelRatio||1);
      canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);
      const pw=w-M.left-M.right,ph=h-M.top-M.bottom;
      if(pw<=0||ph<=0)return;
      ctx.font="11px "+FONT;
      let max=1;
      if(tab==="timeseries"){for(let i=s0;i<s0+win;i++)max=Math.max(max,values[i]*unit,(cmpValues?.[i]??0)*unit);}
      else max=Math.max(1,...bars.map(b=>b.k.gesamt_twh));
      max*=1.1;const yPos=(v:number)=>M.top+(max-v)/max*ph;
      for(const tk of d3.scaleLinear().domain([0,max]).nice().ticks(5)){const py=yPos(tk);if(py<M.top)continue;ctx.strokeStyle="#e5e7eb";ctx.beginPath();ctx.moveTo(M.left,py);ctx.lineTo(M.left+pw,py);ctx.stroke();ctx.fillStyle="#64748b";ctx.textAlign="right";ctx.fillText(tk.toLocaleString("de-DE")+(tab==="comparison"?" TWh":unitName),M.left-8,py+3);}
      if(tab==="timeseries"){
        const xPos=(i:number)=>M.left+(i-s0)/Math.max(1,win-1)*pw;
        if(cmpValues){ctx.strokeStyle="#ea580c";ctx.lineWidth=1.9;strokeTimeSeries(ctx,cmpValues,unit,s0,win,pw,xPos,yPos);}
        ctx.strokeStyle="#2563eb";ctx.lineWidth=2.2;strokeTimeSeries(ctx,values,unit,s0,win,pw,xPos,yPos);
        ctx.fillStyle="#64748b";ctx.textAlign="center";const step=Math.max(1,Math.floor(win/7));for(let i=s0;i<s0+win;i+=step)ctx.fillText(shortDate(timeAt(i)),xPos(i),M.top+ph+22);
      }else if(bars.length){
        const slot=pw/bars.length,bw=Math.min(64,slot*.56);
        bars.forEach((b,i)=>{const cx=M.left+(i+.5)*slot, top=yPos(b.k.gesamt_twh);ctx.fillStyle=b.id===key?"#2563eb":"#94a3b8";ctx.fillRect(cx-bw/2,top,bw,yPos(0)-top);ctx.fillStyle="#0f172a";ctx.textAlign="center";ctx.font="700 11px "+FONT;ctx.fillText(f2.format(b.k.gesamt_twh),cx,top-6);ctx.font="10.5px "+FONT;ctx.fillText(b.label,cx,M.top+ph+16);ctx.fillStyle="#64748b";ctx.fillText("Peak "+f2.format(b.k.lastspitze_gw)+" GW",cx,M.top+ph+30);});
      }
    };
    const ro=new ResizeObserver(draw);ro.observe(wrap);draw();return()=>ro.disconnect();
  },[values,cmpValues,tab,s0,win,unit,unitName,bars,basis,key]);
  const tooltip=useMemo(()=>{
    if(!hover||!values)return null;const pw=hover.w-M.left-M.right,ph=hover.h-M.top-M.bottom;
    if(pw<=0||ph<=0||hover.x<M.left||hover.x>M.left+pw||hover.y<M.top||hover.y>M.top+ph)return null;
    const rel=(hover.x-M.left)/pw;
    if(tab==="comparison"){const b=bars[Math.min(bars.length-1,Math.floor(rel*bars.length))];return b?{title:b.label,rows:[["Jahresverbrauch",f2.format(b.k.gesamt_twh)+" TWh"],["Spitzenlast",f2.format(b.k.lastspitze_gw)+" GW"]]}:null;}
    const i=s0+Math.round(rel*Math.max(0,win-1));return {title:fullDate(timeAt(i))+" (Modellraster)",rows:[[`${year} ${variant}`,f2.format(values[i]*unit)+unitName],...(cmpValues?[[cmp.label+" (Standard)",f2.format(cmpValues[i]*unit)+unitName]]:[])]};
  },[hover,values,cmpValues,tab,bars,s0,win,basis,year,variant,cmp.label,unit,unitName]);

  if(!main||!values)return <div style={{padding:24,fontFamily:FONT}}><ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio}/><p role={mainState?.key===mainKey&&mainState.error?"alert":undefined}>{mainState?.key===mainKey&&mainState.error?mainState.error:"Lade CSV-Netzlast …"}</p></div>;
  const total=main.kennzahlen.gesamt_twh, evTwh=sum(main.ev_mwh)/1e6;
  return <div style={{padding:"12px 20px",height:"100%",boxSizing:"border-box",display:"flex",flexDirection:"column",gap:10,fontFamily:FONT,color:"#0f172a",overflow:"auto"}}>
    <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",flexWrap:"wrap",gap:8,flexShrink:0}}>
      <div style={{display:"flex",alignItems:"center",gap:12,flexWrap:"wrap"}}><h2 style={{margin:0,fontSize:17}}>Netzlastmodell</h2><ScenarioBadge scenario={scenario} onEditInStudio={onEditInStudio}/></div>
      <label style={{fontSize:12,color:"#475569"}}>Vergleichen mit: <select value={compareId} onChange={e=>setCompareId(e.target.value)} style={{padding:"5px 10px",borderRadius:6,border:"1px solid #cbd5e1",fontWeight:600,fontSize:12}}>{options.map(o=><option key={o.id} value={o.id}>{o.label} (Standard)</option>)}</select></label>
    </div>
    <div style={{display:"grid",gridTemplateColumns:"repeat(4,1fr)",gap:10,flexShrink:0}}>
      <div style={CARD}><div style={{fontSize:11,color:"#64748b"}}>Basisjahr {basis} · CSV</div><div style={{fontSize:20,fontWeight:800}}>{count.toLocaleString("de-DE")}</div><div style={{fontSize:11,color:"#64748b"}}>15-Minuten-Intervalle</div></div>
      <div style={{...CARD,background:"#eff6ff",borderColor:"#bfdbfe"}}><div style={{fontSize:11,color:"#1e40af"}}>Szenario-Verbrauch</div><div style={{fontSize:20,fontWeight:800,color:"#1d4ed8"}}>{f2.format(total)} TWh</div><div style={{fontSize:11,color:"#475569"}}>Peak {f2.format(main.kennzahlen.lastspitze_gw)} GW</div></div>
      <div style={{...CARD,background:"#fff7ed",borderColor:"#fed7aa"}}><div style={{fontSize:11,color:"#9a3412"}}>Vergleich: {cmp.label}</div><div style={{fontSize:20,fontWeight:800,color:"#ea580c"}}>{comparison?f2.format(comparison.kennzahlen.gesamt_twh)+" TWh":"—"}</div><div style={{fontSize:11,color:"#475569"}}>{comparison?"Peak "+f2.format(comparison.kennzahlen.lastspitze_gw)+" GW":"Vergleich noch nicht geladen"}</div></div>
      <div style={CARD}><div style={{fontSize:11,color:"#64748b"}}>Differenz (Szenario − Vergleich)</div><div style={{fontSize:20,fontWeight:800}}>{comparison?f2.format(total-comparison.kennzahlen.gesamt_twh)+" TWh":"—"}</div><div style={{fontSize:11,color:"#64748b"}}>{comparison?"ΔPeak "+f2.format(main.kennzahlen.lastspitze_gw-comparison.kennzahlen.lastspitze_gw)+" GW":""}</div></div>
    </div>
    <div style={{...CARD,display:"flex",gap:20,flexWrap:"wrap",fontSize:12,flexShrink:0}}><span>EV: <strong>{f2.format(evTwh)} TWh</strong></span><span>Rest: <strong>{f2.format(sum(main.rest_mwh)/1e6)} TWh</strong></span><span>EV flexibel: <strong>{f2.format(sum(main.ev_flex_mwh)/1e6)} TWh</strong></span><span>EV unflexibel: <strong>{f2.format(sum(main.ev_unflex_mwh)/1e6)} TWh</strong></span><span>DSM aus</span></div>
    <div style={{...CARD,flex:1,minHeight:260,display:"flex",flexDirection:"column",gap:8}}>
      <div style={{display:"flex",justifyContent:"space-between",alignItems:"center",gap:8,flexWrap:"wrap",flexShrink:0}}>
        <div style={{display:"flex",gap:6,alignItems:"center",flexWrap:"wrap"}}><button type="button" onClick={()=>setTab("timeseries")} style={tab==="timeseries"?TAB:BTN}>15-Minuten-Verlauf</button><button type="button" onClick={()=>setTab("comparison")} style={tab==="comparison"?TAB:BTN}>6 Szenarien (TWh & Peak)</button>
          {tab==="timeseries"&&<><select aria-label="Verbrauchsbereich" value={component} onChange={e=>setComponent(e.target.value as Component)} style={BTN}>{(Object.keys(COMPONENTS) as Component[]).map(c=><option key={c} value={c}>{COMPONENTS[c]}</option>)}</select>{([["1 Tag",96],["7 Tage",672],["30 Tage",2880],["Gesamtjahr",count]] as [string,number][]).map(([label,q])=><button key={label} type="button" onClick={()=>setWinQ(q)} style={winQ===q?TAB:BTN}>{label}</button>)}<button type="button" style={BTN} onClick={()=>setStart(Math.max(0,Math.min(count-win,activePeak-Math.floor(win/2))))}>Spitzenlast-Fokus</button></>}
        </div>
        {tab==="timeseries"&&<div style={{display:"flex",gap:6,alignItems:"center"}}>{count>win&&<input aria-label="Zeitraum verschieben" type="range" min={0} max={count-win} value={s0} onChange={e=>setStart(Number(e.target.value))} style={{width:130,accentColor:"#2563eb"}}/>}<button type="button" onClick={()=>setUnitMode("powerGw")} style={unitMode==="powerGw"?TAB:BTN}>P(t) [GW]</button><button type="button" onClick={()=>setUnitMode("energyMwh")} style={unitMode==="energyMwh"?TAB:BTN}>E_i [MWh]</button></div>}
      </div>
      {tab==="timeseries"?<div style={{fontSize:11,color:"#475569"}}>Blau: {year} {variant} · Orange: {cmp.label} (Standardparameter) · {COMPONENTS[component]} · Peak {f2.format(peak(values)*.004)} GW</div>:<div style={{fontSize:11,color:"#475569"}}>Gesamtverbrauch der sechs Szenarien für Basisjahr {basis}. Blau: aktive Auswahl. {currentSummaries?`${bars.length}/6 geladen`:"Lade Szenarien …"}</div>}
      {compareState?.key===cmpKey&&compareState.error&&<div role="alert" style={{fontSize:11,color:"#b91c1c"}}>Vergleich: {compareState.error}</div>}
      {tab==="comparison"&&currentSummaries?.errors.map(e=><div key={e} role="alert" style={{fontSize:11,color:"#b91c1c"}}>{e}</div>)}
      <div ref={wrapRef} onMouseMove={(e:ReactMouseEvent<HTMLDivElement>)=>{const r=wrapRef.current?.getBoundingClientRect();if(r)setHover({x:e.clientX-r.left,y:e.clientY-r.top,w:r.width,h:r.height});}} onMouseLeave={()=>setHover(null)} style={{position:"relative",flex:1,minHeight:180,cursor:"crosshair"}}><canvas ref={canvasRef} style={{width:"100%",height:"100%",display:"block"}}/>{tooltip&&hover&&<div style={{position:"absolute",top:Math.max(8,Math.min(hover.y-12,150)),left:hover.x>hover.w*.56?Math.max(8,hover.x-285):hover.x+14,width:270,background:"rgba(15,23,42,.96)",color:"#f8fafc",borderRadius:8,padding:"9px 12px",pointerEvents:"none"}}><strong style={{fontSize:12}}>{tooltip.title}</strong>{tooltip.rows.map(([label,value])=><div key={label} style={{display:"flex",justifyContent:"space-between",gap:8,fontSize:11,marginTop:4}}><span>{label}</span><strong>{value}</strong></div>)}</div>}</div>
      <div style={{fontSize:11,color:"#64748b"}}>Quelle: Verbrauchs-CSV. Zeitachse: rechnerisches 15-Minuten-Raster des Basisjahres; Originalzeitstempel und separate Lastspitzen-/Skalierungsdateien noch nicht abgeglichen.</div>
    </div>
  </div>;
}
