const $=id=>document.getElementById(id);
const nf=new Intl.NumberFormat('zh-TW');
const date=value=>value?new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'尚無紀錄';
const stages={no_play:'尚無遊玩進度紀錄',started:'已有魚隻，尚無育成紀錄',training:'已開始育成',trained:'已完成育成，尚無單機參賽',competed:'已有單機參賽',unknown:'既有存檔，階段待觀測'};
const names={session_start:'開始遊玩工作階段',game_loading:'開始載入遊戲',game_ready:'遊戲載入完成',screen_view:'切換畫面',
 starter_received:'領取初始魚',progress_snapshot:'觀測到既有進度',training_start:'開始育成',training_turn:'完成育成回合',
 training_complete:'育成定案完成',fish_acquired:'獲得魚隻',solo_enter:'進入單機比賽',solo_result:'看到單機結算',care_action:'遊戲操作',
 game_error:'操作或技術異常',session_hidden:'分頁轉入背景或離開',session_resume:'回到遊戲分頁',solo_registered:'單機參賽登錄',ranked_registered:'積分賽登錄',player_feedback:'玩家主動回報'};
const screens={entry:'入口',title:'封面',tank:'魚缸',roster:'我的魚',training:'育成',competition:'比賽',battle:'對戰',pier:'碼頭',breeding:'配對',friends:'玩家對戰',settings:'設定',guide:'指南',unknown:'未辨識畫面'};
const errors={load_failed:'遊戲載入失敗',save_failed:'存檔或同步失敗',save_conflict:'雲端存檔版本衝突',login_failed:'登入失敗',care_failed:'照護服務失敗',match_failed:'賽事服務失敗',runtime_error:'執行錯誤',unhandled_error:'未處理的非同步錯誤'};
const results={win:'勝',loss:'敗（含和局）',draw:'和',pending:'尚未結算',entered:'已報名',ready:'待結算',abandoned:'已中斷',invalid:'驗證失敗',unknown:'待確認'};
const cups={intro_1:'初潮盃',intro_2:'溪流盃',intro_3:'白浪盃',cup_e:'新手盃',cup_d:'力鬥盃',cup_c:'疾流盃',cup_b:'磐石盃',cup_a:'迴影盃',cup_s:'至尊盃',cup_final:'深淵王座',other:'其他賽事'};
function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node;}
function metric(label,value){const d=el('div');d.append(el('dt',label),el('dd',value));return d;}
function rate(n,d){return d?`${(100*n/d).toFixed(1)}%（${nf.format(n)} / ${nf.format(d)}）`:'等待完整觀察期';}
function denied(error){return ['42501','PGRST301','PGRST303'].includes(error.code)||error.status===401;}
function failure(error,target,accessLost){if(denied(error))accessLost('管理員權限已失效，請回遊戲重新登入。');else $(target).textContent='資料讀取失敗，請重新整理重試。';}

