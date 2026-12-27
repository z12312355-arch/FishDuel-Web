const element = (id) => document.getElementById(id);
const message = element("message");
const status = element("save-state");
const signIn = element("sign-in");
const switchAccount = element("switch-account");
const enterGame = element("enter-game");
const retry = element("retry");
const guestPlay = element("guest-play");
const guestImport = element("guest-import");
const guestSkip = element("guest-skip");
const guestNote = element("guest-note");
const productionSite = "https://myfishking.vercel.app/";
const legacyOrigin = "https://z12312355-arch.github.io";
const inviteKey = "fishduel-friend-invite";
const authStorageKey = "fishduel-google-session";
const inviteCode = new URL(location.href).searchParams.get("duel")?.toUpperCase();
const hasInvite = /^[0-9A-F]{10}$/.test(inviteCode || "");
const guestKey = "fishduel-guest-save";
const guestLock = "fishduel-play-guest";
const saveLimit = 2097152;

// Analytics starts with a play attempt. Failure to load/send it cannot block play.
function startInsights(account = null) {
  try {
  const cloud = window.fishDuelCloud;
  window.fishDuelInsights?.stop?.();
  window.fishDuelInsights = {record(){},stop(){}};
  if (!cloud || cloud.gameAdmin || cloud.toolsMode || navigator.webdriver) return;
  const buffered = [];
  const fresh = !cloud.getSave();
  const loadingStartedAt = performance.now();
  let stopped = false;
  const bridge = {record:(kind,detail)=>{if(!stopped && buffered.length<60)buffered.push([kind,detail]);},stop:()=>{stopped=true;buffered.length=0;}};
  window.fishDuelInsights = bridge;
  void import('./player-telemetry.js?v=cup-d-view-1').then(({installTelemetry}) => {
    if(stopped) return;
    let browser = null;
    if(cloud.guest) {
      browser = localStorage.getItem('fishduel-visitor-id') || crypto.randomUUID();
      localStorage.setItem('fishduel-visitor-id',browser);
    }
    const tracker = installTelemetry({identity:{account,browser},fresh,loadingStartedAt,
      build:element('report-dialog')?.dataset.build || 'unknown',
      send:async (batch,identity,keepalive) => {
        const {client,config} = await connectAuth();
        const headers = {apikey:config.key,'Content-Type':'application/json'};
        if(identity.account) {
          const {data} = await client.auth.getSession();
          if(data.session?.user.id!==identity.account) {bridge.stop();return {excluded:true};}
          headers.Authorization='Bearer '+data.session.access_token;
        }
        const response=await fetch(config.url+'/rest/v1/rpc/fishduel_record_events',{
          method:'POST',headers,body:JSON.stringify({batch,browser_id:identity.browser}),
          keepalive,signal:AbortSignal.timeout(7000),cache:'no-store'});
        if(!response.ok) throw Error('analytics unavailable');
        return response.json();
      }});
    bridge.record=tracker.record;bridge.stop=()=>{stopped=true;tracker.stop();};
    for(const [kind,detail] of buffered.splice(0)) tracker.record(kind,detail);
  }).catch(()=>bridge.stop());
  } catch { /* Analytics setup must not prevent the game from starting. */ }
}
let connecting;
let canMovePlayTab = () => false;
let tabWork = 0;
const movedTabKey = "fishduel-tab-moved";
const tabMoveTimeout = 8000;
retry.onclick = () => location.reload();
let beforePlay;

function entryText(target, source) {
  if (window.fishDuelLanguage) window.fishDuelLanguage.setText(target, source);
  else target.textContent = source;
}

function dialogText(source) {
  return window.fishDuelLanguage?.translate?.(source) ?? source;
}

function englishGame() {
  return window.fishDuelLanguage?.read() === "en";
}

// Keep the Web Lock until the old document actually unloads. Revoking a lock
// with `steal` would leave its JS/game running and able to overwrite the outbox.
async function withPlayTab(name, play, move = false) {
  let channel;
  try { channel = new BroadcastChannel(name); } catch { /* Older browsers can retry after closing the other tab. */ }
  let acquired = false, moving = false, ping;
  const expires = Date.now() + tabMoveTimeout;
  const requestMove = () => channel?.postMessage({type: "continue-here", expires});
  try {
    if (move) {
      entryText(message, "正在等候另一個分頁完成存檔…");
      ping = setInterval(requestMove, 300);
      requestMove();
    }
    await navigator.locks.request(name, move ? {signal: AbortSignal.timeout(tabMoveTimeout)} : {ifAvailable: true}, async lock => {
      if (!lock) return;
      acquired = true;
      if (ping) clearInterval(ping);
      retry.hidden = true;
      enterGame.hidden = true;
      if (channel) channel.onmessage = event => {
        if (event.data?.type !== "continue-here" || !Number.isFinite(event.data.expires)
            || event.data.expires < Date.now() || moving || tabWork || !canMovePlayTab()) return;
        try { sessionStorage.setItem(movedTabKey, "1"); } catch { return; }
        moving = true;
        location.reload();
      };
      await play();
    });
  } catch (error) {
    if (acquired || error.name !== "TimeoutError") throw error;
  } finally {
    if (ping) clearInterval(ping);
    channel?.close();
  }
  if (acquired) return;
  entryText(message, move
    ? "另一個分頁尚未完成切換。請回到該分頁確認存檔後再試；若仍無回應，請關閉該遊戲分頁。"
    : "遊戲已在另一個分頁開啟。可在此接續，原分頁會回到封面。");
  entryText(enterGame, "在此分頁繼續");
  guestPlay.hidden = true;
  enterGame.hidden = false;
  enterGame.disabled = false;
  signIn.disabled = false;
  switchAccount.disabled = false;
  retry.hidden = false;
  enterGame.onclick = () => {
    if (enterGame.disabled) return;
    enterGame.disabled = true;
    signIn.disabled = true;
    switchAccount.disabled = true;
    void withPlayTab(name, play, true).catch(() => {
      entryText(message, "無法讀取遊戲進度，請重新載入。");
      retry.hidden = false;
      switchAccount.disabled = false;
      signIn.disabled = false;
    });
  };
}

// These entry points return their whole operation, including response handling.
// A handoff must not interrupt a purchase, birth, rename, match, or save request.
function trackTabWork(target, names) {
  if (!target) return;
  for (const name of names) {
    const operation = target[name];
    if (!operation) continue;
    target[name] = async function (...args) {
      tabWork++;
      try { return await operation.apply(this, args); }
      finally { tabWork--; }
    };
  }
}

function saveWarning(text) {
  entryText(status, text);
  status.hidden = false;
}

window.installFishDuelSocial?.(connectAuth, googleLogin);

const reportScreens = {
    title_scene:["封面","Title"], aquarium:["魚缸","Tank"], fishing_scene:["碼頭","Pier"],
    raising_scene:["育成","Training"], my_fish_scene:["我的魚","My Fish"],
    breeding_scene:["配對","Breeding"], competition_scene:["比賽","Competition"],
    battle_scene:["對戰","Battle"], friend_lobby:["玩家對戰","Player Battles"],
    club_guide:["指南","Guide"], club_guide_index:["指南","Guide"], settings:["設定","Settings"]
  };

function installProblemReports() {
  const dialog = element("report-dialog");
  if (!dialog) return;
  const form = element("report-form");
  const messageBox = element("report-message"), file = element("report-image");
  const filename = element("report-filename");
  const send = element("report-send"), close = element("report-close");
  const result = element("report-result");
  let screen, locale, operation, browserId, sending = false, sent = false;
  const version = dialog.dataset.version + "." + dialog.dataset.build.replace(/^fishduel-|\.pck$/g, "");
  function showAttachment() {
    filename.textContent = file.files[0]?.name || "";
    filename.hidden = !filename.textContent;
  }
  function open(location) {
    if (dialog.open) return;
    if (sent || screen !== location) {
      form.reset();
      operation = null;
    }
    showAttachment();
    sent = false;
    screen = location;
    locale = window.fishDuelLanguage.read();
    for (const label of dialog.querySelectorAll("[data-report-label]")) entryText(label, label.dataset.reportLabel);
    const name = (reportScreens[screen] || reportScreens.settings)[Number(locale === "en")];
    element("report-context").textContent = [name, dialog.dataset.version, locale === "en" ? "English" : "繁體中文"].join(" · ");
    result.textContent = "";
    messageBox.disabled = file.disabled = send.disabled = false;
    dialog.showModal();
  }
  async function encodeScreenshot(source) {
    if (!source) return null;
    if (source.size > 8 * 1024 * 1024 || !["image/jpeg","image/png","image/webp"].includes(source.type)) throw Error("image");
    const picture = new Image();
    const url = URL.createObjectURL(source);
    try {
      picture.src = url;
      await picture.decode();
      const scale = Math.min(1, 900 / Math.max(picture.width, picture.height));
      const canvas = document.createElement("canvas");
      for (const factor of [1, 0.7, 0.5]) {
        canvas.width = Math.max(1, Math.round(picture.width * scale * factor));
        canvas.height = Math.max(1, Math.round(picture.height * scale * factor));
        canvas.getContext("2d").drawImage(picture, 0, 0, canvas.width, canvas.height);
        const jpeg = canvas.toDataURL("image/jpeg", 0.75).split(",")[1];
        if (jpeg && jpeg.length <= 180000) return jpeg;
      }
    } catch { /* Report an unreadable attachment and keep the draft. */ }
    finally { URL.revokeObjectURL(url); }
    throw Error("image");
  }
  form.addEventListener("input", () => { operation = null; messageBox.setCustomValidity(""); });
  file.addEventListener("change", showAttachment);
  form.onsubmit = async event => {
    event.preventDefault();
    if (sending || sent) return;
    if (!messageBox.value.trim()) {
      messageBox.setCustomValidity(dialogText("遇到什麼問題？"));
      messageBox.reportValidity();
      return;
    }
    sending = send.disabled = close.disabled = messageBox.disabled = file.disabled = true;
    entryText(result, "正在送出…");
    try {
      operation ||= crypto.randomUUID();
      if (!browserId) {
        browserId = localStorage.getItem("fishduel-report-browser") || crypto.randomUUID();
        localStorage.setItem("fishduel-report-browser",browserId);
      }
      const screenshot = await encodeScreenshot(file.files[0]);
      const {client} = await connectAuth();
      const {data,error} = await client.rpc("fishduel_report_problem", {
        operation_id:operation, browser_id:browserId, game_version:version, game_screen:screen,
        game_locale:locale, message:messageBox.value.trim(), jpeg_base64:screenshot
      }).abortSignal(AbortSignal.timeout(15000));
      if (error || data !== true) throw Error(error?.message || "unavailable");
      sent = true;
      entryText(result, "已收到你的回報。");
      close.disabled = false;
      close.focus();
    } catch (error) {
      entryText(result, error.message === "image" ? "請選擇 8 MB 以內的 JPG、PNG 或 WebP 圖片。" :
        error.message === "report_limit" ? "請稍後再回報。" : "暫時無法送出，請重試。");
    } finally {
      sending = close.disabled = false;
      messageBox.disabled = file.disabled = send.disabled = sent;
    }
  };
  dialog.oncancel = e => { if (sending) e.preventDefault(); };
  close.onclick = () => dialog.close();
  element("entry-report").onclick = () => open("title_scene");
  window.fishDuelReports = {open};
}
installProblemReports();

