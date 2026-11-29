/* "Live now" leaderboard on the website while a round is being played.

   Reads live_board() (public, read-only: names, handicaps and hole
   scores for live society rounds) and works the points out with the
   app's own scoring code (app/scoring.js), so the website and the app
   always agree. Refreshes every 30 seconds while the page is open, and
   disappears when no round is live.

   Put <div id="live-board"></div> where it should show. */
(function () {
  "use strict";
  const box = document.getElementById("live-board");
  if (!box || typeof window.supabase === "undefined" || typeof SUPABASE_URL === "undefined") return;
  const db = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  const S = () => window.Scoring;
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let showAll = false, tab = "individual";

  function ensureScoring() {
    if (window.Scoring) return Promise.resolve();
    return new Promise(res => {
      const s = document.createElement("script");
      s.src = "app/scoring.js?v=live1"; s.onload = res; s.onerror = res;
      document.head.appendChild(s);
    });
  }

  function build(round) {
    const holes = round.holes || [];
    const par = holes.reduce((t, h) => t + (h.par || 0), 0);
    const setup = round.setup || {};
    const scores = {};
    (round.scores || []).forEach(s => { (scores[s.player_id] = scores[s.player_id] || {})[s.hole] = { strokes: s.strokes, picked_up: s.picked_up }; });
    const players = (round.players || []).map(p => ({
      id: p.id, name: p.name, group: p.group, pairs: p.pairs || [],
      ph: S().playingHandicap({
        method: setup.handicap_method || "whs",
        allowance: setup.allowance != null ? setup.allowance : 100,
        index: p.index, override: p.override, tee: round.tee, par,
      }),
      scores: scores[p.id] || {},
    }));
    const pairNums = [...new Set(players.flatMap(p => p.pairs))].sort((a, b) => a - b);
    const pairs = pairNums.map(n => ({ number: n, players: players.filter(p => p.pairs.includes(n)) })).filter(x => x.players.length);
    return { holes, players, board: S().stablefordBoard(holes, players), pairs: pairs.length ? S().pairsBoard(holes, pairs) : [] };
  }

  const thruText = (n, total, complete) => complete ? "F" : n ? String(n) : "–";
  const shortName = n => { const p = String(n).trim().split(/\s+/); return p.length > 1 ? p[0] + " " + p[p.length - 1][0] + "." : n; };

  function render(round) {
    const { holes, board, pairs } = build(round);
    const started = board.some(x => x.sum.thru > 0);
    const rows = tab === "pairs" ? pairs.filter(x => x.started) : board.filter(x => x.sum.thru > 0);
    const limit = showAll ? rows.length : Math.min(rows.length, 10);
    const ago = new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    box.innerHTML = `
      <div class="live-board">
        <div class="live-board-head">
          <div>
            <span class="live-dot"><i></i>Live now</span>
            <h2>${esc(round.name)}${round.venue ? ` · ${esc(round.venue)}` : ""}</h2>
            <p class="small">Stableford points as they're scored in the app. Updated ${ago}, refreshes every 30 seconds.</p>
          </div>
          ${pairs.length ? `<div class="live-tabs" role="tablist">
            <button type="button" data-lb-tab="individual" class="${tab === "individual" ? "on" : ""}">Individual</button>
            <button type="button" data-lb-tab="pairs" class="${tab === "pairs" ? "on" : ""}">Pairs</button></div>` : ""}
        </div>
        ${!started ? `<p class="live-empty">Scores will appear here as soon as the first hole is in.</p>` : `
        <table class="live-table">
          <thead><tr><th>Pos</th><th>${tab === "pairs" ? "Pair" : "Player"}</th><th>Thru</th><th>Pts</th></tr></thead>
          <tbody>${rows.slice(0, limit).map(x => tab === "pairs"
            ? `<tr><td class="pos">${x.tied ? "T" : ""}${x.pos}</td><td>${x.pair.players.map(p => esc(shortName(p.name))).join(" &amp; ")}</td><td>${thruText(x.thru, holes.length, x.complete)}</td><td class="pts">${x.points}</td></tr>`
            : `<tr><td class="pos">${x.tied ? "T" : ""}${x.pos}</td><td>${esc(x.player.name)} <span class="small">(${x.player.ph == null ? "–" : x.player.ph})</span></td><td>${thruText(x.sum.thru, holes.length, x.sum.complete)}</td><td class="pts">${x.sum.points}</td></tr>`).join("")}
          </tbody>
        </table>
        ${rows.length > 10 ? `<button type="button" class="btn btn-outline live-more" data-lb-more>${showAll ? "Show top 10" : `Show all ${rows.length}`}</button>` : ""}`}
        <p class="small live-foot">Provisional until the round is finished and the committee confirms the results. <a href="app/">Open the app</a> for hole-by-hole cards.</p>
      </div>`;
    box.hidden = false;
  }

  let last = null;
  async function load() {
    try {
      const { data, error } = await db.rpc("live_board");
      if (error || !data || !data.length) { box.hidden = true; box.innerHTML = ""; return; }
      await ensureScoring();
      if (!window.Scoring) return;
      last = data[0];
      render(last);
    } catch (e) { /* leave whatever is showing */ }
  }

  box.addEventListener("click", e => {
    const t = e.target.closest("[data-lb-tab]");
    if (t) { tab = t.dataset.lbTab; showAll = false; if (last) render(last); return; }
    if (e.target.closest("[data-lb-more]")) { showAll = !showAll; if (last) render(last); }
  });

  load();
  setInterval(() => { if (document.visibilityState === "visible") load(); }, 30000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") load(); });
})();
