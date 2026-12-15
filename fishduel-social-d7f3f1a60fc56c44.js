// Public display aliases only: server IDs, relationships and reward keys stay unchanged.
window.fishDuelSocialCodes = (() => {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  const clean = value => String(value ?? "").normalize("NFKC").toUpperCase().replace(/[\s-]/g, "");
  function encode(id) {
    if (!/^[1-9][0-9]{7}$/.test(String(id))) return String(id);
    let value = Number(id), code = "";
    do { code = alphabet[value % alphabet.length] + code; value = Math.floor(value / alphabet.length); } while (value);
    return code;
  }
  function decode(code) {
    if (!/^[2-9A-HJ-NP-Z]{5,6}$/.test(code)) return "";
    let value = 0;
    for (const char of code) value = value * alphabet.length + alphabet.indexOf(char);
    return value >= 10000000 && value <= 99999999 && encode(value) === code ? String(value) : "";
  }
  function parseFriend(input) {
    const code = clean(input);
    if (/^[0-9]{8}$/.test(code) || /^[A-F0-9]{16}$/.test(code)) return code;
    return decode(code) || code;
  }
  function parseReferral(input) {
    let value = String(input ?? "").trim();
    if (/^https?:\/\//i.test(value)) {
      try {
        const url = new URL(value);
        if (url.origin !== "https://myfishking.vercel.app") return "";
        value = url.searchParams.get("ref") || "";
      } catch { return ""; }
    }
    const code = clean(value);
    if (/^(?:MK)?[1-9][0-9]{7}$/.test(code)) return "MK" + code.replace(/^MK/, "");
    const id = decode(code) || (code.startsWith("MK") ? decode(code.slice(2)) : "");
    return id ? "MK" + id : "";
  }
  return Object.freeze({friend:encode, referral:code => /^MK[1-9][0-9]{7}$/.test(code) ? "MK-" + encode(code.slice(2)) : code, parseFriend, parseReferral});
})();

