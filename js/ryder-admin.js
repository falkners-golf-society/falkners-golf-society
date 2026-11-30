/* Ryder Cup admin: one page for the committee to run the trip.

   - Money: collected, paid out, cash held and still owed, at a glance
   - Who's going and payments: add or take people off, record payments,
     see each person's history
   - Money paid out: venue deposit, trophies and so on
   - Trip details: dates, price, deposit, balance due, notes for members
   - Teams, captains and matches: the same records the app's Ryder Cup
     screen uses, so either place can be used
   - Rooms and lifts

   Who can see what is enforced in the database: the committee (or a
   trips admin) sees and changes everything here, a member only ever
   sees their own payments (on My Account and in the app). */

(function () {
  "use strict";
  if (typeof window.supabase === "undefined" || typeof SUPABASE_URL === "undefined") return;
  // On the Ryder Cup admin page this runs the page. On the main admin page
  // (no #rca-root) it just loads the Ryder Cup data in the background, so the
  // Ryder Cup page opens instantly when you tap the button.
  const root = document.getElementById("rca-root");
  const PREFETCH = !root;

  // Phones keep a copy of each page for up to 10 minutes, so after an
  // update they can open an old copy that loads old code. On the Ryder Cup
  // page: ask the site for the latest copy, and if it loads newer code than
  // this, switch to it (once). On the admin page: make the button always
  // fetch a fresh copy.
  const SELF = (document.currentScript && document.currentScript.src) || "";
  const MY_V = (SELF.match(/[?&]v=([^&]+)/) || [])[1] || "";
  if (!PREFETCH && MY_V) {
    fetch(location.pathname + "?check=" + Date.now(), { cache: "no-store" }).then(r => r.ok ? r.text() : "").then(html => {
      const live = (html.match(/ryder-admin\.js\?v=([^"'&]+)/) || [])[1];
      let tried = null;
      try { tried = sessionStorage.getItem("fgs-rca-reloaded"); } catch (e) { /* fine */ }
      if (live && live !== MY_V && tried !== live) {
        try { sessionStorage.setItem("fgs-rca-reloaded", live); } catch (e) { /* fine */ }
        location.replace(location.pathname + "?t=" + Date.now() + (location.search.match(/[?&]event=[^&]+/) ? "&" + location.search.match(/event=[^&]+/)[0] : "") + location.hash);
      }
    }).catch(() => {});
  }
  if (PREFETCH) {
    document.addEventListener("click", ev => {
      const a = ev.target.closest && ev.target.closest('a[href^="ryder-cup-admin.html"]');
      if (a) a.href = "ryder-cup-admin.html?t=" + Date.now();
    }, true);
  }
  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  const FORMATS = { fourball: "Fourballs", foursome: "Foursomes", single: "Singles" };
  const perSide = f => (f === "single" ? 1 : 2);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const money = n => "£" + (Number(n) || 0).toLocaleString("en-GB", { minimumFractionDigits: Number(n) % 1 ? 2 : 0, maximumFractionDigits: 2 });
  const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const fmtDate = d => d ? new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric" }) : "";
  const sum = (arr, f) => arr.reduce((t, x) => t + (Number(f(x)) || 0), 0);
  const $ = (sel, el) => (el || document).querySelector(sel);

  let me = null, d = null, eventId = null, filter = "all", openHist = new Set(), flash = null;

  // Messages pop up at the bottom of the screen, so you see them wherever you are on the page.
  let toastTimer = null;
  function say(msg, bad) {
    let el = document.getElementById("rca-toast");
    if (!el) { el = document.createElement("div"); el.id = "rca-toast"; el.setAttribute("role", "status"); el.setAttribute("aria-live", "polite"); document.body.appendChild(el); }
    el.className = "rca-toast show" + (bad ? " bad" : "");
    el.textContent = msg;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = "rca-toast" + (bad ? " bad" : ""); }, bad ? 6000 : 3500);
  }
  async function run(p, okMsg) {
    const { error } = await p;
    if (error) { say("Couldn't save: " + error.message, true); return false; }
    if (okMsg) say(okMsg);
    await load(); render();
    return true;
  }

  // ---------- loading ----------
  // The last thing this page loaded is kept on this device, so it opens
  // straight away next time and then quietly updates. It's wiped if you're
  // signed out or not on the committee.
  const CACHE = "fgs-rca-cache";
  const cacheGet = () => { try { return JSON.parse(localStorage.getItem(CACHE) || "null"); } catch (e) { return null; } };
  const cacheSet = v => { try { localStorage.setItem(CACHE, JSON.stringify(v)); } catch (e) { /* full or blocked: fine */ } };
  const cacheClear = () => { try { localStorage.removeItem(CACHE); } catch (e) { /* fine */ } };
  let fromCache = false;

  async function start() {
    const { data: { session } } = await db.auth.getSession();
    if (!session) {
      cacheClear();
      root.innerHTML = `<div class="card"><p>Sign in on the committee admin page first, then come back here.</p><a class="btn" href="admin.html">Go to committee admin</a></div>`;
      return;
    }
    me = session.user;
    const want = new URLSearchParams(location.search).get("event");
    const cached = cacheGet();
    if (cached && cached.user === me.id && (!want || want === cached.eventId)) {
      eventId = cached.eventId; build(cached.raw); fromCache = true; render();
    } else {
      root.innerHTML = `<div class="rca-loading"><span class="rca-spin"></span> Loading the trip…</div>`;
    }
    // Who you are, which trips there are and the trip itself, all at once.
    const guess = want || (cached && cached.user === me.id ? cached.eventId : null);
    const [okRes, tripsRes, early] = await Promise.all([
      db.rpc("is_trip_admin"),
      db.from("events").select("id, name, event_date").eq("is_trip", true).order("event_date", { ascending: false }),
      guess ? fetchRaw(guess).catch(() => null) : Promise.resolve(null),
    ]);
    if (!okRes.data) { cacheClear(); root.innerHTML = `<div class="card"><p>This page is for the committee only.</p></div>`; return; }
    const trips = tripsRes.data;
    if (!trips || !trips.length) { root.innerHTML = `<div class="card"><p>There's no Ryder Cup or trip set up yet. Add one as a fixture first, ticked as a trip.</p></div>`; return; }
    const upcoming = trips.filter(t => t.event_date >= today()).sort((a, b) => a.event_date.localeCompare(b.event_date))[0];
    eventId = (trips.find(t => t.id === want) || upcoming || trips[0]).id;
    if (trips.length > 1) {
      const pick = $("#rca-trip-pick");
      pick.hidden = false;
      pick.innerHTML = `<label class="small">Trip <select id="rca-trip">${trips.map(t => `<option value="${t.id}" ${t.id === eventId ? "selected" : ""}>${esc(t.name)}</option>`).join("")}</select></label>`;
      $("#rca-trip").addEventListener("change", e => { history.replaceState(null, "", "?event=" + e.target.value); eventId = e.target.value; load().then(render); });
    }
    if (early && guess === eventId) build(early); else await load();
    fromCache = false;
    render();
  }

  async function load() { build(await fetchRaw(eventId)); }

  async function fetchRaw(id) {
    const [ev, det, mon, att, pls, ent, exp, cup, team, sess, mat, tees, rooms, lifts, claims, tasks, assign, comm] = await Promise.all([
      db.from("events").select("*").eq("id", id).single(),
      db.from("trip_details").select("*").eq("event_id", id).maybeSingle(),
      db.from("trip_money").select("*").eq("event_id", id).maybeSingle(),
      db.from("attendance").select("id, player_id, profile_id, status, created_at").eq("event_id", id),
      db.from("players").select("id, name, handicap, profile_id, active, guest_event_id").order("name"),
      db.from("payment_entries").select("id, player_id, amount, paid_on, note, created_at").eq("event_id", id).order("paid_on").order("created_at"),
      db.from("trip_expenses").select("*").eq("event_id", id).order("spent_on").order("created_at"),
      db.from("rc_cups").select("*").eq("event_id", id).maybeSingle(),
      db.from("rc_players").select("player_id, side, captain").eq("event_id", id),
      db.from("rc_sessions").select("*").eq("event_id", id).order("position"),
      db.from("rc_matches").select("*").eq("event_id", id).order("match_no"),
      db.from("course_tees").select("id, name, courses(name)").order("name"),
      db.from("trip_rooms").select("*").eq("event_id", id).order("position").order("created_at"),
      db.from("trip_lifts").select("*").eq("event_id", id).order("position").order("created_at"),
      // Who's told the website "I've paid" (committee-only view).
      db.from("attendance_payments").select("id, payment_status").eq("event_id", id),
      db.from("trip_tasks").select("*").eq("event_id", id).order("created_at"),
      db.from("trip_task_assignees").select("task_id, player_id"),
      db.from("memberships").select("profile_id").eq("status", "approved").eq("role", "committee"),
    ]);
    if (ev.error) throw ev.error;
    const raw = { ev: ev.data, det: det.data, mon: mon.data, att: att.data, pls: pls.data, ent: ent.data, exp: exp.data, cup: cup.data, team: team.data, sess: sess.data, mat: mat.data, tees: tees.data, rooms: rooms.data, lifts: lifts.data, claims: claims.error ? [] : claims.data,
      tasks: tasks.error ? [] : tasks.data, assign: assign.error ? [] : assign.data, comm: comm.error ? [] : comm.data };
    if (me) cacheSet({ user: me.id, eventId: id, raw });
    return raw;
  }

  function build(raw) {
    const r = k => ({ data: raw[k] });
    const [ev, det, mon, att, pls, ent, exp, cup, team, sess, mat, tees, rooms, lifts] = ["ev", "det", "mon", "att", "pls", "ent", "exp", "cup", "team", "sess", "mat", "tees", "rooms", "lifts"].map(r);
    const players = (pls.data || []).filter(p => !p.guest_event_id);
    const byId = new Map(players.map(p => [p.id, p]));
    const byProfile = new Map(players.filter(p => p.profile_id).map(p => [p.profile_id, p]));
    const claimedIds = new Set((raw.claims || []).filter(c => c.payment_status === "claimed").map(c => c.id));
    const going = [];
    (att.data || []).forEach(a => {
      const p = a.player_id ? byId.get(a.player_id) : byProfile.get(a.profile_id);
      if (p && !going.some(g => g.pid === p.id)) going.push({ pid: p.id, name: p.name, attId: a.id, status: a.status, handicap: p.handicap, claimed: claimedIds.has(a.id) });
    });
    going.sort((a, b) => a.name.localeCompare(b.name));
    d = {
      event: ev.data, details: det.data || {}, money: mon.data || {}, going, players, byId,
      entries: ent.data || [], expenses: exp.data || [],
      cup: cup.data, team: new Map((team.data || []).map(t => [t.player_id, t.side])),
      captains: new Set((team.data || []).filter(t => t.captain).map(t => t.player_id)),
      sessions: sess.data || [], matches: mat.data || [], tees: tees.data || [],
      rooms: rooms.data || [], lifts: lifts.data || [],
      tasks: raw.tasks || [], assign: raw.assign || [],
      committee: new Set((raw.comm || []).map(m => m.profile_id)),
    };
  }

  // ---------- money sums ----------
  function paidBy(pid) { return sum(d.entries.filter(e => e.player_id === pid), e => e.amount); }
  function totals() {
    const cost = Number(d.event.cost) || 0;
    const collected = sum(d.entries, e => e.amount);
    const out = sum(d.expenses, e => e.amount);
    const rows = d.going.map(g => ({ ...g, paid: paidBy(g.pid) }));
    const owed = sum(rows, r => Math.max(0, cost - r.paid));
    const full = rows.filter(r => cost && r.paid >= cost).length;
    const none = rows.filter(r => r.paid <= 0).length;
    // Money from people no longer on the trip (refund due?)
    const offTrip = [...new Set(d.entries.map(e => e.player_id))].filter(pid => !d.going.some(g => g.pid === pid))
      .map(pid => ({ pid, name: (d.byId.get(pid) || {}).name || "Unknown", paid: paidBy(pid) })).filter(x => x.paid > 0);
    return { cost, collected, out, held: collected - out, owed, rows, full, part: rows.length - full - none, none, offTrip, expected: cost * rows.length };
  }
  const statusOf = (paid, cost) => !cost ? "paid" : paid >= cost ? "full" : paid > 0 ? "part" : "none";

  // ---------- render ----------
  function render() {
    const e = d.event, t = totals();
    document.title = `${e.name} admin — The Falkners Arms Golf Society`;
    $("#rca-title").textContent = e.name;
    const nav = [["rca-money", "Money"], ["rca-todo", "To-do"], ["rca-going", "Who's going"], ["rca-out", "Paid out"], ["rca-details", "Trip details"], ["rca-teams", "Teams"], ["rca-matches", "Matches"], ["rca-rooms", "Rooms"], ["rca-lifts", "Lifts"]];
    root.innerHTML = `
      ${fromCache ? `<p class="rca-updating"><span class="rca-spin"></span> Updating…</p>` : ""}
      <p class="rca-sub">${esc(e.venue || "")}${e.event_date ? ` · ${fmtDate(e.event_date)}` : ""}${d.details.end_date ? ` to ${fmtDate(d.details.end_date)}` : ""} · ${t.rows.length} going · ${money(t.cost)} a head</p>
      <nav class="rca-nav" aria-label="Sections">
        <a class="rca-back" href="admin.html#ryder" aria-label="Back to committee admin">‹ Admin</a>
        <label for="rca-jump">Go to</label>
        <select id="rca-jump">${nav.map(([id, l]) => `<option value="${id}">${l}</option>`).join("")}</select>
      </nav>
      ${moneyCard(t)}${todoCard()}${goingCard(t)}${outCard(t)}${detailsCard()}${teamsCard()}${matchesCard()}${roomsCard()}${liftsCard()}`;
    // Sit the section dropdown just under the site's own sticky header.
    const head = document.querySelector(".site-header"), jumpBar = $(".rca-nav");
    const h = head ? head.offsetHeight : 0;
    if (jumpBar) jumpBar.style.top = (h + 8) + "px";
    root.querySelectorAll(".rca-card").forEach(c => { c.style.scrollMarginTop = (h + 90) + "px"; });
    spy();
    root.querySelectorAll("textarea.rca-todo-title").forEach(fit);
  }
  function fit(t) { t.style.height = "auto"; t.style.height = t.scrollHeight + "px"; }

  function moneyCard(t) {
    return `<div class="card rca-card" id="rca-money">
      <h3>Money</h3>
      <div class="rca-tiles">
        <div class="rca-tile"><small>Collected</small><b>${money(t.collected)}</b><span>${t.full} paid in full · ${t.part} part paid · ${t.none} nothing yet</span></div>
        <div class="rca-tile"><small>Paid out</small><b>${money(t.out)}</b><span>${d.expenses.length} item${d.expenses.length === 1 ? "" : "s"}</span></div>
        <div class="rca-tile hi"><small>Cash held</small><b>${money(t.held)}</b><span>${d.money.cash_holder ? "Held by " + esc(d.money.cash_holder) : "Who's holding it? Set it in Trip details"}</span></div>
        <div class="rca-tile"><small>Still owed</small><b>${money(t.owed)}</b><span>of ${money(t.expected)} for ${t.rows.length} people${d.details.balance_due ? ` · due ${fmtDate(d.details.balance_due)}` : ""}</span></div>
      </div>
      ${t.offTrip.length ? `<p class="status-msg err" style="margin-top:14px">Paid but no longer on the trip: ${t.offTrip.map(x => `${esc(x.name)} (${money(x.paid)})`).join(", ")}. Refund them, or put them back on.</p>` : ""}
      <button type="button" class="btn btn-outline" data-act="copy-update">Copy a WhatsApp money update</button>
      <pre id="rca-update" class="rca-pre" hidden></pre>
    </div>`;
  }

  function whatsappUpdate(t) {
    const lines = [`*${d.event.name} – money update*`, "", `Collected so far: *${money(t.collected)}*`];
    d.expenses.forEach(x => lines.push(`Less ${money(x.amount)} ${x.description}`));
    lines.push("", `Cash held${d.money.cash_holder ? " by " + d.money.cash_holder : ""}: *${money(t.held)}*`, "");
    const group = s => t.rows.filter(r => statusOf(r.paid, t.cost) === s);
    const full = group("full"), part = group("part"), none = group("none");
    if (full.length) lines.push(`*Paid in full (${full.length})*`, full.map(r => r.name).join(", "), "");
    if (part.length) lines.push(`*Part paid (${part.length})*`, ...part.map(r => `${r.name} – ${money(r.paid)} paid, ${money(t.cost - r.paid)} to go`), "");
    if (none.length) lines.push(`*Nothing paid yet (${none.length})*`, none.map(r => r.name).join(", "), "");
    if (d.details.balance_due) lines.push(`Balance due by ${fmtDate(d.details.balance_due)}.`);
    return lines.join("\n").trim();
  }

  // ---------- to-do list ----------
  let todoFilter = "open";
  const STATUS = { todo: "To do", doing: "In progress", done: "Done" };
  function todoCard() {
    const myPid = (d.players.find(p => p.profile_id === me.id) || {}).id;
    const whoOn = tid => d.assign.filter(a => a.task_id === tid).map(a => a.player_id);
    const all = d.tasks.slice().sort((a, b) => (a.status === "done") - (b.status === "done") || String(a.due_on || "9999").localeCompare(String(b.due_on || "9999")) || String(a.created_at).localeCompare(String(b.created_at)));
    const list = all.filter(x => todoFilter === "all" ? true : todoFilter === "done" ? x.status === "done" : todoFilter === "mine" ? x.status !== "done" && whoOn(x.id).includes(myPid) : x.status !== "done");
    const open = all.filter(x => x.status !== "done").length, mine = all.filter(x => x.status !== "done" && whoOn(x.id).includes(myPid)).length;
    const pill = (k, l, n) => `<button type="button" class="rca-pill ${todoFilter === k ? "on" : ""}" data-act="todo-filter" data-f="${k}" aria-pressed="${todoFilter === k}">${l}${n == null ? "" : ` <b>${n}</b>`}</button>`;
    // Who can be given a to-do: committee first, then people on the trip, then every other member.
    const comm = d.players.filter(p => p.profile_id && d.committee.has(p.profile_id));
    const trip = d.going.map(g => d.byId.get(g.pid)).filter(p => p && !comm.includes(p));
    const rest = d.players.filter(p => p.active !== false && !comm.includes(p) && !trip.includes(p));
    const opt = (p, taken) => taken.includes(p.id) ? "" : `<option value="${p.id}">${esc(p.name)}${p.profile_id ? "" : " (no login, won't be notified)"}</option>`;
    const picker = (attr, taken) => `<select ${attr}><option value="">Give it to…</option>
      ${comm.length ? `<optgroup label="Committee">${comm.map(p => opt(p, taken)).join("")}</optgroup>` : ""}
      <optgroup label="Going on the trip">${trip.map(p => opt(p, taken)).join("")}</optgroup>
      <optgroup label="Other members">${rest.map(p => opt(p, taken)).join("")}</optgroup></select>`;
    const t0 = today();
    return `<div class="card rca-card" id="rca-todo">
      <h3>To-do</h3>
      <p class="small">Anything that needs doing for the trip. Give a to-do to someone and they get an app notification and an email. Members see their own to-dos in the app.</p>
      <div class="rca-pills">${pill("open", "Open", open)}${pill("mine", "Mine", mine)}${pill("done", "Done", all.length - open)}${pill("all", "All", all.length)}</div>
      <div class="rca-todos">${list.map(x => {
        const who = whoOn(x.id), late = x.status !== "done" && x.due_on && x.due_on < t0;
        return `<div class="rca-todo st-${x.status}">
          <div class="rca-todo-top">
            <button type="button" class="rca-tick ${x.status === "done" ? "on" : ""}" data-act="todo-tick" data-id="${x.id}" aria-label="${x.status === "done" ? "Mark not done" : "Mark done"}">${x.status === "done" ? "✓" : ""}</button>
            <textarea class="rca-todo-title" rows="1" data-todo="${x.id}" data-field="title" aria-label="To-do">${esc(x.title)}</textarea>
          </div>
          <div class="rca-todo-meta">
            <label>Status<select data-todo="${x.id}" data-field="status">${Object.entries(STATUS).map(([k, l]) => `<option value="${k}" ${x.status === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
            <label>Due<input type="date" data-todo="${x.id}" data-field="due_on" value="${esc(x.due_on || "")}"></label>
          </div>
          ${late ? `<span class="rca-badge none rca-late">Overdue</span>` : ""}
          <textarea data-todo="${x.id}" data-field="notes" rows="2" placeholder="Notes">${esc(x.notes || "")}</textarea>
          <div class="rca-chips">${who.map(pid => `<span class="rca-chip">${esc((d.byId.get(pid) || {}).name || "Unknown")}<button type="button" data-act="todo-unassign" data-id="${x.id}" data-p="${pid}" aria-label="Take them off this">×</button></span>`).join("") || `<span class="small">Nobody yet</span>`}</div>
          <div class="rca-inline">${picker(`data-todo-assign="${x.id}" aria-label="Give this to someone"`, who)}
            <button type="button" class="rca-link danger" data-act="todo-del" data-id="${x.id}" data-what="${esc(x.title)}">Delete</button></div>
        </div>`;
      }).join("") || `<p class="small">${todoFilter === "done" ? "Nothing done yet." : todoFilter === "mine" ? "Nothing on your list." : "Nothing to do. Add the first one below."}</p>`}</div>
      <h4>Add a to-do</h4>
      <div class="rca-form wide">
        <label class="full">What needs doing<input id="nt-title" placeholder="e.g. Order the polo shirts"></label>
        <label>Due by<input id="nt-due" type="date"></label>
        <label>Give it to${picker('id="nt-who"', [])}</label>
        <label class="full">Notes<textarea id="nt-notes" rows="2" placeholder="Optional"></textarea></label>
      </div>
      <button type="button" class="btn" data-act="todo-add">Add to-do</button>
    </div>`;
  }

  function goingCard(t) {
    const rows = t.rows.filter(r => filter === "all" || statusOf(r.paid, t.cost) === filter);
    const notGoing = d.players.filter(p => p.active !== false && !d.going.some(g => g.pid === p.id));
    const label = { full: "Paid in full", part: "Part paid", none: "Nothing paid", paid: "Paid" };
    const chip = (k, l, n) => `<button type="button" class="rca-pill ${filter === k ? "on" : ""}" data-act="filter" data-f="${k}" aria-pressed="${filter === k}">${l} <b>${n}</b></button>`;
    return `<div class="card rca-card" id="rca-going">
      <h3>Who's going and payments</h3>
      <div class="rca-pills">${chip("all", "Everyone", t.rows.length)}${chip("full", "Paid in full", t.full)}${chip("part", "Part paid", t.part)}${chip("none", "Nothing paid", t.none)}</div>
      <div class="rca-table-wrap"><table class="rca-table">
        <thead><tr><th>Name</th><th>Paid</th><th>Owes</th><th>Record a payment</th><th></th></tr></thead>
        <tbody>${rows.map(r => {
          const s = statusOf(r.paid, t.cost), hist = d.entries.filter(x => x.player_id === r.pid);
          return `<tr class="st-${s}">
            <td><b>${esc(r.name)}</b><br><span class="rca-badge ${s}">${label[s]}</span>${r.claimed && s !== "full" ? ` <span class="rca-badge claim" title="They've told the website they've paid. Record what they paid to clear this.">Says they've paid</span>` : ""}${hist.length ? ` <button type="button" class="rca-link" data-act="hist" data-p="${r.pid}">${openHist.has(r.pid) ? "Hide" : hist.length + " payment" + (hist.length === 1 ? "" : "s")}</button>` : ""}</td>
            <td data-l="Paid">${money(r.paid)}</td>
            <td data-l="Owes">${t.cost ? money(Math.max(0, t.cost - r.paid)) : "–"}</td>
            ${s === "full" ? `<td class="rca-pay done"><span class="small">✓ Paid in full</span></td>` : `<td class="rca-pay"><input type="number" min="0" step="0.01" placeholder="£" data-amt="${r.pid}" aria-label="Amount for ${esc(r.name)}"><input type="date" value="${today()}" data-date="${r.pid}" aria-label="Date paid"><button type="button" class="btn btn-outline" data-act="pay" data-p="${r.pid}">Add</button>${t.cost && r.paid < t.cost ? `<button type="button" class="rca-link" data-act="pay-rest" data-p="${r.pid}" data-amount="${t.cost - r.paid}">Pay off the ${money(t.cost - r.paid)}</button>` : ""}</td>`}
            <td class="rca-off"><button type="button" class="rca-link danger" data-act="remove" data-p="${r.pid}" data-att="${r.attId}">Take off</button></td></tr>
            ${openHist.has(r.pid) ? `<tr class="rca-hist"><td colspan="5">${hist.map(x => `<div class="rca-hrow"><span>${fmtDate(x.paid_on)}</span><b>${money(x.amount)}</b><span class="small">${esc(x.note || "")}</span><button type="button" class="rca-link danger" data-act="del-pay" data-id="${x.id}" data-what="${esc(money(x.amount) + " from " + r.name)}">Delete</button></div>`).join("")}</td></tr>` : ""}`;
        }).join("") || `<tr><td colspan="5" class="small">Nobody in this list.</td></tr>`}</tbody>
        <tfoot><tr><td>${t.rows.length} going</td><td>${money(sum(t.rows, r => r.paid))}</td><td>${money(t.owed)}</td><td colspan="2"></td></tr></tfoot>
      </table></div>
      <div class="rca-inline">
        <select id="rca-add-person"><option value="">Add someone to the trip…</option>${notGoing.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>
        <button type="button" class="btn" data-act="add-person">Add</button>
      </div>
      <p class="small">Someone not on the list at all? Add them as a player on the <a href="admin.html">committee admin page</a> (People tab) first.</p>
    </div>`;
  }

  function outCard(t) {
    return `<div class="card rca-card" id="rca-out">
      <h3>Money paid out</h3>
      ${d.expenses.length ? `<div class="rca-table-wrap"><table class="rca-table"><thead><tr><th>Date</th><th>What</th><th>Paid to</th><th>Amount</th><th></th></tr></thead><tbody>
        ${d.expenses.map(x => `<tr><td>${fmtDate(x.spent_on)}</td><td>${esc(x.description)}</td><td>${esc(x.paid_to || "")}</td><td>${money(x.amount)}</td><td><button type="button" class="rca-link danger" data-act="del-out" data-id="${x.id}" data-what="${esc(x.description)}">Delete</button></td></tr>`).join("")}
        </tbody><tfoot><tr><td colspan="3">Total paid out</td><td>${money(t.out)}</td><td></td></tr></tfoot></table></div>` : `<p class="small">Nothing paid out yet.</p>`}
      <div class="rca-form">
        <label>What for<input id="out-desc" placeholder="e.g. Balance to the hotel"></label>
        <label>Paid to<input id="out-to" placeholder="Optional"></label>
        <label>Amount<input id="out-amt" type="number" min="0" step="0.01" placeholder="£"></label>
        <label>Date<input id="out-date" type="date" value="${today()}"></label>
        <button type="button" class="btn" data-act="add-out">Add</button>
      </div>
    </div>`;
  }

  function detailsCard() {
    const e = d.event, x = d.details, m = d.money;
    return `<div class="card rca-card" id="rca-details">
      <h3>Trip details</h3>
      <div class="rca-form wide">
        <label>Name<input id="td-name" value="${esc(e.name)}"></label>
        <label>Venue<input id="td-venue" value="${esc(e.venue || "")}"></label>
        <label>Address<input id="td-address" value="${esc(e.address || "")}"></label>
        <label>Venue website<input id="td-website" value="${esc(e.website || "")}"></label>
        <label>First day<input id="td-start" type="date" value="${esc(e.event_date || "")}"></label>
        <label>Last day<input id="td-end" type="date" value="${esc(x.end_date || "")}"></label>
        <label>Price per head (£)<input id="td-cost" type="number" min="0" step="0.01" value="${esc(e.cost || "")}"></label>
        <label>Deposit (£)<input id="td-deposit" type="number" min="0" step="0.01" value="${esc(x.deposit == null ? "" : x.deposit)}"></label>
        <label>Balance due by<input id="td-due" type="date" value="${esc(x.balance_due || "")}"></label>
        <label>Cash held by<input id="td-holder" value="${esc(m.cash_holder || "")}" placeholder="e.g. Jon Chapman"></label>
        <label class="full">Accommodation (members see this)<textarea id="td-acc" rows="2">${esc(x.accommodation || "")}</textarea></label>
        <label class="full">Itinerary (members see this)<textarea id="td-itin" rows="4" placeholder="e.g. Thu: travel down, 2pm fourballs&#10;Fri: foursomes am, fourballs pm&#10;Sat: singles">${esc(x.itinerary || "")}</textarea></label>
        <label class="full">Notes for members<textarea id="td-notes" rows="3">${esc(x.member_notes || "")}</textarea></label>
        <label class="full">Committee notes (committee only)<textarea id="td-admin" rows="3">${esc(m.admin_notes || "")}</textarea></label>
      </div>
      <button type="button" class="btn" data-act="save-details">Save trip details</button>
    </div>`;
  }

  function teamsCard() {
    if (!d.cup) return `<div class="card rca-card" id="rca-teams"><h3>Teams and captains</h3><p class="small">Name the two teams, then put everyone on a side. The app's Ryder Cup screen uses the same teams.</p><button type="button" class="btn" data-act="cup-create">Set up the teams</button></div>`;
    const c = d.cup;
    const count = s => d.going.filter(g => d.team.get(g.pid) === s).length;
    const others = [...d.team.keys()].filter(pid => !d.going.some(g => g.pid === pid));
    const row = (pid, name) => {
      const s = d.team.get(pid);
      return `<div class="rca-prow"><span>${esc(name)}</span>
        <span class="rca-seg">
          <button type="button" data-act="side" data-p="${pid}" data-s="1" class="${s === 1 ? "on" : ""}" style="${s === 1 ? `background:${esc(c.team1_colour)};border-color:${esc(c.team1_colour)}` : ""}">${esc(c.team1_name)}</button>
          <button type="button" data-act="side" data-p="${pid}" data-s="2" class="${s === 2 ? "on" : ""}" style="${s === 2 ? `background:${esc(c.team2_colour)};border-color:${esc(c.team2_colour)}` : ""}">${esc(c.team2_name)}</button>
          <button type="button" data-act="side" data-p="${pid}" data-s="0" class="${!s ? "on none" : ""}">Not picked</button>
        </span>
        ${s ? `<button type="button" class="rca-capt ${d.captains.has(pid) ? "on" : ""}" data-act="captain" data-p="${pid}" title="Captain" aria-pressed="${d.captains.has(pid)}">C</button>` : `<span class="rca-capt-gap"></span>`}</div>`;
    };
    const capt = s => [...d.captains].filter(pid => d.team.get(pid) === s).map(pid => (d.byId.get(pid) || {}).name).join(", ") || "none yet";
    return `<div class="card rca-card" id="rca-teams">
      <h3>Teams and captains</h3>
      <div class="rca-form">
        <label>Team 1<input id="cup-n1" value="${esc(c.team1_name)}"></label><label class="col">Colour<input id="cup-c1" type="color" value="${esc(c.team1_colour)}"></label>
        <label>Team 2<input id="cup-n2" value="${esc(c.team2_name)}"></label><label class="col">Colour<input id="cup-c2" type="color" value="${esc(c.team2_colour)}"></label>
        <label>Handicap allowance %<input id="cup-allow" type="number" min="0" max="100" value="${esc(c.allowance)}"></label>
        <button type="button" class="btn btn-outline" data-act="cup-save">Save teams</button>
      </div>
      <p class="small"><b>${esc(c.team1_name)}</b> ${count(1)} (captain: ${esc(capt(1))}) · <b>${esc(c.team2_name)}</b> ${count(2)} (captain: ${esc(capt(2))}) · ${d.going.length - count(1) - count(2)} not picked. Tap <b>C</b> to make someone captain. Captains can pick their own pairings in the app.</p>
      <div class="rca-plist">${d.going.map(g => row(g.pid, g.name)).join("")}
        ${others.map(pid => row(pid, ((d.byId.get(pid) || {}).name || "Unknown") + " (not on the trip)")).join("")}</div>
    </div>`;
  }

  function matchesCard() {
    if (!d.cup) return `<div class="card rca-card" id="rca-matches"><h3>Sessions and matches</h3><p class="small">Set up the teams first.</p></div>`;
    const c = d.cup;
    const teeOpts = sel => `<option value="">Course and tee…</option>` + d.tees.map(t => `<option value="${t.id}" ${t.id === sel ? "selected" : ""}>${esc(t.courses ? t.courses.name : "")} · ${esc(t.name)}</option>`).join("");
    const side = s => d.going.filter(g => d.team.get(g.pid) === s);
    const pick = (m, s, i, sess) => `<select data-pick="${m.id}" data-side="${s}" data-i="${i}" ${sess.status === "final" ? "disabled" : ""}><option value="">—</option>${side(s).map(g => `<option value="${g.pid}" ${(m[s === 1 ? "side1" : "side2"] || [])[i] === g.pid ? "selected" : ""}>${esc(g.name)}</option>`).join("")}</select>`;
    return `<div class="card rca-card" id="rca-matches">
      <h3>Sessions and matches</h3>
      <p class="small">Players score their matches live in the app. Open scoring on a session when it starts.</p>
      ${d.sessions.map(s => {
        const ms = d.matches.filter(m => m.session_id === s.id), n = perSide(s.format);
        return `<div class="rca-sess">
          <div class="rca-form">
            <label>Session<input data-sess="${s.id}" data-field="name" value="${esc(s.name)}"></label>
            <label>Format<select data-sess="${s.id}" data-field="format">${Object.entries(FORMATS).map(([k, l]) => `<option value="${k}" ${s.format === k ? "selected" : ""}>${l}</option>`).join("")}</select></label>
            <label>Course<select data-sess="${s.id}" data-field="tee_id">${teeOpts(s.tee_id)}</select></label>
            <label>Date<input type="date" data-sess="${s.id}" data-field="play_date" value="${esc(s.play_date || "")}"></label>
            <span class="rca-badge ${s.status}">${s.status === "live" ? "Scoring open" : s.status === "final" ? "Finished" : "Not started"}</span>
          </div>
          ${ms.map(m => `<div class="rca-match"><span class="rca-mno">${m.match_no}</span>
            <div class="rca-mside" style="border-color:${esc(c.team1_colour)}">${Array.from({ length: n }, (_, i) => pick(m, 1, i, s)).join("")}</div>
            <span class="small">v</span>
            <div class="rca-mside" style="border-color:${esc(c.team2_colour)}">${Array.from({ length: n }, (_, i) => pick(m, 2, i, s)).join("")}</div>
            <button type="button" class="rca-link danger" data-act="del-match" data-id="${m.id}">Remove</button></div>`).join("") || `<p class="small">No matches yet.</p>`}
          <div class="rca-inline">
            <button type="button" class="btn btn-outline" data-act="add-match" data-sess="${s.id}">+ Match</button>
            ${s.status === "setup" ? `<button type="button" class="btn" data-act="sess-status" data-sess="${s.id}" data-status="live">Open scoring</button>`
              : s.status === "live" ? `<button type="button" class="btn" data-act="sess-status" data-sess="${s.id}" data-status="final">Finish session</button>`
              : `<button type="button" class="btn btn-outline" data-act="sess-status" data-sess="${s.id}" data-status="live">Reopen</button>`}
            <button type="button" class="rca-link danger" data-act="del-sess" data-sess="${s.id}" data-what="${esc(s.name)}">Delete session</button>
          </div></div>`;
      }).join("")}
      <h4>Add a session</h4>
      <div class="rca-form">
        <label>Name<input id="ns-name" placeholder="e.g. Friday fourballs"></label>
        <label>Format<select id="ns-format">${Object.entries(FORMATS).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
        <label>Course<select id="ns-tee">${teeOpts(null)}</select></label>
        <label>Date<input id="ns-date" type="date" value="${esc(d.event.event_date || "")}"></label>
        <button type="button" class="btn" data-act="add-sess">Add session</button>
      </div>
    </div>`;
  }

  // Shared by rooms and lifts: names with a remove cross, and an add list.
  function people(ids, kind, id, taken) {
    const free = d.going.filter(g => !taken.has(g.pid));
    return `<div class="rca-chips">${ids.map(pid => `<span class="rca-chip">${esc((d.byId.get(pid) || {}).name || "Unknown")}<button type="button" data-act="${kind}-out" data-id="${id}" data-p="${pid}" aria-label="Remove">×</button></span>`).join("") || `<span class="small">Nobody yet</span>`}</div>
      <div class="rca-inline"><select data-${kind}-add="${id}"><option value="">Add someone…</option>${free.map(g => `<option value="${g.pid}">${esc(g.name)}</option>`).join("")}</select></div>`;
  }

  function roomsCard() {
    const taken = new Set(d.rooms.flatMap(r => r.player_ids || []));
    const without = d.going.filter(g => !taken.has(g.pid));
    return `<div class="card rca-card" id="rca-rooms">
      <h3>Rooms</h3>
      <p class="small">Everyone on the society can see who's sharing with who in the app. ${without.length ? `<b>${without.length} without a room:</b> ${without.map(g => esc(g.name)).join(", ")}` : "Everyone has a room."}</p>
      <div class="rca-grid">${d.rooms.map(r => `<div class="rca-box">
        <div class="rca-box-head"><input data-room="${r.id}" data-field="name" value="${esc(r.name)}" aria-label="Room name"><button type="button" class="rca-link danger" data-act="del-room" data-id="${r.id}" data-what="${esc(r.name)}">Delete</button></div>
        ${people(r.player_ids || [], "room", r.id, taken)}
        <input data-room="${r.id}" data-field="notes" value="${esc(r.notes || "")}" placeholder="Notes (e.g. twin, ground floor)"></div>`).join("")}</div>
      <div class="rca-inline"><input id="nr-name" placeholder="Room name or number"><button type="button" class="btn" data-act="add-room">Add a room</button></div>
    </div>`;
  }

  function liftsCard() {
    const taken = new Set(d.lifts.flatMap(l => (l.passenger_ids || []).concat(l.driver_id ? [l.driver_id] : [])));
    const without = d.going.filter(g => !taken.has(g.pid));
    return `<div class="card rca-card" id="rca-lifts">
      <h3>Lifts</h3>
      <p class="small">${without.length ? `<b>${without.length} without a lift yet:</b> ${without.map(g => esc(g.name)).join(", ")}` : "Everyone's sorted for a lift."}</p>
      <div class="rca-grid">${d.lifts.map(l => {
        const n = (l.passenger_ids || []).length;
        return `<div class="rca-box">
          <div class="rca-box-head"><b>🚗 ${esc((d.byId.get(l.driver_id) || {}).name || "Driver")}</b><button type="button" class="rca-link danger" data-act="del-lift" data-id="${l.id}" data-what="this lift">Delete</button></div>
          <div class="rca-form tight"><label>Spare seats<input type="number" min="0" max="8" data-lift="${l.id}" data-field="seats" value="${esc(l.seats == null ? "" : l.seats)}"></label>
          <label>Leaving<input data-lift="${l.id}" data-field="leaving" value="${esc(l.leaving || "")}" placeholder="e.g. Falkners, Thu 7am"></label></div>
          ${l.seats != null && n > l.seats ? `<p class="status-msg err">${n} passengers for ${l.seats} seats.</p>` : ""}
          ${people(l.passenger_ids || [], "lift", l.id, taken)}</div>`;
      }).join("")}</div>
      <div class="rca-inline"><select id="nl-driver"><option value="">Who's driving?</option>${d.going.filter(g => !d.lifts.some(l => l.driver_id === g.pid)).map(g => `<option value="${g.pid}">${esc(g.name)}</option>`).join("")}</select>
        <input id="nl-seats" type="number" min="0" max="8" placeholder="Spare seats" style="width:120px"><button type="button" class="btn" data-act="add-lift">Add a lift</button></div>
    </div>`;
  }

  // ---------- actions ----------
  const val = sel => { const el = $(sel); return el ? el.value.trim() : ""; };
  const numOrNull = v => (v === "" || v == null ? null : Number(v));

  if (root) root.addEventListener("click", async ev => {
    const b = ev.target.closest("[data-act]");
    if (!b) return;
    const a = b.dataset.act, p = b.dataset.p, id = b.dataset.id;
    const t = totals();
    switch (a) {
      case "filter": filter = b.dataset.f; render(); location.hash = "rca-going"; break;
      case "todo-filter": todoFilter = b.dataset.f; render(); break;
      case "todo-add": {
        const title = val("#nt-title");
        if (!title) { say("Say what needs doing.", true); break; }
        const who = val("#nt-who");
        b.disabled = true; b.textContent = "Adding…";
        const { data: row, error } = await db.from("trip_tasks").insert({ event_id: eventId, title, notes: val("#nt-notes") || null, due_on: val("#nt-due") || null, created_by: me.id }).select("id").single();
        if (error) { say("Couldn't save: " + error.message, true); render(); break; }
        if (who) await db.from("trip_task_assignees").insert({ task_id: row.id, player_id: who, assigned_by: me.id });
        const pl = d.byId.get(who);
        say(who ? `To-do added and given to ${pl ? pl.name : "them"}.${pl && pl.profile_id ? " They've been notified." : " They've no login, so they weren't notified."}` : "To-do added.");
        todoFilter = "open"; await load(); render();
        break;
      }
      case "todo-tick": {
        const x = d.tasks.find(q => q.id === id);
        await run(db.rpc("set_my_trip_task_status", { p_task: id, p_status: x && x.status === "done" ? "todo" : "done" }), x && x.status === "done" ? "Back on the list." : "Done ✓");
        break;
      }
      case "todo-unassign": await run(db.from("trip_task_assignees").delete().eq("task_id", id).eq("player_id", p), "Taken off that to-do."); break;
      case "todo-del": if (confirm(`Delete the to-do "${b.dataset.what}"? This can't be undone.`)) await run(db.from("trip_tasks").delete().eq("id", id), "To-do deleted."); break;
      case "hist": openHist.has(p) ? openHist.delete(p) : openHist.add(p); render(); break;
      case "copy-update": {
        const text = whatsappUpdate(t), pre = $("#rca-update");
        pre.textContent = text; pre.hidden = false;
        try { await navigator.clipboard.writeText(text); say("Copied. Paste it into WhatsApp."); } catch (e) { say("Here it is. Select it and copy it."); }
        break;
      }
      case "pay": case "pay-rest": {
        const amount = a === "pay-rest" ? Number(b.dataset.amount) : Number(val(`[data-amt="${p}"]`));
        if (!amount || amount <= 0) { say("Put in an amount first.", true); break; }
        const name = (d.byId.get(p) || {}).name, owes = t.cost ? Math.max(0, t.cost - paidBy(p)) : null;
        if (a === "pay-rest" && !confirm(`Record ${money(amount)} from ${name}? That pays them in full.`)) break;
        if (a === "pay" && owes != null && amount > owes && !confirm(`${name} only owes ${money(owes)}. Record ${money(amount)} anyway?`)) break;
        b.disabled = true; b.textContent = "Saving…";
        const g = d.going.find(x => x.pid === p);
        const full = t.cost && paidBy(p) + amount >= t.cost;
        const { error: payErr } = await db.from("payment_entries").insert({ event_id: eventId, player_id: p, amount, paid_on: val(`[data-date="${p}"]`) || today(), recorded_by: me.id });
        if (payErr) { say("Couldn't save: " + payErr.message, true); await load(); render(); break; }
        // Recording a payment answers any "I've paid" they sent; paid in full also marks them confirmed.
        if (g && g.attId) await db.from("attendance").update(full ? { payment_status: "confirmed", payment_confirmed_at: new Date().toISOString(), payment_confirmed_by: me.id } : { payment_status: "unpaid" }).eq("id", g.attId);
        say(`${money(amount)} from ${name} recorded.${full ? " Paid in full." : ""}`);
        await load(); render();
        break;
      }
      case "del-pay": if (confirm(`Delete the payment of ${b.dataset.what}? This can't be undone.`)) await run(db.from("payment_entries").delete().eq("id", id), "Payment deleted."); break;
      case "add-person": {
        const pid = val("#rca-add-person");
        if (!pid) break;
        const pl = d.byId.get(pid);
        const row = pl && pl.profile_id ? { event_id: eventId, profile_id: pl.profile_id, status: "playing" } : { event_id: eventId, player_id: pid, status: "playing" };
        await run(db.from("attendance").insert(row), `${pl ? pl.name : "They"} added to the trip.`);
        break;
      }
      case "remove": {
        const name = (d.byId.get(p) || {}).name, paid = paidBy(p);
        if (!confirm(`Take ${name} off the trip?${paid ? ` They've paid ${money(paid)}: their payments are kept, and they'll show as needing a refund.` : ""}`)) break;
        await run(db.from("attendance").delete().eq("id", b.dataset.att), `${name} taken off the trip.`);
        break;
      }
      case "add-out": {
        const amount = Number(val("#out-amt")), description = val("#out-desc");
        if (!description || !amount || amount <= 0) { say("Say what it was for and how much.", true); break; }
        await run(db.from("trip_expenses").insert({ event_id: eventId, amount, description, paid_to: val("#out-to") || null, spent_on: val("#out-date") || today(), recorded_by: me.id }), "Payment out recorded.");
        break;
      }
      case "del-out": if (confirm(`Delete "${b.dataset.what}" from the money paid out? This can't be undone.`)) await run(db.from("trip_expenses").delete().eq("id", id), "Deleted."); break;
      case "save-details": {
        const r1 = await db.from("events").update({ name: val("#td-name") || d.event.name, venue: val("#td-venue") || null, address: val("#td-address") || null, website: val("#td-website") || null, event_date: val("#td-start") || d.event.event_date, cost: numOrNull(val("#td-cost")) }).eq("id", eventId);
        const r2 = await db.from("trip_details").upsert({ event_id: eventId, end_date: val("#td-end") || null, deposit: numOrNull(val("#td-deposit")), balance_due: val("#td-due") || null, accommodation: val("#td-acc") || null, itinerary: val("#td-itin") || null, member_notes: val("#td-notes") || null, updated_at: new Date().toISOString(), updated_by: me.id });
        const r3 = await db.from("trip_money").upsert({ event_id: eventId, cash_holder: val("#td-holder") || null, admin_notes: val("#td-admin") || null, updated_at: new Date().toISOString() });
        const err = r1.error || r2.error || r3.error;
        if (err) { say("Couldn't save: " + err.message, true); break; }
        say("Trip details saved."); await load(); render(); location.hash = "rca-details";
        break;
      }
      case "cup-create": await run(db.from("rc_cups").insert({ event_id: eventId }), "Teams set up. Name them and pick the sides."); break;
      case "cup-save": await run(db.from("rc_cups").update({ team1_name: val("#cup-n1") || "Team 1", team2_name: val("#cup-n2") || "Team 2", team1_colour: val("#cup-c1"), team2_colour: val("#cup-c2"), allowance: Math.max(0, Math.min(100, Number(val("#cup-allow")) || 75)), updated_at: new Date().toISOString() }).eq("event_id", eventId), "Teams saved."); break;
      case "side": {
        const s = Number(b.dataset.s);
        if (s) await run(db.from("rc_players").upsert({ event_id: eventId, player_id: p, side: s, captain: d.team.get(p) === s && d.captains.has(p) }, { onConflict: "event_id,player_id" }));
        else await run(db.from("rc_players").delete().eq("event_id", eventId).eq("player_id", p));
        break;
      }
      case "captain": {
        const on = !d.captains.has(p), s = d.team.get(p);
        // One captain a team: a new captain stands the old one down.
        if (on) for (const c of d.captains) if (d.team.get(c) === s && c !== p) await db.from("rc_players").update({ captain: false }).eq("event_id", eventId).eq("player_id", c);
        await run(db.from("rc_players").update({ captain: on }).eq("event_id", eventId).eq("player_id", p), on ? "Captain picked." : "Captain removed.");
        break;
      }
      case "add-sess": {
        const name = val("#ns-name");
        if (!name) { say("Give the session a name.", true); break; }
        await run(db.from("rc_sessions").insert({ event_id: eventId, name, format: val("#ns-format"), tee_id: val("#ns-tee") || null, play_date: val("#ns-date") || null, position: d.sessions.length }), "Session added.");
        break;
      }
      case "add-match": { const sid = b.dataset.sess; await run(db.from("rc_matches").insert({ session_id: sid, event_id: eventId, match_no: d.matches.filter(m => m.session_id === sid).length + 1, side1: [], side2: [] })); break; }
      case "del-match": if (confirm("Remove this match and any scores in it?")) await run(db.from("rc_matches").delete().eq("id", id), "Match removed."); break;
      case "del-sess": if (confirm(`Delete "${b.dataset.what}", its matches and their scores? This can't be undone.`)) await run(db.from("rc_sessions").delete().eq("id", b.dataset.sess), "Session deleted."); break;
      case "sess-status": await run(db.from("rc_sessions").update({ status: b.dataset.status }).eq("id", b.dataset.sess), b.dataset.status === "live" ? "Scoring's open for this session." : "Session finished."); break;
      case "add-room": { const name = val("#nr-name"); if (!name) { say("Give the room a name.", true); break; } await run(db.from("trip_rooms").insert({ event_id: eventId, name, position: d.rooms.length }), "Room added."); break; }
      case "del-room": if (confirm(`Delete ${b.dataset.what}?`)) await run(db.from("trip_rooms").delete().eq("id", id), "Room deleted."); break;
      case "room-out": { const r = d.rooms.find(x => x.id === id); await run(db.from("trip_rooms").update({ player_ids: (r.player_ids || []).filter(x => x !== p) }).eq("id", id)); break; }
      case "add-lift": {
        const driver = val("#nl-driver");
        if (!driver) { say("Pick who's driving.", true); break; }
        await run(db.from("trip_lifts").insert({ event_id: eventId, driver_id: driver, seats: numOrNull(val("#nl-seats")), position: d.lifts.length }), "Lift added.");
        break;
      }
      case "del-lift": if (confirm("Delete this lift?")) await run(db.from("trip_lifts").delete().eq("id", id), "Lift deleted."); break;
      case "lift-out": { const l = d.lifts.find(x => x.id === id); await run(db.from("trip_lifts").update({ passenger_ids: (l.passenger_ids || []).filter(x => x !== p) }).eq("id", id)); break; }
    }
  });

  if (root) root.addEventListener("input", ev => { if (ev.target.matches && ev.target.matches("textarea.rca-todo-title")) fit(ev.target); });
  if (root) root.addEventListener("keydown", ev => {
    if (ev.key === "Enter" && ev.target.matches && ev.target.matches("textarea.rca-todo-title")) { ev.preventDefault(); ev.target.blur(); }
  });
  if (root) root.addEventListener("change", async ev => {
    const el = ev.target;
    if (el.id === "rca-jump") {
      const target = document.getElementById(el.value), bar = $(".rca-nav");
      if (target) {
        const head = document.querySelector(".site-header");
        const top = target.getBoundingClientRect().top + window.scrollY - (head ? head.offsetHeight : 0) - (bar ? bar.offsetHeight + 8 : 0) - 12;
        window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
      }
      return;
    }
    if (el.dataset.todoAssign && el.value) {
      const pl = d.byId.get(el.value);
      await run(db.from("trip_task_assignees").insert({ task_id: el.dataset.todoAssign, player_id: el.value, assigned_by: me.id }),
        `Given to ${pl ? pl.name : "them"}.${pl && pl.profile_id ? " They've been notified." : " They've no login, so they weren't notified."}`);
      return;
    }
    if (el.dataset.todo && el.dataset.field) {
      const f = el.dataset.field;
      if (f === "status") { await run(db.rpc("set_my_trip_task_status", { p_task: el.dataset.todo, p_status: el.value }), "Updated."); return; }
      const v = el.value.trim();
      if (f === "title" && !v) { say("A to-do needs a name.", true); render(); return; }
      await run(db.from("trip_tasks").update({ [f]: v || null }).eq("id", el.dataset.todo), "Saved.");
      return;
    }
    if (el.dataset.pick) {
      const m = d.matches.find(x => x.id === el.dataset.pick), key = el.dataset.side === "1" ? "side1" : "side2";
      const arr = (m[key] || []).slice(); arr[Number(el.dataset.i)] = el.value || null;
      await run(db.from("rc_matches").update({ [key]: arr.filter(Boolean) }).eq("id", m.id));
    } else if (el.dataset.sess && el.dataset.field) {
      await run(db.from("rc_sessions").update({ [el.dataset.field]: el.value || null }).eq("id", el.dataset.sess), "Session updated.");
    } else if (el.dataset.roomAdd && el.value) {
      const r = d.rooms.find(x => x.id === el.dataset.roomAdd);
      await run(db.from("trip_rooms").update({ player_ids: (r.player_ids || []).concat(el.value) }).eq("id", r.id));
    } else if (el.dataset.room && el.dataset.field) {
      await run(db.from("trip_rooms").update({ [el.dataset.field]: el.value.trim() || (el.dataset.field === "name" ? "Room" : null) }).eq("id", el.dataset.room));
    } else if (el.dataset.liftAdd && el.value) {
      const l = d.lifts.find(x => x.id === el.dataset.liftAdd);
      await run(db.from("trip_lifts").update({ passenger_ids: (l.passenger_ids || []).concat(el.value) }).eq("id", l.id));
    } else if (el.dataset.lift && el.dataset.field) {
      const v = el.dataset.field === "seats" ? numOrNull(el.value) : el.value.trim() || null;
      await run(db.from("trip_lifts").update({ [el.dataset.field]: v }).eq("id", el.dataset.lift));
    }
  });

  // As you scroll, the dropdown shows the section you're in.
  function spy() {
    const jump = document.getElementById("rca-jump");
    if (!jump) return;
    const bar = document.querySelector(".rca-nav");
    const head = document.querySelector(".site-header");
    const line = (head ? head.offsetHeight : 0) + (bar ? bar.offsetHeight + 8 : 0) + 40;
    let current = jump.options[0].value;
    for (const o of jump.options) { const sec = document.getElementById(o.value); if (sec && sec.getBoundingClientRect().top < line) current = o.value; }
    if (jump.value !== current) jump.value = current;
  }
  window.addEventListener("scroll", spy, { passive: true });

  async function prefetch() {
    const { data: { session } } = await db.auth.getSession();
    if (!session) { cacheClear(); return; }
    me = session.user;
    const [okRes, tripsRes] = await Promise.all([
      db.rpc("is_trip_admin"),
      db.from("events").select("id, event_date").eq("is_trip", true).order("event_date", { ascending: false }),
    ]);
    if (!okRes.data) { cacheClear(); return; }
    const trips = tripsRes.data || [];
    if (!trips.length) return;
    const upcoming = trips.filter(t => t.event_date >= today()).sort((a, b) => a.event_date.localeCompare(b.event_date))[0];
    await fetchRaw((upcoming || trips[0]).id);
  }

  if (PREFETCH) {
    // Give the admin page a head start on its own loading first.
    const go = () => setTimeout(() => prefetch().catch(() => {}), 2500);
    if (document.readyState === "complete") go(); else window.addEventListener("load", go);
  } else {
    start().catch(e => { root.innerHTML = `<div class="card status-msg err">Couldn't load the Ryder Cup: ${esc(e.message || e)}</div>`; });
  }
})();