export function createRetentionAdmin(rpc,accessLost){
 let alive=true,loaded=false,request=0,departureRequest=0,offset=0,query={audience:'players',start_event:'new',lookback_days:30},stage='all';
 const cupLabels={won:'贏過新手盃',seen:'看過力鬥盃賽事卡',entered:'已報名力鬥盃'};
 const cupEmpty={won:'尚無一般玩家贏過新手盃。',seen:'尚未觀測到新手盃得主看到力鬥盃賽事卡。',entered:'尚無新手盃得主報名力鬥盃。'};
 let cupRequest=0,cupStage=null,cupOffset=0;
 function resetCupList(){
  $('cup-player-list').hidden=!cupStage;
  $('cup-player-title').textContent=cupStage?cupLabels[cupStage]+'的玩家':'';
  $('cup-player-status').textContent=cupStage?'正在讀取玩家清單…':'';
  $('cup-player-rows').replaceChildren();
  $('cup-player-table').hidden=$('cup-player-pages').hidden=true;
  for(const key of Object.keys(cupLabels)){
   const button=$('cup-count-'+key);
   button.setAttribute('aria-expanded',String(cupStage===key));
   button.className=cupStage===key?'primary':'secondary';
  }
 }
 function cupRow(player){
  const row=el('tr'),name=el('td'),link=el('a',player.display_name);
  link.href='#players?'+new URLSearchParams({player:player.id,view:'timeline'});name.append(link);
  const win=el('td',player.first_won_at?date(player.first_won_at):'已獲勝，結算時間未留存');
  if(!player.first_won_at&&player.winning_entry_at)win.append(el('small','勝場報名於 '+date(player.winning_entry_at)));
  row.append(name,win,el('td',player.first_seen_at?date(player.first_seen_at):'尚無觀看紀錄'),
   el('td',player.first_entered_at?date(player.first_entered_at):'尚無報名紀錄'));
  return row;
 }
 async function loadCupTransition(){
  const current=++cupRequest;
  resetCupList();
  $('cup-transition-status').textContent='正在讀取盃賽進度…';
  try{
   const r=await rpc('fishduel_admin_cup_transition_players',{stage_filter:cupStage,page_offset:cupOffset});
   if(!alive||current!==cupRequest)return;
   for(const [key,label] of Object.entries(cupLabels)){
    const button=$('cup-count-'+key),count=nf.format(r[key])+' 人';
    button.disabled=false;button.textContent=count;button.setAttribute('aria-label',label+'，'+count+'，查看玩家清單');
   }
   $('cup-transition-status').textContent='賽事卡自 '+date(r.tracking_since)+' 起觀測。已觀測到看卡後報名的有 '+nf.format(r.entered_after_view)+' 人。更早的報名仍計入，當時的看卡情況未知。';
   if(!cupStage)return;
   const total=r[cupStage];
   if(cupOffset&&cupOffset>=total){cupOffset=Math.max(0,Math.ceil(total/20)-1)*20;return loadCupTransition();}
   $('cup-player-status').textContent=total?`第 ${cupOffset+1}–${cupOffset+r.items.length} 位，共 ${nf.format(total)} 位 · 台灣時間`:cupEmpty[cupStage];
   $('cup-player-rows').replaceChildren(...r.items.map(cupRow));
   $('cup-player-table').hidden=!total;$('cup-player-pages').hidden=total<=20;
   $('cup-prev').disabled=cupOffset===0;$('cup-next').disabled=cupOffset+r.items.length>=total;
  }catch(e){
   if(!alive||current!==cupRequest)return;
   $('cup-player-status').textContent='';
   failure(e,'cup-transition-status',accessLost);
  }
 }
 for(const key of Object.keys(cupLabels))$('cup-count-'+key).onclick=()=>{
  cupStage=cupStage===key?null:key;cupOffset=0;void loadCupTransition();
 };
 $('cup-prev').onclick=()=>{cupOffset=Math.max(0,cupOffset-20);void loadCupTransition();};
 $('cup-next').onclick=()=>{cupOffset+=20;void loadCupTransition();};
 async function load(){
  const current=++request;loaded=true;
  for(const id of ['retention-metrics','retention-cohorts','retention-errors','retention-funnel'])$(id).replaceChildren();
  $('retention-status').textContent='正在讀取留存…';$('retention-started').textContent='';
  try{
   const r=await rpc('fishduel_admin_retention',query);if(!alive||current!==request)return;
   $('retention-started').textContent='行為記錄啟用於 '+date(r.started_at)+'。更早的遊玩過程無法回補。';
   const s=r.summary;
   $('retention-metrics').append(metric('所選起點的玩家數',nf.format(s.users)),metric('隔日回訪 D1',rate(s.d1_returned,s.d1_eligible)),metric('第七天回訪 D7',rate(s.d7_returned,s.d7_eligible)));
   for(const c of r.cohorts){const row=el('tr');row.append(el('th',c.day),el('td',nf.format(c.users)),el('td',c.d1===null?'等待觀察':rate(c.d1,c.users)),el('td',c.d7===null?'等待觀察':rate(c.d7,c.users)));$('retention-cohorts').append(row);}
   if(!r.cohorts.length){const row=el('tr'),cell=el('td','尚無符合條件的行為資料；待玩家使用新版後開始累積。');cell.colSpan=4;row.append(cell);$('retention-cohorts').append(row);}
   const funnel=r.funnel||{};
   for(const [key,label] of [['ready','載入完成'],['starter','領到初始魚'],['training','開始育成'],['trained','完成育成'],['solo','首次單機參賽'],['win','首次單機勝利']]){
    const count=funnel[key]??0;const row=el('div',undefined,'funnel-step');row.append(el('span',label),el('strong',`${nf.format(count)} 人`));const bar=el('progress');bar.max=Math.max(1,funnel.ready||0);bar.value=count;bar.setAttribute('aria-label',label);row.append(bar);$('retention-funnel').append(row);
   }
   for(const e of r.errors){const row=el('tr');row.append(el('th',errors[e.code]||'未分類異常'),el('td',e.device),el('td',e.build),el('td',`${nf.format(e.total)} 次／${nf.format(e.players)} 人`));$('retention-errors').append(row);}
   if(!r.errors.length){const row=el('tr'),cell=el('td','所選期間尚未收到異常事件。未收到紀錄不代表沒有發生問題。');cell.colSpan=4;row.append(cell);$('retention-errors').append(row);}
   $('retention-status').textContent=`${query.audience==='guests'?'訪客（依瀏覽器估算）':'一般帳號'} · 最近 ${query.lookback_days} 天 · 更新於 ${date(r.as_of)}`;
  }catch(e){if(alive&&current===request)failure(e,'retention-status',accessLost);}
 }
 async function loadDepartures(){
  const current=++departureRequest,start=offset;
  $('departure-rows').replaceChildren();$('departure-stages').replaceChildren();$('departure-range').textContent='';
  $('departure-status').textContent='正在查詢七天未活動的帳號…';$('departure-prev').disabled=$('departure-next').disabled=true;
  try{
   const r=await rpc('fishduel_admin_departures',{stage_filter:stage,page_offset:start});if(!alive||current!==departureRequest)return;
   if(start&&start>=r.total){offset=Math.max(0,Math.ceil(r.total/20)-1)*20;return loadDepartures();}
   for(const item of r.stages){const button=el('button',`${stages[item.stage]} · ${nf.format(item.players)} 人`,'secondary');button.type='button';button.onclick=()=>{$('departure-stage').value=item.stage;stage=item.stage;offset=0;void loadDepartures();};$('departure-stages').append(button);}
   for(const p of r.items){const row=el('tr'),name=el('td'),link=el('a',p.display_name);link.href='#players?'+new URLSearchParams({player:p.id,view:'timeline'});name.append(link);
    row.append(name,el('td',date(p.last_active_at)),el('td',stages[p.stage]),el('td',`${p.solo_total} 場 · ${p.wins} 勝／${p.losses} 敗`),el('td',p.coverage==='legacy'?'僅有既有紀錄':'已有行為觀測'));$('departure-rows').append(row);}
   $('departure-status').textContent=r.total?`符合篩選 ${nf.format(r.total)} 位。這是待觀察名單，不代表已退坑。`:'沒有符合條件的帳號。';
   $('departure-range').textContent=r.total?`${start+1}–${Math.min(start+20,r.total)} / ${r.total} 位`:'0 位';
   $('departure-prev').disabled=start===0;$('departure-next').disabled=start+20>=r.total;
  }catch(e){if(alive&&current===departureRequest)failure(e,'departure-status',accessLost);}
 }
 $('retention-filters').onsubmit=e=>{e.preventDefault();query={audience:$('retention-audience').value,start_event:$('retention-trigger').value,lookback_days:Number($('retention-days').value)};void load();};
 $('refresh-retention').onclick=()=>{void load();void loadDepartures();void loadCupTransition();};
 $('departure-filter').onsubmit=e=>{e.preventDefault();stage=$('departure-stage').value;offset=0;void loadDepartures();};
 $('departure-prev').onclick=()=>{offset=Math.max(0,offset-20);void loadDepartures();};$('departure-next').onclick=()=>{offset+=20;void loadDepartures();};
 return {
  show(){if(!loaded){void load();void loadDepartures();void loadCupTransition();}},
  dispose(){
   alive=false;++request;++departureRequest;++cupRequest;cupStage=null;resetCupList();
   for(const key of Object.keys(cupLabels)){
    const button=$('cup-count-'+key);button.textContent='讀取中';button.disabled=true;button.removeAttribute('aria-label');
   }
   for(const id of ['retention-metrics','retention-cohorts','retention-errors','retention-funnel','departure-rows','departure-stages','retention-status','retention-started','departure-status','departure-range','cup-transition-status'])$(id).replaceChildren();
  }
 };
}