function installReportInbox() {
  const dialog = element("report-inbox");
  if (!dialog) return;
  const list = element("inbox-list");
  const detail = element("inbox-detail");
  const tabs = element("inbox-tabs");
  const more = element("inbox-more");
  const status = element("inbox-status");
  const zoom = element("inbox-zoom");
  const image = element("inbox-image");
  const change = element("inbox-change");
  let generation = 0, resolved = false, cursor = null;

  async function request(inbox_action, report_id = null, showResolved = false) {
    const {client} = await connectAuth();
    const {data, error} = await client.rpc("fishduel_admin_report_inbox", {
      inbox_action, report_id, resolved: showResolved
    }).abortSignal(AbortSignal.timeout(8000));
    if (error) throw error;
    return data;
  }

  function refreshCount(callback) {
    request("count").then(count => callback(Number(count))).catch(() => {});
  }

  function meta(report) {
    const english = window.fishDuelLanguage.read() === "en";
    const locale = english ? "en" : "zh-TW";
    const screen = Object.hasOwn(reportScreens, report.screen) ? reportScreens[report.screen] : [report.screen, report.screen];
    const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(report.created_at)) / 60000));
    const when = minutes < 60
      ? new Intl.RelativeTimeFormat(locale, {numeric:"auto"}).format(-minutes, "minute")
      : new Intl.DateTimeFormat(locale, {dateStyle:"short", timeStyle:"short"}).format(new Date(report.created_at));
    return [screen[Number(english)], report.locale === "en" ? "English" : "繁體中文", when].join(" · ");
  }

  async function load(append = false) {
    const current = ++generation;
    if (!append) {
      cursor = null;
      list.replaceChildren();
    }
    detail.hidden = true;
    image.removeAttribute("src");
    zoom.classList.remove("enlarged");
    entryText(element("inbox-zoom-label"), "放大截圖");
    tabs.hidden = list.hidden = false;
    more.hidden = true;
    element("inbox-pending").setAttribute("aria-pressed", !resolved);
    element("inbox-resolved").setAttribute("aria-pressed", resolved);
    entryText(status, "正在載入回報…");
    try {
      const reports = await request("list", cursor, resolved);
      if (generation !== current) return;
      for (const report of reports.slice(0, 25)) {
        const row = document.createElement("button");
        row.type = "button";
        row.textContent = report.preview + (report.preview.length >= 96 ? "…" : "");
        const subtitle = document.createElement("small");
        subtitle.textContent = [report.read_at ? "" : dialogText("未讀"), meta(report)].filter(Boolean).join(" · ");
        row.append(subtitle);
        row.onclick = () => showReport(report);
        list.append(row);
      }
      if (reports.length > 25) {
        cursor = reports[24].operation;
        more.hidden = false;
        entryText(more, "載入更多");
        more.onclick = () => load(true);
      }
      entryText(status, list.childElementCount ? "" : "這裡目前沒有回報。");
    } catch {
      if (generation !== current) return;
      entryText(status, "暫時無法載入回報。");
      more.hidden = false;
      entryText(more, "重試");
      more.onclick = () => load(append);
    }
  }

  async function showReport(report) {
    const current = ++generation;
    tabs.hidden = list.hidden = more.hidden = true;
    detail.hidden = false;
    zoom.hidden = change.hidden = true;
    element("inbox-description").textContent = "";
    element("inbox-meta").textContent = meta(report);
    entryText(status, "正在載入回報…");
    try {
      const data = await request("open", report.operation);
      if (generation !== current) return;
      element("inbox-meta").textContent += " · v" + data.version;
      element("inbox-description").textContent = data.description;
      if (data.screenshot) image.src = "data:image/jpeg;base64," + data.screenshot;
      zoom.hidden = !data.screenshot;
      change.hidden = false;
      entryText(change, data.resolved ? "重新開啟" : "標記已處理");
      entryText(status, "");
      change.onclick = async () => {
        change.disabled = true;
        try {
          if (!await request("resolve", report.operation, !data.resolved)) throw Error();
          if (generation === current) load();
        } catch {
          if (generation === current) entryText(status, "暫時無法更新回報。");
        } finally {
          change.disabled = false;
        }
      };
    } catch {
      if (generation === current) entryText(status, "暫時無法載入回報。");
    }
  }

  zoom.onclick = () => {
    const enlarged = zoom.classList.toggle("enlarged");
    entryText(element("inbox-zoom-label"), enlarged ? "縮小截圖" : "放大截圖");
  };
  element("inbox-pending").onclick = () => { resolved = false; load(); };
  element("inbox-resolved").onclick = () => { resolved = true; load(); };
  element("inbox-back").onclick = () => load();
  element("inbox-close").onclick = () => dialog.close();
  dialog.addEventListener("close", () => {
    generation++;
    image.removeAttribute("src");
  });

  window.fishDuelReportInbox = {
    refreshCount,
    open(callback) {
      if (dialog.open) return;
      for (const node of dialog.querySelectorAll("[data-inbox-text]")) entryText(node, node.dataset.inboxText);
      entryText(element("inbox-zoom-label"), "放大截圖");
      dialog.addEventListener("close", () => refreshCount(callback), {once:true});
      dialog.showModal();
      resolved = false;
      load();
    }
  };
}
installReportInbox();

function installAnnouncements() {
  const dialog = element("announcements-dialog");
  if (!dialog) return;
  const form = element("announcement-editor");
  const picker = element("announcement-select");
  const library = element("announcement-library");
  const cancel = element("announcement-cancel");
  const save = element("announcement-save");
  const badge = element("announcement-badge");
  const entry = element("entry-announcements");
  const reload = element("announcements-retry");
  const list = element("announcements-list");
  const result = element("announcements-status");
  const fields = ["title", "body", "title_en", "body_en"];
  const {state, published_at: start, expires_at: end} = form.elements;
  const stateLabels = {draft:"草稿", scheduled:"預約中", published:"已發布", expired:"已到期", archived:"已封存"};
  let admin, id, revision, dirty, busy, statusChanged, posts = [];
  let account, timer, expiryTimer, generation = 0, visible = [];
  let offerOnEntry = false;
  const guestKey = "fishduel-announcements-read";
  let guestRead = new Set();
  try { guestRead = new Set(JSON.parse(localStorage.getItem(guestKey) || "[]")); } catch {}

  async function rpc(name, parameters) {
    const {client} = await connectAuth();
    const {data, error} = await client.rpc(name, parameters).abortSignal(AbortSignal.timeout(8000));
    if (error) throw error;
    return data;
  }

  // datetime-local has no timezone. Encode the Taiwan wall time explicitly, independent of the device.
  const taipei = value => value ? new Date(Date.parse(value) + 8 * 3600000).toISOString().slice(0,16) : "";
  const instant = value => value ? value + ":00+08:00" : null;
  const selected = () => posts.find(post => post.id === id);

  function editLanguage(language) {
    form.dataset.language = language;
    for (const button of form.querySelectorAll("[data-lang]")) {
      button.setAttribute("aria-pressed", String(button.dataset.lang === language));
    }
  }
  for (const button of form.querySelectorAll("[data-lang]")) {
    button.onclick = () => editLanguage(button.dataset.lang);
  }
  form.addEventListener("invalid", event => {
    if (fields.includes(event.target.name)) editLanguage(event.target.name.endsWith("_en") ? "en" : "zh");
  }, true);

  function timing() {
    const scheduled = state.value === "scheduled";
    start.parentElement.hidden = !scheduled;
    start.required = scheduled;
    start.disabled = !scheduled;
    end.parentElement.hidden = !scheduled && state.value !== "published";
    end.disabled = end.parentElement.hidden;
    cancel.hidden = selected()?.status !== "scheduled";
    save.disabled = statusChanged || state.value === "expired";
    cancel.disabled = Boolean(statusChanged);
  }

  function selectPost(post) {
    id = post?.id ?? crypto.randomUUID();
    revision = post?.revision ?? 0;
    picker.value = post?.id ?? "";
    editLanguage(englishGame() && post?.title_en ? "en" : "zh");
    for (const item of library.children) item.setAttribute("aria-current", String(item.value === picker.value));
    for (const key of fields) form.elements[key].value = post?.[key] ?? "";
    state.value = post?.status ?? "draft";
    badge.dataset.status = state.value;
    entryText(badge, stateLabels[state.value]);
    entryText(state.querySelector('[value="published"]'), state.value === "published" ? "保持發布" : "立即發布");
    start.value = state.value === "scheduled" ? taipei(post.published_at) : "";
    end.value = ["scheduled","published"].includes(state.value) ? taipei(post.expires_at) : "";
    const dates = element("announcement-window");
    dates.hidden = !["published","expired"].includes(state.value);
    dates.textContent = dates.hidden ? "" : [post.published_at, post.expires_at]
      .filter(Boolean).map(value => taipei(value).replace("T", " ")).join(" – ");
    statusChanged = dirty = false;
    timing();
  }

  function renderPicker() {
    picker.replaceChildren();
    library.replaceChildren();
    library.setAttribute("aria-label", dialogText("選擇公告"));
    for (const post of [null, ...posts]) {
      const title = post ? (englishGame() && post.title_en || post.title) : dialogText("新增公告");
      const label = post ? dialogText(stateLabels[post.status]) : "";
      picker.add(new Option(post ? label + " · " + title : title, post?.id ?? ""));
      const item = document.createElement("button");
      item.type = "button";
      item.value = post?.id ?? "";
      if (post) {
        const tag = document.createElement("span");
        tag.dataset.status = post.status;
        tag.textContent = label;
        item.append(tag);
      }
      item.append(title);
      item.onclick = () => switchPost(item.value);
      item.setAttribute("aria-current", String(item.value === (revision ? id : "")));
      library.append(item);
    }
    picker.value = revision ? id : "";
  }

  function updateStatuses(now) {
    if (!admin || !dialog.open || busy) return;
    let changed = false;
    for (const post of posts) {
      if (post.state !== "published") continue;
      const status = Date.parse(post.published_at) > now ? "scheduled" :
        Date.parse(post.expires_at) <= now ? "expired" : "published";
      if (post.status === status) continue;
      changed = true;
      post.status = status;
      if (post.id === id) {
        if (!dirty) selectPost(post);
        else {
          statusChanged = true;
          entryText(badge, stateLabels[status]);
          badge.dataset.status = status;
          timing();
          entryText(result, "排程狀態已變更，請重新載入。");
          reload.hidden = false;
        }
      }
    }
    if (changed) renderPicker();
  }

  // Keep the original text for copying, screen readers and refresh comparisons.
  // Some system emoji fonts render U+1FA99 as a missing glyph.
  function appendPostText(node, text) {
    for (const part of text.split(/(🪙[\uFE0E\uFE0F]?)/u)) {
      if (!part.startsWith("🪙")) {
        node.append(part);
        continue;
      }
      const coin = document.createElement("span");
      coin.className = "announcement-coin";
      coin.textContent = part;
      node.append(coin);
    }
  }

  function renderPosts() {
    const english = englishGame();
    const date = new Intl.DateTimeFormat(english ? "en" : "zh-TW", {dateStyle:"medium", timeZone:"Asia/Taipei"});
    const previous = Array.from(list.children);
    const cards = visible.map(post => {
      const existing = previous.find(card => card.dataset.postId === post.id);
      const card = existing ?? document.createElement("article");
      card.dataset.postId = post.id;
      const title = document.createElement("h3");
      const when = document.createElement("time");
      const body = document.createElement("p");
      const englishPost = english && post.title_en;
      card.lang = englishPost ? "en" : "zh-Hant";
      appendPostText(title, englishPost ? post.title_en : post.title);
      appendPostText(body, englishPost ? post.body_en : post.body);
      when.dateTime = post.published_at;
      when.textContent = date.format(new Date(post.published_at));
      if (!existing || existing.children[0].dateTime !== when.dateTime ||
          existing.children[1].textContent !== title.textContent || existing.children[2].textContent !== body.textContent) {
        card.replaceChildren(when, title, body);
      }
      return card;
    });
    if (previous.length !== cards.length || cards.some((card, i) => previous[i] !== card)) list.replaceChildren(...cards);
    entryText(result, cards.length ? "" : "目前沒有公告。");
  }

  function updateDot() {
    const unread = visible.some(post => post.unread);
    entry.toggleAttribute("data-unread", unread);
    if (unread) entry.setAttribute("aria-label", dialogText("未讀公告"));
    else entry.removeAttribute("aria-label");
  }

  // A local monotonic deadline may only remove content. Only the server can add it.
  function expire() {
    clearTimeout(expiryTimer);
    const remaining = visible.filter(post => post.deadline > performance.now());
    if (remaining.length !== visible.length) {
      visible = remaining;
      if (dialog.open && !admin && list.childElementCount) renderPosts();
      updateDot();
    }
    const next = Math.min(...visible.map(post => post.deadline));
    if (Number.isFinite(next)) expiryTimer = setTimeout(expire, Math.min(2147483647, Math.max(1, next - performance.now())));
  }

  async function markRead() {
    const unread = visible.filter(post => post.unread);
    if (!unread.length) return;
    const ids = unread.map(post => post.id);
    if (account) {
      try { await rpc("fishduel_read_announcements", {post_ids:ids}); }
      catch { return; } // Retry while the list is open.
    } else {
      for (const key of ids) guestRead.add(key);
      try { localStorage.setItem(guestKey, JSON.stringify([...guestRead])); } catch {}
    }
    for (const post of unread) post.unread = false;
    updateDot();
  }

  async function refresh() {
    clearTimeout(timer);
    const ticket = ++generation;
    expire();
    if (document.hidden) return;
    const reading = dialog.open && !admin;
    const sent = performance.now();
    let delay = 30000;
    try {
      const data = await rpc("fishduel_announcement_feed", {with_content:reading});
      if (ticket !== generation || document.hidden) return;
      const now = Date.parse(data.server_now);
      updateStatuses(now);
      visible = data.posts.map(post => ({
        ...post, unread: post.unread && (Boolean(account) || !guestRead.has(post.id)),
        deadline: post.expires_at ? sent + Date.parse(post.expires_at) - now : Infinity
      }));
      expire();
      updateDot();
      delay = Math.min(delay, data.refresh_ms, ...visible.map(post => post.deadline - sent));
      if (reading && dialog.open && !admin) {
        reload.hidden = true;
        renderPosts();
        void markRead();
      } else if (offerOnEntry) {
        // Only the initial home screen check may open the reader. Later updates use the badge.
        offerOnEntry = false;
        if (entry.hasAttribute("data-unread") && !element("entry").hidden && !document.querySelector("dialog[open]")) open();
      }
      delay = Math.max(250, delay - (performance.now() - sent));
    } catch {
      if (ticket === generation && reading && dialog.open && !admin) {
        entryText(result, "無法更新公告，請重試。");
        reload.hidden = false;
      }
    } finally {
      if (ticket === generation && !document.hidden) timer = setTimeout(refresh, delay);
    }
  }

  async function loadPosts() {
    reload.hidden = form.hidden = true;
    list.replaceChildren();
    entryText(result, "正在載入公告…");
    if (!admin) return refresh();
    busy = true;
    try {
      posts = await rpc("fishduel_admin_announcements");
      renderPicker();
      selectPost();
      form.hidden = false;
      entryText(result, "");
    } catch {
      entryText(result, "暫時無法載入公告。");
      reload.hidden = false;
    } finally {
      busy = false;
    }
  }

  function open(manage = false) {
    if (dialog.open) return;
    offerOnEntry = false;
    admin = manage === true;
    dirty = false;
    for (const label of dialog.querySelectorAll("[data-announcement-label]")) {
      entryText(label, label.dataset.announcementLabel);
    }
    entryText(element("announcements-title"), admin ? "公告管理" : "公告");
    dialog.showModal();
    loadPosts();
  }

  const canDiscard = () => !dirty || window.confirm(dialogText("有未儲存的變更，要放棄嗎？"));
  element("announcements-close").onclick = () => { if (!busy && canDiscard()) dialog.close(); };
  dialog.oncancel = event => { if (busy || !canDiscard()) event.preventDefault(); };
  dialog.addEventListener("close", () => {
    form.hidden = true;
    form.reset();
    posts = [];
    library.replaceChildren();
    picker.replaceChildren();
    list.replaceChildren();
    admin = false;
    refresh();
  });
  reload.onclick = () => { if (!busy && canDiscard()) { dirty = false; loadPosts(); } };
  function switchPost(key) {
    if (busy || !canDiscard()) { picker.value = revision ? id : ""; return; }
    selectPost(posts.find(post => post.id === key));
    entryText(result, "");
    reload.hidden = true;
  }
  picker.onchange = () => switchPost(picker.value);
  state.onchange = timing;
  form.oninput = event => { if (event.target !== picker) dirty = true; };
  cancel.onclick = () => {
    if (busy) return;
    state.value = "draft";
    dirty = true;
    timing();
    form.requestSubmit();
  };
  function showError(message) {
    entryText(result, message);
    dialog.scrollTop = 0;
  }
  form.onsubmit = async event => {
    event.preventDefault();
    if (busy || !admin || statusChanged) return;
    const values = Object.fromEntries(fields.map(key => [key, form.elements[key].value.trim()]));
    if (Boolean(values.title_en) !== Boolean(values.body_en)) {
      editLanguage("en");
      return showError("請同時填寫英文標題與內容。");
    }
    const mode = state.value;
    if (mode === "expired") return showError("請選擇發布方式。");
    const from = mode === "scheduled" ? instant(start.value) : null;
    const until = ["scheduled","published"].includes(mode) ? instant(end.value) : null;
    if (until && from && Date.parse(until) <= Date.parse(from)) return showError("下架時間須晚於發布時間及目前時間。");
    const canceled = selected()?.status === "scheduled" && mode === "draft";
    busy = true;
    for (const control of form.elements) control.disabled = true;
    entryText(result, "正在儲存公告…");
    try {
      const saved = await rpc("fishduel_admin_schedule_announcement", {
        post_id: id, expected_revision: revision, new_state: mode,
        new_published_at: from, new_expires_at: until,
        ...Object.fromEntries(fields.map(key => ["new_" + key, values[key]]))
      });
      saved.status = mode;
      posts = [saved, ...posts.filter(post => post.id !== saved.id)];
      renderPicker();
      selectPost(saved);
      reload.hidden = true;
      entryText(result, canceled ? "排程已取消，公告已轉為草稿。" : "公告已儲存。");
      dialog.scrollTop = 0;
      refresh();
    } catch (error) {
      reload.hidden = error.code !== "40001";
      if (error.message === "announcement_start_passed") showError("請填寫未來的發布時間。");
      else if (error.message === "invalid_announcement_window") showError("下架時間須晚於發布時間及目前時間。");
      else showError(reload.hidden ? "暫時無法儲存公告，請重試。" : "公告已被更新。請先複製你的修改，再重新載入。");
    } finally {
      for (const control of form.elements) control.disabled = false;
      busy = false;
      timing();
    }
  };
  entry.onclick = () => open();
  element("entry-announcement-admin").onclick = () => open(true);
  // A slow feed must not interrupt a player who already chose play, login or settings.
  element("entry").addEventListener("click", () => { offerOnEntry = false; }, {capture:true, once:true});
  document.addEventListener("visibilitychange", refresh);
  window.addEventListener("online", refresh);
  window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
  window.fishDuelAnnouncements = {
    open, get unread() { return entry.hasAttribute("data-unread"); },
    start(userId) { account = userId; offerOnEntry = true; refresh(); }
  };
}
installAnnouncements();

