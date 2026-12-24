import {createPlayerTimeline} from './retention-admin.js';
const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat("zh-TW");
const dateFormat = new Intl.DateTimeFormat("zh-TW", {
  timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false,
});
const date = value => value && Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : "尚無紀錄";
const num = value => value === null || value === undefined ? "—" : number.format(value);
// Match the game's fishDuelSocialCodes.friend. Keep the stored ID for lookups.
const friendAlphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export function friendCode(id) {
  const raw = String(id ?? "");
  if (!/^[1-9][0-9]{7}$/.test(raw)) return raw;
  let value = Number(raw), code = "";
  while (value) {
    code = friendAlphabet[value % friendAlphabet.length] + code;
    value = Math.floor(value / friendAlphabet.length);
  }
  return code;
}
const accountKinds = {player:"一般玩家",sparring:"AI 陪練",admin:"管理員",test:"測試帳號",internal:"內部帳號"};
const roleNames = {players:"一般玩家",sparring:"AI 陪練",admins:"管理員",tests:"測試帳號",internal:"內部帳號",all:"全部帳號"};
function accountLabel(player) {
  return accountKinds[player.account_kind] || (player.is_admin ? "管理員" : "一般玩家");
}
// CompetitionEvents.journey order. A cup's recommended grade is independent of its entrant.
const cups = new Map();
["初潮盃","溪流盃","白浪盃"].forEach((name,i) => cups.set("intro_"+(i+1),{name,road:"金魚",grade:"E"}));
for (const [prefix,road,names] of [
  ["","金魚",["新手盃","力鬥盃","疾流盃","磐石盃","迴影盃","至尊盃"]],
  ["shark_","鯊魚",["逐浪盃","連牙盃","伏擊盃","棘鱗盃","裂甲盃","巨顎盃"]],
  ["sunfish_","翻車魚",["回潮盃","守礁盃","蓄潮盃","重浪盃","弦月盃","覆海盃"]],
  ["swordfish_","劍魚",["飛梭盃","迎浪盃","迴鋒盃","聚潮盃","鏡刃盃","穿海盃"]],
]) {
  names.forEach((name,i) => {
    const grade = "EDCBAS"[i];
    cups.set(prefix+"cup_"+grade.toLowerCase(),{name,road,grade});
  });
  if (!prefix) cups.set("cup_final",{name:"深淵王座",road,grade:"S"});
}
export function cupIds(events, includeAll=false) {
  const available = new Set(events);
  const known = [...cups.keys()].filter(id=>includeAll || available.has(id));
  return known.concat([...available].filter(id=>!cups.has(id)));
}
export function cupLabel(id) {
  const cup = cups.get(id);
  if (cup) return cup.name+"（"+cup.road+" · 建議評價 "+cup.grade+"）";
  return id && id!=="other" ? "未收錄盃賽（"+id+"）" : "其他賽事";
}
export function cupCell(id, tag="td") {
  const cup = cups.get(id);
  if (!cup) return el(tag,cupLabel(id),"cup-unknown");
  const cell = el(tag,cup.name,"cup-name");
  cell.append(el("span",cup.grade,"badge cup-grade"),el("small",cup.road+"挑戰"));
  return cell;
}
const soloResults = {win:"勝",loss:"敗（含和局）",entered:"已報名／未回報結果",ready:"待結算",
  abandoned:"已中斷",invalid:"驗證失敗",unknown:"狀態待確認"};
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function metric(label, value) {
  const item = el("div");
  item.append(el("dt",label),el("dd",value));
  return item;
}

