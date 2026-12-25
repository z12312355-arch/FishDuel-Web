const $ = id => document.getElementById(id);
const baseNames = {common_goldfish:"金魚",shark:"鯊魚",sunfish:"翻車魚",swordfish:"劍魚",electric_eel:"電鰻"};
let names=baseNames;
const lanes = ["領先配置","均衡育成","替代流派","新配置"];
const statuses = {weak:"疑似過弱",strong:"未找到克制",watch:"持續觀察",sample:"樣本不足",ok:"已找到克制"};
// Do not round a decisive value (for example 50.049%) onto its threshold.
const pct = n => {
  const edge=[.4,.5,.6].some(x=>n!==x && Math.abs(n-x)<.00051);
  return (n*100).toFixed(edge?3:1)+"%";
};
const num = n => n.toLocaleString("zh-TW");
const stamp = s => new Date(s).toLocaleString("zh-TW",{timeZone:"Asia/Taipei",hour12:false});
const esc = s => String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const table = (heads, rows) => '<div class="scroll"><table><thead><tr>'+heads.map(s=>'<th scope="col">'+esc(s)+'</th>').join("")+
  '</tr></thead><tbody>'+rows.map(r=>'<tr><th scope="row">'+r[0]+'</th>'+r.slice(1).map(c=>'<td>'+c+'</td>').join("")+'</tr>').join("")+'</tbody></table></div>';
// Match FishUltimate.card_name for stored cards and caption-only metrics.
// 瞬影連刺 shares an ID with 幻影三連突 but records a different attack.
const ultimateAliases = new Map([
  ["一線破海","一線斷空"],["零式・破","一線斷空"],["迴旋連刺","幻影三連突"],
  ["雷環絞鎖","萬伏牢籠"],["環身放電","八方電極"],["八方雷殛","八方電極"]
]);
const ultimateName = name => ultimateAliases.get(name) ?? name;
const fields = c => [esc(c.body),esc(c.passive),c.attributes.map(x=>Math.round(x*100)).join(" / "),esc(c.skills.join("、")),esc(ultimateName(c.ultimate))];
const columns = ["體型","被動","屬性","技能","必殺技"];
let client, locked=false, busy=false, data, report, activity;