// Start only after the game has opened its aquarium. Guest play stays local
// even when the aggregate activity service is unavailable.
let activityStarted = false;
const lastActivity = new Map();
async function reportActivity(kind) {
  if(kind==='action') window.fishDuelInsights?.record('care_action');
  const cloud = window.fishDuelCloud;
  if (!cloud || cloud.toolsMode || cloud.gameAdmin || navigator.webdriver) return;
  if (!activityStarted) {
    if (kind !== "tank") return;
    activityStarted = true;
    setInterval(() => reportActivity("visible"),60000);
    document.addEventListener("visibilitychange",() => reportActivity(window.fishDuelTankActive ? "tank" : "visible"));
  }
  if (document.visibilityState !== "visible" || Date.now() - (lastActivity.get(kind) || 0) < 55000) return;
  lastActivity.set(kind,Date.now());
  try {
    const {client,config} = await connectAuth();
    if (cloud.guest) {
      const key = "fishduel-visitor-id";
      let visitor = localStorage.getItem(key);
      if (!visitor) { visitor = crypto.randomUUID(); localStorage.setItem(key,visitor); }
      const response = await fetch(config.url + "/rest/v1/rpc/fishduel_activity_ping", {
        method:"POST",headers:{apikey:config.key,"Content-Type":"application/json"},
        body:JSON.stringify({browser_id:visitor,event_kind:kind}),signal:AbortSignal.timeout(7000)
      });
      if (!response.ok) throw Error("activity unavailable");
    } else {
      const {error} = await client.rpc("fishduel_activity_ping",{browser_id:null,event_kind:kind}).abortSignal(AbortSignal.timeout(7000));
      if (error) throw error;
    }
  } catch { lastActivity.delete(kind); }
}
window.fishDuelActivity = {record:reportActivity};

function connectAuth() {
  if (!connecting) {
    connecting = (async () => {
      const config = await fetch("./cloud-config.json", {
        cache: "no-store", signal: AbortSignal.timeout(8000)
      }).then(response => response.json());
      if (!config.url || !config.key) throw new Error("Missing cloud configuration");
      const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.95.3/+esm");
      const client = createClient(config.url, config.key, {
        auth: { flowType: "pkce", storageKey: authStorageKey, detectSessionInUrl: false },
        global: { fetch(input, options) {
          const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
          if (window.fishDuelContentVersion) headers.set("x-client-info","fishduel/"+window.fishDuelContentVersion);
          headers.set("Accept-Language", englishGame() ? "en-x-fishduel" : "zh-TW-x-fishduel");
          return fetch(input, {...options, headers});
        } }
      });
      return { client, config };
    })().catch(error => {
      connecting = null;
      throw error;
    });
  }
  return connecting;
}

async function googleLogin() {
  const { client } = await connectAuth();
  const current = await client.auth.getSession();
  if (current.error) throw current.error;
  const method = current.data.session?.user?.is_anonymous ? "linkIdentity" : "signInWithOAuth";
  const { error } = await client.auth[method]({
    provider: "google",
    options: { redirectTo: new URL("./", location.href).href, queryParams: { prompt: "select_account" } }
  });
  if (error) throw error;
}

function showGoogleLogin(prompt = "", allowGuest = true) {
  window.fishDuelAnnouncements?.start();
  entryText(message, prompt);
  signIn.hidden = false;
  signIn.classList.toggle("secondary", allowGuest);
  guestPlay.hidden = !allowGuest;
  guestNote.hidden = !allowGuest;
  signIn.onclick = async () => {
    signIn.disabled = true;
    guestPlay.disabled = true;
    try {
      await googleLogin();
    } catch {
      entryText(message, "無法開啟 Google 登入，請再試一次。");
      signIn.disabled = false;
      guestPlay.disabled = false;
    }
  };
}

function readGuest() {
  const raw = localStorage.getItem(guestKey);
  if (raw === null) return null;
  const guest = JSON.parse(raw);
  if (!guest || typeof guest.payload !== "string" || !guest.payload || guest.payload.length > saveLimit) {
    throw new Error("Invalid guest save");
  }
  return guest;
}

function writeGuest(guest) {
  localStorage.setItem(guestKey, JSON.stringify(guest));
}

guestPlay.onclick = async () => {
  if (document.querySelector?.('meta[name="fishduel-content"]') && !window.fishDuelContentVersion) return;
  if (beforePlay && !(await beforePlay())) return;
  if (guestPlay.disabled) return;
  guestPlay.disabled = true;
  signIn.disabled = true;
  try {
    await withPlayTab(guestLock, async () => {
      let guest = readGuest();
      if (guest?.transfer && !guest.transfer.closed) {
        entryText(message, "上次的轉移尚待確認。請使用當時的 Google 帳號登入。");
        return;
      }
      // Confirm browser storage is writable before allowing a new game.
      const probe = guestKey + ":check";
      localStorage.setItem(probe, "1");
      localStorage.removeItem(probe);
      signIn.hidden = true;
      guestPlay.hidden = true;
      window.fishDuelCloud = {
        guest: true, playbackAdmin: false, gameAdmin: false, toolsMode: false,
        getSave: () => guest?.payload ?? "",
        requestSignOut: () => location.assign(new URL("./", location.href).href),
        async requestSignIn() {
          try { await googleLogin(); }
          catch { saveWarning("無法開啟 Google 登入，試玩進度仍保存在此瀏覽器。"); }
        },
        queueSave(payload) {
          if (!payload || payload.length > saveLimit) return false;
          try {
            const next = { ...guest, payload };
            writeGuest(next);
            guest = next;
            status.hidden = true;
            return true;
          } catch {
            saveWarning("無法寫入瀏覽器，請先確認瀏覽器的儲存空間和設定。");
            return false;
          }
        }
      };
      if (await startGame()) {
        canMovePlayTab = () => true;
        trackTabWork(window.fishDuelCloud, ["requestSignIn"]);
        await new Promise(() => {});
      }
    });
  } catch {
    entryText(message, "無法讀寫這個瀏覽器的試玩存檔。");
  } finally {
    guestPlay.disabled = false;
    signIn.disabled = false;
  }
};

