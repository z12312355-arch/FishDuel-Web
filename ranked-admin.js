import {createRetentionAdmin} from './retention-admin.js';
import {createCompensationAdmin} from "./compensation-admin.js";
import {createPlayerAdmin, cupCell, cupIds, cupLabel} from "./player-admin.js";
const $ = id => document.getElementById(id);
// Keep the report's scroll area within Safari's keyboard and accessory bar.
function fitKeyboard() {
  const view = window.visualViewport;
  if (!view || !matchMedia("(any-pointer: coarse)").matches) return;
  const clipped = Math.abs(view.scale - 1) < 0.01 && view.height > 0 && view.height + 1 < document.documentElement.clientHeight;
  document.body.style.setProperty("--report-top", (clipped ? view.offsetTop : 0) + "px");
  document.body.style.setProperty("--report-height", clipped ? view.height + "px" : "100dvh");
  if (!clipped) return;
  requestAnimationFrame(() => {
    const field = document.activeElement;
    if (field?.matches(".filters :is(input,select), #mail-editor :is(input,textarea,select)")) field.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
  });
}
window.visualViewport?.addEventListener("resize", fitKeyboard);
window.visualViewport?.addEventListener("scroll", fitKeyboard);
document.addEventListener("focusin", fitKeyboard);
const number = new Intl.NumberFormat("zh-TW");
const formatDay = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Taipei" });
const today = new Date();
$("through").value = formatDay.format(today);
$("from").value = formatDay.format(new Date(today.getTime() - 29 * 86400000));

const preview = ["localhost", "127.0.0.1"].includes(location.hostname)
  && new URLSearchParams(location.search).has("preview");
const pageSize = 20;
const lineupHead = $("lineup").tHead;
const lineupBody = $("lineup").tBodies[0];
const matrixHead = $("matrix").tHead;
const matrixBody = $("matrix").tBodies[0];
const columns = [
  ["label", "配置"], ["appearances", "出場數"], ["players", "玩家數"],
  ["pick", "出場率"], ["rate", "勝率"], ["wins", "勝"], ["losses", "敗"], ["draws", "和"],
];
const matrixMessage = "全表平均以所有符合篩選的對手計算，和局計入總場數。";
const matchModes = {
  duel: ["陪練互打", "只計入陪練選手之間已結算的正式積分賽。"],
  sparring: ["真人對陪練", "限正式配對，每場計雙方各一筆出場，和局計入勝率分母。"],
  human: ["真人積分", "每場計雙方各一筆出場，和局計入勝率分母。"],
  bot: ["電腦新秀賽", "每場只計玩家一筆出場，電腦僅列為對手。"],
  solo: ["單人賽", "通關戰績包含伺服器已結算的新舊單人賽。規則版本、魚種、招式與對手條件只套用於配置分析。"],
  free: ["自由挑戰", "只統計已完成的自由挑戰，包含主動挑戰方與守方各一筆出場；不含好友約戰。結果依既有對戰回報，和局計入勝率分母。"],
};
const usesRating = () => ["human","sparring","duel","bot"].includes($("mode").value);
function syncMode() {
  const solo = $("mode").value === "solo";
  $("solo-cup-filter").hidden = !solo;
  $("analytics-cup").disabled = !solo;
  if (!solo) $("analytics-cup").value = "";
  $("rating-filters").hidden = !usesRating();
  for (const id of ["rating-min","rating-max","rating-gap"]) $(id).disabled = !usesRating();
  $("analytics-scope").textContent = matchModes[$("mode").value][1];
}
let requestId = 0;
let rpc;
let playersAdmin;
let accessClosed = false;
let data;
let rowsByLabel;
let pairs;
let lineupSort = { key: "appearances", direction: -1 };
let rowSort = { key: null, direction: -1 };
let colSort = { key: null, direction: 1 };
const skills = {
  committed_rush:"猛衝", burst_turn:"急轉", flank_burst:"掠影", breakaway:"脫離", multi_bite:"連咬",
  counter_strike:"反擊", tail_sweep:"甩尾", steady:"穩身", guard:"架勢", energy_bite:"聚能咬",
  energy_guard:"蓄能架勢", opening_assault:"破綻突襲", pursuit:"追獵", armor_bite:"裂甲重咬",
  tail_chase:"咬尾追身", rough_skin:"粗糙皮膚",
};
for (const [id,label] of Object.entries(skills)) $("actor-skill").add(new Option(label,id));
for (const label of ["均衡","力量特化","耐久特化","機動特化","必殺特化","力量＋耐久","力量＋機動","力量＋必殺","耐久＋機動","耐久＋必殺","機動＋必殺"]) {
  $("rival-training").add(new Option(label,label));
}