export function createPlayerAdmin(rpc, accessLost, navigate) {
  const timeline=createPlayerTimeline(rpc,accessLost,cupLabel);
  let listRequest = 0, detailRequest = 0, offset = 0, total = 0, selected = null, fishOffset = 0;
  let soloRequest = 0, soloOffset = 0, soloQuery = {result_filter:"all",event_filter:""};
  let rankedRequest = 0, rankedOffset = 0, rankedQuery = {mode_filter:"all",result_filter:"all"};
  let view = "account", detailReport = null;
  let nameRequest = 0, nameState = "loading", fishNames = new Map();
  let alive = true, loaded = false, returnTo = null;
  let query = {};
  const pageSize = 25;
  function readFilters() {
    return {search_text:$("player-search").value.trim(),role_filter:$("player-role").value,
      save_filter:$("player-save").value,sort_by:$("player-sort").value};
  }
  function failure(error, target) {
    if (["42501","PGRST301","PGRST303"].includes(error.code) || error.status === 401) {
      accessLost("登入已失效或此帳號沒有管理員權限，請回遊戲重新登入。");
    } else {
      $(target).textContent = error.code === "PGRST202"
        ? "此功能暫時無法使用，請稍後重新整理。"
        : "讀取失敗，請按重新整理重試。";
    }
  }
  function renderList(report) {
    total = report.total;
    $("player-rows").replaceChildren();
    for (const player of report.items) {
      const row = el("tr"), name = el("td"), button = el("button",player.display_name);
      button.type = "button";
      button.dataset.playerId = player.id;
      button.addEventListener("click",() => { returnTo = player.id; navigate(player.id,"account"); });
      name.append(button);
      if (player.included_in_stats === false || player.is_admin) name.append(el("span",accountLabel(player)+" · 已排除統計","badge"));
      name.append(el("small",player.email || "尚無 Email"));
      name.append(el("small",player.friend_id ? "好友編號 " + friendCode(player.friend_id) : "UUID " + player.id));
      row.append(name,el("td",date(player.last_active_at)),
        el("td",num(player.fish_count)),el("td",num(player.solo_total)),el("td",date(player.solo_last_entered_at)),
        el("td",player.save_revision === null ? "尚無雲端存檔" : "版本 " + num(player.save_revision)));
      $("player-rows").append(row);
    }
    $("player-list").hidden = !report.items.length;
    $("player-status").textContent = total
      ? "共 " + num(total) + " 位 · 更新於 " + date(report.as_of)
      : "沒有符合條件的玩家。可調整搜尋或清除篩選。";
    $("player-range").textContent = `${num(offset+1)}–${num(offset+report.items.length)} / ${num(total)} 位`;
    $("players-prev").disabled = offset === 0;
    $("players-next").disabled = offset + pageSize >= total;
  }
  async function load(reset = false) {
    if (!alive) return;
    if (reset) { offset = 0; query = readFilters(); }
    const current = ++listRequest;
    $("player-list").hidden = true;
    $("player-rows").replaceChildren();
    $("player-status").textContent = "正在讀取玩家清單…";
    $("players-prev").disabled = $("players-next").disabled = true;
    try {
      const report = await rpc("fishduel_admin_players",{...query,page_offset:offset,page_size:pageSize});
      if (!alive || current !== listRequest) return;
      // An account may disappear between pages; recover to the last remaining page.
      if (offset && offset >= report.total) {
        offset = Math.max(0,Math.ceil(report.total/pageSize)-1)*pageSize;
        return load();
      }
      loaded = true;
      $("player-applied").textContent = [roleNames[query.role_filter],{saved:"已有存檔",unsaved:"尚無雲端存檔",all:"全部存檔狀態"}[query.save_filter],query.search_text ? "搜尋："+query.search_text : ""].filter(Boolean).join(" · ");
      renderList(report);
    } catch (error) {
      if (alive && current === listRequest) failure(error,"player-status");
    }
  }
  function renderDetail(report) {
    detailReport = report;
    const p = report.player;
    $("detail-title").textContent = p.display_name;
    $("detail-status").textContent = "唯讀資料 · 更新於 " + date(report.as_of) + "（台灣時間）";
    $("player-account").replaceChildren(...[
      ["Email",p.email || "—"],["帳號類型",accountLabel(p)],
      ["玩家 UUID",p.id],["好友編號",friendCode(p.friend_id) || "尚未建立"],
      ["註冊時間",date(p.created_at)],["最近登入",date(p.last_sign_in_at)],
      ["最近前景回報",date(p.last_seen_at)],["雲端存檔",p.save_revision === null ? "尚無雲端存檔" : "版本 " + num(p.save_revision)],
      ["玩家統計",p.included_in_stats === false || p.is_admin ? "已排除" : "納入統計"],
    ].map(([key,value]) => metric(key,value)));
    const copy = el("button","複製","copy-id");
    copy.type = "button";
    copy.setAttribute("aria-label","複製玩家 UUID");
    copy.addEventListener("click",async () => {
      try { await navigator.clipboard.writeText(p.id); copy.textContent = "已複製"; }
      catch { copy.textContent = "請選取 UUID 複製"; }
    });
    $("player-account").children[2].lastChild.append(copy);
    $("player-metrics").replaceChildren(...[
      ["金幣",report.balance === null ? "尚未建立" : num(report.balance)],
      ["照護魚隻",num(p.fish_count)],["積分賽評分",num(p.rating)],["已通關盃賽",num(report.cup_clears)],
    ].map(([key,value]) => metric(key,value)));
    $("player-fish").replaceChildren();
    for (const fish of report.fish) {
      const card = el("article",undefined,"fish-card");
      const title = el("h4"); title.append(fishName(fish.fish_id));
      card.append(title,el("p","魚隻編號 " + fish.fish_id,"caption"),
        el("p",`飽食度（記錄值）${num(fish.recorded_satiety)} / 100 · 好感度 ${num(fish.affection)} / 100`),
        el("p","照護記錄時間 " + date(fish.measured_at),"caption"));
      const current = fishNames.get(fish.fish_id);
      if (current) {
        card.append(el("p",({common_goldfish:"金魚",shark:"鯊魚",sunfish:"翻車魚",swordfish:"劍魚"}[current.species] || current.species || "魚種未提供") + " · " +
          (current.complete ? "育成完成" : "育成中") + (Number.isInteger(current.turns) ? `（${current.turns} / ${current.max_turns} 回合）` : "")));
        if (Array.isArray(current.attributes)) card.append(el("p",["力量","耐久","機動","必殺"].map((label,i)=>label+" "+num(Math.round(current.attributes[i]*100))).join(" · ")));
        if (current.skills) card.append(el("p","出場招式："+(current.skills.join("、") || "尚未選定")));
        if (current.passive) card.append(el("p","天賦："+current.passive));
        if (current.ultimate) card.append(el("p","必殺技："+current.ultimate));
        card.append(el("p","育成資訊取自雲端存檔，非出賽驗證紀錄。","caption"));
      }
      $("player-fish").append(card);
    }
    if (!report.fish.length) $("player-fish").append(el("p","尚無登錄的照護魚隻。","caption"));
    $("fish-range").textContent = p.fish_count ? `${num(fishOffset+1)}–${num(fishOffset+report.fish.length)} / ${num(p.fish_count)} 隻` : "0 隻";
    $("fish-prev").disabled = fishOffset === 0;
    $("fish-next").disabled = fishOffset + report.fish_limit >= p.fish_count;
    $("detail-content").hidden = false;
  }
  function nameLabel(id) {
    return fishNames.get(id)?.name || (nameState === "loading" ? "魚名讀取中…"
      : nameState === "ready" ? "目前存檔無此魚隻" : "魚名暫時無法讀取");
  }
  function fishName(id) {
    const node = el("span",nameLabel(id)); node.dataset.fishName = id; return node;
  }
  function updateNames() {
    for (const node of $("player-detail").querySelectorAll("[data-fish-name]")) node.textContent = nameLabel(node.dataset.fishName);
    if (detailReport) renderDetail(detailReport);
  }
  async function loadNames() {
    if (!alive || !selected) return;
    const id = selected, current = ++nameRequest;
    fishNames.clear(); nameState = "loading"; updateNames();
    $("fish-name-status").textContent = "正在讀取最新雲端魚名…";
    $("refresh-fish-names").disabled = true;
    try {
      const report = await rpc("fishduel_admin_fish_names",{player_id:id});
      if (!alive || current !== nameRequest || selected !== id) return;
      fishNames = new Map(report.fish.map(fish=>[fish.id,fish])); nameState = "ready";
      $("fish-name-status").textContent = report.revision === null ? "尚無雲端存檔魚名。"
        : "魚名取自最新雲端存檔（版本 " + num(report.revision) + "）· 更新於 " + date(report.as_of);
      updateNames();
    } catch (error) {
      if (!alive || current !== nameRequest || selected !== id) return;
      nameState = "error"; updateNames();
      if (error.code === "42501" || [401,403].includes(error.status)) failure({code:"42501"},"fish-name-status");
      else $("fish-name-status").textContent = "魚名暫時無法讀取，請按「重新整理魚名」重試。編號不是魚名。";
    } finally {
      if (alive && current === nameRequest && selected === id) $("refresh-fish-names").disabled = false;
    }
  }
  async function loadSolo(start = 0) {
    if (!alive || !selected) return;
    const id = selected, current = ++soloRequest;
    soloOffset = start;
    $("solo-content").hidden = true;
    for (const key of ["solo-metrics","solo-rows","solo-pending","solo-range"]) $(key).replaceChildren();
    $("solo-prev").disabled = $("solo-next").disabled = true;
    $("solo-status").textContent = "正在讀取單機比賽紀錄…";
    try {
      const report = await rpc("fishduel_admin_player_solo_history",{player_id:id,...soloQuery,page_offset:start});
      if (!alive || current !== soloRequest || selected !== id) return;
      if (!report) { $("solo-status").textContent = "找不到這位玩家，請返回清單重新整理。"; return; }
      const s = report.summary;
      if (start && start >= report.total) return loadSolo(Math.max(0,Math.ceil(report.total/report.limit)-1)*report.limit);
      $("solo-account-summary").textContent = `${num(s.total)} 次 · ${num(s.wins)} 勝 / ${num(s.losses)} 敗`;
      $("solo-event").replaceChildren(new Option("全部盃賽",""),...cupIds(report.events).map(id=>new Option(cupLabel(id),id)));
      $("solo-event").value = soloQuery.event_filter;
      $("solo-metrics").replaceChildren(...[
        ["單機參賽次數",num(s.total)],["最後參賽時間",s.last_entered_at ? date(s.last_entered_at) : "尚無參賽紀錄"],
        ["勝場",num(s.wins)],["敗場（含和局）",num(s.losses)],
      ].map(([key,value]) => metric(key,value)));
      $("solo-pending").textContent = ["entered","ready","abandoned","invalid","unknown"]
        .map(key => soloResults[key] + " " + num(s[key])).join(" · ");
      for (const attempt of report.items) {
        const row = el("tr"), fish = el("td");
        fish.append(fishName(attempt.fish_id),attempt.fish_grade
          ? el("span",attempt.fish_grade,"badge cup-grade") : el("span","評價未記錄","badge missing-grade"),
          el("small","魚隻編號 " + attempt.fish_id));
        row.append(el("td",date(attempt.entered_at)),cupCell(attempt.event),fish,
          el("td",soloResults[attempt.result] || soloResults.unknown));
        $("solo-rows").append(row);
      }
      if (!report.items.length) {
        const row = el("tr"), cell = el("td",s.total ? "沒有符合篩選的參賽紀錄。" : "尚無伺服器登錄的單機參賽紀錄。","caption");
        cell.colSpan = 4; row.append(cell); $("solo-rows").append(row);
      }
      $("solo-range").textContent = report.total ? `${num(start+1)}–${num(start+report.items.length)} / ${num(report.total)} 場` : "0 場";
      $("solo-prev").disabled = start === 0;
      $("solo-next").disabled = start + report.limit >= report.total;
      $("solo-status").textContent = "更新於 " + date(report.as_of) + "（台灣時間）";
      $("solo-content").hidden = false;
    } catch (error) {
      if (alive && current === soloRequest && selected === id) { failure(error,"solo-status"); $("solo-account-summary").textContent = "讀取失敗，請進入紀錄重試"; }
    }
  }
  async function loadRanked(start = 0) {
    if (!alive || !selected) return;
    const id = selected, current = ++rankedRequest;
    rankedOffset = start;
    $("ranked-history-content").hidden = true;
    $("player-matches").replaceChildren();
    $("ranked-history-metrics").replaceChildren();
    $("ranked-history-prev").disabled = $("ranked-history-next").disabled = true;
    $("ranked-history-status").textContent = "正在讀取積分賽紀錄…";
    try {
      const report = await rpc("fishduel_admin_player_ranked_history",{player_id:id,...rankedQuery,page_offset:start});
      if (!alive || current !== rankedRequest || selected !== id) return;
      if (!report) { $("ranked-history-status").textContent = "找不到這位玩家，請返回清單重新整理。"; return; }
      if (start && start>=report.total) return loadRanked(Math.max(0,Math.ceil(report.total/report.limit)-1)*report.limit);
      const s = report.summary;
      $("ranked-account-summary").textContent = `${num(s.total)} 場 · ${num(s.wins)} 勝 / ${num(s.losses)} 敗 / ${num(s.draws)} 和`;
      $("ranked-history-metrics").replaceChildren(...[["已結算場次",s.total],["勝",s.wins],["敗",s.losses],["和",s.draws],["歷史勝方待回填",s.unknown]].map(([k,v])=>metric(k,num(v))));
      for (const match of report.items) {
        const row = el("tr");
        for (const value of [date(match.started),match.opponent || "—",match.fish_name || "—",match.vs_bot ? "電腦新秀賽" : "真人積分",
          {win:"勝",loss:"敗",draw:"和",unknown:"歷史勝方待回填"}[match.result] || "—"]) row.append(el("td",value));
        $("player-matches").append(row);
      }
      if (!report.items.length) {
        const row=el("tr"),cell=el("td",s.total ? "沒有符合篩選的積分賽。" : "尚無已結算的積分賽紀錄。","caption");
        cell.colSpan=5;row.append(cell);$("player-matches").append(row);
      }
      $("ranked-history-range").textContent = report.total ? `${num(start+1)}–${num(start+report.items.length)} / ${num(report.total)} 場` : "0 場";
      $("ranked-history-prev").disabled = start===0;
      $("ranked-history-next").disabled = start+report.limit>=report.total;
      $("ranked-history-status").textContent = "更新於 "+date(report.as_of);
      $("ranked-history-content").hidden = false;
    } catch (error) {
      if (alive && current===rankedRequest && selected===id) {failure(error,"ranked-history-status");$("ranked-account-summary").textContent="讀取失敗，請進入紀錄重試";}
    }
  }
  async function detail(id, start = 0, focus = false) {
    if (!alive) return;
    const newSelection = selected !== id;
    selected = id; fishOffset = start;
    if (newSelection) {
      detailReport = null; fishNames.clear();
      $("solo-filters").reset(); $("ranked-history-filters").reset();
      soloQuery = {result_filter:"all",event_filter:""}; rankedQuery = {mode_filter:"all",result_filter:"all"};
      $("solo-account-summary").textContent = $("ranked-account-summary").textContent = "正在讀取…";
      void loadSolo(); void loadRanked(); void loadNames();
    }
    detailReport = null;
    const current = ++detailRequest;
    $("player-directory").hidden = true;
    $("player-detail").hidden = false;
    $("detail-content").hidden = true;
    $("detail-title").textContent = "玩家資訊";
    $("detail-status").textContent = "正在讀取玩家資訊…";
    if (focus) $("detail-title").focus();
    try {
      const report = await rpc("fishduel_admin_player_detail",{player_id:id,fish_offset:start});
      if (!alive || current !== detailRequest) return;
      if (!report) { $("detail-status").textContent = "找不到這位玩家，帳號可能已移除。請返回清單重新整理。"; return; }
      if (start && start >= report.player.fish_count) return detail(id,0);
      renderDetail(report);
    } catch (error) {
      if (alive && current === detailRequest) failure(error,"detail-status");
    }
  }
  $("player-filters").addEventListener("submit",event => { event.preventDefault(); void load(true); });
  $("refresh-players").addEventListener("click",() => void load());
  $("clear-players").addEventListener("click",() => { $("player-filters").reset(); void load(true); });
  $("players-prev").addEventListener("click",() => { offset = Math.max(0,offset-pageSize); void load(); });
  $("players-next").addEventListener("click",() => { offset += pageSize; void load(); });
  $("back-players").addEventListener("click",() => navigate(null));
  for (const tab of ["account","fish","solo","ranked","timeline"]) $("detail-tab-"+tab).addEventListener("click",()=>navigate(selected,tab));
  $("open-solo-detail").addEventListener("click",()=>navigate(selected,"solo"));
  $("open-ranked-detail").addEventListener("click",()=>navigate(selected,"ranked"));
  $("solo-filters").addEventListener("submit",event=>{event.preventDefault();soloQuery={result_filter:$("solo-result").value,event_filter:$("solo-event").value};void loadSolo();});
  $("solo-clear").addEventListener("click",()=>{$("solo-filters").reset();soloQuery={result_filter:"all",event_filter:""};void loadSolo();});
  $("ranked-history-filters").addEventListener("submit",event=>{event.preventDefault();rankedQuery={mode_filter:$("ranked-history-mode").value,result_filter:$("ranked-history-result").value};void loadRanked();});
  $("ranked-history-clear").addEventListener("click",()=>{$("ranked-history-filters").reset();rankedQuery={mode_filter:"all",result_filter:"all"};void loadRanked();});
  $("refresh-ranked-history").addEventListener("click",()=>void loadRanked(rankedOffset));
  $("ranked-history-prev").addEventListener("click",()=>void loadRanked(Math.max(0,rankedOffset-20)));
  $("ranked-history-next").addEventListener("click",()=>void loadRanked(rankedOffset+20));
  $("refresh-player-detail").addEventListener("click",() => { if (selected) { timeline.refresh(); void detail(selected,fishOffset); void loadSolo(soloOffset); void loadRanked(rankedOffset); void loadNames(); } });
  $("refresh-fish-names").addEventListener("click",() => void loadNames());
  $("refresh-solo").addEventListener("click",() => void loadSolo(soloOffset));
  $("solo-prev").addEventListener("click",() => void loadSolo(Math.max(0,soloOffset-20)));
  $("solo-next").addEventListener("click",() => void loadSolo(soloOffset+20));
  $("fish-prev").addEventListener("click",() => void detail(selected,Math.max(0,fishOffset-20)));
  $("fish-next").addEventListener("click",() => void detail(selected,fishOffset+20));
  query = readFilters();
  return {
    show(id = null, nextView = "account") {
      if (!alive) return;
      if (id) {
        view = ["account","fish","solo","ranked","timeline"].includes(nextView) ? nextView : "account";
        for (const tab of ["account","fish","solo","ranked","timeline"]) {
          $("detail-panel-"+tab).hidden = tab!==view;
          $("detail-tab-"+tab).setAttribute("aria-pressed",String(tab===view));
        }
        timeline.select(id,view==="timeline");
        if (selected !== id) void detail(id,0,true);
      } else {
        timeline.select(null);
        ++detailRequest; ++soloRequest; ++rankedRequest; ++nameRequest; selected = null; detailReport = null; fishNames.clear();
        $("player-detail").hidden = $("detail-content").hidden = true;
        $("player-directory").hidden = false;
        if (!loaded) void load();
        [...$("player-rows").querySelectorAll("button")].find(button=>button.dataset.playerId===returnTo)?.focus();
      }
    },
    dispose() {
      timeline.dispose();
      alive = false; ++listRequest; ++detailRequest; ++soloRequest; ++rankedRequest; ++nameRequest; fishNames.clear(); detailReport = null;
      $("player-rows").replaceChildren();
      for (const id of ["player-account","player-metrics","player-fish","player-matches","solo-metrics","solo-rows","solo-pending","solo-status","solo-range","fish-name-status","ranked-history-metrics","ranked-history-status","ranked-history-range","solo-account-summary","ranked-account-summary"]) $(id).replaceChildren();
      $("solo-content").hidden = true;
      $("detail-title").textContent = "玩家資訊";
      $("detail-content").hidden = $("player-list").hidden = true;
    },
  };
}