async function boot() {
  const movedTab = sessionStorage.getItem(movedTabKey);
  sessionStorage.removeItem(movedTabKey);
  const callback = new URL(location.href);
  // Start OAuth on the destination origin so PKCE can use the same browser storage on return.
  if (callback.origin === legacyOrigin) {
    const destination = new URL(productionSite);
    if (hasInvite) destination.searchParams.set("duel", inviteCode);
    location.replace(destination.href);
    return;
  }
  if (hasInvite) sessionStorage.setItem(inviteKey, inviteCode);
  const code = callback.searchParams.get("code");
  const callbackError = callback.searchParams.has("error") || new URLSearchParams(callback.hash.slice(1)).has("error");
  if (code || callbackError) history.replaceState(null, "", callback.pathname);
  const loginPrompt = movedTab ? "遊戲已移至另一個分頁。需要時可在此接續。"
    : sessionStorage.getItem(inviteKey) ? "使用 Google 登入後即可接受好友挑戰。" : undefined;
  if (!code && !callbackError && !localStorage.getItem(authStorageKey)) {
    showGoogleLogin(loginPrompt);
    return;
  }
  const { client, config } = await connectAuth();
  if (code || callbackError) {
    const result = code && !callbackError ? await client.auth.exchangeCodeForSession(code) : null;
    if (!result?.data?.session || result.error) {
      showGoogleLogin("登入連結已失效，請重新使用 Google 登入。");
      return;
    }
  }
  const { data, error } = await client.auth.getSession();
  if (error) throw error;
  const session = data.session;
  if (!session) {
    showGoogleLogin(loginPrompt);
    return;
  }
  const account = session.user.id;
  if (session.user.is_anonymous) {
    showGoogleLogin("繼續試玩，或綁定 Google 以便跨裝置找回好友。");
    return;
  }
  const { data: verified, error: claimsError } = await client.auth.getClaims(session.access_token);
  if (claimsError) throw claimsError;
  const claims = verified?.claims;
  const googleOAuth = claims?.sub === account
    && claims.app_metadata?.providers?.includes("google")
    && claims.amr?.some(entry => entry.method === "oauth");
  if (!googleOAuth) {
    const { error: signOutError } = await client.auth.signOut({ scope: "local" });
    if (signOutError) throw signOutError;
    showGoogleLogin("請使用 Google 帳號登入遊戲。");
    return;
  }
  window.fishDuelAnnouncements?.start(account);
  switchAccount.hidden = false;
  entryText(switchAccount, "切換帳號");
  switchAccount.onclick = async () => {
    enterGame.disabled = true;
    switchAccount.disabled = true;
    try {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
      location.reload();
    } catch {
      entryText(message, "無法切換帳號，請稍後再試。");
      switchAccount.disabled = false;
      enterGame.disabled = false;
    }
  };
  entryText(message, movedTab ? "遊戲已移至另一個分頁。需要時可在此接續。"
    : sessionStorage.getItem(inviteKey) ? "進入遊戲後可查看好友挑戰。" : "");
  enterGame.hidden = false;
  await new Promise(resolve => {
    enterGame.onclick = async () => {
      if (beforePlay && !(await beforePlay())) return;
      if (enterGame.disabled) return;
      enterGame.disabled = true;
      enterGame.hidden = true;
      enterGame.onclick = null;
      switchAccount.disabled = true;
      entryText(message, "正在讀取遊戲進度…");
      resolve();
    };
  });
  await withPlayTab("fishduel-play-" + account, async () => {
    const currentSession = await client.auth.getSession();
    if (currentSession.error || currentSession.data.session?.user.id !== account) {
      location.reload();
      return;
    }
    let playbackAdmin = false;
    if (session.user.app_metadata?.fishduel_playback_admin === true) {
      const { data } = await client.auth.getUser();
      playbackAdmin = data?.user?.id === account && data.user.app_metadata?.fishduel_playback_admin === true;
    }
    let gameAdmin = false;
    try {
      const { data, error } = await client.rpc("fishduel_is_game_admin").abortSignal(AbortSignal.timeout(3500));
      gameAdmin = !error && data === true;
    } catch { /* Fail closed and still allow normal play. */ }
    element("entry-announcement-admin").hidden = !gameAdmin;
    const toolsMode = gameAdmin && new URL(location.href).searchParams.get("tools") === "1";
    switchAccount.disabled = false;
    await prepareGame(client, account, config.duelApi, playbackAdmin || gameAdmin, gameAdmin, toolsMode);
    // Keep the lock until this page is closed or reloaded.
    await new Promise(() => {});
  });
}

function chooseGuestTransfer(canImport, prompt, continueLabel = "繼續遊戲") {
  entryText(message, prompt);
  guestImport.hidden = !canImport;
  guestSkip.hidden = false;
  entryText(guestSkip, canImport ? "略過轉移" : continueLabel);
  return new Promise(resolve => {
    function choose(importSave) {
      guestImport.hidden = true;
      guestSkip.hidden = true;
      resolve(importSave);
    }
    guestImport.onclick = () => choose(true);
    guestSkip.onclick = () => choose(false);
  });
}

async function withGuestTransfer(account, cloud, pending, play) {
  await navigator.locks.request(guestLock, { ifAvailable: true }, async lock => {
    let guest;
    if (!lock && !cloud && !pending) {
      entryText(message, "請先關閉正在試玩的分頁，再重新載入以轉移進度。");
      retry.hidden = false;
      return;
    }
    try { if (lock) guest = readGuest(); }
    catch { /* A broken local trial must never block the account save. */ }
    if (!guest) return play();
    const transfer = guest.transfer;
    if (transfer?.account === account && cloud?.request_id === transfer.id && cloud.payload === guest.payload) {
      try { localStorage.removeItem(guestKey); } catch {}
      return play();
    }
    if (cloud || pending || transfer?.closed || (transfer && transfer.account !== account)) {
      if (cloud && transfer?.account === account && !transfer.closed) {
        // The first-write race was lost, or another device already advanced
        // the cloud save. Preserve the local copy as trial-only.
        writeGuest({ ...guest, transfer: { ...transfer, closed: true } });
      }
      await chooseGuestTransfer(false, cloud || pending
        ? "此帳號已有進度。試玩進度會留在此瀏覽器。"
        : "這份試玩進度無法轉移至目前帳號，仍保存在此瀏覽器。", "繼續帳號進度");
      return play();
    }
    const accepted = await chooseGuestTransfer(true, "這個 Google 帳號還沒有存檔。要轉移此瀏覽器的試玩進度嗎？");
    return play(accepted ? guest : null);
  });
}

async function prepareGame(client, account, duelApi, playbackAdmin, gameAdmin, toolsMode) {
  let cloud;
  if (!toolsMode) {
    const { data, error } = await client.from("fishduel_save")
      .select("revision,request_id,payload").eq("player", account).maybeSingle();
    if (error) throw error;
    cloud = data;
  }
  const storageKey = "fishduel-outbox:" + account;
  const pending = toolsMode ? null : JSON.parse(localStorage.getItem(storageKey) ?? "null");
  const play = guest => runAccountGame(client, account, duelApi, playbackAdmin, gameAdmin, toolsMode, cloud, storageKey, pending, guest);
  if (toolsMode) await play();
  else await withGuestTransfer(account, cloud, pending, play);
}