function el(tag, text, attrs = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
}

function pct(rate) {
  return rate === null ? "—" : new Intl.NumberFormat("zh-TW", {
    style: "percent", minimumFractionDigits: 1, maximumFractionDigits: 1,
  }).format(rate);
}
const rate = row => row ? row.wins / row.appearances : null;

function sortOrder(a, b, direction) {
  if (a === null || b === null) return Number(a === null) - Number(b === null);
  return direction * (typeof a === "number" ? a - b : a.localeCompare(b, "zh-Hant"));
}

function header(label, scope, state, key, update) {
  const cell = el("th", undefined, { scope });
  const selected = state.key === key;
  const symbol = selected ? (state.direction === 1 ? " ↑" : " ↓") : "";
  const button = el("button", label + symbol, { type: "button" });
  if (selected && scope === "col") cell.setAttribute("aria-sort", state.direction === 1 ? "ascending" : "descending");
  if (scope === "row") button.setAttribute("aria-pressed", String(selected));
  button.addEventListener("click", () => {
    state.direction = selected ? -state.direction : key === "label" ? 1 : -1;
    state.key = key;
    update();
    const root = cell.closest("table");
    if (root) return;
    const replacement = [...document.querySelectorAll("button[data-sort]")].find(item =>
      item.dataset.sort === button.dataset.sort && item.closest("table").id === button.dataset.table);
    replacement?.focus();
  });
  button.dataset.sort = JSON.stringify([scope, key]);
  button.dataset.table = update === renderLineup ? "lineup" : "matrix";
  cell.append(button);
  return cell;
}

function renderLineup() {
  const count = data.pool_appearances;
  const items = data.lineup.map(row => ({
    ...row, losses: row.appearances - row.wins - row.draws, rate: rate(row), pick: row.appearances / count,
  }));
  items.sort((a,b) => sortOrder(a[lineupSort.key],b[lineupSort.key],lineupSort.direction));
  lineupHead.replaceChildren();
  lineupHead.insertRow().append(...columns.map(([key,label]) => header(label,"col",lineupSort,key,renderLineup)));
  lineupBody.replaceChildren();
  for (const item of items) {
    const tr = lineupBody.insertRow();
    tr.append(el("th", item.label, { scope: "row" }));
    for (const [key] of columns.slice(1)) tr.insertCell().textContent = ["rate","pick"].includes(key) ? pct(item[key]) : number.format(item[key]);
  }
}

function setPages(select, count) {
  const pages = Math.ceil(count / pageSize);
  const selected = Math.min(Number(select.value || 0), Math.max(0,pages - 1));
  select.replaceChildren(...Array.from({length:pages}, (_,i) =>
    new Option((1 + i * pageSize) + "–" + Math.min((i + 1) * pageSize, count), i)));
  select.value = selected;
  select.parentElement.hidden = pages <= 1;
  return pages > 1;
}

