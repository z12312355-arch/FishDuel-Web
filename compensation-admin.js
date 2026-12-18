import {friendCode} from "./player-admin.js";
const field = id => document.getElementById("mail-" + id);
const number = n => n.toLocaleString("zh-TW");
const taipei = value => new Date(value).toLocaleString("zh-TW", {timeZone:"Asia/Taipei", hour12:false});
const localDay = () => new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Taipei"}).format(new Date());
const scopes = {
  all:"全體一般玩家", selected:"指定玩家", trained:"曾完成育成的玩家", before:"已有存檔",
};
const hints = {
  selected:"搜尋後可逐一加入多位玩家。",
  all:"包含尚未建立雲端存檔的一般帳號。進入魚缸後即可查看信件。",
  trained:"限有雲端存檔且有完成育成、參賽或使用育成道具紀錄的玩家。",
  before:"舊存檔以最早可核對的遊玩時間估算，缺少早期紀錄的玩家可能未列入。",
};
const errors = {
  mail_duplicate:"這個批次已寄過。請查看寄送紀錄，若是另一批請更換批次名稱。",
  mail_invalid:"請核對收件人、信件、截止時間與附件，截止時間不能晚於現在。",
  mail_expired:"預覽已失效，請返回編輯並重新預覽。",
  mail_selection_changed:"收件名單有變動，尚未寄出。請重新選擇並預覽。",
};
function node(tag, text, cls) {
  const el=document.createElement(tag);
  if (text !== undefined) el.textContent=text;
  if (cls) el.className=cls;
  return el;
}
function person(p) {
  return (p.display_name || p.name || "未命名玩家") + " · " + (friendCode(p.friend_id) || "UUID " + p.id.slice(0,8));
}
function group(scope, cutoff) {
  if (scope==="before") return taipei(cutoff)+" 前已有存檔";
  return scopes[scope] || "歷史寄送";
}
const gifts = [["coins","金幣"],["retrain","重練券"],["ultimates","必殺技自選券"]];
function rewards(data, multiplier=1) {
  return gifts.filter(([key])=>data[key]>0).map(([key,label])=>
    [key,label+" × "+number(data[key]*multiplier)]);
}
function button(text,action) {
  const b=node("button",text);
  b.type="button";
  b.addEventListener("click",action);
  return b;
}

