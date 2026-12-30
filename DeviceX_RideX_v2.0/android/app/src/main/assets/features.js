/* Apex Ride Hub / Shadow Drive feature helpers (synced with upgraded Home dashboard)
   1. Smooth live IMU roll/pitch tilt directly on transparent PNG cutouts inside #heroBay
   2. Custom light modes builder on the Lights tab (persisted offline)
   3. Touch/pointer drag-to-slide on bottom navigation bar */
(function () {
  const q = s => document.querySelector(s);
  const esc = v => String(v).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------- 1. Live tilt feedback on transparent side-by-side PNGs ---------- */
  function tiltLoop() {
    if (typeof S === "undefined") return;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const t = S.telem;
    const fresh = t && Date.now() - S.telemAt < 2000;
    const roll = fresh && typeof t.roll === "number" ? Math.max(-18, Math.min(18, t.roll)) : 0;
    const pitch = fresh && typeof t.pitch === "number" ? Math.max(-12, Math.min(12, t.pitch)) : 0;

    const side = q(".ns-side-cutout");
    if (side) side.style.transform = `rotate(${(pitch * 0.42).toFixed(1)}deg)`;
    const front = q(".ns-front-cutout");
    if (front) front.style.transform = `rotate(${(roll * 0.62).toFixed(1)}deg)`;
  }

  /* ---------- 2. Custom light modes (Lights tab) ---------- */
  const RELAYS = [
    ["FOG", "Fog lights"], ["HB", "High beam"], ["L_DRL", "DRL left"], ["R_DRL", "DRL right"],
    ["L_IND", "Left indicator"], ["R_IND", "Right indicator"]
  ];
  let cmTimer = null;
  let cmStep = 0;

  const lampIsOn = r => {
    const b = q(`[data-relay="${r}"] .badge`);
    return !!b && b.textContent.trim().toUpperCase() === "ON";
  };
  const setRelay = (r, on) => {
    if (lampIsOn(r) !== on) { const b = q(`[data-relay="${r}"]`); if (b) b.click(); }
  };

  function stopCustom() {
    clearInterval(cmTimer);
    cmTimer = null;
    const off = q("#allOffLights");
    if (off) off.click();
  }

  function loadModes() { return typeof load === "function" ? load("customModes", []) : []; }
  function saveModes(list) { if (typeof save === "function") save("customModes", list); }

  function applyMode(m) {
    stopCustom();
    cmStep = 0;
    const tick = () => {
      const on = m.relays.filter((r, i) =>
        m.pattern === "steady" ? true :
        m.pattern === "blink" ? cmStep % 2 === 0 :
        (i + cmStep) % 2 === 0);
      m.relays.forEach(r => setRelay(r, on.includes(r)));
      cmStep++;
    };
    tick();
    if (m.pattern !== "steady") cmTimer = setInterval(tick, Math.max(160, m.ms || 500));
    if (typeof toast === "function") toast(`Running "${m.name}"`);
  }

  function renderModes() {
    const list = q("#cmList");
    if (!list) return;
    const modes = loadModes();
    const cnt = q("#cmCount");
    if (cnt) cnt.textContent = `${modes.length} saved`;
    list.innerHTML = modes.map((m, i) => `
      <div class="cm-item">
        <div><b>${esc(m.name)}</b><small>${m.relays.length} ch · ${esc(m.pattern)}${m.pattern === "steady" ? "" : " · " + m.ms + " ms"}</small></div>
        <div class="row">
          <button class="btn sm go" data-cm-run="${i}">Run</button>
          <button class="btn sm warn" data-cm-del="${i}">Del</button>
        </div>
      </div>`).join("") || `<p class="note">No custom modes saved yet.</p>`;
  }

  function setupLightsBuilder() {
    const section = q("#lights");
    if (!section || q("#customModesCard")) return;
    const card = document.createElement("div");
    card.className = "card wide";
    card.id = "customModesCard";
    card.innerHTML = `
      <h2>Custom Light Modes <span id="cmCount">0 saved</span></h2>
      <div class="g2">
        <label class="field">Mode name<input id="cmName" placeholder="e.g. City Night"></label>
        <label class="field">Interval (ms)<input id="cmMs" type="number" min="160" max="3000" step="50" value="500"></label>
      </div>
      <div class="g2">
        <label class="field">Pattern
          <select id="cmPat">
            <option value="steady">Steady</option>
            <option value="blink">Blink together</option>
            <option value="alt">Alternate</option>
          </select>
        </label>
        <div class="cm-relays">
          ${RELAYS.map(([k, l]) => `<label><input type="checkbox" data-cm-relay="${k}"> ${esc(l)}</label>`).join("")}
        </div>
      </div>
      <div class="row">
        <button class="btn sm go" id="cmSave">Save Mode</button>
        <button class="btn sm" id="cmClear">Clear Form</button>
        <button class="btn sm warn" id="cmStop">Stop Custom</button>
      </div>
      <div class="g2" id="cmList"></div>`;
    section.append(card);

    q("#cmSave").onclick = () => {
      const name = q("#cmName").value.trim();
      const relays = Array.from(document.querySelectorAll("[data-cm-relay]:checked")).map(c => c.dataset.cmRelay);
      if (!name) return typeof toast === "function" && toast("Give the mode a name", true);
      if (!relays.length) return typeof toast === "function" && toast("Pick at least one light", true);
      const ms = Math.min(3000, Math.max(160, parseInt(q("#cmMs").value, 10) || 500));
      const modes = loadModes();
      modes.push({ name, relays, pattern: q("#cmPat").value, ms });
      saveModes(modes);
      renderModes();
      q("#cmName").value = "";
    };
    q("#cmClear").onclick = () => {
      q("#cmName").value = "";
      document.querySelectorAll("[data-cm-relay]").forEach(c => c.checked = false);
      q("#cmPat").value = "steady";
      q("#cmMs").value = "500";
    };
    q("#cmStop").onclick = () => stopCustom();
    q("#cmList").onclick = e => {
      const run = e.target.closest("[data-cm-run]");
      const del = e.target.closest("[data-cm-del]");
      const modes = loadModes();
      if (run) applyMode(modes[+run.dataset.cmRun]);
      if (del) { modes.splice(+del.dataset.cmDel, 1); saveModes(modes); renderModes(); }
    };
    renderModes();
  }

  /* ---------- 3. Tab bar drag-to-slide ---------- */
  function setupNavDrag() {
    const nav = q("nav");
    if (!nav) return;
    let down = false, moved = false, startX = 0, startLeft = 0;
    nav.addEventListener("pointerdown", e => {
      if (e.pointerType === "touch") return;
      down = true; moved = false; startX = e.clientX; startLeft = nav.scrollLeft;
    });
    window.addEventListener("pointermove", e => {
      if (!down) return;
      const dx = e.clientX - startX;
      if (Math.abs(dx) > 4) moved = true;
      nav.scrollLeft = startLeft - dx;
    });
    window.addEventListener("pointerup", () => { down = false; });
    nav.addEventListener("click", e => {
      if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; }
    }, true);
    nav.addEventListener("click", e => {
      const b = e.target.closest("button");
      if (b) b.scrollIntoView({ inline: "nearest", block: "nearest" });
    });
  }

  function init() {
    setupLightsBuilder();
    setupNavDrag();
    setInterval(tiltLoop, 140);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