function renderMatrix() {
  const versus = (a,b) => pairs.get(a)?.get(b);
  const rowLabels = data.lineup.map(row => row.label);
  const rivalLabels = Array.from(new Set(data.matchups.map(match => match.rival)));
  rowLabels.sort((a,b) => {
    const value = label => rowSort.key === null ? rowsByLabel.get(label).appearances :
      rowSort.key === "full" ? rate(rowsByLabel.get(label)) : rate(versus(label,rowSort.key));
    return sortOrder(value(a),value(b),rowSort.direction);
  });
  rivalLabels.sort((a,b) => colSort.key === null ? a.localeCompare(b,"zh-Hant") :
    sortOrder(rate(versus(colSort.key,a)),rate(versus(colSort.key,b)),colSort.direction));
  const rowPaging = setPages($("row-page"),rowLabels.length);
  const colPaging = setPages($("col-page"),rivalLabels.length);
  $("matrix-pages").hidden = !rowPaging && !colPaging;
  const offset = select => Number($(select).value || 0) * pageSize;
  const rows = rowLabels.slice(offset("row-page"),offset("row-page") + pageSize);
  const rivals = rivalLabels.slice(offset("col-page"),offset("col-page") + pageSize);
  matrixHead.replaceChildren();
  const headings = matrixHead.insertRow();
  headings.append(el("th","列方 ＼ 對手",{scope:"col"}),header("全表平均","col",rowSort,"full",renderMatrix));
  for (const rival of rivals) headings.append(header(rival,"col",rowSort,rival,renderMatrix));
  matrixBody.replaceChildren();
  for (const label of rows) {
    const tr = matrixBody.insertRow();
    tr.append(header(label,"row",colSort,label,renderMatrix));
    tr.insertCell().textContent = pct(rate(rowsByLabel.get(label)));
    for (const rival of rivals) {
      const cell = tr.insertCell();
      const match = versus(label,rival);
      if (!match) {
        cell.textContent = "—";
        cell.className = "empty";
        continue;
      }
      const value = rate(match);
      cell.className = value >= 0.65 ? "win" : value <= 0.35 ? "loss" : "";
      const detail = label + " 對 " + rival + " · " + number.format(match.wins) + " 勝、" +
        number.format(match.appearances - match.wins - match.draws) + " 敗、" + number.format(match.draws) + " 和";
      const button = el("button",pct(value),{type:"button","aria-label":detail});
      button.append(el("small",number.format(match.appearances) + " 場"));
      button.addEventListener("click", () => { $("match-detail").textContent = detail; });
      cell.append(button);
    }
  }
}

function renderSoloCups(cups, selected) {
  const rows = new Map(cups.map(row => [row.event,row]));
  const events = new Set(rows.keys());
  if (selected) events.add(selected);
  const options = [new Option("全部盃賽","")];
  const body = $("solo-cup-rows");
  body.replaceChildren();
  for (const id of cupIds(events,true)) {
    options.push(new Option(cupLabel(id),id));
    if (selected && selected !== id) continue;
    const {challengers=0,cleared_players=0,settled=0,wins=0,uncleared=0} = rows.get(id) || {};
    const row = body.insertRow();
    const heading = cupCell(id,"th");
    heading.scope = "row";
    row.append(heading);
    for (const value of [challengers,cleared_players,settled,wins,uncleared]) row.insertCell().textContent = number.format(value);
    row.insertCell().textContent = pct(settled ? wins / settled : null);
  }
  $("analytics-cup").replaceChildren(...options);
  $("analytics-cup").value = selected || "";
}