async function runAccountGame(client, account, duelApi, playbackAdmin, gameAdmin, toolsMode, cloud, storageKey, pending, guest) {
  let revision = cloud?.revision ?? 0;
  let current = pending?.next ?? pending?.payload ?? cloud?.payload ?? "";
  // On old clients an unnamed child could tag every later save as another birth.
  // Only Godot can decode both snapshots. Never reclassify on a timeout or rejection.
  let reviewingBirth = !!(pending?.birth && cloud?.payload && pending.expected === revision && cloud.request_id !== pending.id);
  let sending = null;
  let syncFailed = false;
  let conflict = false;
  let active = true;
  let resetting = false;

  function persist(next) {
    if (next) localStorage.setItem(storageKey, JSON.stringify(next));
    else localStorage.removeItem(storageKey);
    pending = next;
  }

  function advance(nextRevision) {
    revision = nextRevision;
    // A second save made while the same birth was in flight may carry its old tag.
    const nextBirth = pending.nextBirth === pending.birth ? "" : pending.nextBirth;
    const births = pending.births || [];
    if (births.length) {
      const [first, ...remaining] = births;
      persist({...first, expected:revision, id:crypto.randomUUID(), births:remaining, next:pending.next, nextBirth});
    } else {
      persist(pending.next ? {expected:revision, id:crypto.randomUUID(), payload:pending.next, birth:nextBirth} : null);
    }
  }

  function showConflict() {
    window.fishDuelInsights?.record('game_error',{code:'save_conflict'});
    conflict = true;
    saveWarning("另一台裝置已更新進度。");
    const reload = document.createElement("button");
    entryText(reload, "載入雲端進度");
    reload.onclick = () => {
      if (confirm(dialogText("要捨棄這個瀏覽器尚未同步的進度，並載入雲端存檔嗎？"))) {
        persist(null);
        location.reload();
      }
    };
    status.append(" ", reload);
  }

  if (pending && cloud?.request_id === pending.id && !pending.birth) advance(revision);
  if (pending && pending.expected !== revision && !(pending.birth && cloud?.request_id === pending.id)) showConflict();

  function sync() {
    if (sending) return sending;
    if (reviewingBirth || conflict || !pending || !active) return;
    // All callers wait on the same ordered writes, including any queued follow-up.
    sending = Promise.resolve().then(drainSaves).finally(() => { sending = null; });
    return sending;
  }

  async function drainSaves() {
    try {
      while (pending && active && !conflict) {
        const write = {expected:pending.expected, operation:pending.id, contents:pending.payload};
        let data, error;
        if (pending.birth) {
          const response = await client.functions.invoke("ranked-match",{
            body:{action:"save_birth",fish:pending.birth,write}, signal:AbortSignal.timeout(45000)
          });
          data = response.data?.revision;
          error = response.error || response.data?.error;
        } else {
          ({data,error} = await client.rpc("write_fishduel_save_v2", write).abortSignal(AbortSignal.timeout(15000)));
        }
        if (!active || conflict) return;
        if (error) throw error;
        if (data === null) {
          showConflict();
          return;
        }
        if (data !== write.expected + 1) throw new Error("unexpected save receipt");
        advance(data);
        syncFailed = false;
        if (!pending) status.hidden = true;
      }
    } catch {
      syncFailed = true;
      window.fishDuelInsights?.record('game_error',{code:'save_failed'});
      saveWarning("進度暫存在這個瀏覽器，稍後會重試同步。");
    }
  }

  async function requireSyncedSave() {
    await sync();
    if (conflict) throw Error("save_conflict");
    if (!active || sending || pending) throw Error("save_syncing");
  }

  async function requestSignOut() {
    if (resetting) return;
    if (pending) {
      if (!confirm(dialogText("這個瀏覽器還有進度尚未同步。確定要登出嗎？"))) return;
    }
    active = false;
    try {
      const { error } = await client.auth.signOut({ scope: "local" });
      if (error) throw error;
      window.fishDuelInsights?.stop?.();
      location.reload();
    } catch {
      active = true;
      saveWarning("登出失敗，請再試一次。");
    }
  }

  function openTools() {
    if (!gameAdmin || resetting) return;
    if (pending || sending || conflict) {
      saveWarning("請等候雲端存檔同步後再開啟測試工具。");
      return;
    }
    const url = new URL("./", location.href);
    url.searchParams.set("tools", "1");
    location.assign(url.href);
  }

  async function requestReset() {
    if (!gameAdmin || toolsMode || resetting || !active) return;
    if (!current) {
      saveWarning("這個帳號還沒有進度可以重置。");
      return;
    }
    if (!confirm(dialogText("要重置目前登入帳號的魚隻與遊戲進度嗎？"))) return;
    if (prompt(dialogText("這只會重置你自己的存檔。輸入「重置」並確認，重新開始遊戲。")) !== dialogText("重置")) return;
    await sync();
    if (pending || sending || conflict || resetting || !active) {
      saveWarning("請先完成目前的雲端存檔同步。");
      return;
    }
    resetting = true;
    try {
      const { data: auth } = await client.auth.getSession();
      if (auth.session?.user.id !== account) throw new Error();
      const run = confirmation_code => client.rpc("fishduel_admin_reset_own", {
        expected_revision: revision, confirmation_code
      }).abortSignal(AbortSignal.timeout(12000));
      const prepared = await run(null);
      if (prepared.error || prepared.data?.status !== "confirm" || !prepared.data.token) throw new Error();
      const result = await run(prepared.data.token);
      if (result.error || result.data?.status !== "done") throw new Error();
      active = false;
      location.assign(new URL("./", location.href).href);
    } catch {
      saveWarning("無法確認重置。請重新載入，查看最新雲端進度。");
    } finally {
      resetting = false;
    }
  }

  let displayName = "";
  let nextRename = 0;
  let profileRequest = Promise.resolve();
  function nickname() {
    return { display_name: displayName, retry_after: Math.max(0, Math.ceil((nextRename - performance.now()) / 1000)) };
  }
  function requestNickname(newName = null, reply) {
    profileRequest = profileRequest.then(() => updateNickname(newName)).then(result => {
      try { reply?.(JSON.stringify(result)); } catch { /* Settings may have closed. */ }
    });
    return profileRequest;
  }
  async function updateNickname(newName) {
    let failure = "";
    try {
      const { data: auth } = await client.auth.getSession();
      if (!active || auth.session?.user.id !== account) throw new Error();
      const { data, error } = await client.rpc("fishduel_player_profile", { new_name: newName })
        .abortSignal(AbortSignal.timeout(8000));
      if (error || typeof data?.display_name !== "string" || !Number.isInteger(data.retry_after)) throw new Error();
      if (active) {
        displayName = data.display_name;
        nextRename = performance.now() + data.retry_after * 1000;
      }
      failure = data.error || "";
    } catch {
      failure = "unavailable";
    }
    return { ...nickname(), error: failure };
  }
  if (!toolsMode) {
    window.fishDuelPlayer = { nickname, displayName: () => displayName, requestNickname };
    void requestNickname(null);
  }

  const affection = new Map();
  const appetite = new Map();
  let walletState = null, pondRefund = 0;
  const walletListeners = new Set();
  let walletVersion = 0, walletRead = 0, lastWalletRead = 0;
  function publishWallet(state, fromRead = false) {
    walletState = state;
    if (!fromRead) walletVersion++;
    for (const notify of walletListeners) notify(state.balance);
  }
  async function readBalance() {
    const version = walletVersion, read = ++walletRead;
    const state = await careRpc("fishduel_care_shop", {});
    if (version === walletVersion && read > lastWalletRead) {
      lastWalletRead = read;
      publishWallet(state, true);
    }
    return walletState.balance;
  }
  function watchWallet(notify) {
    walletListeners.add(notify);
    notify(walletState?.balance ?? -1);
    void readBalance().catch(() => {});
  }
  async function attachRewardBalance(result) {
    if (result.coins > 0) {
      try { result.balance = await readBalance(); } catch { /* The reward receipt is still valid. */ }
    }
  }
  async function pondStatus() {
    const state = await careRpc("fishduel_pond_status",{});
    publishWallet(state);
    pondRefund = state.refund;
    return state;
  }
  let flushBeforeItem;
  async function commitProfileAction(req, key) {
    let tx = JSON.parse(localStorage.getItem(key) || "null");
    if (!tx) {
      if (req.action === "fish_item") {
        await finishCare();
        if (JSON.parse(localStorage.getItem(finishKey) || "[]").length) throw Error("settling");
        if (flushBeforeItem) await flushBeforeItem();
      }
      await requireSyncedSave();
      tx = {action:req.action,expected:revision,operation:crypto.randomUUID(),price:req.price};
      if (req.action === "fish_item") {
        Object.assign(tx, {fish:req.fish,item:req.item,ultimate:req.ultimate});
      } else {
        tx.pond = req.pond;
        tx.lure = req.lure || "";
        tx.route_id = req.route_id || "";
        tx.name_language = englishGame() ? "en" : "zh_TW";
        if (req.count === 10) tx.count = 10;
      }
      localStorage.setItem(key,JSON.stringify(tx));
    }
    const {data,error} = await client.functions.invoke("ranked-match",{body:tx});
    if (error || !data || !active) throw Error("unavailable");
    const clearIntent = () => {
      if (JSON.parse(localStorage.getItem(key) || "null")?.operation === tx.operation) localStorage.removeItem(key);
    };
    if (data.error) {
      clearIntent();
      if (data.error === "save_changed") showConflict();
      throw Error(data.error);
    }
    if (data.revision !== tx.expected+1 || data.revision < revision || !data.payload) throw Error("save_changed");
    current = data.payload;
    revision = data.revision;
    if (walletState) publishWallet({...walletState, balance:data.balance});
    clearIntent();
    if (tx.action==="pond_cast") Object.assign(data, await careRpc("fishduel_event_rates",{}).catch(()=>({routes:[]})));
    return data;
  }
  function rememberFish(id, state) {
    affection.set(id, state.affection);
    appetite.set(id, {satiety:state.satiety, next:performance.now() + state.until_decay * 1000});
  }
  async function careRpc(name, params) {
    const {data: auth} = await client.auth.getSession();
    if (!active || auth.session?.user.id !== account || toolsMode) throw new Error("unavailable");
    let {data, error} = await client.rpc(name, params).abortSignal(AbortSignal.timeout(8000));
    if (active && ((name === "fishduel_care_fish" && error?.code === "P0002") ||
        (["fishduel_care_shop", "fishduel_pond_status", "fishduel_share_reward"].includes(name) && error?.message === "wallet_migration_pending"))) {
      await sync();
      await settleAccount();
      ({data,error} = await client.rpc(name,params).abortSignal(AbortSignal.timeout(8000)));
    }
    if (error || !active) throw new Error(error?.message || "unavailable", {cause:error?.code});
    return data;
  }
  async function shareReward(operation = null) {
    const receipt = await careRpc("fishduel_share_reward", {share_operation:operation});
    await attachRewardBalance(receipt);
    return receipt;
  }
  let settlementRequest;
  async function settleAccount() {
    if (!settlementRequest) settlementRequest = (async () => {
      const {data} = await client.auth.getSession();
      if (!active || toolsMode || data.session?.user.id !== account) throw new Error("unavailable");
      const {error} = await client.functions.invoke("care-settle",{body:{}});
      if (error) throw new Error("settling");
    })().finally(()=>{settlementRequest=null;});
    return settlementRequest;
  }
  async function careRequest(body, reply) {
    let result;
    let action;
    let pendingTicket = false;
    try {
      const req = JSON.parse(body);
      action = req.action;
      const castKey = "fishduel-care-cast:" + account;
      const previousCast = JSON.parse(localStorage.getItem(castKey) || "null");
      if (action === "events") {
        const args = {wanted:req.event_id || null,task_id:req.task || null,claim_day:req.day || null};
        result = await careRpc("fishduel_events",args);
        if (result.pending && !args.wanted && !pending && !sending) {
          const sync = await client.functions.invoke("ranked-match",{body:{action:"event_sync"}});
          if (!sync.error) result = await careRpc("fishduel_events",{});
        }
        if (args.wanted) await readBalance();
      } else if (action === "tank_scene") {
        result = await careRpc("fishduel_set_background",{scene_id:req.scene_id,expected:req.expected});
      } else if (action === "event_intro") {
        result = await careRpc("fishduel_event_intro",{wanted:req.event_id});
      } else if (action === "event_identity") {
        await requireSyncedSave();
        if (await careRpc("fishduel_look_ready",{target:req.fish}) === true) {
          result = {ready:true};
        } else {
          const {data,error} = await client.functions.invoke("ranked-match",{
            body:{action,fish:req.fish},signal:AbortSignal.timeout(34000)
          });
          if(error || !data || !active)throw Error("unavailable");
          result = data;
        }
      } else if (action === "event_dress") {
        await requireSyncedSave();
        const key = "fishduel-outfit:"+account;
        const tx = JSON.parse(localStorage.getItem(key)||"null") || {...req,operation:crypto.randomUUID()};
        localStorage.setItem(key,JSON.stringify(tx));
        const params = {op:tx.operation,target:tx.fish,ornament:tx.accessory,costume:tx.skin,expected:tx.expected};
        // Only the auth-scoped RPC may write. A lost response reuses the operation.
        const sendOutfit = async () => {
          const session = await client.auth.getSession();
          if (!active || toolsMode || session.data.session?.user.id !== account) throw Error("unavailable");
          return client.rpc("fishduel_equip_look",params).abortSignal(AbortSignal.timeout(8000));
        };
        let response = await sendOutfit();
        if (response.status===503 && JSON.parse(localStorage.getItem(key)||"null")?.operation===tx.operation)
          response = await sendOutfit();
        const {data,error} = response;
        if(error||!data||!active)throw Error("unavailable");
        if(JSON.parse(localStorage.getItem(key)||"null")?.operation===tx.operation)localStorage.removeItem(key);
        result = data;
        if(tx.fish!==req.fish||tx.accessory!==req.accessory||tx.skin!==req.skin)result.error="stale";
      } else if (action === "event_cup") {
        await requireSyncedSave();
        const key = "fishduel-event-cup:"+account;
        const tx = JSON.parse(localStorage.getItem(key) || "null") || {...req,operation:crypto.randomUUID()};
        localStorage.setItem(key,JSON.stringify(tx));
        const {data,error} = await client.functions.invoke("ranked-match",{body:tx});
        if (error || !data || !active) throw Error("unavailable");
        result = {...data,stage_id:tx.stage_id,event_id:tx.event_id};
        await readBalance();
        if (JSON.parse(localStorage.getItem(key) || "null")?.operation === tx.operation) localStorage.removeItem(key);
      } else if (req.action === "mail_delete") {
        result = await careRpc("fishduel_mail_delete", {batches:req.batches});
      } else if (req.action === "mailbox" || req.action === "items" || req.action === "mail_count") {
        result = await careRpc("fishduel_items", {inbox:req.action === "mailbox",claim:req.action === "mailbox" ? req.claim || null : null});
        if (Number.isSafeInteger(result.balance)) publishWallet({...walletState,balance:result.balance});
        if (req.action === "items") result.balance = await readBalance();
      } else if (req.action === "fish_item" || (req.action === "cast" && previousCast?.action === "fish_item")) {
        if (conflict || (previousCast && (previousCast.action !== "fish_item" || (req.action === "fish_item" &&
          ["fish","item","price","ultimate"].some(k => req[k] !== previousCast[k]))))) throw Error("save_conflict");
        result = await commitProfileAction(req,castKey);
      } else if (req.action === "pond_cast" || (["cast","pond_status"].includes(req.action) && previousCast?.action === "pond_cast")) {
        if (conflict || (previousCast && previousCast.action !== "pond_cast")) throw Error("save_conflict");
        result = await commitProfileAction(req,castKey);
      } else if (req.action === "pond_status") {
        await requireSyncedSave();
        result = await pondStatus();
        Object.assign(result,await careRpc("fishduel_event_rates",{}));
      } else if (req.action === "king_enter") {
        await sync();
        if (conflict || pending || sending) throw Error(conflict ? "save_conflict" : "save_syncing");
        await settleAccount();
        result = await careRpc("fishduel_king_enter", {target:req.id, previous_edition:req.previous});
        if (!result.draw) {
          await settleAccount();
          result = await careRpc("fishduel_king_draw_status", {entry_ticket:result.ticket});
          if (!result.draw) throw Error("settling");
        }
      } else if (req.action === "king_claim") {
        await sync();
        if (conflict || pending || sending) throw Error(conflict ? "save_conflict" : "save_syncing");
        result = await careRpc("fishduel_king_claim", {entry_ticket:req.ticket, played:req.played});
        await attachRewardBalance(result);
      } else if (req.action === "cup_receipt") {
        await finishCare();
        result = await careRpc("fishduel_cup_reward_receipt", {entry_key:req.entry});
      } else if (req.action === "entry") {
        await sync();
        if (conflict) throw new Error("save_conflict");
        if (pending || sending) throw new Error("save_syncing");
        await settleAccount();
        result = await careRpc("fishduel_care_entry", {entry_key:req.entry,stage:req.stage,target:req.id});
        affection.set(req.id, result.affection);
      } else if (req.action === "cast_seed") {
        result = await careRpc("fishduel_ranked_cast_ticket", {bait_kind:req.bait,has_previous_catch:req.has_previous_catch===true});
      } else if (req.action === "cast") {
        const key = "fishduel-care-cast:" + account;
        let tx = JSON.parse(localStorage.getItem(key) || "null");
        if (!tx) {
          await sync();
          if (sending || pending || conflict) throw new Error("unavailable");
          tx = {expected:revision, operation:crypto.randomUUID(), contents:req.payload, bait_kind:req.bait, fish_key:req.fish, ticket_seed:req.seed};
          localStorage.setItem(key, JSON.stringify(tx));
        }
        try {
          const saved = await careRpc(tx.ticket_seed ? "fishduel_ranked_cast_commit" : "fishduel_care_cast", tx);
          if (saved !== tx.expected + 1) throw new Error("unavailable");
          revision = saved;
          current = tx.contents;
          localStorage.removeItem(key);
          result = {payload:current};
        } catch (error) {
          if (["no_stock", "stale_version"].includes(error.message)) localStorage.removeItem(key);
          throw error;
        }
      } else if (req.action === "pellet") {
        const before = await careRpc("fishduel_care_fish", {target:req.id});
        rememberFish(req.id, before);
        if (before.satiety >= 100) throw new Error("fish_full");
        if (req.food !== "normal" && before.affection >= 100) throw new Error("bond_full");
        result = await careRpc("fishduel_care_fish", {target:req.id,food_kind:req.food || "normal",expected_version:before.version});
        if (walletState) walletState.food = result.stock;
        rememberFish(req.id,result);
        result = {...result, bondGain: Math.max(0, result.affection - before.affection)};
      } else if (req.action === "fish") {
        result = await careRpc("fishduel_care_fish", {target:req.id, food_kind:req.food || null, expected_version:req.version ?? null});
        rememberFish(req.id, result);
      } else {
        if (req.action === "shop") {
          await finishCare();
          if ((JSON.parse(localStorage.getItem(finishKey) || "[]")).length) throw new Error("settling");
        }
        const key = "fishduel-care-purchase:" + account;
        const ticket = req.action === "shop" && req.product === "retrain_ticket";
        const product = ticket ? req.product : req.food;
        let pending = JSON.parse(localStorage.getItem(key) || "null");
        pendingTicket = pending?.product === "retrain_ticket";
        if (pending && product && (pending.product !== product || pending.quantity !== req.quantity ||
            (ticket && pending.quote !== req.quote))) {
          throw new Error("previous_purchase");
        }
        if (!pending && product) {
          pending = {operation:crypto.randomUUID(), product, quantity:req.quantity};
          if (ticket) pending.quote = req.quote;
          localStorage.setItem(key, JSON.stringify(pending));
          pendingTicket = ticket;
        }
        const clearPurchase = () => {
          if (pending && JSON.parse(localStorage.getItem(key) || "null")?.operation === pending.operation) localStorage.removeItem(key);
          pendingTicket = false;
        };
        try {
          result = await careRpc(pendingTicket ? "fishduel_buy_retrain" : "fishduel_care_shop", pending || {});
          if (pendingTicket && (result?.tickets_bought !== pending.quantity || !result.items ||
              !Number.isSafeInteger(result.balance))) throw new Error("unavailable");
          publishWallet(result);
          clearPurchase();
          if (req.action === "shop" && !result.items) {
            const inventory = await careRpc("fishduel_items",{}).catch(() => null);
            if (inventory) result.items = inventory.items;
          }
        } catch (error) {
          if (["insufficient_coins","invalid_purchase","unknown_product","operation_conflict","item_changed","pier_locked"].includes(error.message)) clearPurchase();
          throw error;
        }
      }
    } catch (error) {
      const messages = {save_changed:"雲端存檔有更新，請重新載入遊戲。",quote_changed:"魚池或機率已更新，請重新確認後再投竿。",roster_full:"魚群已滿，請先整理我的魚。",pier_locked:"贏得初游練習後開放碼頭。",save_conflict:"雲端存檔有更新，請重新載入遊戲。",save_syncing:"存檔同步中，請稍後再挑戰。",entry_closed:"這筆參賽紀錄已關閉，請重新載入遊戲。",settling:"上一場正在結算，請稍後再試。",previous_purchase:"上一筆訂單尚待確認，請重新整理。",cup_locked:"上一關的獎金正在結算，請稍後再試。",wait:"請稍候再挑戰。",fish_full:"已經吃飽囉。", bond_full:"好感已滿，可餵普通飼料。", no_stock:"飼料已用完。", stale_version:"餵食狀態已更新，請重新整理。", insufficient_coins:"金幣不足。", wallet_migration_pending:"金幣正在轉移，請稍後再試。"};
      let message = messages[error.message];
      if (error.message === "save_syncing" && ["pond_cast", "pond_status"].includes(action)) {
        message = englishGame() ? "Save pending. No cast made. Tap Check Again to sync." : "進度尚未同步，這次未投竿。點「重新確認」重試。";
      }
      if (error.message === "item_changed") message = "道具數量或價格已更新，請重新確認。";
      if (error.message === "item_busy") message = "這條魚正在參賽，請先完成比賽。";
      if (error.message === "item_unavailable") message = "請重新確認道具與魚隻。";
      if (action === "shop" && pendingTicket) {
        message = "重練券訂單還在確認中。重新整理會查詢同一筆訂單，不會重複扣款。";
      }
      if (!message && error.cause === "P0002") message = "雲端尚未找到這條魚或存檔，請返回魚缸確認後再試。";
      if (!message && ["pond_cast", "pond_status"].includes(action)) {
        message = localStorage.getItem("fishduel-care-cast:" + account)
          ? "上一竿的結果還在確認。重新確認會接續同一竿。"
          : "無法確認釣魚狀態。";
      }
      result = {error: message || "暫時無法確認，請重新整理。"};
      if (action === "fish_item" && localStorage.getItem("fishduel-care-cast:" + account)) result.pending = true;
    }
    reply(JSON.stringify(result));
  }

  const finishKey = "fishduel-care-results:" + account;
  let settlingCare = null;
  async function finishCare(entry) {
    const read = () => JSON.parse(localStorage.getItem(finishKey) || "[]");
    if (entry && !read().includes(entry)) localStorage.setItem(finishKey, JSON.stringify([...read(),entry]));
    if (settlingCare) return settlingCare;
    if (!read().length) return null;
    settlingCare = (async () => {
      try {
        for (const key of read()) {
          await careRpc("fishduel_care_finish",{entry_key:key});
          await settleAccount();
          await readBalance();
          localStorage.setItem(finishKey,JSON.stringify(read().filter(value => value !== key)));
        }
      } catch { /* The next sync retries the same entries. */ }
    })().finally(() => { settlingCare = null; });
    return settlingCare;
  }
  setInterval(() => void finishCare(),8000);
  const breedKey = "fishduel-friend-birth:" + account;
  let breedList = null, confirmingBirth = false;
  async function breedRequest(req) {
    if (!active || toolsMode || guest) throw Error("unavailable");
    if (req.action === "withdraw") return careRpc("fishduel_breed_withdraw",{share:req.share===true});
    if (req.action === "list") {
      breedList = await careRpc("fishduel_breed_list",{});
      return breedList;
    }
    await sync();
    if (conflict || sending || pending) throw Error("save_syncing");
    if (req.action !== "confirm") {
      if (!["publish","preview"].includes(req.action) || localStorage.getItem(breedKey)) throw Error("unavailable");
      const {data:auth} = await client.auth.getSession();
      if (!active || auth.session?.user.id !== account) throw Error("unavailable");
      const {data,error} = await client.functions.invoke("friend-breed",{body:req,headers:{Authorization:"Bearer "+auth.session.access_token}});
      if (error || !data) throw Error("unavailable");
      if (data.error) throw Error(data.error);
      if (req.action === "preview" && revision !== data.actor_rev) throw Error("save_changed");
      return data;
    }
    if (confirmingBirth) throw Error("save_syncing");
    const token = localStorage.getItem(breedKey) || req.ticket;
    if (!token || token !== req.ticket) throw Error("preview_changed");
    confirmingBirth = true;
    try {
      localStorage.setItem(breedKey,token);
      const saved = await careRpc("fishduel_breed_confirm",{operation:token});
      // A receipt returns the current save on retry, even after another device continued playing.
      if (saved.revision < revision) throw Error("save_changed");
      current = saved.payload;
      revision = saved.revision;
      localStorage.removeItem(breedKey);
      return saved;
    } catch(e) {
      if (["offer_closed","save_changed","preview_changed"].includes(e.message)) localStorage.removeItem(breedKey);
      throw e;
    } finally { confirmingBirth = false; }
  }
  window.fishDuelCloud = {
    breedRequest, hasBreedSpecies: species => !!breedList?.offers.some(f => f.species === species),
    friendBreed(body,cb) {
      return breedRequest(JSON.parse(body)).then(data=>cb(JSON.stringify(data)),e=>cb(JSON.stringify({error:e.message})));
    },
    watchWallet, unwatchWallet: notify => walletListeners.delete(notify), shareReward,
    finishCare, guest:false, pondRefund: () => pondRefund, careWallet: () => JSON.stringify(walletState),
    careCanEat(id) {
      const state = appetite.get(id);
      return !state || state.satiety < 100 || performance.now() >= state.next;
    },
    careRequest, careAffection: id => affection.get(id) || 0,
    playbackAdmin, gameAdmin, toolsMode,
    lookSeen(look, mark) {
      try {
        const key = "fishduel-look-seen:" + account + ":" + look;
        if (mark) localStorage.setItem(key, "1");
        return localStorage.getItem(key) === "1";
      } catch { return false; }
    },
    saveStatus() {
      if (toolsMode) return "測試魚缸";
      if (conflict) return "雲端進度已變更，請確認要載入的存檔。";
      if (sending) return "正在同步至 Google 帳號…";
      if (pending) return syncFailed ? "進度已暫存於此瀏覽器，等待重試同步。" : "進度等待同步。";
      return revision > 0 ? "進度已同步至 Google 帳號。" : "首次儲存後會同步至 Google 帳號。";
    },
    birthReview() {
      if (!reviewingBirth || !active || conflict) return null;
      return {operation:pending.id, child:pending.birth, payload:pending.payload, previous:cloud.payload};
    },
    finishBirthReview(operation, sameChild) {
      if (!reviewingBirth || !active || conflict || pending.id !== operation) return;
      reviewingBirth = false;
      if (sameChild === true) {
        // Keep the original operation, revision, payload and every queued change.
        // Persist the corrected tag before writing so a lost reply is replayable.
        try {
          persist({...pending, birth:"", nextBirth:pending.nextBirth === pending.birth ? "" : pending.nextBirth});
        } catch {
          saveWarning("此瀏覽器空間不足，無法保存進度。");
          return;
        }
      }
      void sync();
    },
    getSave: () => current,
    requestSignOut,
    openTools,
    exitTools: () => location.assign(new URL("./", location.href).href),
    requestReset,
    queueSave(payload, birth = "") {
      if (toolsMode || resetting || conflict || guest || !active || localStorage.getItem(breedKey) || localStorage.getItem("fishduel-care-cast:" + account) || !payload || payload.length > saveLimit) return false;
      try {
        if (pending) {
          const births = [...(pending.births || [])];
          if (pending.nextBirth && pending.nextBirth !== birth && pending.nextBirth !== pending.birth)
            births.push({payload:pending.next, birth:pending.nextBirth});
          persist({...pending, next:payload, nextBirth:birth, births});
        } else {
          persist({expected:revision, id:crypto.randomUUID(), payload, birth});
        }
      } catch {
        saveWarning("此瀏覽器空間不足，無法保存進度。");
        return false;
      }
      current = payload;
      void sync();
      return true;
    }
  };
  let importCheck;
  if (guest) {
    importCheck = new Promise(resolve => {
      window.fishDuelCloud.getGuestImport = () => guest?.payload ?? "";
      window.fishDuelCloud.finishGuestImport = async (valid, reply, restoredPayload, usedDay) => {
        const candidate = guest.transfer || !restoredPayload ? guest : { ...guest, payload:restoredPayload };
        if (!window.fishDuelCloud.finishGuestImport) return;
        delete window.fishDuelCloud.finishGuestImport;
        delete window.fishDuelCloud.getGuestImport;
        let imported = false;
        try {
          if (!valid) {
            entryText(message, "試玩存檔無法讀取，請重新載入並略過轉移。");
            return;
          }
          const { data: auth } = await client.auth.getSession();
          if (!active || auth.session?.user.id !== account) throw new Error("Account changed");
          const transfer = candidate.transfer ?? { account, id: crypto.randomUUID(), usedDay };
          writeGuest({ ...candidate, transfer });
          // Revision zero is insert-only on the server, even if another
          // browser starts playing between the read and this request.
          const { data, error } = await client.rpc("fishduel_pond_guest_import", {
            operation: transfer.id, contents: candidate.payload, used_day: transfer.usedDay ?? usedDay ?? -1
          }).abortSignal(AbortSignal.timeout(15000));
          if (error) throw error;
          if (data !== 1) {
            writeGuest({ ...candidate, transfer: { ...transfer, closed: true } });
            entryText(message, "帳號已有雲端進度，試玩進度已留在此瀏覽器。請重新載入。");
            return;
          }
          revision = data;
          current = candidate.payload;
          await pondStatus().catch(()=>{});
          imported = true;
          try { localStorage.removeItem(guestKey); }
          catch { /* Reconciled using the matching request ID on reload. */ }
        } catch {
          entryText(message, "暫時無法確認進度轉移。試玩存檔已保留，請重新載入。");
        } finally {
          guest = null;
          try { reply(imported); }
          finally { resolve(imported); }
        }
      };
    });
  }
  if (duelApi && !toolsMode) {
    const mobileSettlement = duelApi === "supabase";
    let rankedToken = null, rankedEpoch = 0, trainingSeed = 0;
    let cancelRequest = null;
    const rankedRpc = async (action_name,payload) => {
      const {data,error} = await client.rpc("fishduel_ranked",{action_name,payload}).abortSignal(AbortSignal.timeout(8000));
      if (error || !data) throw Error("ranked unavailable");
      return data;
    };
    const seedKey = "fishduel-ranked-seed:" + account;
    let seedRequest;
    function loadTrainingSeed() {
      if (!seedRequest) seedRequest=rankedRpc("seed",{}).then(r=>{
        if (Number.isInteger(r.seed) && r.seed>0) {
          trainingSeed=r.seed;
          localStorage.setItem(seedKey,String(r.seed));
        }
      }).catch(()=>{}).finally(()=>{seedRequest=null;});
      return seedRequest;
    }
    if (mobileSettlement) {
      trainingSeed=Number(localStorage.getItem(seedKey)) || 0;
      if (!trainingSeed) await loadTrainingSeed();
      else void loadTrainingSeed();
    }
    const journalKey = "fishduel-ranked-training:"+account;
    if (mobileSettlement) flushBeforeItem = flushTraining;
    let journalWrite;
    function flushTraining() {
      if (journalWrite) return journalWrite;
      journalWrite = (async()=>{
        while (active) {
          const queue=JSON.parse(localStorage.getItem(journalKey) || "[]");
          if (!queue.length) return;
          const entry=queue[0];
          let recorded;
          if (!entry.moves.length && !entry.skills.length) {
            await sync();
            const response=await client.functions.invoke("ranked-match",{body:{action:"training_start",entry}});
            if (response.error) throw response.error;
            recorded=response.data;
          } else {
            recorded=await rankedRpc("training",entry);
          }
          if (!recorded.saved) throw new Error(recorded.error || "ranked unavailable");
          // Read again because another turn may have completed during the request.
          const latest=JSON.parse(localStorage.getItem(journalKey) || "[]");
          if (JSON.stringify(latest[0])===JSON.stringify(entry)) {
            latest.shift();
            localStorage.setItem(journalKey,JSON.stringify(latest));
          }
        }
      })().finally(()=>{journalWrite=null;});
      return journalWrite;
    }
    if (mobileSettlement) {
      void flushTraining().catch(()=>{});
      window.addEventListener("online",()=>void flushTraining().catch(()=>{}));
    }
    function leaveRanked() {
      rankedEpoch++;
      const token = rankedToken;
      rankedToken = null;
      if (token && cancelRequest) {
        // pagehide may terminate a normal RPC. The server lease also expires if offline.
        void fetch(cancelRequest.url,{method:"POST",headers:cancelRequest.headers,keepalive:true,
          body:JSON.stringify({action_name:"cancel",payload:{token}})}).catch(()=>{});
      }
    }
    document.addEventListener("visibilitychange",()=>{if(document.hidden) leaveRanked();});
    window.addEventListener("pagehide",leaveRanked);
    async function rankedRequest(action,payload) {
      if (document.hidden && action!=="result") return {state:"left"};
      if (action==="population") return rankedRpc("population",{});
      if (action==="leaderboard") {
        const board = await rankedRpc("leaderboard",{season:payload?.season,masters:payload?.masters===true});
        if (board.season_received > 0) await readBalance().catch(()=>{});
        return board;
      }
      const epoch = rankedEpoch;
      if (action==="result") {
        const result = await rankedRpc("result",{match:payload.match});
        await attachRewardBalance(result);
        return result;
      }
      if (action==="cancel") {
        rankedEpoch++;
        const token = rankedToken;
        const result = await rankedRpc("cancel",{token});
        if (!result.error && rankedToken === token) rankedToken = null;
        return result;
      }
      if (action==="open" || (action==="join" && !rankedToken)) {
        const {client:auth,config} = await connectAuth();
        const {data} = await auth.auth.getSession();
        if (!active || data.session?.user.id!==account) throw Error("請重新登入。");
        const state = await rankedRpc("open",{});
        if (state.season_received > 0) await readBalance().catch(()=>{});
        if (epoch!==rankedEpoch) return {state:"left"};
        rankedToken = state.token || null;
        if (rankedToken) cancelRequest={url:new URL("/rest/v1/rpc/fishduel_ranked",config.url),headers:{
          apikey:config.key,Authorization:"Bearer "+data.session.access_token,"Content-Type":"application/json"}};
        if (state.seed) trainingSeed=state.seed;
        if (action==="open" || state.state!=="idle") return state;
      }
      if (action==="poll" && !rankedToken) return {state:"left"};
      if (epoch!==rankedEpoch) return {state:"left"};
      const args = {...payload,token:rankedToken};
      if (action==="poll") {
        const state = await rankedRpc("poll",args);
        if (epoch===rankedEpoch && ["judging","battle"].includes(state.state)) rankedToken=null;
        return epoch===rankedEpoch && !document.hidden ? state : {state:"left"};
      }
      if (!["join","ready","resume","computer"].includes(action)) throw Error("unknown ranked action");
      if (action==="join") {
        await sync();
        await flushTraining();
        if (pending || sending || conflict) throw Error("請等候雲端存檔同步後再試。");
      }
      if (epoch!==rankedEpoch || document.hidden) return {state:"left"};
      const {data,error} = await client.functions.invoke("ranked-match",{body:{...args,action}});
      if (error || !data) throw Error("ranked unavailable");
      if (epoch===rankedEpoch && ["judging","battle"].includes(data.state)) rankedToken=null;
      return epoch===rankedEpoch ? data : {state:"left"};
    }
    // The match and its signed recording are authoritative even if the optional
    // display read is offline. Retry ONLY this read, never the match action.
    async function withMatchLooks(match, kind) {
      if (!match?.code || match.error || match.mode === "free" ||
          (kind === "ranked" ? match.state !== "battle" :
            !["queued","done"].includes(match.state) || ![0,1].includes(match.side))) return match;
      const {match_looks: ignored, ...plain} = match;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const {data, error} = await client.rpc("fishduel_match_looks", {kind, match_key:match.code})
            .abortSignal(AbortSignal.timeout(2000));
          if (error) continue;
          if (data?.home && data?.away) return {...plain, match_looks:data};
          break; // Older or unavailable recordings have no historical wardrobe.
        } catch { /* A failed cosmetics read cannot invalidate a verified result. */ }
      }
      return plain;
    }
    window.fishDuelFriends = {
      mobileSettlement,
      rankedSeed() { if (mobileSettlement && !trainingSeed) void loadTrainingSeed(); return trainingSeed; },
      rankedTurn(body) {
        try {
          const queue=JSON.parse(localStorage.getItem(journalKey) || "[]");
          if (JSON.stringify(queue[queue.length-1])!==body) queue.push(JSON.parse(body));
          localStorage.setItem(journalKey,JSON.stringify(queue));
          void flushTraining().catch(()=>{});
        } catch {}
      },
      leaveRanked,
      rankedPosition(match) {
        try {
          const saved=JSON.parse(localStorage.getItem("fishduel-ranked-watch:"+account));
          return saved?.match===match && Number.isFinite(saved.time) ? saved.time : 0;
        } catch {return 0;}
      },
      saveRankedPosition(match,time) {
        try {localStorage.setItem("fishduel-ranked-watch:"+account,JSON.stringify({match,time}));} catch {}
      },
      invitation: () => sessionStorage.getItem(inviteKey) || "",
      opened() {
        sessionStorage.removeItem(inviteKey);
        const url = new URL(location.href);
        url.searchParams.delete("duel");
        history.replaceState(null, "", url);
      },
      link(code) {
        const url = new URL("./", location.href);
        url.searchParams.set("duel", code);
        return url.href;
      },
      async sendRequest(action, body, reply) {
        if (mobileSettlement && action.startsWith("rank_")) {
          let response;
          try {
            response = await rankedRequest(action.slice(5),JSON.parse(body));
            if (response?.state === "battle") {
              const epoch = rankedEpoch;
              response = await withMatchLooks(response, "ranked");
              if (epoch !== rankedEpoch || !active) response = {state:"left"};
            }
          }
          catch (e) { response={error:e.message==="請等候雲端存檔同步後再試。" ? e.message : "積分賽暫時無法連線，請重試。"}; }
          reply(JSON.stringify(response));
          return;
        }
        let result;
        try {
          const actions = ["inspect","create","accept","recent","cancel","replay"];
          if (mobileSettlement) actions.push("finish","duel_peers","direct_create","direct_pending","free_list","free_register","free_withdraw","free_fight","free_block","free_report");
          if (!actions.includes(action)) throw new Error();
          if (["create","direct_create","accept","free_register","free_fight"].includes(action)) {
            await sync();
            if (pending || sending || conflict) throw new Error("請等候雲端存檔同步後再試。");
          }
          const { data } = await client.auth.getSession();
          if (!active || data.session?.user.id !== account) throw new Error("請重新登入。");
          if (action === "duel_peers") {
            const timeout = AbortSignal.timeout(20000);
            const [roster, pendingDuels] = await Promise.all([
              client.rpc("fishduel_social", {action:"list"}).abortSignal(timeout),
              client.rpc("fishduel_friend", {action_name:"direct_pending",payload:{}}).abortSignal(timeout)
            ]);
            if (roster.error || pendingDuels.error || !Array.isArray(roster.data?.people) || !Array.isArray(pendingDuels.data?.items)) throw new Error();
            const pending = new Map();
            for (const duel of pendingDuels.data.items) {
              if (!pending.has(duel.peer_id) || (pending.get(duel.peer_id).side === 0 && duel.side < 0)) pending.set(duel.peer_id, duel);
            }
            result = {items: roster.data.people.filter(person => person.state === "friend").map(person => {
              const duel = pending.get(person.id);
              return {id:person.id, name:person.name, fish:person.fish?.name || "", code:duel?.code || "", incoming:duel?.side < 0};
            }).sort((a,b) => Number(b.incoming) - Number(a.incoming))};
          } else if (mobileSettlement && action === "finish") {
            const {data: judged,error} = await client.functions.invoke("ranked-match",{
              body:{action:"casual_finish",code:JSON.parse(body).code}
            });
            if (error || !judged) throw new Error();
            result = judged;
          } else if (mobileSettlement) {
            const rpc = await client.rpc(action.startsWith("free_") ? "fishduel_free" : "fishduel_friend", { action_name: action, payload: JSON.parse(body) })
              .abortSignal(AbortSignal.timeout(20000));
            if (rpc.error || !rpc.data) throw new Error();
            result = rpc.data;
            if (action === "replay" && result.state === "done") {
              const replay = await client.rpc("fishduel_casual_replay",{match_code:result.code});
              if (replay.error) throw new Error();
              if (replay.data) {
                Object.assign(result,replay.data);
                await attachRewardBalance(result);
              }
            }
          } else {
            const res = await fetch(duelApi + "/" + action, {
              method: "POST", redirect: "error", cache: "no-store",
              headers: { Authorization: "Bearer " + data.session.access_token, "Content-Type": "application/json" },
              body, signal: AbortSignal.timeout(30000)
            });
            result = await res.json();
            if (!res.ok && !result.error) throw new Error();
          }
        } catch (error) {
          result = { error: ["請重新登入。", "請等候雲端存檔同步後再試。"].includes(error.message) ? error.message : "約戰服務暫時無法連線，請重試。" };
        }
        if (["inspect","accept","finish","replay"].includes(action)) {
          result = await withMatchLooks(result, "friend");
        }
        reply(JSON.stringify(result));
      }
    };
  }
  window.addEventListener("online", sync);
  window.addEventListener("beforeunload", (event) => {
    if (active && pending) event.preventDefault();
  });
  client.auth.onAuthStateChange((event, session) => {
    if (event === "SIGNED_OUT" || (session && session.user.id !== account)) {
      window.fishDuelInsights?.stop?.();
      active = false;
      location.reload();
    }
  });
  setInterval(sync, 8000);
  void sync();
  if (conflict) {
    entryText(message, "請先處理尚未同步的進度。");
    return;
  }
  switchAccount.disabled = true;
  const pendingCast = "fishduel-care-cast:" + account;
  if (localStorage.getItem(pendingCast) && !toolsMode) {
    const rawIntent = localStorage.getItem(pendingCast);
    let intent;
    try { intent = JSON.parse(rawIntent); } catch { /* Leave an unreadable intent intact. */ }
    const canCompare = Number.isSafeInteger(intent?.expected) && typeof intent.operation === "string";
    if (canCompare && cloud?.payload && cloud.revision > intent.expected && !pending) {
      // The initial cloud read already includes any committed catch. An old
      // request can no longer create a catch at its original revision.
      localStorage.removeItem(pendingCast);
    } else if (canCompare) {
      await new Promise(resolve => careRequest('{"action":"cast"}', resolve));
    }
    if (conflict) {
      entryText(message, "雲端存檔有更新，請重新載入遊戲。");
      retry.hidden = false;
      return;
    }
    if (localStorage.getItem(pendingCast)) {
      entryText(message, intent?.action === "fish_item" ? "道具使用等待同步，請重新載入。" : "上次釣魚等待同步，請重新載入。");
      retry.hidden = false;
      if (active && !pending && !sending && !localStorage.getItem(breedKey) && canCompare && intent.action === "pond_cast" &&
          cloud?.payload && cloud.revision === intent.expected) {
        entryText(guestSkip, "取消未完成的投竿");
        guestSkip.hidden = false;
        guestSkip.onclick = async () => {
          if (!active || guestSkip.disabled || localStorage.getItem(pendingCast) !== rawIntent) return;
          if (!confirm(dialogText("取消尚未完成的投竿並載入雲端進度？已入帳的漁獲會保留。"))) return;
          guestSkip.disabled = true;
          try {
            // Race the catch on the same revision with the identical save.
            // If the catch won, this write cannot overwrite its result.
            const {data, error} = await client.rpc("write_fishduel_save_v2", {
              expected: intent.expected, operation: crypto.randomUUID(), contents: cloud.payload
            }).abortSignal(AbortSignal.timeout(15000));
            if (error || (data !== null && data !== intent.expected + 1)) throw new Error();
            location.reload();
          } catch {
            entryText(message, "暫時無法確認投竿，請重新載入再試。");
            guestSkip.disabled = false;
          }
        };
      }
      return;
    }
  }
  if (!toolsMode && localStorage.getItem(breedKey)) {
    try { await breedRequest({action:"confirm",ticket:localStorage.getItem(breedKey)}); }
    catch {
      if (localStorage.getItem(breedKey)) {
        entryText(message,"上次好友配對正在確認，請重新載入。");
        retry.hidden=false; return;
      }
    }
  }
  if (!toolsMode) {
    void breedRequest({action:"list"}).catch(()=>{});
    try {
      await settleAccount();
      const [values] = await Promise.all([
        careRpc("fishduel_care_affection", {}),
        pondStatus().catch(readBalance)
      ]);
      for (const [id, value] of Object.entries(values)) rememberFish(id, value);
    } catch { /* Care may be unavailable during rollout. Other game data remains playable. */ }
  }
  trackTabWork(window.fishDuelCloud, ["careRequest", "finishCare", "breedRequest", "friendBreed", "shareReward", "requestSignOut", "requestReset"]);
  trackTabWork(window.fishDuelFriends, ["sendRequest"]);
  trackTabWork(window.fishDuelPlayer, ["requestNickname"]);
  await startGame(importCheck,account);
  // If the engine did not inspect the save, require the standard birth proof.
  if (reviewingBirth) setTimeout(() => {
    if (reviewingBirth) {
      reviewingBirth = false;
      void sync();
    }
  }, 8000);
  canMovePlayTab = () => active && !pending && !sending && !resetting && !conflict && !guest
    && !settlingCare && !confirmingBirth && !localStorage.getItem(breedKey)
    && !localStorage.getItem(pendingCast);
}