window.installFishDuelSocial = function (connectAuth, googleLogin) {
  const panel = document.getElementById("social-panel");
  const content = panel.querySelector(".social-content");
  const notice = panel.querySelector("output");
  const nav = panel.querySelector("nav");
  let client, anonymous, roster, busy = false;
  let mine, breeding, onBreed, view = "friends";
  let duelAction, duels = [];
  let inviteListener, pollTimer, pollGeneration = 0;
  const codes = window.fishDuelSocialCodes;

  function t(source, ...values) {
    const caption = window.fishDuelLanguage?.translate?.(source) ?? source;
    return values.length ? caption.replace(/\{(\d+)\}/g, (_, n) => String(values[n])) : caption;
  }

  const pendingKey = "fishduel-pending-referral";
  const incoming = new URL(location.href).searchParams.get("ref")?.trim().toUpperCase();
  let pendingCode = codes.parseReferral(incoming);
  try {
    if (pendingCode) sessionStorage.setItem(pendingKey,pendingCode);
    else pendingCode = codes.parseReferral(sessionStorage.getItem(pendingKey));
  } catch {}
  if (pendingCode) {
    const openInvite = document.createElement("button");
    if (window.fishDuelLanguage) window.fishDuelLanguage.setText(openInvite, "查看分享碼邀請");
    else openInvite.textContent = "查看分享碼邀請";
    document.getElementById("guest-play")?.after(openInvite);
    openInvite.onclick = () => window.fishDuelSocial.open("[]");
  }

  async function pollInvites() {
    if (!inviteListener || document.hidden || panel.open) return;
    const generation = ++pollGeneration;
    try {
      const connection = await connectAuth();
      const {data, error} = await connection.client.auth.getSession();
      if (generation !== pollGeneration || error) return;
      if (!data.session) {
        inviteListener(false);
        return;
      }
      if(window.fishDuelCloud?.breedRequest) await window.fishDuelCloud.breedRequest({action:"list"}).catch(()=>{});
      const result = await connection.client.rpc("fishduel_social", {action:"list"});
      if (generation === pollGeneration && !result.error) {
        inviteListener(result.data.people.some(person => person.state === "received"));
      }
    } catch {
      // Keep the last known status until connectivity returns.
    }
  }
  function stopWatching() {
    ++pollGeneration;
    clearInterval(pollTimer);
    document.removeEventListener("visibilitychange", pollInvites);
    inviteListener = null;
  }
  document.getElementById("social-close").onclick = () => panel.close();

  function add(parent, tag, text = "") {
    const node = document.createElement(tag);
    node.textContent = text;
    parent.append(node);
    return node;
  }
  function group(title) {
    const section = add(content, "section");
    add(section, "h3", title);
    return section;
  }
  function icon(parent, name) {
    const paths = {
      friends:"M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M16 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8",
      invites:"M3 6h18v14H3z M3 7l9 6 9-6 M8 3h8",
      search:"M21 21l-5-5 M10 3a7 7 0 1 0 0 14 7 7 0 0 0 0-14",
      profile:"M3 12c4-7 11-7 15 0-4 7-11 7-15 0z M18 12l4-5v10z M7 11h.01",
      referral:"M12 5v16 M3 9h18v4H3z M5 13v8h14v-8 M12 9C3 9 5 1 9 4l3 5c9 0 7-8 3-5z",
      copy:"M9 9h12v12H9z M15 5V3H3v12h2"
    };
    const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24");
    svg.setAttribute("aria-hidden","true");
    const path = document.createElementNS(svg.namespaceURI,"path");
    path.setAttribute("d",paths[name] || paths.profile);
    svg.append(path); parent.append(svg);
    return svg;
  }
  function avatar(parent, name) {
    const badge = add(parent,"span",Array.from(name || "魚")[0]);
    badge.className = "social-avatar";
    badge.setAttribute("aria-hidden","true");
  }
  async function copyCode(value, message) {
    try { await navigator.clipboard.writeText(value); return t(message); }
    catch { return t("請長按或選取上方代碼複製。"); }
  }
  function identityCard() {
    const card = add(content,"section");
    card.className = "social-identity";
    avatar(card,mine.name);
    const info = add(card,"div");
    add(info,"strong",mine.name).className = "social-player-name";
    add(info,"small",t("我的好友 ID")).className = "social-muted";
    add(info,"span",codes.friend(mine.id)).className = "social-id";
    const copy = button(card,t("複製 ID"),() => copyCode(codes.friend(mine.id),"已複製好友 ID"));
    copy.className = "social-copy";
    icon(copy,"copy");
    return card;
  }
  function button(parent, title, fn) {
    const b = add(parent, "button", title);
    b.onclick = () => perform(fn);
    return b;
  }
  async function perform(fn) {
    if (busy) return;
    busy = true;
    content.inert = true;
    nav.inert = true;
    notice.textContent = t("處理中…");
    try {
      notice.textContent = await fn() || "";
    } catch (e) {
      const messages = {unknown_share:t("找不到這組分享碼。"),self_share:t("請輸入其他玩家的分享碼。"),already_referred:t("這個帳號已使用過分享碼。"),unknown_id:t("找不到這位玩家，請核對好友 ID。"),self:t("這是你自己的 ID。"),
        rate_limit:t("本小時邀請已達上限，請稍後再試。"),relationship_changed:t("好友狀態已變更，請重新整理。")};
      notice.textContent = messages[e.message] || t("連線失敗或服務暫未開放，請稍後再試。");
      if (!messages[e.message] && !content.querySelector(".social-retry")) {
        button(content, t("重試連線"), start).className = "social-retry";
      }
    } finally { busy = false; content.inert = false; nav.inert = false; }
  }
  async function rpc(action, args = {}) {
    const {data, error} = await client.rpc("fishduel_social", {action, ...args});
    if (error) throw error;
    return data;
  }
  async function change(action, target, message) {
    await rpc(action, {target_id:target});
    await refresh();
    return message;
  }
  async function start() {
    content.replaceChildren();
    nav.hidden = true;
    const connection = await connectAuth();
    client = connection.client;
    const {data, error} = await client.auth.getSession();
    if (error) throw error;
    if (!data.session) {
      const settings = await fetch(connection.config.url + "/auth/v1/settings", {
        headers:{apikey:connection.config.key}, signal:AbortSignal.timeout(8000)
      }).then(r => r.ok ? r.json() : null).catch(() => null);
      if (!settings?.external?.anonymous_users) {
        add(content,"p",t("使用 Google 登入即可取得好友 ID。訪客進度保存在這台裝置，清除瀏覽器資料可能會遺失。"));
        button(content,t("使用 Google 登入"),googleLogin);
        return;
      }
      add(content,"p",t("啟用訪客好友 ID 後即可加好友。清除瀏覽器資料可能失去這個帳號。"));
      button(content,t("啟用訪客好友 ID"), async () => {
        const result = await client.auth.signInAnonymously();
        if (result.error?.code === "anonymous_provider_disabled") {
          content.replaceChildren();
          add(content,"p",t("目前訪客進度保存在這台裝置。使用 Google 登入即可取得好友 ID。"));
          button(content,t("使用 Google 登入"),googleLogin);
          return;
        }
        if (result.error) throw result.error;
        await start();
      });
      button(content,t("使用 Google 登入"),googleLogin);
      return;
    }
    anonymous = data.session.user.is_anonymous === true;
    await refresh();
  }
  async function refresh() {
    mine = await rpc("list");
    breeding = !anonymous && window.fishDuelCloud?.breedRequest ? await window.fishDuelCloud.breedRequest({action:"list"}).catch(()=>null) : null;
    duels = [];
    if (duelAction && !anonymous && window.fishDuelFriends?.mobileSettlement) {
      const response = await new Promise(resolve => window.fishDuelFriends.sendRequest("direct_pending","{}",raw => resolve(JSON.parse(raw))));
      duels = response.items || [];
    }
    ++pollGeneration;
    const pending = mine.people.filter(person => person.state === "received").length;
    inviteListener?.(pending > 0);
    nav.replaceChildren();
    nav.hidden = false;
    for (const [key,title] of [["friends",t("名單")],["invites",pending ? t("邀請") + " " + pending : t("邀請")],["search",t("加好友")],["profile",t("代表魚")],["referral",t("分享碼")]]) {
      const item = add(nav,"button",title);
      item.textContent = "";
      icon(item,key);
      const compactLabels = window.fishDuelLanguage?.read() === "en" ? {profile:"Fish",referral:"Share"} : {};
      add(item,"span",compactLabels[key] || title);
      if (compactLabels[key]) item.setAttribute("aria-label",title);
      item.dataset.view = key;
      item.onclick = () => key === "referral" ? perform(referralPage) : show(key);
    }
    if (view === "referral") await referralPage(); else show(view);
  }
  function show(key) {
    view = key;
    for (const item of nav.children) {
      if (item.dataset.view === key) item.setAttribute("aria-current","page");
      else item.removeAttribute("aria-current");
    }
    notice.textContent = "";
    content.replaceChildren();
    content.scrollTop = 0;
    if (key === "friends") friendList();
    if (key === "invites") invitations();
    if (key === "search") searchPage();
    if (key === "profile") profilePage();
  }
  function searchPage() {
    identityCard();
    const find = group(t("搜尋玩家"));
    add(find,"p",t("貼上朋友的 ID，就能送出好友邀請。")).className = "social-muted";
    const form = add(find,"form");
    form.className = "social-row";
    const input = add(form,"input");
    input.inputMode = "text";
    input.autocapitalize = "characters";
    input.enterKeyHint = "search";
    input.placeholder = t("輸入好友 ID");
    input.setAttribute("aria-label",input.placeholder);
    input.maxLength = 20;
    input.required = true;
    input.autocomplete = "off";
    input.spellcheck = false;
    add(form,"button",t("搜尋")).className = "social-primary";
    add(find,"small",t("新舊 ID 都能使用，不分大小寫。")).className = "social-muted";
    const result = add(find,"div");
    result.setAttribute("aria-live","polite");
    form.onsubmit = event => {
      event.preventDefault();
      perform(async () => {
        result.replaceChildren();
        const player = await rpc("search",{target_id:codes.parseFriend(input.value)});
        const row = add(result,"div");
        row.className = "social-card";
        add(row,"strong",player.name);
        const existing = mine.people.find(p => p.id === player.id);
        if (existing) add(row,"span",existing.state === "friend" ? t("已是好友") : t("已有邀請"));
        else button(row,t("發送邀請"),() => change("invite",player.id,t("已送出邀請"))).className = "social-primary";
      });
    };
  }
  async function referralPage() {
    if (anonymous) {
      show("referral");
      const box = group(t("分享碼邀請"));
      add(box,"p",t("使用 Google 登入後，即可查看並確認分享碼。"));
      button(box,t("使用 Google 登入"),googleLogin);
      return;
    }
    async function referral(action, input_code = "") {
      const {data,error} = await client.rpc("fishduel_referral",{action,input_code});
      if (error) throw error;
      return data;
    }
    const state = await referral("status");
    show("referral");
    const box = group(t("分享碼邀請"));
    box.className = "social-referral";
    add(box,"p",t("一起養魚，一起拿獎勵。")).className = "social-muted";
    const codeCard = add(box,"div");
    codeCard.className = "social-code-card";
    add(codeCard,"small",t("我的分享碼"));
    add(codeCard,"strong",codes.referral(state.code)).className = "social-id";
    button(codeCard,t("複製分享碼"),() => copyCode(codes.referral(state.code),"已複製分享碼")).className = "social-copy";
    const url = new URL("https://myfishking.vercel.app/");
    url.searchParams.set("ref",codes.referral(state.code));
    button(box,t("分享邀請連結"),async () => {
      if (navigator.share) {
        try { await navigator.share({title:t("我的魚最強"),text:t("來一起養魚，首勝和新手盃合計各拿 1,200 金幣！"),url:url.href}); return; }
        catch(e) { if(e.name==="AbortError") return; }
      }
      try { await navigator.clipboard.writeText(url.href); return t("已複製邀請連結"); }
      catch { const field=add(box,"input"); field.value=url.href; field.readOnly=true; field.select(); return t("請複製邀請連結"); }
    }).className = "social-primary";
    const rewards = add(box,"div");
    rewards.className = "social-rewards";
    for (const [label,amount] of [["初游練習","300"],["新手盃","900"]]) {
      const reward = add(rewards,"div");
      add(reward,"span",t(label));
      add(reward,"strong",t("各拿 {0} 金幣",amount));
    }
    add(box,"p",t("朋友贏得「初游練習」，兩人各拿 300 金幣；再贏「新手盃」，各拿 900。")).className = "social-muted";
    if (state.linked) {
      pendingCode="";
      try { sessionStorage.removeItem(pendingKey); } catch {}
      const current = new URL(location.href);
      if (current.searchParams.has("ref")) {
        current.searchParams.delete("ref");
        history.replaceState(history.state,"",current);
      }
      add(box,"p",t("已使用分享碼，已入帳 {0}／1,200 金幣。", state.earned));
      return;
    }
    const redeem = group(t("使用朋友的分享碼"));
    add(redeem,"p",t("先查看邀請人，再確認使用。每個帳號只能使用一次。")).className = "social-muted";
    const form = add(redeem,"form");
    form.className = "social-row";
    const field = add(form,"input");
    field.placeholder=t("貼上分享碼或邀請連結");
    field.setAttribute("aria-label",t("輸入朋友的分享碼"));
    field.inputMode = "text";
    field.autocapitalize = "characters";
    field.enterKeyHint = "go";
    field.required = true;
    field.autocomplete = "off";
    field.spellcheck = false;
    field.value=pendingCode ? codes.referral(pendingCode) : "";
    add(form,"button",t("查看邀請")).type = "submit";
    const preview = add(redeem,"div");
    preview.className = "social-invite-preview";
    field.oninput = () => preview.replaceChildren();
    async function previewInvite() {
      const code = codes.parseReferral(field.value);
      preview.replaceChildren();
      if (!code) throw new Error("unknown_share");
      const player=await referral("preview",code);
      add(preview,"p",t("邀請人：{0}。每個帳號只能使用一次。", player.name));
      button(preview,t("確認使用分享碼"),async () => {
        await referral("confirm",code);
        await referralPage();
        return t("已接受邀請");
      });
    }
    form.onsubmit = event => {
      event.preventDefault();
      perform(previewInvite);
    };
  }
  function invitations() {
    for (const [state,title,empty] of [["received",t("收到的邀請"),t("目前沒有收到邀請")],["sent",t("已送出"),t("沒有待回覆邀請")]]) {
      const section = group(title);
      const people = mine.people.filter(p => p.state === state);
      if (!people.length) add(section,"small",empty);
      for (const p of people) {
        const row = add(section,"div");
        row.className = "social-card";
        add(row,"strong",p.name);
        const actions = add(row,"div");
        actions.className = "social-row";
        if (state === "received") {
          button(actions,t("接受"),() => change("accept",p.id,t("已成為好友"))).className = "social-primary";
          button(actions,t("拒絕"),() => change("reject",p.id,t("已拒絕邀請")));
        } else button(actions,t("取消邀請"),() => change("cancel",p.id,t("已取消邀請")));
      }
    }
    button(content,t("重新整理"),refresh);
  }
  function addDuelButton(parent, person) {
    if (!duelAction || anonymous || !window.fishDuelFriends?.mobileSettlement) return;
    const matches = duels.filter(m => m.peer_id === person.id);
    const pending = matches.find(m => m.side !== 0) || matches[0];
    const duel = add(parent,"button",pending ? (pending.side === 0 ? t("查看約戰") : t("前往應戰")) : t("邀請對戰"));
    if (pending ? pending.side !== 0 : parent.tagName === "SECTION") duel.className = "social-primary";
    duel.setAttribute("aria-label",duel.textContent + " · " + person.name);
    duel.onclick = () => {
      panel.close();
      duelAction(person.id,person.name,pending?.code || "");
    };
  }
  function friendList() {
    identityCard();
    const friends = mine.people.filter(p => p.state === "friend");
    const list = group(t("我的好友 · {0}", friends.length));
    list.className = "social-friend-list";
    if (!friends.length) {
      const empty = add(list,"div");
      empty.className = "social-empty";
      icon(empty,"friends");
      add(empty,"strong",t("找個朋友，一起養魚吧"));
      add(empty,"p",t("還沒有好友。用好友 ID 找到一起養魚的朋友吧。"));
      const find = add(empty,"button",t("新增好友"));
      find.className = "social-primary";
      find.onclick = () => { show("search"); content.querySelector("input").focus(); };
    }
    for (const p of friends) {
      const pair = add(list,"div");
      pair.className = "social-friend-row";
      const row = add(pair,"button");
      row.className = "social-card";
      row.dataset.id = p.id;
      avatar(row,p.name);
      const info = add(row,"span");
      info.className = "social-friend-info";
      add(info,"strong",p.name);
      add(info,"span",p.fish ? t("代表魚 · {0}",p.fish.name) : t("尚未設定代表魚")).className = "social-muted";
      row.onclick = () => friendDetails(p,content.scrollTop);
      addDuelButton(pair,p);
    }
    button(content,t("重新整理"),refresh).className = "social-refresh";
  }
  function friendDetails(p,scrollPosition) {
    content.replaceChildren();
    notice.textContent = "";
    content.scrollTop = 0;
    const back = add(content,"button",t("返回名單"));
    back.onclick = () => {
      show("friends");
      content.scrollTop = scrollPosition;
      Array.from(content.querySelectorAll("[data-id]")).find(row => row.dataset.id === p.id)?.focus({preventScroll:true});
    };
    back.focus();
    const section = group(p.name);
    if (p.fish) {
      add(section,"strong",p.fish.name);
      if (p.fish.attributes) {
        const axes = [
          ["力量","#e47c65","M18 2 5 18h9l-3 12 16-18h-9z"],
          ["耐久","#be9fd6","M16 2 28 7v9q-1 9-12 14Q5 25 4 16V7z M16 8v15 M10 15h12"],
          ["機動","#77c3d6","m14 5 13 11-13 11 M5 6l12 10L5 26 M2 16h24"],
          ["必殺","#edc66f","m16 2 4 10 10 4-10 4-4 10-4-10-10-4 10-4z M27 2v6 M24 5h6"]
        ];
        p.fish.attributes.slice(0,axes.length).forEach((value,i) => {
          const [label,color,path] = axes[i];
          const stat = t(label);
          const line = add(section,"div");
          line.className = "social-stat";
          line.style.setProperty("--stat",color);
          const svg = document.createElementNS("http://www.w3.org/2000/svg","svg");
          svg.setAttribute("aria-hidden","true");
          svg.setAttribute("viewBox","0 0 32 32");
          const shape = document.createElementNS(svg.namespaceURI,"path");
          shape.setAttribute("d",path);
          shape.setAttribute("fill","none");
          shape.setAttribute("stroke","currentColor");
          shape.setAttribute("stroke-width","2.2");
          shape.setAttribute("stroke-linejoin","round");
          shape.setAttribute("stroke-linecap","round");
          svg.append(shape);
          line.append(svg);
          add(line,"span",stat);
          const bar = add(line,"progress");
          bar.max = 120;
          bar.value = value;
          bar.setAttribute("aria-label",stat);
          add(line,"span",String(value));
        });
        add(section,"p",t("技能　{0}", p.fish.skills.map(skill => t(skill)).join(window.fishDuelLanguage?.read() === "en" ? ", " : "、") || t("尚無技能")));
      } else add(section,"p",t("這位好友只公開了代表魚的名稱。")).className = "social-muted";
    } else add(section,"p",t("尚未設定代表魚"));
    addDuelButton(section,p);
    const offered = breeding?.offers.find(f=>f.id===p.id);
    if (offered && onBreed) {
      const eligible = roster.some(f=>f.parent && f.species===offered.species);
      if (!eligible) add(section,"p",t("完成並保存一條同種魚的育成後，就能與牠配對。"));
      const use = add(section,"button",t("與這條魚配對"));
      use.disabled = !eligible;
      use.onclick = ()=>{panel.close();onBreed(p.id);};
    }
    button(section,t("刪除好友"),() => window.confirm(t("將「{0}」從好友名單移除？", p.name)) ? change("remove",p.id,t("已刪除好友")) : "");
  }
  function profilePage() {
    const profile = group(t("我的代表魚"));
    add(profile,"p",mine.name).className = "social-muted";
    const select = add(profile,"select");
    select.setAttribute("aria-label",t("代表魚"));
    const current = add(select,"option",mine.fish ? t("{0}（目前的代表魚）", mine.fish.name) : t("不展示代表魚"));
    current.value = "current";
    if (mine.fish) add(select,"option",t("不展示代表魚")).value = "none";
    // Only an active offer stores a fish ID. For a display-only card, require a
    // unique roster match. Rating is derived and can change with a grading update.
    const card = mine.fish;
    const candidates = breeding?.mine ? roster.filter(f => f.id === breeding.mine)
      : card && Array.isArray(card.attributes) && Array.isArray(card.skills)
        ? roster.filter(f => f.name === card.name &&
            JSON.stringify(f.attributes) === JSON.stringify(card.attributes) &&
            JSON.stringify(f.skills) === JSON.stringify(card.skills))
        : [];
    const featured = candidates.length === 1 ? candidates[0] : null;
    roster.forEach((f,i) => {
      if (f === featured) return;
      const caption = candidates.length > 1 && candidates.includes(f)
        ? f.name + " · " + f.rating + " · #" + (i+1) : f.name;
      add(select,"option",caption).value = String(i);
    });
    const label = add(profile,"label");
    const check = add(label,"input");
    check.type = "checkbox"; check.checked = mine.share;
    label.append(t("好友可查看屬性與技能"));
    const permit = add(profile,"label");
    const open = add(permit,"input");
    open.type="checkbox";
    permit.append(t("開放好友配對"));
    permit.hidden=!breeding;
    const hint=add(profile,"small");
    hint.id="social-pair-hint";
    hint.setAttribute("aria-live","polite");
    open.setAttribute("aria-describedby",hint.id);
    const explanation=add(profile,"p",t("好友可查看魚像、魚色、體型及成長強項。孩子由好友帶回，成功配對可得 10 金幣；每對好友每日限領一次，每日最多 30 金幣。"));
    explanation.hidden=!breeding;
    const selectedFish=()=>select.value==="current" ? featured : roster[Number(select.value)];
    function updatePermit(){
      const fish=selectedFish();
      open.disabled=!breeding || !fish?.parent || !fish.id;
      open.checked=!open.disabled && fish.id===breeding.mine;
      hint.hidden=!breeding || !open.disabled;
      if(hint.hidden) hint.textContent="";
      else if(!roster.some(f=>f.parent)) hint.textContent=t("還沒有可配對的魚，請先完成一條魚的育成。");
      else if(fish && !fish.parent) hint.textContent=t("這條魚尚未完成育成，請改選已育成的魚。");
      else if(select.value==="current" && card) hint.textContent=candidates.length>1
        ? t("有多條魚的資料相同，請從上方名單選一條。")
        : t("無法確認目前的代表魚，請從上方名單重新選擇。");
      else hint.textContent=t("請先從上方名單選一條已完成育成的代表魚。");
    }
    select.onchange=updatePermit;
    updatePermit();
    if(breeding?.recent?.length){
      const history=group(t("最近好友配對"));
      for (const item of breeding.recent) {
        const caption = item.births > 1 ? "{0} 選了{1}，誕生了 {2} 條小魚　＋{3} 金幣" : "{0} 選了{1}，誕生了{2}　＋{3} 金幣";
        add(history, "p", t(caption, item.player, item.parent_name || t("你的代表魚"), item.births > 1 ? item.births : item.child_name, item.amount));
      }
    }
    button(profile,t("儲存"),async () => {
      const fish = selectedFish();
      if(open.checked && !open.disabled) {
        await window.fishDuelCloud.breedRequest({action:"publish",fish:fish.id,share:check.checked});
      } else if (breeding?.mine && select.value === "current") {
        await window.fishDuelCloud.breedRequest({action:"withdraw",share:check.checked});
      } else {
        const display=select.value==="current" ? card : fish;
        const snapshot=display ? {name:display.name,rating:display.rating,attributes:display.attributes,skills:display.skills} : null;
        await rpc("profile",{card:snapshot,share:check.checked});
      }
      await refresh();
      return t("代表魚設定已儲存");
    }).className = "social-primary";
    if (anonymous) {
      add(content,"p",t("清除瀏覽器資料可能失去訪客帳號。"));
      button(content,t("綁定 Google"),googleLogin);
    }
  }
  window.fishDuelSocial = {
    watchInvites(listener) {
      if (inviteListener === listener) return;
      stopWatching();
      inviteListener = listener;
      void pollInvites();
      pollTimer = setInterval(pollInvites, 60000);
      document.addEventListener("visibilitychange", pollInvites);
    },
    unwatchInvites(listener) {
      if (inviteListener === listener) stopWatching();
    },
    open(json, onDuel, onPair) {
      if (panel.open || busy) return;
      roster = JSON.parse(json);
      duelAction = onDuel;
      onBreed = onPair;
      view = pendingCode ? "referral" : "friends";
      document.getElementById("social-title").textContent = t("好友");
      document.getElementById("social-close").textContent = t("返回魚缸");
      nav.setAttribute("aria-label", t("好友功能"));
      panel.showModal();
      perform(start);
    }
  };
};