function show(report, options) {
  data = report;
  rowsByLabel = new Map(report.lineup.map(row => [row.label,row]));
  pairs = new Map();
  for (const row of report.matchups) {
    if (!pairs.has(row.label)) pairs.set(row.label,new Map());
    pairs.get(row.label).set(row.rival,row);
  }
  const rules = $("rules");
  const previous = rules.value;
  rules.replaceChildren(new Option("最新適用版本",""),...report.versions.map(version => new Option("規則 "+version,String(version))));
  if (previous && !report.versions.includes(Number(previous))) rules.add(new Option("規則 "+previous,previous));
  rules.value = previous;
  for (const key of ["matches","players","appearances"]) $(key).textContent = number.format(report[key]);
  lineupSort = { key:"appearances",direction:-1 };
  rowSort = { key:null,direction:-1 };
  colSort = { key:null,direction:1 };
  $("row-page").replaceChildren();
  $("col-page").replaceChildren();
  $("match-detail").textContent = matrixMessage;
  renderLineup();
  renderMatrix();
  $("results").hidden = report.matches === 0;
  const record = report.solo_record;
  if (record) {
    renderSoloCups(report.solo_cups,options.cup_filter);
    $("solo-settled").textContent = number.format(record.settled);
    $("solo-challengers").textContent = number.format(record.challengers);
    $("solo-cleared-players").textContent = number.format(record.cleared_players);
    $("solo-wins").textContent = number.format(record.wins);
    $("solo-uncleared").textContent = number.format(record.uncleared);
    $("solo-clear-rate").textContent = pct(record.settled ? record.wins / record.settled : null);
    $("solo-coverage").textContent = record.missing_snapshots
      ? "其中 " + number.format(record.missing_snapshots) + " 場缺少出賽配置，僅計入通關戰績。" : "";
    $("solo-record").hidden = false;
  }
  const notes = [
    matchModes[options.match_mode][0],
    report.rules ? "規則 "+report.rules : record ? "配置分析" : "此區間無可統計版本",
    report.matches ? "日期依台灣時間" : record ? "沒有符合條件的出賽配置" : "沒有符合條件的已結算對戰",
  ];
  if (report.missing_winners) notes.push(number.format(report.missing_winners)+" 場歷史對戰待回填勝方");
  if (report.unversioned) notes.push(number.format(report.unversioned)+" 場缺少規則版本");
  if (options.dimension === "training" || options.dimension === "build" || options.rival_training) notes.push("練法依出賽屬性推估");
  if (options.actor_skill && report.pool_appearances) {
    notes.push(skills[options.actor_skill]+"出場率 "+pct(report.appearances / report.pool_appearances));
  }
  $("status").textContent = notes.join(" · ");
}

function filters() {
  const optionalNumber = id => $(id).value === "" ? null : Number($(id).value);
  return {
    from_day:$("from").value, through_day:$("through").value, match_mode:$("mode").value,
    cup_filter:$("mode").value === "solo" ? $("analytics-cup").value || null : null,
    rules_filter:optionalNumber("rules"), rating_min:usesRating() ? optionalNumber("rating-min") : null,
    rating_max:usesRating() ? optionalNumber("rating-max") : null, rating_gap_max:usesRating() ? optionalNumber("rating-gap") : null,
    dimension:$("dimension").value,
    actor_species:$("actor-species").value || null, actor_skill:$("actor-skill").value || null,
    rival_training:$("rival-training").value || null,
  };
}

async function load(event) {
  event?.preventDefault();
  if (accessClosed) return;
  const options = filters();
  const current = ++requestId;
  $("solo-record").hidden = true;
  $("results").hidden = true;
  if (options.from_day > options.through_day ||
      options.rating_min !== null && options.rating_max !== null && options.rating_min > options.rating_max) {
    $("status").textContent = "請確認截止日期及最高積分大於或等於起始值。";
    return;
  }
  $("status").textContent = "正在讀取對戰統計…";
  try {
    const report = await rpc(options);
    if (current === requestId) show(report,options);
  } catch (error) {
    if (current !== requestId) return;
    if (error.code === "42501") {
      closeAccess("此帳號沒有後臺權限。請用有管理員資格的 Google 帳號登入。");
    } else {
      $("status").textContent = ["PGRST202","22023"].includes(error.code) ? "資料庫尚未支援此分析條件，請確認賽事分析已更新。" : "讀取失敗，請稍後重試。";
    }
  }
}

