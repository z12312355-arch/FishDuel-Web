// Bounded, best-effort observations. No game data is written by this module.
const kinds = new Set(['session_start','game_loading','game_ready','screen_view','active','starter_received',
  'progress_snapshot','training_start','training_turn','training_complete','fish_acquired','solo_enter','solo_result',
  'care_action','game_error','session_hidden','session_resume']);
const screens = new Set(['entry','title','tank','roster','training','competition','battle','pier','breeding','friends','settings','guide','unknown']);
const codes = new Set(['load_failed','save_failed','save_conflict','login_failed','care_failed','match_failed','runtime_error','unhandled_error']);
const cups = new Set(['intro_1','intro_2','intro_3','cup_e','cup_d','cup_c','cup_b','cup_a','cup_s','cup_final']);
export function cleanDetail(input = {}) {
  const out = {};
  for (const key of ['fresh','completed','started']) if(typeof input[key] === 'boolean') out[key] = input[key];
  for (const key of ['turn','fish_count','completed_count','active_ms','load_ms']) {
    if(Number.isFinite(input[key])) out[key] = Math.max(0,Math.min(key==='load_ms'?600000:key==='active_ms'?60000:10000,Math.floor(input[key])));
  }
  if(typeof input.fish_id==='string' && /^[A-Za-z0-9_-]{1,80}$/.test(input.fish_id)) out.fish_id=input.fish_id;
  if(typeof input.event==='string') out.event=cups.has(input.event)?input.event:'other';
  if(['win','loss','draw','pending'].includes(input.result)) out.result=input.result;
  if(codes.has(input.code)) out.code=input.code;
  return out;
}
export function createTelemetry({send,now=Date.now,uuid=()=>crypto.randomUUID(),build='unknown',device='unknown',enabled=true}) {
  let queue=[],pending=false,stopped=!enabled,screen='entry',session=uuid(),lastEvent=now(),lastTick=now(),lastInput=now(),ready=false;
  const dedupe=new Map();
  function record(kind,input={}) {
    if(stopped || !kinds.has(kind)) return;
    if(typeof input==='string') {try{input=JSON.parse(input);}catch{return;}}
    if(!input || typeof input!=='object') return;
    const time=now();
    if(time-lastEvent>30*60*1000) {session=uuid();dedupe.clear();}
    lastEvent=time;
    if(kind==='screen_view') {
      const next=screens.has(input.screen)?input.screen:'unknown';
      // A cup card can appear while the player stays on the competition screen.
      if(next===screen && !(next==='competition' && input.event==='cup_d')) return;
      screen=next;
    }
    const detail=cleanDetail(input);
    if(kind==='game_ready') {if(ready)return;ready=true;}
    const stamp=kind+':'+JSON.stringify(detail);
    if(kind==='game_error' && time-(dedupe.get(stamp) ?? -Infinity)<30000) return;
    if(kind==='game_error') dedupe.set(stamp,time);
    queue=queue.filter(e=>time-Date.parse(e.at)<9*60*1000);
    if(queue.length>=100) queue.shift();
    queue.push({id:uuid(),session,at:new Date(time).toISOString(),kind,screen,build,device,detail});
  }
  async function flush(keepalive=false) {
    if(stopped || pending || !queue.length) return;
    const batch=queue.slice(0,20);pending=true;
    try {
      const result=await send(batch,keepalive);
      if(result?.excluded) {stop();return;}
      const ids=new Set(batch.map(e=>e.id));queue=queue.filter(e=>!ids.has(e.id));
    } catch { /* A failed analytics request never affects the game. */ }
    finally {pending=false;}
  }
  function stop(){stopped=true;queue=[];}
  function input(){lastInput=now();}
  function tick(visible=true){
    const time=now(),elapsed=Math.max(0,Math.min(10000,time-lastTick));lastTick=time;
    if(visible && ready && (screen==='battle' || time-lastInput<60000)) record('active',{active_ms:elapsed});
  }
  function visibility(visible){lastTick=now();if(visible){lastInput=now();record('session_resume');}else record('session_hidden');}
  return {record,flush,stop,input,tick,visibility};
}

export function installTelemetry({send,identity,build,fresh,excluded=false,loadingStartedAt=performance.now()}) {
  const device=/iPad|Tablet/.test(navigator.userAgent)?'tablet':/Mobi|Android/.test(navigator.userAgent)?'mobile':'desktop';
  const tracker=createTelemetry({send:(batch,keepalive)=>send(batch,identity,keepalive),build,device,
    enabled:!excluded && !navigator.webdriver});
  const started=loadingStartedAt;
  const observe=(kind,detail={})=>{
    if(typeof detail==='string') {try{detail=JSON.parse(detail);}catch{return;}}
    if(kind==='game_ready') detail={...detail,fresh,load_ms:Math.round(performance.now()-started)};
    if(document.hidden && !['game_error','session_hidden'].includes(kind)) return;
    tracker.record(kind,detail);
  };
  const onInput=()=>tracker.input();
  for(const kind of ['pointerdown','keydown','touchstart']) document.addEventListener(kind,onInput,{passive:true});
  const visibility=()=>{tracker.visibility(!document.hidden);void tracker.flush(document.hidden);};
  document.addEventListener('visibilitychange',visibility);
  const pagehide=()=>{tracker.record('session_hidden');void tracker.flush(true);};
  window.addEventListener('pagehide',pagehide);
  const error=()=>observe('game_error',{code:'runtime_error'});
  const rejection=()=>observe('game_error',{code:'unhandled_error'});
  window.addEventListener('error',error);window.addEventListener('unhandledrejection',rejection);
  const timer=setInterval(()=>{tracker.tick(!document.hidden);void tracker.flush();},5000);
  tracker.record('session_start');tracker.record('game_loading');void tracker.flush();
  return {record:observe,stop(){tracker.stop();clearInterval(timer);
    for(const kind of ['pointerdown','keydown','touchstart'])document.removeEventListener(kind,onInput);
    document.removeEventListener('visibilitychange',visibility);window.removeEventListener('pagehide',pagehide);
    window.removeEventListener('error',error);window.removeEventListener('unhandledrejection',rejection);
  }};
}