export function createPlayerTimeline(rpc,accessLost){
 let alive=true,request=0,selected=null,offset=0,category='all',loaded=false;
 function clear(){for(const id of ['timeline-rows','timeline-metrics','timeline-status','timeline-range','timeline-state'])$(id).replaceChildren();$('timeline-prev').disabled=$('timeline-next').disabled=true;}
 async function load(){
  if(!alive||!selected)return;
  const current=++request,id=selected,start=offset;clear();$('timeline-status').textContent='正在讀取玩家時間軸…';
  try{
   const r=await rpc('fishduel_admin_player_timeline',{player_id:id,category,page_offset:start});if(!alive||current!==request||id!==selected)return;
   if(!r){$('timeline-status').textContent='找不到這位玩家。';return;}
   if(start&&start>=r.total){offset=Math.max(0,Math.ceil(r.total/20)-1)*20;return load();}
   loaded=true;const s=r.summary;
   $('timeline-metrics').append(metric('已觀測遊玩次數',nf.format(s.sessions)),metric('前景有效時間（估計）',Math.round(s.active_ms/60000)+' 分鐘'),metric('最後行為紀錄',date(s.last_observed)));
   $('timeline-state').textContent=r.state?`${stages[r.state.stage]} · ${r.state.coverage==='legacy'?'目前只有既有資料，無法還原過程。':'已有新版行為觀測；記錄不能直接證明離開原因。'}`:'此帳號已排除留存與流失統計，既有紀錄仍可查閱。';
   for(const e of r.items){const row=el('tr'),content=el('td'),detail=e.detail||{};content.append(el('strong',names[e.kind]||e.kind));
    const parts=[];
    if(detail.code)parts.push(errors[detail.code]||'異常');if(detail.turn!==undefined)parts.push('第 '+detail.turn+' 回合');
    if(detail.event)parts.push(cups[detail.event]||detail.event);if(detail.fish_id)parts.push('魚隻編號 '+detail.fish_id);
    if(detail.result)parts.push((e.source==='server'?'目前結算狀態：':'結果：')+(results[detail.result]||'待確認'));
    if(detail.fish_count!==undefined)parts.push('魚隻 '+detail.fish_count+' 隻');if(detail.completed_count!==undefined)parts.push('育成完成 '+detail.completed_count+' 隻');
    if(detail.load_ms!==undefined)parts.push('載入 '+(detail.load_ms/1000).toFixed(1)+' 秒');
    if(detail.message)content.append(el('p',detail.message,'feedback-message'));
    if(parts.length)content.append(el('p',parts.join(' · '),'caption'));
    if(e.build)content.append(el('small',e.device+' · '+e.build));
    row.append(el('td',date(e.stamp)),content,el('td',screens[e.screen]||e.screen),el('td',{client:'遊戲觀測',server:'伺服器登錄',feedback:'玩家回報'}[e.source]));$('timeline-rows').append(row);
   }
   $('timeline-status').textContent=r.total?'行為記錄起於 '+date(r.started_at)+'；伺服器賽事可包含更早紀錄。':'尚無此類紀錄。舊遊玩過程無法回補。';
   $('timeline-range').textContent=r.total?`${start+1}–${Math.min(start+20,r.total)} / ${r.total} 筆`:'0 筆';
   $('timeline-prev').disabled=start===0;$('timeline-next').disabled=start+20>=r.total;
  }catch(e){if(alive&&current===request)failure(e,'timeline-status',accessLost);}
 }
 $('timeline-filter').onsubmit=e=>{e.preventDefault();category=$('timeline-category').value;offset=0;void load();};
 $('refresh-timeline').onclick=()=>void load();$('timeline-prev').onclick=()=>{offset=Math.max(0,offset-20);void load();};$('timeline-next').onclick=()=>{offset+=20;void load();};
 return {select(id,visible=false){if(selected!==id){++request;selected=id;offset=0;category='all';loaded=false;$('timeline-filter').reset();clear();}if(visible&&!loaded)void load();},refresh(){if(loaded)void load();},dispose(){alive=false;++request;selected=null;clear();}};
}