function notice(text) {
  $("access").textContent = text;
  $("access").hidden = false;
}

function closeAccess(message) {
  accessClosed = true;
  ++requestId;
  playersAdmin?.dispose();
  retentionAdmin?.dispose();
  compensationAdmin?.dispose();
  $("workspace").hidden = true;
  $("results").hidden = true;
  notice(message);
}

let retentionAdmin;
let compensationAdmin;
async function start() {
  let call;
  if (preview) {
    $("source").textContent = "本機測試資料";
    rpc = async options => {
      const response = await fetch("/preview-rpc",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(options)});
      if (!response.ok) throw Error("Preview query failed");
      return response.json();
    };
    call = async (name,args) => {
      const response = await fetch("/preview-players",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({name,args}),signal:AbortSignal.timeout(15000)});
      const result = await response.json();
      if (!response.ok) throw result;
      return result;
    };
  } else {
    try {
      const response = await fetch("./cloud-config.json",{cache:"no-store"});
      if (!response.ok) throw Error("Cloud config unavailable");
      const config = await response.json();
      if (!config.url || !config.key) throw Error("Cloud config incomplete");
      const {createClient} = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.95.3/+esm");
      const client = createClient(config.url,config.key,{
        auth:{flowType:"pkce",storageKey:"fishduel-google-session",detectSessionInUrl:false},
      });
      const {data: session} = await client.auth.getSession();
      if (!session?.session || session.session.user.is_anonymous) {
        notice("請先回遊戲，使用管理員的 Google 帳號登入，再開啟這個後台。");
        return;
      }
      const accountId = session.session.user.id;
      client.auth.onAuthStateChange((event,session) => {
        if (event === "SIGNED_OUT" || !session || session.user.id !== accountId) {
          closeAccess("登入已結束或帳號已切換，請回遊戲重新登入後重新開啟後臺。");
        }
      });
      call = async (name,args) => {
        if (name === "fishduel_admin_fish_names") {
          const {data:current} = await client.auth.getSession();
          if (!current.session?.access_token || current.session.user.id !== accountId) throw {code:"42501"};
          const response = await fetch(config.url.replace(/\/$/,"")+"/functions/v1/admin-fish-names",{
            method:"POST",headers:{"content-type":"application/json",apikey:config.key,authorization:"Bearer "+current.session.access_token},
            body:JSON.stringify(args),cache:"no-store",signal:AbortSignal.timeout(50000),
          });
          const data = await response.json();
          if (!response.ok) throw {...data,status:response.status};
          return data;
        }
        const {data,error} = await client.rpc(name,args).abortSignal(AbortSignal.timeout(15000));
        if (error) throw error;
        return data;
      };
      if (await call("fishduel_is_game_admin") !== true) {
        closeAccess("此帳號沒有後臺權限。請用有管理員資格的 Google 帳號登入。");
        return;
      }
      rpc = options => call("fishduel_ranked_analytics",options);
    } catch {
      notice("目前無法連線到遊戲的登入服務。");
      return;
    }
  }
  if (accessClosed) return;
  playersAdmin = createPlayerAdmin(call,closeAccess,(id,view="account")=>{
    location.hash = id ? "players?"+new URLSearchParams({player:id,view}) : "players";
  });
  retentionAdmin=createRetentionAdmin(call,closeAccess);
  compensationAdmin=createCompensationAdmin(call,closeAccess);
  $("workspace").hidden = false;
  $("filters").addEventListener("submit",load);
  syncMode();
  function changeMatchScope() {
    syncMode();
    $("rules").replaceChildren(new Option("最新適用版本",""));
    void load();
  }
  $("mode").addEventListener("change",changeMatchScope);
  $("analytics-cup").addEventListener("change",changeMatchScope);
  for (const id of ["row-page","col-page"]) $(id).addEventListener("change",renderMatrix);
  let analyticsLoaded = false, overviewLoaded = false, overviewRequest = 0;
  async function loadOverview() {
    const current = ++overviewRequest;
    const fields = ["overview-saved","overview-players","overview-solo-day","overview-solo-players","active-day","active-week","signed-day","saved-players","visible_players","visible_guests","guest_day","guest_actions","free_players","free_matches"];
    fields.forEach(id=>$(id).textContent="—");
    for (const id of ["overview-unsaved","overview-solo-week","overview-accounts","activity-time"]) $(id).textContent="";
    $("overview-status").textContent="正在讀取總覽…";
    $("refresh-overview").disabled=true;
    try {
      const report=await call("fishduel_admin_overview",{});
      if (accessClosed || current!==overviewRequest) return;
      const {accounts:a,activity:d,solo:s}=report;
      const time=value=>new Date(value).toLocaleString("zh-TW",{timeZone:"Asia/Taipei",hour12:false});
      for (const [id,value] of Object.entries({"overview-saved":a.saved,"overview-players":a.players,"overview-solo-day":s.day,"overview-solo-players":s.players_week,
        "active-day":d.active_day,"active-week":d.active_week,"signed-day":d.signed_day,"saved-players":d.saved})) $(id).textContent=number.format(value);
      for (const id of ["visible_players","visible_guests","guest_day","guest_actions","free_players","free_matches"]) $(id).textContent=number.format(d[id] || 0);
      $("overview-unsaved").textContent=number.format(a.unsaved)+" 個一般玩家尚無雲端存檔";
      $("overview-solo-week").textContent="一般玩家共 "+number.format(s.week)+" 次參賽";
      $("overview-accounts").textContent=`全部註冊帳號 ${number.format(a.registered)} · 一般玩家 ${number.format(a.players)} · AI 陪練 ${number.format(a.sparring ?? 0)} · 管理員 ${number.format(a.admins)} · 測試帳號 ${number.format(a.tests)} · 內部帳號 ${number.format(a.internal)}。帳號數不等同實際人數。`;
      $("activity-time").textContent=d.latest ? "最近對戰活動 "+time(d.latest) : "近 7 天沒有對戰活動";
      $("overview-status").textContent="更新於 "+time(report.as_of)+"（台灣時間）";
      overviewLoaded=true;
    } catch (error) {
      if (accessClosed || current!==overviewRequest) return;
      if (["42501","PGRST301","PGRST303"].includes(error.code)) closeAccess("管理員權限已失效，請回遊戲重新登入。");
      else $("overview-status").textContent="總覽讀取失敗，請按重新整理總覽重試。";
    } finally { if (current===overviewRequest) $("refresh-overview").disabled=false; }
  }
  $("refresh-overview").addEventListener("click",loadOverview);
  function route() {
    if (accessClosed) return;
    const [path,search] = location.hash.slice(1).split("?");
    const sections = ["overview","players","compensation","retention","analytics"];
    const section = path==="mail" ? "compensation" : sections.includes(path) ? path : "overview";
    if (section!=="compensation") compensationAdmin.hide();
    for (const key of sections) {
      $(key==="players" ? "player-workspace" : key+"-workspace").hidden=key!==section;
      if (key===section) $("show-"+key).setAttribute("aria-current","page"); else $("show-"+key).removeAttribute("aria-current");
    }
    if (section==="players") {
      const params=new URLSearchParams(search),id=params.get("player");
      playersAdmin.show(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || "") ? id : null,params.get("view"));
    } else if(section==="compensation") compensationAdmin.show(new URLSearchParams(search).get("view")==="history");
    else if(section==="retention") retentionAdmin.show();
    else if(section==="analytics" && !analyticsLoaded) {analyticsLoaded=true;void load();}
    else if(section==="overview" && !overviewLoaded) void loadOverview();
  }
  window.addEventListener("hashchange",route);
  route();
}

start();