function options(el, list, active) {
  el.replaceChildren(...list.map(([value,label])=>new Option(label,value,false,value===active)));
}
function drawDuels(d) {
  const btn=$("duel-toggle");
  btn.textContent=d.duels?"暫停互打":"啟用互打";
  btn.onclick=()=>{
    if(confirm((d.duels?"暫停":"啟用")+"陪練互打？真人優先配對設定維持不變。"))
      query("toggle",{scope:"duel",enabled:!d.duels});
  };
  $("duel-info").textContent="本季互打 "+num(d.totals.duel||0)+" 場　·　"+
    (!d.enabled?"積分陪練已暫停":!d.duels?"互打已暫停":"每 "+d.round_minutes+" 分鐘一輪，真人排隊即讓位");
  const roster=d.partners.filter(p=>p.available).map(p=>p.species);
  const rows=d.duel_matrix||[];
  if(!rows.length){
    $("duel-chart").innerHTML="<p>目前尚無已結算的互打戰績。</p>";
    return;
  }
  const percent=x=>pct((x.wins+x.draws/2)/x.games)+" ("+x.games+")";
  $("duel-chart").innerHTML=table(["我方",...roster.map(s=>names[s]),"總勝率"],
    roster.map(s=>{
      const own=rows.filter(x=>x.actor===s);
      const sums=own.reduce((a,b)=>({games:a.games+b.games,wins:a.wins+b.wins,draws:a.draws+b.draws}),{games:0,wins:0,draws:0});
      return [names[s],...roster.map(t=>{
        const x=own.find(v=>v.rival===t);
        return !x?"—":percent(x);
      }),sums.games?"<b>"+percent(sums)+"</b>":"—"];
    }));
}
function live() {
  const d=data;
  drawDuels(d);
  $("policy").textContent="真人優先，等候滿 "+d.delay+" 秒才加入陪練。雙方照常計分、上榜及領獎。";
  $("master").textContent=d.enabled?"暫停全部陪練":"啟用積分陪練";
  $("master").onclick=()=>toggle(!d.enabled);
  const count=d.partners.filter(p=>p.enabled && p.available && !p.busy && p.cards?.length===4).length;
  $("summary").innerHTML=[["配對狀態",d.enabled?"已啟用":"已暫停"],["可出賽選手",d.enabled?count:0],
    ["本季真人對戰",num(d.totals.human)],["本季真人對陪練",num(d.totals.sparring)]]
    .map(([label,value])=>'<div><small>'+label+'</small><strong>'+value+'</strong></div>').join("");
  const opened = new Set([...$("partners").querySelectorAll("details[open]")].map(x=>x.id));
  $("partners").innerHTML=d.partners.map(p=>{
    const id="seat-"+Number(p.slot);
    const status=!p.available?"尚未開放":!p.enabled?"停用":p.busy?"裁判結算中":p.cards?.length!==4?"等待配置":d.enabled?"待命":"總開關已關閉";
    return '<details id="'+id+'" '+(opened.has(id)?"open":"")+'><summary><div class="identity"><b>'+esc(p.name)+'</b><span>'+
      names[p.species]+'</span><span>'+p.rating+' 分</span><span>'+p.wins+' 勝 '+(p.games-p.wins-p.draws)+' 敗 '+p.draws+
      ' 和</span><small>'+status+'</small></div></summary><div class="heading"><p>本季段位點數 '+p.points+'　對戰已領金幣 '+p.earned+
      '　最近出賽 '+(p.played?stamp(p.played):"尚無紀錄")+'</p><button data-seat="'+Number(p.slot)+'">'+(p.enabled?"停用":"啟用")+'此選手</button></div>'+
      (p.cards?.length?table(["配置",...columns,"本配置勝場／場次"],p.cards.map(x=>[lanes[x.lane],...fields(x.card),x.wins+" / "+x.games])):"")+'</details>';
  }).join("");
  $("partners").querySelectorAll("button").forEach(b=>b.onclick=()=>{
    const p=d.partners.find(x=>x.slot===Number(b.dataset.seat));
    toggle(!p.enabled,p);
  });
  $("recent").innerHTML=d.recent.length?table(["時間","類型","陪練選手","配置","對手","陪練結果"],d.recent.map(g=>[
    stamp(g.at),g.duel?"陪練互打":"對戰真人",esc(d.partners.find(x=>x.slot===g.slot)?.name),lanes[g.lane],names[g.opponent]||"其他",{win:"勝",loss:"敗",draw:"和"}[g.outcome]
  ])):"<p>本季尚無已完成的陪練對戰。</p>";
}
function metrics() {
  const group=$("group").value;
  const rows=report.metrics.filter(x=>x.axis===group).sort((a,b)=>b.rate-a.rate);
  $("metric-note").textContent="取自另 "+num(report.samples)+" 場分組模擬。各項傷害為每場平均，多段必殺會分次計中。"+
    (group==="skill"?"每隻魚可計入兩個技能組。":"");
  $("metrics").innerHTML=rows.length?table(["組別","出場","勝率","普攻傷害","必殺施放","必殺命中段數","必殺傷害"],
    rows.map(x=>[esc(group==="ultimate"?ultimateName(x.name):names[x.name]||x.name),x.games,pct(x.rate),x.attack_damage.toFixed(1),x.casts,x.hits,x.ult_damage.toFixed(1)])):"<p>此分組尚無樣本。</p>";
}
function challengeDetails(r,fish) {
  const modern=r.method==="champions-v1";
  if ($("precision")) {
    $("precision").hidden=!r.search;
    const proof=r.precision;
    $("proof-rows").innerHTML=$("proof-cards").innerHTML="";
    $("proof-builds").hidden=!proof;
    $("proof-info").textContent="首輪先建立可重現的配置庫。下輪開始每天挑選新問題，使用獨立種子複驗。";
    if (proof) {
      $("proof-info").textContent=proof.day+"　第 "+Number(proof.series)+" 輪　"+num(proof.games)+" 場。每組每天最多兩題，當批同時涵蓋率目標 95%。以下只適用於當時的配置。";
      const person=x=>names[x.species]+" #"+Number(x.variant);
      const verdict={weak:"上界低於 40%",above:"下界高於 40%",watch:"仍跨過 40%",counter:"有效克制",unconfirmed:"未確認克制"};
      $("proof-rows").innerHTML=table(["驗證項目","受測配置","對手","勝率","區間","場次","結論"],
        proof.questions.map(x=>[x.kind==="overall"?"等權勝率":"克制關係",person(x.subject),
          x.opponents.map(person).join("、"),pct(x.rate),pct(x.low)+"～"+pct(x.high),num(x.games),verdict[x.verdict]]));
      const cards=proof.questions.flatMap(q=>[q.subject,...q.opponents]);
      $("proof-cards").innerHTML=table(["配置","外型",...columns],
        Array.from(new Map(cards.map(x=>[person(x),x])).values(),x=>[person(x),esc(x.look||"—"),...fields(x.card)]));
    }
  }
  if ($("coverage")) $("coverage").innerHTML="";
  if (!$("challenges")) return;
  $("challenges").hidden=!modern;
  if (!modern) return;
  const label=xs=>xs.map(s=>names[s]).join("、")||"無";
  $("selection").textContent="每種魚另育成 "+r.new_variants+" 套新配置，金魚含九種外型組合。保留歷屆優勝和替代養法，依本版規則重新育成。接近 40% 加測的魚有 "+label(r.focus)+"。擴大剋星搜尋的魚有 "+label(r.unresolved)+"。";
  if (r.search && $("coverage")) {
    const f=r.search;
    $("selection").textContent="公式搜尋涵蓋 "+num(f.generated)+" 套既有養法與技能搭配。每魚選 45 套參賽，另保留歷屆優勝。這輪重用 "+num(f.reused)+" 套，另有 "+num(f.unconfirmed)+" 套無法重現，已排除。下表只統計每魚的 45 套。";
    $("coverage").innerHTML=table(["魚種","技能組","含猛衝","被動","必殺技","體型級別","陪練隊","金魚外型","補缺／改良／剋星／遞補"],
      fish.map(s=>{const c=f.coverage[s], a=c.allocation; return [names[s],c.pairs,c.rush,c.passives,c.ultimates,c.sizes,c.teams,c.looks||"—",
        [a.cover,a.evolve,a.counter,a.reserve].map(n=>Number(n||0)).join("／")];}));
  }
  $("incumbents").innerHTML=table(["魚種","歷史編號","複選套數","入選","試打的替代對手","總勝率驗證場次"],
    fish.map(s=>[names[s],r.retained[s].map(v=>"#"+Number(v)).join("、")||"—",r.finalists[s],
      "#"+Number(r.summary[s].variant)+(r.retained[s].includes(r.summary[s].variant)?"（保留）":"（新）"),r.screened[s],num(r.summary[s].games)]));
  $("counterchecks").innerHTML=table(["目標","挑戰者","勝率","95% 區間","場次","結果","外型",...columns],
    fish.flatMap(s=>r.checks[s].map(c=>[names[s],names[c.species]+" #"+Number(c.variant),pct(c.rate),
      pct(c.low)+"～"+pct(c.high),num(c.games),c.counter?"有效克制":"未達門檻",esc(c.look||"—"),...fields(c.card)])));
}
function fixedComparison(r) {
  const f=r.fixed;
  $("fixed").hidden=!f?.anchor;
  if (!f?.anchor) return;
  const eel="electric_eel", common=Object.keys(names).filter(s=>s!==eel);
  const five=r.rules===59, peer=f.anchor;
  const accepted=common.reduce((n,s)=>n+f.shared[s].length,0);
  const source=(five?"四魚":"五魚")+"版第 "+Number(f.peer)+" 輪";
  $("fixed-info").textContent="本輪從"+source+"的 16 套候選中重現 "+accepted+" 套，其中 "+Number(f.added)+" 套新加入。兩版各自選出最強配置，勝率分開計算。";
  $("shared-ids").innerHTML=table(["魚種","對照版 → 本版"],common.map(s=>[names[s],
    f.shared[s].map(([a,b])=>"#"+Number(a)+" → #"+Number(b)).join("　")||"—"]));
  $("fixed-cards").innerHTML=$("fixed-rows").innerHTML="";
  if (!f.games) {
    $("fixed-note").textContent="未能完整重現對照版的四種主配置，本輪略過固定比較。";
    return;
  }
  $("sample").textContent+="　·　固定比較 "+num(f.games)+" 場";
  $("fixed-info").textContent+=" 下表鎖定該輪的四種主配置，兩版用相同種子交換位置重測。電鰻採五魚版當輪主配置。";
  const rates=new Map();
  for (const p of f.pairs) {
    rates.set(p.a+"/"+p.b,p.rate);
    rates.set(p.b+"/"+p.a,1-p.rate);
  }
  const here=(s,t)=>rates.get(s+"/"+t), there=(s,t)=>peer.matrix[s][t].rate;
  const fourRate=five?there:here, fiveRate=five?here:there;
  const mean=(s,get)=>common.filter(t=>s!==t).reduce((n,t)=>n+get(s,t),0)/3;
  const points=d=>{const n=Math.round(d*1000)/10;return (n>0?"+":"")+n.toFixed(1);};
  $("fixed-rows").innerHTML=table(["魚種","四魚版","五魚版只算原對手","對電鰻","五魚版全部","加入電鰻後（百分點）"],common.map(s=>{
    const original=mean(s,fourRate), same=mean(s,fiveRate), vsEel=fiveRate(s,eel);
    const all=(3*same+vsEel)/4;
    return [names[s],pct(original),pct(same),pct(vsEel),pct(all),"<strong>"+points(all-same)+"</strong>"];
  }));
  $("fixed-note").textContent="前兩欄勝率各取原有三個對手的平均。最後一欄是五魚版加入電鰻前後的差值。這些比較僅供分析，不併入上方勝率。";
  $("fixed-cards").innerHTML=table(["魚種","配置編號","身形與尾鰭",...columns],[...common,eel].map(s=>{
    const x=s===eel && five?r.summary[s]:peer.summary[s];
    return [names[s],"#"+Number(x.variant),esc(x.look||"—"),...fields(x.card)];
  }));
}
function rateComparison(r,fish,history) {
  const panel=$("rate-panel");
  if (!panel) return;
  panel.hidden=true;
  $("round-details").open=$("record-details").open=false;
  $("round-rows").replaceChildren();
  $("record-cards").replaceChildren();
  if (r.method!=="champions-v1" || ![58,59,60].includes(r.rules) ||
      (r.rules===60 && (r.ed!=="trial-c" || fish.length!==6 || !fish.includes(r.trial?.id)))) return;
  const historical=$("day").value || (r.rules===58 && data.unlocked) || (r.rules!==60 && data.puffer_open);
  const valid=x=>Number.isFinite(x) && x>=0 && x<=1;
  const rounds=Array.isArray(history)?history.slice(0,10):[];
  // A missing round cannot silently become a zero or an average over a different cohort.
  const ready=rounds[0]?.series===r.series && rounds.every((row,i)=>
    (!i || row.series<rounds[i-1].series) && fish.every(s=>{
      const x=row.scores?.[s];
      return x && valid(x.rate) && Number.isInteger(x.games) && x.games>0 &&
        Number.isInteger(x.variant) && (i>0 || (x.rate===r.summary[s].rate && x.variant===r.summary[s].variant));
    }));
  const bench=r.benchmark;
  const repeats=ready && bench?.version===1 && bench.series===r.series &&
    typeof bench.signature==="string" && rounds[0].fixed?.signature===bench.signature &&
    fish.every(s=>bench.lineup?.[s]?.card?.species===s && bench.lineup[s].series<r.series)
    ?rounds.filter(row=>row.fixed?.signature===bench.signature):[];
  const verified=repeats.length>0 && repeats.every(({fixed:f})=>
    Number.isInteger(f.per_species) && f.per_species>0 &&
    fish.every(s=>Number.isInteger(f.half_points?.[s]) && valid(f.half_points[s]/(2*f.per_species))) &&
    fish.reduce((total,s)=>total+f.half_points[s],0)===fish.length*f.per_species);
  const sum=(rows,get)=>rows.reduce((a,x)=>a+get(x),0);
  const count=verified?sum(repeats,x=>x.fixed.per_species):0;
  const cell=(rate,games)=>'<td><strong>'+pct(rate)+'</strong><small>'+num(games)+' 場</small></td>';
  const missing='<td class="empty">'+(historical?'無紀錄':'待複驗')+'</td>';
  const heads=['魚種',historical?'所選輪次':'最新一輪','近 10 輪平均','固定複驗'];
  $("rate-basis").textContent="第 "+Number(r.series)+" 輪"+(ready?"　已納入 "+rounds.length+" / 10 輪":"");
  $("rate-info").textContent=ready?"本輪與平均採用各輪選出的最強配置。"+(rounds.length<10?"同版同規則未滿 10 輪，按已有的 "+rounds.length+" 輪等權平均。":"最近 10 輪等權平均。"):"本輪資料可用，尚無可核對的歷史輪次。";
  $("rate-grid").innerHTML='<table aria-label="各魚種勝率比較"><thead><tr>'+heads.map(h=>'<th scope="col">'+h+'</th>').join('')+
    '</tr></thead><tbody>'+fish.map(s=>{
      const c=r.summary[s];
      return '<tr><th scope="row">'+names[s]+'</th>'+cell(c.rate,c.games)+
        (ready?cell(sum(rounds,row=>row.scores[s].rate)/rounds.length,sum(rounds,row=>row.scores[s].games)):'<td class="empty">—</td>')+
        (verified?cell(sum(repeats,row=>row.fixed.half_points[s])/(2*count),count):missing)+'</tr>';
    }).join('')+'</tbody></table>';
  $("rate-note").textContent=verified?
    "固定複驗用歷代最強配置互打，換新種子並交換左右。近 "+rounds.length+" 輪中，有 "+repeats.length+" 輪使用相同的整組配置。每種魚共 "+num(count)+" 場，另計。":
    historical?"這期報表沒有完整的固定複驗紀錄。":"固定複驗由歷代最強配置互打。等待同一輪的完整結果，不以原勝率代替。";
  $("record-details").hidden=!verified;
  if (verified) {
    $("record-cards").innerHTML=fish.map(s=>{
      const x=bench.lineup[s], c=x.card;
      const [body,passive,stats,skills,ultimate]=fields(c);
      return '<article><div class="heading"><b>'+names[s]+' #'+Number(x.variant)+'</b><strong>本輪複驗 '+pct(bench.half_points[s]/(2*bench.per_species))+'</strong></div>'+
        '<span>原紀錄　第 '+Number(x.series)+' 輪　'+pct(x.rate)+'</span><div>'+[body,x.look?esc(x.look):'',passive].filter(Boolean).join(' · ')+'</div>'+
        '<div>'+skills+' · '+ultimate+'</div><span>力量 / 耐久 / 機動 / 必殺　'+stats+'</span></article>';
    }).join('');
  }
  $("round-details").hidden=!ready;
  if (ready) $("round-rows").innerHTML=table(['輪次',...fish.map(s=>names[s])],rounds.map(row=>
    ['第 '+Number(row.series)+' 輪',...fish.map(s=>pct(row.scores[s].rate)+'<small>#'+Number(row.scores[s].variant)+'</small>')]));
  panel.hidden=false;
}
function display() {
  const selected=data.reports.find(x=>x.edition===$("edition").value);
  report=selected?.data;
  $("report").hidden=!report;
  if (!report) { $("sample").textContent="目前沒有這個日期以前的模擬報表。";return; }
  const r=report;
  names=baseNames;
  if (r.rules===60 && r.ed==='trial-c' && /^[a-z][a-z_]{1,39}$/.test(r.trial?.id) &&
      /^[\u3400-\u9fff]{1,12}$/.test(r.trial?.label) && Object.hasOwn(r.summary,r.trial.id)) {
    names={...baseNames,[r.trial.id]:r.trial.label};
  }
  const fish=Object.keys(names).filter(s=>r.summary[s]);
  const modern=r.method==="champions-v1";
  rateComparison(r,fish,selected.rate_window);
  challengeDetails(r,fish);
  const last=activity?.jobs.find(x=>x.rules===r.rules);
  $("activity").hidden=!activity;
  if (activity) {
    const delayed=last && Date.now()-Date.parse(last.created)>3*3600*1000;
    $("activity").className=(!activity.enabled || delayed)?"watch":"ok";
    $("activity").textContent=(!activity.enabled?"背景測試已暫停":delayed?"超過三小時未更新":"伺服器背景測試")+
      (last?"　最近完成 "+stamp(last.created)+"　新增 "+num(last.simulated)+" 場，沿用 "+num(last.reused)+" 場":"　等待首次執行");
  }
  if (modern) {
    const stale=!$("day").value && Date.now()-Date.parse(r.as_of)>3*3600*1000;
    $("activity").hidden=false;
    $("activity").className=(stale||activity?.enabled===false)?"watch":"ok";
    $("activity").textContent=(activity?.enabled===false?"背景測試暫停":stale?"完整結果超過 3 小時未更新":"連續冠軍挑戰")+(r.search?"　公式搜尋":"")+"　第 "+Number(r.series)+" 輪　完成於 "+stamp(r.as_of);
    $("sample").textContent=num(r.builds)+" 組候選　·　共 "+num(r.new)+" 場　·　主配置驗證 "+num(r.matches)+" 場　·　替代剋星驗證 "+num(r.verification)+" 場";
  } else $("sample").textContent=stamp(r.as_of)+" 更新　·　"+r.builds+" 組候選　·　"+num(r.matches)+" 場交叉對戰　·　累積快取 "+
    num(r.cached)+" 場　·　"+(r.reviewed?"含每週克制複驗":"每日初篩");
  if (data.unlocked && (r.rules===58 || r.fixed)) {
    $("activity").hidden=false;
    $("activity").className="";
    $("activity").textContent=(r.rules===58?"四魚已停止測試":"跨版本比較已停止")+"　歷史報表"+
      (modern?"　第 "+Number(r.series)+" 輪":"")+"　完成於 "+stamp(r.as_of);
  }
  $("matrix").innerHTML=table(["我方",...fish.map(s=>names[s])],fish.map(s=>[names[s],...fish.map(t=>{
    if (s===t) return "—";
    const p=r.matrix[s][t].rate;
    return '<button class="'+(r.matrix[s][t].counter?"win":r.matrix[t][s].counter?"loss":"")+'" data-a="'+s+'" data-b="'+t+'" aria-label="'+names[s]+" 對 "+names[t]+" "+pct(p)+'">'+pct(p)+'</button>';
  })]));
  const cells=$("matrix").querySelectorAll("button");
  cells.forEach(b=>b.onclick=()=>{
    const {a,b:t}=b.dataset,m=r.matrix[a][t];
    cells.forEach(c=>c.setAttribute("aria-pressed",String(b===c)));
    $("cell").textContent=names[a]+" 對 "+names[t]+"　"+pct(m.rate)+"　共 "+num(m.games)+" 場，估計區間 "+pct(m.low)+" 至 "+pct(m.high);
  });
  cells[0]?.click();
  $("warnings").innerHTML=fish.map(s=>{
    const x=r.summary[s];
    const counters=r.counters[s].map(c=>names[c.species]+(modern?" #"+Number(c.variant):"")+" "+pct(c.rate)+(r.summary[c.species].variant!==c.variant?"（替代配置）":""));
    return '<div class="row"><strong>'+names[s]+'　'+pct(x.rate)+'</strong><span class="'+esc(x.status)+'">'+
      (x.below40 && x.status!=="weak"?"低於 40%，待複驗":statuses[x.status])+'</span><p>估計區間 '+pct(x.low)+'～'+pct(x.high)+'　'+num(x.games)+' 場</p><p>'+
      (counters.length?"克制者　"+counters.join("、"):"尚無符合判準的對手")+'</p></div>';
  }).join("");
  $("builds").innerHTML=table(["魚種","綜合勝率","身形與尾鰭",...columns],fish.map(s=>{
    const x=r.summary[s];
    return [names[s],"<strong>"+pct(x.rate)+"</strong>",esc(x.look||"—"),...fields(x.card)];
  }));
  if (r.extra) $("sample").textContent+="　·　當輪每日複驗 "+num(r.extra)+" 場";
  fixedComparison(r);
  metrics();
}
function streamProgress(health, unlocked) {
  const box=$("streams");
  box.replaceChildren();
  for (const item of health?.streams ?? []) {
    if (item.rules!==59 && item.rules!==60 && (item.rules!==58 || unlocked)) continue;
    const line=document.createElement("p");
    const name=item.rules===60?"六魚 C（獨立測試）":item.rules===58?"四魚":"五魚";
    const state=!health.enabled?"已暫停":item.running?"第 "+item.running+" 輪測試中":"等待下一輪";
    const last=item.last_completed?"上次完成第 "+item.last_series+" 輪（"+stamp(item.last_completed)+"）":"本版尚未完成整輪";
    const warning=item.failures>=2;
    line.className=warning?"watch":"";
    line.textContent=name+"　"+state+(warning?"　連續 "+item.failures+" 次未完成":"")+"　"+last;
    box.append(line);
  }
  box.hidden=!box.childElementCount;
}
function render(d) {
  data=d;
  streamProgress(activity,d.unlocked);
  const current=d.puffer_open?"0.7.0":d.unlocked?"0.6.0":"0.5.6";
  const selected=$("edition").value||(d.puffer_open?"trial-c":current);
  options($("edition"),d.reports.map(x=>[x.edition,x.edition==="trial-c"?"六魚 C（僅測試）":"v"+x.edition+
    (x.edition===current?" 現行":(d.puffer_open && x.data.rules===59) || (d.unlocked && x.data.rules===58)?" 歷史":"")]),selected);
  options($("day"),[["","最新"],...Array.from(new Set(d.history.map(x=>x.day)),day=>[day,day])],$("day").value);
  $("edition").onchange=display;
  $("group").onchange=metrics;
  if (!$("live").hidden) live();
  display();
  $("workspace").hidden=false;
}
function stop(msg) {
  locked=true;
  data=report=null;
  $("workspace").replaceChildren();
  $("workspace").hidden=true;
  $("message").textContent=msg;
}
function toggle(enabled,p) {
  if (!confirm((enabled?"啟用":"暫停")+(p?p.name:"全部積分陪練")+"？已開始的對戰仍照常結算。")) return;
  query("toggle",p?{enabled,slot:p.slot}:{enabled});
}
async function query(op="read",args={}) {
  if (busy || locked) return;
  busy=true;
  $("workspace").inert=true;
  $("message").textContent="正在讀取…";
  try {
    if ($("day").value) args.day=$("day").value;
    const {data:d,error}=await client.rpc("fishduel_ranked_lab",{op,args}).abortSignal(AbortSignal.timeout(15000));
    if (locked) return;
    if (error) throw error;
    const health=await client.rpc("fishduel_lab_activity",{}).abortSignal(AbortSignal.timeout(10000));
    if (locked) return;
    activity=health.error?null:health.data;
    render(d);
    $("message").textContent="";
  } catch(err) {
    if (err.code==="42501") stop("這個帳號沒有管理權限。");
    else if (!locked) {
      $("workspace").hidden=true;
      $("message").textContent="無法確認最新狀態，請重新整理後再操作。";
    }
  } finally { busy=false;$("workspace").inert=false; }
}
async function init() {
  $("refresh").onclick=()=>location.reload();
  try {
    const config=await (await fetch("./cloud-config.json",{cache:"no-store"})).json();
    const {createClient}=await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.95.3/+esm");
    client=createClient(config.url,config.key,{auth:{flowType:"pkce",storageKey:"fishduel-google-session",detectSessionInUrl:false}});
    const {data:{session}}=await client.auth.getSession();
    if (!session || session.user.is_anonymous) return stop("請先回遊戲使用管理員的 Google 帳號登入。");
    client.auth.onAuthStateChange((event,next)=>{
      if (event==="SIGNED_OUT" || next?.user.id!==session.user.id) stop("登入狀態已變更，請重新登入。");
    });
    $("day").onchange=()=>query();
    await query();
  } catch {stop("登入服務暫時無法連線。");}
}
init();