// Only the scheduled player build takes this path. The server checks the
// release again before giving this browser the per-package decryption key.
async function downloadSeason(pack) {
  if (!globalThis.crypto?.subtle) throw Error("Web Crypto unavailable");
  const manifest = new URL(pack, location.href);
  manifest.searchParams.set("delivery", "static-v1");
  const reply = await fetch(manifest, {cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
  if (!reply.ok) throw Error("Release not available");
  const {path, key, id} = await reply.json();
  if (!/^\/fd-game-[0-9a-f]{64}\.bin$/.test(path) || !/^[0-9a-f]{16}$/.test(id))
    throw Error("Invalid release");
  const raw = Uint8Array.from(atob(key), c=>c.charCodeAt(0));
  const aes = await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
  const response = await fetch(path, {redirect:"error",signal:AbortSignal.timeout(120000)});
  if (!response.ok) throw Error("Static download failed");
  const sealed = new Uint8Array(await response.arrayBuffer());
  const bytes = await crypto.subtle.decrypt({name:"AES-GCM",iv:sealed.subarray(0,12)},aes,sealed.subarray(12));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256",bytes));
  if (Array.from(hash.subarray(0,8), b=>b.toString(16).padStart(2,"0")).join("") !== id)
    throw Error("Unexpected game");
  return bytes;
}

async function preloadSeason(engine, pack, file) {
  let bytes;
  try {
    bytes = await downloadSeason(pack);
  } catch {
    // Legacy browsers and CDN failures use the original, independently gated
    // signed URL. Never retry an engine startup or load a previous season.
    return engine.preloadFile(pack,file);
  }
  return engine.preloadFile(bytes,file);
}

async function launchEngine(config) {
  const engine = new Engine(config);
  if (!config.mainPack?.includes("?pack=")) return engine.startGame();
  // Keep the stable local .pck name for both download paths. URL query strings
  // and redirect paths must never become filesystem paths inside WASM.
  const file = "fishduel-current.pck";
  await Promise.all([engine.init(config.executable),preloadSeason(engine,config.mainPack,file)]);
  return engine.start({args:["--main-pack",file,...(config.args || [])]});
}

async function startGame(importCheck,account = null) {
  startInsights(account);
  entryText(message, "正在載入遊戲…");
  try {
    const canvas = element("canvas");
    canvas.hidden = false;
    const fitCanvas = () => {
      if (window.fishDuelVideo?.isRecording?.()) return;
      const area = canvas.parentElement.getBoundingClientRect();
      const width = Math.round(area.width * devicePixelRatio);
      const height = Math.round(area.height * devicePixelRatio);
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    };
    canvas.addEventListener("fishduel-capture-ended", fitCanvas);
    fitCanvas();
    new ResizeObserver(fitCanvas).observe(canvas.parentElement);
    const loading = element("entry-loading");
    const progress = element("load-progress");
    const percent = element("load-percent");
    loading.hidden = false;
    function onProgress(loaded, total) {
      if (!(total > 0)) return;
      progress.value = Math.min(100, Math.floor(loaded * 100 / total));
      percent.textContent = progress.value + "%";
    }
    try {
      await launchEngine({ ...window.fishDuelEngineConfig, canvas, canvasResizePolicy: 0, onProgress });
    } finally {
      loading.hidden = true;
    }
    if (importCheck && !(await importCheck)) {
      canvas.hidden = true;
      switchAccount.disabled = false;
      retry.hidden = false;
      return false;
    }
    element("entry").hidden = true;
    canvas.focus();
    return true;
  } catch {
    element("canvas").hidden = true;
    window.fishDuelInsights?.record('game_error',{code:'load_failed'});
    switchAccount.disabled = false;
    entryText(message, "無法啟動遊戲，請重新載入。");
    retry.hidden = false;
    return false;
  }
}

// A staged shell has only the previous public pack. Its replacement stays in
// private storage. Never start a stale engine against an unknown save format.
async function startTimedContent() {
  const endpoint = document.querySelector?.('meta[name="fishduel-content"]')?.content;
  const stamp = document.querySelector?.('meta[name="fishduel-release"]')?.content;
  const release = /^[a-f0-9]{32}$/.test(stamp) ? stamp : null;
  const report = element("report-dialog");
  const checkSeason = async () => {
    if (!endpoint) return null;
    const response = await fetch(endpoint,{cache:"no-store",signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw Error("version unavailable");
    const {version} = await response.json();
    if (!["0.5.0","0.6.0","0.7.0"].includes(version)) throw Error("unsupported content");
    return version;
  };
  // The scheduled season can stay the same across many public patches. A
  // missing stamp must never grant access to a scheduled pack or prevent play.
  const checkRelease = async () => {
    if (!release) return null;
    try {
      const response = await fetch("./release.json", {cache:"no-store", redirect:"error", signal:AbortSignal.timeout(3500)});
      if (!response.ok) return null;
      const {id} = await response.json();
      return typeof id === "string" && /^[a-f0-9]{32}$/.test(id) ? id : null;
    } catch { return null; }
  };
  let navigating = false;
  const reload = id => {
    if (navigating) return;
    navigating = true;
    if (!id || id === release) return location.reload();
    const url = new URL(location.href);
    url.searchParams.set("_fd", id);
    location.replace(url.href);
  };
  const safeTank = () => window.fishDuelTankActive && !window.fishDuelBattleActive &&
    !window.fishDuelVideo?.isRecording?.() && status.hidden && !tabWork && canMovePlayTab();
  const showUpdate = (id, optional = false) => {
    if (element("version-notice")) return;
    const panel = document.createElement(optional ? "aside" : "dialog");
    panel.id = "version-notice";
    const copy = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = englishGame() ? "Update ready" : "新版本已就緒";
    const detail = document.createElement("p");
    detail.textContent = englishGame() ? "Returns to title screen" : "更新後會回到封面";
    copy.append(title, detail);
    const update = document.createElement("button");
    update.textContent = englishGame() ? "Update" : "更新";
    update.onclick = () => {
      if (optional && !safeTank()) return panel.remove();
      reload(id);
    };
    panel.append(copy, update);
    if (optional) {
      panel.role = "status";
      const later = document.createElement("button");
      later.textContent = "×";
      later.ariaLabel = later.title = englishGame() ? "Later" : "稍後";
      later.onclick = () => { deferred = id; panel.remove(); };
      panel.append(later);
      // Leave the tank usable. Remove the banner when the player changes scenes.
      const watch = setInterval(() => {
        if (!panel.isConnected || document.hidden || !window.fishDuelTankActive || window.fishDuelBattleActive) {
          clearInterval(watch);
          panel.remove();
        }
      }, 250);
    } else panel.addEventListener("cancel",e=>e.preventDefault());
    document.body.append(panel);
    if (!optional) panel.showModal();
  };
  let current, deferred;
  try {
    const [id, season] = await Promise.all([checkRelease(), checkSeason()]);
    current = season;
    if (release) {
      const url = new URL(location.href);
      if (id && id !== release) {
        // One cache-busting navigation at most, even if edges disagree.
        if (url.searchParams.has("_fd")) return showUpdate(id);
        return reload(id);
      }
      if (url.searchParams.has("_fd")) {
        url.searchParams.delete("_fd");
        history.replaceState(history.state, "", url.href);
      }
    }
    if (current === "0.6.0" || current === "0.7.0") {
      window.fishDuelEngineConfig.mainPack = endpoint + "?pack=" + current;
      report.dataset.version = current;
      report.dataset.build = "season-" + current;
      const text = document.querySelector(".version");
      if (text) text.textContent = "v" + current;
    } else if (endpoint && !/^0\.5\.\d+$/.test(report.dataset.version)) throw Error("invalid launch pack");
  } catch {
    entryText(message,"無法確認遊戲版本，請重新載入。");
    signIn.disabled = guestPlay.disabled = true;
    retry.hidden = false;
    return;
  }
  window.fishDuelContentVersion = report?.dataset?.version;
  if (!release && !endpoint) return boot();
  let pending, checkedAt = Date.now();
  const refresh = () => {
    if (document.hidden || navigating) return;
    if (pending) return pending;
    const request = Promise.all([checkRelease(), checkSeason().catch(() => null)]).then(([id, season]) => {
      if (pending !== request || document.hidden || navigating) return;
      checkedAt = Date.now();
      const changedSeason = season && season !== current;
      if (!changedSeason && (!id || id === release || id === deferred)) return;
      // Only restart an idle cover. Never discard an OAuth exchange, a transfer,
      // an editor, or a running game just because the browser became visible.
      if (release) {
        checkedAt = 0;
        if (document.querySelector("dialog[open]") || element("entry-audio")?.hidden === false) return;
        if (!window.fishDuelCloud && [guestPlay,enterGame].some(button => !button.hidden && !button.disabled)) {
          return reload(id);
        }
        if (!changedSeason && !safeTank()) return;
      }
      if (changedSeason && element("version-notice")?.tagName === "ASIDE") element("version-notice").remove();
      showUpdate(id, !changedSeason);
    }).finally(() => { if (pending === request) pending = null; });
    pending = request;
    return pending;
  };
  document.addEventListener("visibilitychange", () => {
    // A suspended request may finish after a later deployment. Discard its result.
    if (document.hidden) { pending = null; checkedAt = 0; deferred = null; }
    else refresh();
  });
  if (release) {
    window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
    window.addEventListener("online", refresh);
    beforePlay = async () => {
      // A tap can race the resume fetch on a suspended phone.
      if (pending || Date.now() - checkedAt > 10000) await refresh();
      return !document.hidden && !pending && !navigating && !element("version-notice");
    };
  }
  setInterval(refresh,30000);
  return boot();
}
startTimedContent().catch(() => {
  if (switchAccount.hidden) showGoogleLogin("暫時無法連接登入服務，仍可在此瀏覽器試玩。");
  else entryText(message, "無法讀取雲端存檔，請重新載入。");
  switchAccount.disabled = false;
  retry.hidden = false;
});
