/**
 * Self-contained HTML explorer for the UI graph.
 *
 * No CDN, no build step: the view model is inlined and rendered by a small
 * canvas force layout. Routes and components are shown by default; a
 * component's elements appear when you expand it, so 1000+ element graphs stay
 * legible instead of collapsing into a hairball.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { ElementNode, GraphNode, RouteNode, UiGraph } from "./types.js";

interface VmNode {
  i: number;
  id: string;
  t: string;
  label: string;
  file?: string;
  line?: number;
  parent?: number;
  frag?: number;
  /** 0 blocked/untestable · 1 uncovered · 2 covered (static) · 3 covered (runtime) */
  cov?: number;
  covBy?: string[];
  detail: Record<string, unknown>;
}

/** Optional coverage overlay, produced by coverage.ts. */
export interface CoverageView {
  byElement: Record<string, { origins: string[]; sources: string[] }>;
  blocked: string[];
  summary: Record<string, string>;
}

export function writeViewer(
  outDir: string,
  graph: UiGraph,
  appName: string,
  coverage?: CoverageView,
) {
  const idx = new Map<string, number>();
  const nodes: VmNode[] = [];
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const push = (n: GraphNode, detail: Record<string, unknown>, frag?: number) => {
    idx.set(n.id, nodes.length);
    nodes.push({
      i: nodes.length,
      id: n.id,
      t: n.type,
      label: n.label,
      file: n.file,
      line: n.line,
      frag,
      detail,
    });
  };

  for (const n of graph.nodes) {
    if (n.type === "route") {
      const r = n as RouteNode;
      push(n, {
        URL: r.urlPath,
        params: r.params.join(", ") || "—",
        guards: r.guards.join(", ") || "none",
        component: r.componentName ?? "—",
      });
    } else if (n.type === "component") {
      const c = n as Extract<GraphNode, { type: "component" }>;
      push(n, {
        kind: c.kind,
        props: c.props.join(", ") || "—",
        overlay: c.overlay ? `${c.overlay.openProp}/${c.overlay.changeProp}` : "no",
        hooks: c.hooks.join(", ") || "—",
      });
    } else if (n.type === "element") {
      const e = n as ElementNode;
      push(
        n,
        {
          "kind / role": `${e.kind} / ${e.role ?? "none"}`,
          actions: e.actions.join(", "),
          locator: e.locators[0]?.expression ?? "— none —",
          "locator note": e.locators[0]?.notes ?? "",
          fallback: e.locators[1]?.expression ?? "",
          "renders when": e.visibility.gates.join(" AND ") || "always",
          repeated: e.visibility.repeated ? `yes (over ${e.visibility.iterVar ?? "list"})` : "no",
          portalled: e.scope.portal ? "yes — scope to the overlay" : "no",
          "disabled when": e.states.disabledWhen ?? "—",
          "read-only when": e.states.readOnlyWhen ?? "—",
          validation: e.validation.join("; ") || "—",
          debounce: e.hints.debounceMs ? `${e.hints.debounceMs}ms` : "—",
          routes: e.hints.routes.join(", ") || "—",
          preconditions: e.hints.preconditionSteps.join(" → ") || "none",
          "wait out": e.hints.settleOn.join(", ") || "—",
          calls: e.effects.api.map((a) => byId.get(a)?.label ?? a).join(", ") || "—",
          opens: e.effects.opens.map((o) => byId.get(o)?.label ?? o).join(", ") || "—",
          "navigates to": e.effects.navigatesTo.join(", ") || "—",
          toasts: e.effects.toasts.map((t) => `${t.level}: "${t.message}"`).join(" | ") || "—",
          "strict-mode risk": e.ambiguity.strictModeRisk
            ? `yes — collides with ${e.ambiguity.duplicates.length}`
            : "no",
          fragility: `${e.fragility.score} — ${e.fragility.reasons.join("; ") || "clean"}`,
          "needs testid": e.hints.needsTestId ? `yes → ${e.hints.suggestedTestId}` : "no",
        },
        e.fragility.score,
      );
    } else if (n.type === "api") {
      const a = n as Extract<GraphNode, { type: "api" }>;
      push(n, { method: a.method, path: a.pathTemplate, "on mount": a.onMount ? "yes" : "no" });
    } else if (n.type === "guard") {
      const g = n as Extract<GraphNode, { type: "guard" }>;
      push(n, { guard: g.guard, permission: g.permission ?? "—" });
    }
  }

  for (const n of nodes) {
    const node = byId.get(n.id);
    if (node?.type !== "element") continue;
    n.parent = idx.get((node as ElementNode).component);

    if (!coverage) continue;
    const hit = coverage.byElement[n.id];
    if (hit) {
      n.cov = hit.origins.includes("runtime") ? 3 : 2;
      n.covBy = hit.sources.slice(0, 6);
    } else n.cov = coverage.blocked.includes(n.id) ? 0 : 1;

    n.detail.coverage =
      n.cov === 3
        ? "covered — confirmed by runtime trace"
        : n.cov === 2
          ? "covered — spec source only (unproven)"
          : n.cov === 1
            ? "NOT COVERED"
            : "excluded — no reliable locator";
    if (n.covBy?.length) n.detail["covered by"] = n.covBy.join(", ");
  }

  const edges = graph.edges
    .map((e) => ({ s: idx.get(e.from), t: idx.get(e.to), y: e.type }))
    .filter((e) => e.s !== undefined && e.t !== undefined);

  const vm = {
    app: appName,
    generated: graph.generatedAt,
    stats: graph.stats,
    coverage: coverage ? coverage.summary : null,
    nodes,
    edges,
  };
  // Escape `<` so that a label containing "</script>" cannot break out of the tag.
  const payload = JSON.stringify(vm).replace(/</g, "\\u003c");
  const html = TEMPLATE.replace(/__APP__/g, appName).replace("__DATA__", () => payload);

  fs.mkdirSync(outDir, { recursive: true });
  const f = path.join(outDir, "ui-graph.html");
  fs.writeFileSync(f, html, "utf8");
  return f;
}