export function createCompensationAdmin(rpc, closeAccess) {
  const form=field("editor"), dialog=field("check"), chosen=new Map();
  let alive=true, visible=false, sending=false, draft=null;
  let searchRequest=0, historyRequest=0, previewRequest=0, offset=0;
  function fail(error, destination, fallback) {
    if (!alive) return;
    if (["42501","PGRST301","PGRST303"].includes(error?.code)) {
      closeAccess("管理員權限已失效，請回遊戲重新登入。");
      return;
    }
    field(destination).textContent=errors[error?.message] || fallback;
  }
  function notice(message="", success=false) {
    field("status").classList.toggle("success",success);
    field("status").textContent=message;
  }
  function quantity(key) {
    const input=field(key);
    return input.value==="" ? 0 : input.valueAsNumber;
  }
  function values() {
    const title=field("title").value.trim();
    return {
      campaign:field("batch").value.trim() || localDay()+" "+title.slice(0,88),
      title, body:field("body").value.trim(),
      credit:quantity("coins"), tickets:quantity("retrain"),
      choices:quantity("ultimate"), scope:field("scope").value,
      selected_ids:field("scope").value==="selected" ? [...chosen.keys()] : [],
      before_time:field("scope").value==="before" && field("cutoff").value ?
        field("cutoff").value+"+08:00" : null,
    };
  }
  function proof() {
    const v=values();
    field("proof-title").textContent=v.title || "信件標題";
    field("proof-body").textContent=v.body || "填寫後可在這裡看到信件內容。";
    const rows=rewards({coins:v.credit,retrain:v.tickets,ultimates:v.choices});
    field("kind").textContent=rows.length ? "附獎勵" : "純通知";
    field("proof-action").textContent=rows.length ? "領取獎勵" : "標為已讀";
    field("proof-gifts").hidden=!rows.length;
    field("proof-gifts").replaceChildren(...rows.map(([key,text])=>node("div",text,"mail-gift "+key)));
    field("batch-name").textContent="批次名稱　"+(v.title || field("batch").value.trim() ? v.campaign : "依日期與標題自動產生");
  }
  function clearResults() {
    ++searchRequest;
    field("matches").replaceChildren();
    field("search-status").textContent="";
    field("find").disabled=false;
  }
  function selection() {
    const scope=field("scope").value;
    field("pick").hidden=scope!=="selected";
    field("before").hidden=scope!=="before";
    field("cutoff").disabled=scope!=="before";
    field("cutoff").required=scope==="before";
    field("scope-hint").textContent=scope==="selected" && chosen.size ?
      "已選 "+chosen.size+" 位，點選名字即可移除。" : hints[scope];
    field("chosen").replaceChildren(...[...chosen.values()].map(p=>{
      const b=button(person(p)+" ×",()=>{
        chosen.delete(p.id);
        clearResults();
        selection();
        notice();
      });
      b.setAttribute("aria-label","移除 "+person(p));
      return b;
    }));
  }
  async function find() {
    const term=field("search").value.trim();
    clearResults();
    if (!term) {
      field("search-status").textContent="請先填寫玩家名字或編號。";
      return;
    }
    const current=searchRequest;
    field("find").disabled=true;
    field("search-status").textContent="正在搜尋…";
    try {
      const result=await rpc("fishduel_admin_players",{search_text:term,role_filter:"players",save_filter:"all",sort_by:"name",page_offset:0,page_size:20});
      if (!alive || current!==searchRequest) return;
      field("search-status").textContent=result.total===0 ? "找不到符合的一般玩家。" :
        result.total>20 ? "顯示前 20 位，請輸入更完整的名字或編號。" : "";
      for (const p of result.items) {
        const row=button("",()=>{
          chosen.set(p.id,p);
          field("search").value="";
          clearResults();
          selection();
          notice();
          field("search").focus();
        });
        row.disabled=chosen.has(p.id);
        row.append(node("span",person(p)),node("span",row.disabled ? "已加入" : "＋ 加入","caption"));
        row.title=p.id;
        field("matches").append(row);
      }
    } catch (error) {
      if (current===searchRequest) fail(error,"search-status","搜尋失敗，請重試。");
    } finally { if (current===searchRequest) field("find").disabled=false; }
  }

  function renderCheck(data) {
    const summary=field("check-summary");
    field("check-target").textContent=group(data.scope,data.cutoff)+" · "+number(data.count)+" 位";
    const rows=rewards(data);
    summary.replaceChildren(node("strong",data.title),node("p",data.body,"mail-content"));
    if(rows.length) {
      summary.append(node("p","每人　"+rows.map(row=>row[1]).join("、"),"caption"),
        node("p","合計　"+rewards(data,data.count).map(row=>row[1]).join("、")));
    } else {
      summary.append(node("p","純通知，不含附件。玩家可標為已讀。","caption"));
    }
    if(data.scope==="before" && data.legacy) summary.append(node("p","含 "+data.legacy+" 位依舊存檔紀錄估算的玩家。","caption"));
    field("sample").open=data.count<=5;
    field("sample-heading").textContent=data.count>data.sample.length ? "收件名單（前 "+data.sample.length+" 位）" : "收件名單";
    field("names").replaceChildren(...data.sample.map(p=>{
      const line=node("p",p.name || "未命名玩家");
      line.append(node("small",p.id));
      return line;
    }));
    field("check-batch").textContent="批次　"+data.batch+"　｜　預覽有效至 "+taipei(data.expires);
    field("result").textContent="";
    field("ack").checked=false;
    field("ack").disabled=false;
    field("confirm").disabled=true;
    field("confirm").textContent="確認寄出 "+number(data.count)+" 封";
    dialog.showModal();
    dialog.scrollTop=0;
  }
  async function preview(event) {
    event.preventDefault();
    if (!alive || !visible || sending || dialog.open || field("fields").disabled) return;
    const v=values();
    if (v.scope==="selected" && !chosen.size) return notice("請先搜尋並加入至少一位玩家。");
    if (!v.title || !v.body) return notice("請填寫標題和內文。");
    const current=++previewRequest;
    field("fields").disabled=true;
    notice("正在核對收件名單…");
    try {
      const data=await rpc("fishduel_admin_mail_preview",v);
      if (!alive || !visible || current!==previewRequest) return;
      if (!data.count) return notice("沒有符合條件的收件人，請調整收件範圍。");
      notice();
      draft=data;
      renderCheck(data);
    } catch(error) {
      if (current===previewRequest) fail(error,"status","無法預覽，請稍後再試。");
    } finally { if(current===previewRequest) field("fields").disabled=false; }
  }
  async function send() {
    if (!alive || !visible || !dialog.open || !draft || sending || !field("ack").checked || field("confirm").disabled) return;
    sending=true;
    const approved=draft;
    field("ack").disabled=field("confirm").disabled=field("cancel").disabled=true;
    field("fields").disabled=true;
    field("result").textContent="正在寄送，請稍候…";
    try {
      const sent=await rpc("fishduel_admin_mail_send",{confirmation:approved.ticket,expected_count:approved.count});
      if (!alive) return;
      dialog.close();
      form.reset();
      chosen.clear();
      clearResults();
      selection();
      proof();
      notice((sent.replayed ? "已確認先前寄送成功，沒有重複寄出。" : "已寄出 "+number(sent.count)+" 封信。")+"批次　"+sent.batch,true);
      void history(0);
    } catch (error) {
      if (!alive) return;
      const known=Object.hasOwn(errors,error?.message);
      fail(error,"result","尚未確認寄送結果。可重試同一批次，或返回查看寄送紀錄。");
      if (!known && alive) {
        field("confirm").disabled=false;
        field("confirm").textContent="重試同一批次";
      }
      if (!dialog.open) notice("請查看寄送紀錄確認批次「"+approved.batch+"」的寄送結果。");
    } finally {
      sending=false;
      field("cancel").disabled=false;
      field("fields").disabled=false;
    }
  }

  function logRow(item) {
    const details=node("details"), summary=node("summary"), heading=node("div");
    const rows=rewards(item);
    const gift=rows.length>0;
    const count=gift ? item.claimed : item.read_count;
    heading.append(node("strong",item.title),node("small",(gift ? "附獎勵" : "純通知")+" · "+taipei(item.sent_at)+" · "+group(item.audience,item.cutoff)));
    const counts=node("div",undefined,"mail-counts");
    for (const value of ["寄出 "+number(item.recipients),(gift ? "已領 " : "已讀 ")+number(count),(gift ? "未領 " : "未讀 ")+number(item.recipients-count)]) counts.append(node("span",value));
    summary.append(heading,counts);
    details.append(summary,node("p","批次　"+item.batch,"caption"),node("p",item.body,"mail-content"));
    if(gift) details.append(node("p","附件總量　"+rows.map(row=>row[1]).join("、"),"caption"));
    return details;
  }
  async function history(start) {
    const current=++historyRequest;
    field("history-status").textContent="正在讀取寄送紀錄…";
    field("refresh").disabled=true;
    field("pages").hidden=true;
    try {
      const data=await rpc("fishduel_admin_mail_history",{page_offset:start});
      if (!alive || current!==historyRequest) return;
      offset=start;
      field("batches").replaceChildren(...data.items.map(logRow));
      field("history-status").textContent=data.total ? "共 "+number(data.total)+" 批，展開可查看信件內容與附件。" : "目前沒有寄送紀錄。";
      field("pages").hidden=data.total<=10;
      field("prev").disabled=start===0;
      field("next").disabled=start+10>=data.total;
      field("range").textContent=(start+1)+"–"+(start+data.items.length)+" / "+number(data.total);
    } catch (error) {
      if (current===historyRequest) fail(error,"history-status","紀錄更新失敗，請重新整理。");
    } finally { if(current===historyRequest) field("refresh").disabled=false; }
  }
  field("scope").addEventListener("change",()=>{ clearResults(); selection(); });
  field("search").addEventListener("input",clearResults);
  field("search").addEventListener("keydown",e=>{
    if(e.key==="Enter" && !e.isComposing) { e.preventDefault(); void find(); }
  });
  field("find").addEventListener("click",find);
  form.addEventListener("input",()=>{ notice(); proof(); });
  form.addEventListener("submit",preview);
  field("ack").addEventListener("change",()=>{ field("confirm").disabled=!field("ack").checked; });
  field("cancel").addEventListener("click",()=>dialog.close());
  field("confirm").addEventListener("click",send);
  dialog.addEventListener("cancel",event=>{ if (sending) event.preventDefault(); });
  dialog.addEventListener("close",()=>{draft=null;});
  field("prev").addEventListener("click",()=>history(Math.max(0,offset-10)));
  field("next").addEventListener("click",()=>history(offset+10));
  field("refresh").addEventListener("click",()=>history(0));
  field("log-link").addEventListener("click",()=>{location.hash="mail?view=history";});
  field("compose-link").addEventListener("click",()=>{location.hash="mail";});
  function hide() {
    visible=false;
    ++previewRequest;
    if (dialog.open) dialog.close();
    if (!sending) field("fields").disabled=false;
    clearResults();
  }
  return {
    show(log=false) {
      if (log) hide();
      visible=!log;
      field("compose-link").setAttribute("aria-pressed",String(!log));
      field("log-link").setAttribute("aria-pressed",String(log));
      field("history").hidden=!log;
      form.hidden=log;
      if(log) void history(0);
      else {selection(); proof();}
    },
    hide,
    dispose() {
      alive=false;
      hide();
      draft=null;
      ++historyRequest;
      chosen.clear();
      form.reset();
      for (const key of ["names","check-summary","batches","chosen","status","proof-title","proof-body","proof-gifts","check-batch","check-target","batch-name","result"]) field(key).replaceChildren();
    }
  };
}
