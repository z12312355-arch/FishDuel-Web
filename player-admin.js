const $ = id => document.getElementById(id);
const number = new Intl.NumberFormat("zh-TW");
const dateFormat = new Intl.DateTimeFormat("zh-TW", {
  timeZone:"Asia/Taipei",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hour12:false,
});
const date = value => value && Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : "尚無紀錄";
const num = value => value === null || value === undefined ? "—" : number.format(value);
const cupNames = {intro_1:"初潮盃",intro_2:"溪流盃",intro_3:"白浪盃",cup_e:"新手盃",cup_d:"力鬥盃",
  cup_c:"疾流盃",cup_b:"磐石盃",cup_a:"迴影盃",cup_s:"至尊盃",cup_final:"深淵王座"};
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

export function createPlayerAdmin(rpc, accessLost) {
  let listRequest = 0, detailRequest = 0, offset = 0, total = 0, selected = null, fishOffset = 0;
  let soloRequest = 0, soloOffset = 0;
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
        ? (target === "solo-status" ? "單機紀錄功能尚未安裝，請先套用 player_admin_solo.sql。" : "玩家管理功能尚未安裝，請先套用 player_admin.sql。")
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
      button.addEventListener("click",() => { returnTo = player.id; void detail(player.id,0,true); });
      name.append(button);
      if (player.is_admin) name.append(el("span","管理員","badge"));
      name.append(el("small",player.friend_id ? "好友編號 " + player.friend_id : player.id));
      row.append(name,el("td",player.email || "—"),el("td",date(player.last_active_at)),
        el("td",num(player.fish_count)),el("td",num(player.rating)),
        el("td",player.save_revision === null ? "尚無存檔" : "版本 " + num(player.save_revision)));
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
      renderList(report);
    } catch (error) {
      if (alive && current === listRequest) failure(error,"player-status");
    }
  }
  function renderDetail(report) {
    const p = report.player;
    $("detail-title").textContent = p.display_name;
    $("detail-status").textContent = "唯讀資料 · 更新於 " + date(report.as_of) + "（台灣時間）";
    $("player-account").replaceChildren(...[
      ["Email",p.email || "—"],["帳號類型",p.is_admin ? "管理員" : "一般玩家"],
      ["玩家 UUID",p.id],["好友編號",p.friend_id || "尚未建立"],
      ["註冊時間",date(p.created_at)],["最近登入",date(p.last_sign_in_at)],
      ["最近前景回報",date(p.last_seen_at)],["雲端存檔",p.save_revision === null ? "尚無存檔" : "版本 " + num(p.save_revision)],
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
      card.append(el("h4",fish.name || fish.fish_id),el("p",fish.fish_id,"caption"),
        el("p",`飽食度（記錄值）${num(fish.recorded_satiety)} / 100 · 好感度 ${num(fish.affection)} / 100`),
        el("p","照護記錄時間 " + date(fish.measured_at),"caption"));
      if (fish.verified_revision !== null) {
        const species = {common_goldfish:"金魚",shark:"鯊魚",sunfish:"翻車魚"}[fish.species] || fish.species;
        card.append(el("p",[species,fish.body,fish.passive].filter(Boolean).join(" · ")));
        if (Array.isArray(fish.attributes)) card.append(el("p",["力量","耐久","機動","必殺"]
          .map((label,i) => label + " " + (typeof fish.attributes[i] === "number" ? num(Math.round(fish.attributes[i]*100)) : "—")).join(" · ")));
        card.append(el("p","出場招式：" + (Array.isArray(fish.skills) ? fish.skills.join("、") : "—")),
          el("p","必殺技：" + (fish.ultimate || "—")),el("p","出賽資料驗證於存檔版本 " + num(fish.verified_revision),"caption"));
      } else card.append(el("p","尚無已驗證的出賽資料","caption"));
      $("player-fish").append(card);
    }
    if (!report.fish.length) $("player-fish").append(el("p","尚無登錄的照護魚隻。","caption"));
    $("fish-range").textContent = p.fish_count ? `${num(fishOffset+1)}–${num(fishOffset+report.fish.length)} / ${num(p.fish_count)} 隻` : "0 隻";
    $("fish-prev").disabled = fishOffset === 0;
    $("fish-next").disabled = fishOffset + report.fish_limit >= p.fish_count;
    $("player-matches").replaceChildren();
    for (const match of report.recent_matches) {
      const row = el("tr");
      for (const value of [date(match.started),match.opponent || "—",match.fish_name || "—",
        match.vs_bot ? "電腦新秀賽" : "真人積分",{win:"勝",loss:"敗",draw:"和",unknown:"歷史勝方待回填"}[match.result] || "—"]) row.append(el("td",value));
      $("player-matches").append(row);
    }
    if (!report.recent_matches.length) {
      const cell = el("td","尚無已結算的積分賽紀錄。","caption");
      cell.colSpan = 5;
      const row = el("tr"); row.append(cell); $("player-matches").append(row);
    }
    $("detail-content").hidden = false;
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
      const report = await rpc("fishduel_admin_player_solo",{player_id:id,page_offset:start});
      if (!alive || current !== soloRequest || selected !== id) return;
      if (!report) { $("solo-status").textContent = "找不到這位玩家，請返回清單重新整理。"; return; }
      const s = report.summary;
      if (start && start >= s.total) return loadSolo(Math.max(0,Math.ceil(s.total/report.limit)-1)*report.limit);
      $("solo-metrics").replaceChildren(...[
        ["單機參賽次數",num(s.total)],["最後參賽時間",s.last_entered_at ? date(s.last_entered_at) : "尚無參賽紀錄"],
        ["勝場",num(s.wins)],["敗場（含和局）",num(s.losses)],
      ].map(([key,value]) => metric(key,value)));
      $("solo-pending").textContent = ["entered","ready","abandoned","invalid","unknown"]
        .map(key => soloResults[key] + " " + num(s[key])).join(" · ");
      for (const attempt of report.items) {
        const row = el("tr"), fish = el("td",attempt.fish_name || attempt.fish_id);
        if (attempt.fish_name) fish.append(el("small",attempt.fish_id));
        row.append(el("td",date(attempt.entered_at)),el("td",cupNames[attempt.event] || attempt.event),fish,
          el("td",soloResults[attempt.result] || soloResults.unknown));
        $("solo-rows").append(row);
      }
      if (!report.items.length) {
        const row = el("tr"), cell = el("td","尚無伺服器登錄的單機參賽紀錄。","caption");
        cell.colSpan = 4; row.append(cell); $("solo-rows").append(row);
      }
      $("solo-range").textContent = s.total ? `${num(start+1)}–${num(start+report.items.length)} / ${num(s.total)} 場` : "0 場";
      $("solo-prev").disabled = start === 0;
      $("solo-next").disabled = start + report.limit >= s.total;
      $("solo-status").textContent = "更新於 " + date(report.as_of) + "（台灣時間）";
      $("solo-content").hidden = false;
    } catch (error) {
      if (alive && current === soloRequest && selected === id) failure(error,"solo-status");
    }
  }
  async function detail(id, start = 0, focus = false) {
    if (!alive) return;
    const newSelection = selected !== id || focus;
    selected = id; fishOffset = start;
    if (newSelection) void loadSolo();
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
  $("back-players").addEventListener("click",() => {
    ++detailRequest; ++soloRequest; selected = null;
    $("player-detail").hidden = true;
    $("detail-content").hidden = true;
    $("player-directory").hidden = false;
    [...$("player-rows").querySelectorAll("button")].find(button => button.dataset.playerId === returnTo)?.focus();
  });
  $("refresh-player-detail").addEventListener("click",() => { if (selected) { void detail(selected,fishOffset); void loadSolo(soloOffset); } });
  $("refresh-solo").addEventListener("click",() => void loadSolo(soloOffset));
  $("solo-prev").addEventListener("click",() => void loadSolo(Math.max(0,soloOffset-20)));
  $("solo-next").addEventListener("click",() => void loadSolo(soloOffset+20));
  $("fish-prev").addEventListener("click",() => void detail(selected,Math.max(0,fishOffset-20)));
  $("fish-next").addEventListener("click",() => void detail(selected,fishOffset+20));
  query = readFilters();
  return {
    show() { if (!loaded) void load(); },
    dispose() {
      alive = false; ++listRequest; ++detailRequest; ++soloRequest;
      $("player-rows").replaceChildren();
      for (const id of ["player-account","player-metrics","player-fish","player-matches","solo-metrics","solo-rows","solo-pending","solo-status","solo-range"]) $(id).replaceChildren();
      $("solo-content").hidden = true;
      $("detail-title").textContent = "玩家資訊";
      $("detail-content").hidden = $("player-list").hidden = true;
    },
  };
}