const TEMPLATE = String.raw`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>UI Interaction Graph — __APP__</title>
<style>
:root{--bg:#0f1420;--panel:#161d2e;--line:#26304a;--fg:#e6ebf5;--dim:#8a97b4;--acc:#4a9eff;
--route:#f0a020;--component:#4a9eff;--element:#38c172;--api:#c77dff;--guard:#ff5d73;}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:13px/1.5 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif;overflow:hidden}
#wrap{display:flex;height:100vh}
#side{width:290px;flex:0 0 290px;background:var(--panel);border-right:1px solid var(--line);display:flex;flex-direction:column;overflow:hidden}
#detail{width:400px;flex:0 0 400px;background:var(--panel);border-left:1px solid var(--line);overflow:auto;padding:14px}
#main{flex:1;position:relative;min-width:0}
canvas{display:block;cursor:grab}
canvas.drag{cursor:grabbing}
h1{font-size:14px;margin:0 0 2px;letter-spacing:.02em}
h2{font-size:11px;text-transform:uppercase;letter-spacing:.09em;color:var(--dim);margin:16px 0 7px}
.pad{padding:14px}
input[type=search]{width:100%;padding:7px 9px;background:#0d1220;border:1px solid var(--line);border-radius:6px;color:var(--fg);font:inherit}
input[type=search]:focus{outline:none;border-color:var(--acc)}
label.chk{display:flex;align-items:center;gap:7px;padding:3px 0;cursor:pointer;color:var(--dim)}
label.chk:hover{color:var(--fg)}
.legend{display:flex;align-items:center;gap:7px;padding:2px 0;color:var(--dim)}
.dot{width:9px;height:9px;border-radius:50%;flex:0 0 9px}
#stats{font-size:11px;color:var(--dim);line-height:1.7}
#stats b{color:var(--fg);font-weight:600}
#results{overflow:auto;flex:1;border-top:1px solid var(--line);margin-top:10px}
.row{padding:7px 14px;border-bottom:1px solid #1d2436;cursor:pointer}
.row:hover{background:#1c2439}
.row .n{color:var(--fg)}
.row .f{color:var(--dim);font-size:11px;font-family:ui-monospace,SFMono-Regular,Consolas,monospace}
.badge{display:inline-block;padding:1px 6px;border-radius:9px;font-size:10px;font-weight:600;margin-left:5px}
.b-hi{background:#40151d;color:#ff8095}.b-md{background:#3a2f12;color:#f0c060}.b-ok{background:#12331f;color:#5fd68a}
kbd{background:#0d1220;border:1px solid var(--line);border-radius:4px;padding:1px 5px;font-size:11px}
#detail h3{margin:0 0 3px;font-size:15px}
#detail .src{font-family:ui-monospace,Consolas,monospace;font-size:11px;color:var(--dim);margin-bottom:12px;word-break:break-all}
dl{margin:0;display:grid;grid-template-columns:120px 1fr;gap:5px 10px;align-items:start}
dt{color:var(--dim);font-size:11px;text-transform:uppercase;letter-spacing:.04em;padding-top:2px}
dd{margin:0;word-break:break-word}
dd code{background:#0d1220;border:1px solid var(--line);border-radius:4px;padding:1px 5px;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;display:inline-block}
.hint{color:var(--dim);font-size:12px}
#hud{position:absolute;left:12px;bottom:12px;color:var(--dim);font-size:11px;background:rgba(15,20,32,.86);padding:7px 10px;border-radius:7px;border:1px solid var(--line)}
button.act{background:#1d2740;border:1px solid var(--line);color:var(--fg);border-radius:6px;padding:5px 10px;cursor:pointer;font:inherit;margin:2px 4px 2px 0}
button.act:hover{border-color:var(--acc)}
</style></head><body>
<div id="wrap">
  <div id="side">
    <div class="pad">
      <h1>UI Interaction Graph</h1>
      <div id="stats"></div>
      <h2>Search</h2>
      <input type="search" id="q" placeholder="label, file, locator…" autocomplete="off">
      <h2>Colour elements by</h2>
      <div id="modes"></div>
      <h2>Show</h2>
      <div id="filters"></div>
      <h2>Legend</h2>
      <div id="legend"></div>
    </div>
    <div id="results"></div>
  </div>
  <div id="main"><canvas id="cv"></canvas>
    <div id="hud">drag background to pan · wheel to zoom · click a node to inspect · double-click a component to expand its elements</div>
  </div>
  <div id="detail"><p class="hint">Select a node to see everything a Playwright test needs about it.</p></div>
</div>
<script>
const DATA = __DATA__;
const COLORS={route:'#f0a020',component:'#4a9eff',element:'#38c172',api:'#c77dff',guard:'#ff5d73',app:'#8a97b4'};
const EDGE_COLORS={ROUTE_RENDERS:'#f0a020',RENDERS:'#33415e',CONTAINS:'#2a3348',OPENS:'#ff5d73',TRIGGERS:'#c77dff',FETCHES_ON_MOUNT:'#7a4fa3',NAVIGATES_TO:'#f0a020',GUARDED_BY:'#ff5d73'};
const N=DATA.nodes, E=DATA.edges;
const adjacency=new Map();
for(const e of E){(adjacency.get(e.s)??adjacency.set(e.s,[]).get(e.s)).push(e);(adjacency.get(e.t)??adjacency.set(e.t,[]).get(e.t)).push(e);}

// ---- state
const expanded=new Set();           // component indices whose elements are shown
const show={route:true,component:true,element:false,api:true,guard:true};
const HAS_COV=!!DATA.coverage;
let onlyRisky=false, onlyUncovered=false, selected=null, query='';
let mode=HAS_COV?'coverage':'fragility';
const COV_COLORS=['#55617e','#ff5d73','#c9d14a','#38c172'];  // blocked, uncovered, static, runtime

// ---- layout state
for(const n of N){n.x=(Math.random()-.5)*900;n.y=(Math.random()-.5)*700;n.vx=0;n.vy=0;}
let visible=[], visibleEdges=[], alpha=1;
let cam={x:0,y:0,k:.85};

function fragColor(f){ if(f==null)return COLORS.element;
  if(f>=45)return '#ff5d73'; if(f>=20)return '#f0a020'; if(f>0)return '#c9d14a'; return '#38c172';}

/** Element colour depends on the active mode; other node types never change. */
function elColor(n){
  if(mode==='type')return COLORS.element;
  if(mode==='coverage')return n.cov==null?COLORS.element:COV_COLORS[n.cov];
  return fragColor(n.frag);
}

function isVisible(n){
  if(!show[n.t])return false;
  if(n.t==='element'){ if(!expanded.has(n.parent))return false;
    if(onlyRisky&&(n.frag??0)<20)return false;
    if(onlyUncovered&&n.cov!==1)return false; }
  return true;
}
function recompute(){
  visible=N.filter(isVisible);
  const set=new Set(visible.map(n=>n.i));
  visibleEdges=E.filter(e=>set.has(e.s)&&set.has(e.t));
  alpha=.9;
}

// ---- force layout (Fruchterman-Reingold, visible nodes only)
function tick(){
  const n=visible.length; if(!n)return;
  const k=Math.sqrt((1100*900)/n);
  for(const a of visible){a.fx=0;a.fy=0;}
  for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
    const a=visible[i],b=visible[j];
    let dx=a.x-b.x,dy=a.y-b.y,d2=dx*dx+dy*dy;
    if(d2<1e-4){dx=Math.random()-.5;dy=Math.random()-.5;d2=1e-4;}
    if(d2>640000)continue;
    const d=Math.sqrt(d2),f=(k*k)/d/d;
    a.fx+=dx*f;a.fy+=dy*f;b.fx-=dx*f;b.fy-=dy*f;
  }
  for(const e of visibleEdges){
    const a=N[e.s],b=N[e.t];
    const dx=a.x-b.x,dy=a.y-b.y,d=Math.hypot(dx,dy)||.01;
    const f=(d*d)/k/28;
    const ux=dx/d*f,uy=dy/d*f;
    a.fx-=ux;a.fy-=uy;b.fx+=ux;b.fy+=uy;
  }
  for(const a of visible){
    a.fx-=a.x*.012; a.fy-=a.y*.012;                 // gravity to centre
    a.vx=(a.vx+a.fx*alpha)*.72; a.vy=(a.vy+a.fy*alpha)*.72;
    const sp=Math.hypot(a.vx,a.vy), max=28;
    if(sp>max){a.vx=a.vx/sp*max;a.vy=a.vy/sp*max;}
    a.x+=a.vx; a.y+=a.vy;
  }
  alpha*=.994; if(alpha<.02)alpha=.02;
}

// ---- rendering
const cv=document.getElementById('cv'),ctx=cv.getContext('2d');
function resize(){const r=cv.parentElement.getBoundingClientRect();
  const dpr=window.devicePixelRatio||1;cv.width=r.width*dpr;cv.height=r.height*dpr;
  cv.style.width=r.width+'px';cv.style.height=r.height+'px';ctx.setTransform(dpr,0,0,dpr,0,0);}
new ResizeObserver(resize).observe(document.getElementById('main'));resize();

function radius(n){return n.t==='route'?9:n.t==='component'?7:n.t==='element'?4.5:5.5;}
function matches(n){ if(!query)return false;
  const q=query.toLowerCase();
  return (n.label||'').toLowerCase().includes(q)||(n.file||'').toLowerCase().includes(q)
    ||JSON.stringify(n.detail).toLowerCase().includes(q); }

function draw(){
  const w=cv.clientWidth,h=cv.clientHeight;
  ctx.clearRect(0,0,w,h);ctx.save();
  ctx.translate(w/2+cam.x,h/2+cam.y);ctx.scale(cam.k,cam.k);

  const near=selected!=null?new Set((adjacency.get(selected)||[]).flatMap(e=>[e.s,e.t])):null;
  for(const e of visibleEdges){
    const a=N[e.s],b=N[e.t];
    const hot=near&&(e.s===selected||e.t===selected);
    ctx.strokeStyle=hot?'#ffffff':(EDGE_COLORS[e.y]||'#2a3348');
    ctx.globalAlpha=hot?.95:(selected!=null?.13:.42);
    ctx.lineWidth=hot?1.9/cam.k:1/cam.k;
    ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
  }
  ctx.globalAlpha=1;
  for(const n of visible){
    const r=radius(n), hit=matches(n);
    const dim=selected!=null&&n.i!==selected&&near&&!near.has(n.i);
    ctx.globalAlpha=dim?.22:1;
    ctx.beginPath();ctx.arc(n.x,n.y,r,0,6.2832);
    ctx.fillStyle=n.t==='element'?elColor(n):COLORS[n.t];ctx.fill();
    if(n.t==='component'&&expanded.has(n.i)){ctx.strokeStyle='#fff';ctx.lineWidth=1.4/cam.k;ctx.stroke();}
    if(hit){ctx.strokeStyle='#fff';ctx.lineWidth=2.4/cam.k;ctx.beginPath();ctx.arc(n.x,n.y,r+3.5,0,6.2832);ctx.stroke();}
    if(n.i===selected){ctx.strokeStyle='#fff';ctx.lineWidth=2.4/cam.k;ctx.beginPath();ctx.arc(n.x,n.y,r+5,0,6.2832);ctx.stroke();}
    if(cam.k>.55&&(n.t==='route'||n.t==='component'||hit||n.i===selected)){
      ctx.globalAlpha=dim?.3:.92;ctx.fillStyle='#e6ebf5';
      ctx.font=(n.t==='route'?'600 ':'')+(11/cam.k>9?11:11)+'px ui-sans-serif,system-ui';
      ctx.fillText(n.label.slice(0,34),n.x+r+4,n.y+3.5);
    }
  }
  ctx.restore();ctx.globalAlpha=1;
}
function loop(){tick();draw();requestAnimationFrame(loop);}

// ---- interaction
let dragging=false,last=null;
cv.addEventListener('mousedown',e=>{dragging=true;last=[e.clientX,e.clientY];cv.classList.add('drag');});
addEventListener('mouseup',()=>{dragging=false;cv.classList.remove('drag');});
addEventListener('mousemove',e=>{if(!dragging)return;cam.x+=e.clientX-last[0];cam.y+=e.clientY-last[1];last=[e.clientX,e.clientY];});
cv.addEventListener('wheel',e=>{e.preventDefault();
  const f=e.deltaY<0?1.12:1/1.12;cam.k=Math.max(.12,Math.min(4,cam.k*f));},{passive:false});
function pick(ev){
  const r=cv.getBoundingClientRect();
  const x=(ev.clientX-r.left-cv.clientWidth/2-cam.x)/cam.k;
  const y=(ev.clientY-r.top-cv.clientHeight/2-cam.y)/cam.k;
  let best=null,bd=1e9;
  for(const n of visible){const d=Math.hypot(n.x-x,n.y-y);if(d<radius(n)+7&&d<bd){bd=d;best=n;}}
  return best;
}
cv.addEventListener('click',e=>{const n=pick(e);selected=n?n.i:null;renderDetail(n);});
cv.addEventListener('dblclick',e=>{const n=pick(e);if(!n)return;
  if(n.t==='component'){expanded.has(n.i)?expanded.delete(n.i):expanded.add(n.i);
    show.element=true;syncFilters();
    for(const c of N)if(c.parent===n.i){c.x=n.x+(Math.random()-.5)*90;c.y=n.y+(Math.random()-.5)*90;}
    recompute();}});

// ---- panels
function renderDetail(n){
  const d=document.getElementById('detail');
  if(!n){d.innerHTML='<p class="hint">Select a node to see everything a Playwright test needs about it.</p>';return;}
  const rows=Object.entries(n.detail).filter(([,v])=>v!=='' && v!=null)
    .map(([k,v])=>{
      const mono=/locator|fallback|renders when|disabled|read-only|calls|preconditions|URL|path/i.test(k);
      const val=String(v);
      return '<dt>'+esc(k)+'</dt><dd>'+(mono?'<code>'+esc(val)+'</code>':esc(val))+'</dd>';}).join('');
  d.innerHTML='<h3>'+esc(n.label)+'</h3><div class="src">'+esc(n.t)+(n.file?' · '+esc(n.file)+':'+n.line:'')+'</div>'
    +(n.t==='component'?'<button class="act" id="exp">'+(expanded.has(n.i)?'Collapse':'Expand')+' elements</button>':'')
    +'<dl>'+rows+'</dl>';
  const b=document.getElementById('exp');
  if(b)b.onclick=()=>{expanded.has(n.i)?expanded.delete(n.i):expanded.add(n.i);show.element=true;syncFilters();recompute();renderDetail(n);};
}
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function renderResults(){
  const box=document.getElementById('results');
  if(!query){box.innerHTML='';return;}
  const hits=N.filter(matches).slice(0,150);
  box.innerHTML=hits.map(n=>{
    const b=n.t==='element'?(n.frag>=45?'<span class="badge b-hi">'+n.frag+'</span>'
      :n.frag>=20?'<span class="badge b-md">'+n.frag+'</span>':'<span class="badge b-ok">'+n.frag+'</span>'):'';
    return '<div class="row" data-i="'+n.i+'"><div class="n">'+esc(n.label.slice(0,52))+b+'</div>'
      +'<div class="f">'+esc(n.t)+(n.file?' · '+esc(n.file)+':'+n.line:'')+'</div></div>';}).join('')
    ||'<div class="row"><span class="f">no matches</span></div>';
  box.querySelectorAll('.row[data-i]').forEach(r=>r.onclick=()=>{
    const n=N[+r.dataset.i];
    if(n.t==='element'&&n.parent!=null){expanded.add(n.parent);show.element=true;syncFilters();recompute();}
    selected=n.i;cam.x=-n.x*cam.k;cam.y=-n.y*cam.k;renderDetail(n);});
}
document.getElementById('q').addEventListener('input',e=>{query=e.target.value.trim();renderResults();});

const FILTERS=[['route','Routes'],['component','Components'],['element','Elements (expanded only)'],['api','API endpoints'],['guard','Guards']];
function syncFilters(){document.querySelectorAll('#filters input[data-k]').forEach(i=>{i.checked=show[i.dataset.k];});}
document.getElementById('filters').innerHTML=
  FILTERS.map(([k,l])=>'<label class="chk"><input type="checkbox" data-k="'+k+'"'+(show[k]?' checked':'')+'>'+l+'</label>').join('')
  +'<label class="chk"><input type="checkbox" id="risky">Only fragile elements (score ≥ 20)</label>'
  +'<div style="margin-top:8px"><button class="act" id="expAll">Expand all</button><button class="act" id="colAll">Collapse all</button></div>';
document.querySelectorAll('#filters input[data-k]').forEach(i=>i.onchange=()=>{show[i.dataset.k]=i.checked;recompute();});
document.getElementById('risky').onchange=e=>{onlyRisky=e.target.checked;recompute();};
document.getElementById('expAll').onclick=()=>{for(const n of N)if(n.t==='component')expanded.add(n.i);show.element=true;syncFilters();recompute();};
document.getElementById('colAll').onclick=()=>{expanded.clear();recompute();};

const MODES=[['fragility','Locator fragility'],['coverage','E2E coverage'],['type','Node type only']];
document.getElementById('modes').innerHTML=MODES.map(([k,l])=>
  '<label class="chk"><input type="radio" name="mode" value="'+k+'"'+(mode===k?' checked':'')
  +(k==='coverage'&&!HAS_COV?' disabled':'')+'>'+l
  +(k==='coverage'&&!HAS_COV?' <span style="opacity:.6">(run ui:coverage)</span>':'')+'</label>').join('')
  +(HAS_COV?'<label class="chk"><input type="checkbox" id="uncov">Only uncovered elements</label>':'');
document.querySelectorAll('input[name=mode]').forEach(i=>i.onchange=()=>{mode=i.value;legend();});
if(HAS_COV)document.getElementById('uncov').onchange=e=>{onlyUncovered=e.target.checked;recompute();};

function legend(){
  const base=Object.entries({Route:COLORS.route,Component:COLORS.component,API:COLORS.api,Guard:COLORS.guard})
    .map(([l,c])=>'<div class="legend"><span class="dot" style="background:'+c+'"></span>'+l+'</div>').join('');
  let els='';
  if(mode==='fragility')
    els='<div class="legend" style="margin-top:6px"><span class="dot" style="background:#38c172"></span>Element · solid locator</div>'
      +'<div class="legend"><span class="dot" style="background:#c9d14a"></span>Element · usable</div>'
      +'<div class="legend"><span class="dot" style="background:#f0a020"></span>Element · fragile</div>'
      +'<div class="legend"><span class="dot" style="background:#ff5d73"></span>Element · no locator</div>';
  else if(mode==='coverage')
    els='<div class="legend" style="margin-top:6px"><span class="dot" style="background:'+COV_COLORS[3]+'"></span>Covered · runtime proven</div>'
      +'<div class="legend"><span class="dot" style="background:'+COV_COLORS[2]+'"></span>Covered · spec source only</div>'
      +'<div class="legend"><span class="dot" style="background:'+COV_COLORS[1]+'"></span>Not covered</div>'
      +'<div class="legend"><span class="dot" style="background:'+COV_COLORS[0]+'"></span>Excluded · no locator</div>';
  else
    els='<div class="legend" style="margin-top:6px"><span class="dot" style="background:'+COLORS.element+'"></span>Element</div>';
  document.getElementById('legend').innerHTML=base+els;
}
legend();

const s=DATA.stats;
document.getElementById('stats').innerHTML='<b>__APP__</b><br>'
  +'<b>'+s.routes+'</b> routes · <b>'+s.components+'</b> components<br>'
  +'<b>'+s.elements+'</b> interactive elements<br>'
  +'<b>'+s.apis+'</b> endpoints · <b>'+s.guards+'</b> guards'
  +(HAS_COV?'<div style="margin-top:8px;padding-top:8px;border-top:1px solid var(--line)">'
    +Object.entries(DATA.coverage).map(([k,v])=>k+': <b>'+v+'</b>').join('<br>')+'</div>':'');

recompute();loop();
</script></body></html>`;
