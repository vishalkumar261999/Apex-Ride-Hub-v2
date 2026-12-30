"use strict";
/*
 * Apex Ride Hub / Shadow Drive v2.1 — Offline-First Native Mobile UI
 * Fully aligned with ESP32 RideX v2.0 firmware (protocol v2, 11 active-LOW relays,
 * autonomous NVS security centre, TWAI listen-only CAN Explorer, MPU6050 IMU).
 */
const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = t => String(t ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const hasNative = () => typeof window.DXNative !== "undefined" && typeof DXNative.call === "function";
const call = (m, a) => {
  if (!hasNative()) return "";
  try { return DXNative.call(m, JSON.stringify(a || {})); } catch (e) { console.error(m, e); return ""; }
};
const C = IDS.C, RL = IDS.R;
const bit = n => 1 << RL.findIndex(r => r[0] === n);
const load = (k, d) => {
  try {
    const v = hasNative() ? call("get", { k }) : localStorage.getItem("dx_" + k);
    return v ? JSON.parse(v) : d;
  } catch (e) { return d; }
};
const save = (k, v) => {
  const s = JSON.stringify(v);
  if (hasNative()) call("set", { k, v: s });
  else try { localStorage.setItem("dx_" + k, s); } catch (_) {}
};

const DEFAULT_PREFS = {
  theme: "m-sport",
  compact: false,
  bikeName: "Pulsar NS400Z",
  appTitle: "Apex Ride Hub",
  vehicleProfile: "ns400z_500k",
  homeWidgets: { kpis: true, relays: true, actions: true, events: true },
  quickActions: { MAIN: true, SW: true, quick: true, lockBtn: true, hazardBtn: true, allOffHome: true, ign: true, horn: true },
  hiddenTabs: []
};

const VEHICLE_PROFILES = {
  ns400z_500k: { label: "Bajaj Pulsar NS400Z (Euro-5)", bitrate: 2, note: "500 kbps · TWAI listen-only · Add verified decoders in Signal Lab." },
  generic_e5:  { label: "Euro-5 Generic (ISO 15765)",   bitrate: 2, note: "500 kbps · Standard 11-bit / 29-bit OBD-II frames." },
  ktm_500k:    { label: "KTM Duke / RC Series",         bitrate: 2, note: "500 kbps · Shared Bajaj/KTM CAN architecture." },
  bmw_500k:    { label: "BMW Motorrad",                 bitrate: 2, note: "500 kbps · Listen-only monitoring." },
  yamaha_500k: { label: "Yamaha MT / R-Series",         bitrate: 2, note: "500 kbps · Listen-only monitoring." },
  custom_250k: { label: "Custom / Older K-Line Adapter",bitrate: 1, note: "250 kbps · Lower bitrate bus profile." }
};

const THEME_PRESETS = [
  ["m-sport", "M-Sport", "#4DA3FF"],
  ["cyan",    "Cyan Tech", "#38BDF8"],
  ["amber",   "Stealth Amber", "#FBBF24"],
  ["green",   "Track Green", "#34D399"],
  ["light",   "Daylight", "#0066B1"]
];

const NEVER_QUEUE = new Set(["IGN_ON", "IGN_OFF", "HORN_PRESS", "HORN_RELEASE", "HORN_GND_ON", "HORN_POS_ON", "ARM_START"]);

const savedPrefs = load("uiPrefs", {});
const prefs = {
  ...DEFAULT_PREFS,
  ...savedPrefs,
  homeWidgets: { ...DEFAULT_PREFS.homeWidgets, ...(savedPrefs.homeWidgets || {}) },
  quickActions: { ...DEFAULT_PREFS.quickActions, ...(savedPrefs.quickActions || {}) },
  hiddenTabs: Array.isArray(savedPrefs.hiddenTabs) ? savedPrefs.hiddenTabs : []
};
const persistPrefs = () => save("uiPrefs", prefs);

const S = {
  st: { st: "NO_DEVICE", auth: false, sim: false },
  relay: { mask: 0, armed: false, locked: false, hazard: false, pat: false, armLeft: 0 },
  telem: null, telemAt: 0, cfg: null, diag: null, link: {}, cal: null,
  sec: { locked: false, prot: 0, alarm: 0, refValid: false, hornVerified: false, refRoll: 0, refPitch: 0, relAngle: 0, alarmCount: 0, alarmRepeats: 0 },
  secCfg: { tiltDeg: 5.0, debounceMs: 400, pulseMs: 300, cooldownMs: 10000, maxRepeats: 3, hornVerified: false },
  canStats: { state: 0, bitrate: 500000, listenOnly: true, autoDetect: -1, rxFrames: 0, rxExt: 0, rxErr: 0, txErr: 0, busErr: 0, arbLost: 0, dropped: 0 },
  canFrames: [], canPaused: false, canFilterId: "", canFilterType: "all", canFilterData: "",
  canSelectedId: null, canSelectedByte: 0, canByteHist: [],
  decoders: load("decoders", []), decodedVals: {},
  cmdQueue: load("cmdQueue", []),
  wasOnline: false,
  replay: { active: false, sessionId: 0 },
  tab: "home", log: [], acks: [], hist: [], yaw: -38,
  pat: load("pat", { hz: 4, dur: 1000, delay: 3000, mask: 3 }),
  recPaused: false,
  lastFallAt: 0,
  lastImpactAt: 0,
  aiModels: null,
  aiBusy: false
};

function applyThemeAndPrefs() {
  const th = prefs.theme || "m-sport";
  document.body.dataset.theme = th;
  document.body.classList.toggle("light", th === "light");
  document.body.classList.toggle("compact", !!prefs.compact);
  $$("nav button").forEach(b => {
    const id = b.dataset.tab;
    const hide = id !== "home" && id !== "set" && prefs.hiddenTabs.includes(id);
    b.classList.toggle("hidden-tab", hide);
  });
  const applyW = (sel, show) => { const el = $(sel); if (el) el.style.display = show ? "" : "none"; };
  applyW("#kpiCard", prefs.homeWidgets.kpis);
  applyW("#relayStripCard", prefs.homeWidgets.relays);
  applyW("#quickCard", prefs.homeWidgets.actions);
  applyW("#eventsCard", prefs.homeWidgets.events);
  applyW('[data-relay="MAIN"]', prefs.quickActions.MAIN);
  applyW('[data-relay="SW"]', prefs.quickActions.SW);
  applyW("#quick", prefs.quickActions.quick);
  applyW("#lockBtn", prefs.quickActions.lockBtn);
  applyW("#hazardBtn", prefs.quickActions.hazardBtn);
  applyW("#allOffHome", prefs.quickActions.allOffHome);
  applyW("#ign", prefs.quickActions.ign);
  applyW('[data-hold="HORN_PRESS"]', prefs.quickActions.horn);
  if (prefs.hiddenTabs.includes(S.tab) && S.tab !== "home" && S.tab !== "set") tab("home");
}

const TABS = [
  ["home", "Home"], ["ride", "3D Ride"], ["lights", "Lights"], ["security", "Security"],
  ["can", "CAN"], ["rec", "Record"], ["sig", "Signal Lab"],
  ["lab", "Eng Lab"], ["diag", "IMU / Cal"], ["set", "Customize"]
];

const PROFILES = [
  ["MODE_12A", "Day Mode", "DRLs ON"],
  ["MODE_12B", "Night Mode", "DRLs + Fog"],
  ["MODE_5", "Parked Mode", "DRLs + Hazard"],
  ["MODE_34", "Rain Mode", "DRLs + Fog"],
  ["MODE_SYNC", "Night-Rain", "DRLs + Fog + HB"],
  ["MODE_ALTER", "Highway", "DRLs + High Beam"],
  ["MODE_COMB", "Combo Max", "DRLs + Fog + HB"],
  ["MODE_SOLO_DRL", "Solo DRL", "DRLs Only"],
  ["MODE_SOLO_IND", "Solo Hazard", "450 ms Flash"],
  ["MODE_FJ_CUSTOM", "FJ Custom", "DRLs + Fog"]
];

const CONDITIONS = [
  "Ignition OFF", "Ignition ON", "Engine starting", "Engine idling", "Engine revving",
  "Headlight OFF", "Headlight ON", "Indicator LEFT", "Indicator RIGHT", "Hazard ON",
  "Fog light ON", "High beam ON", "Motorcycle moving"
];

const CALS = [
  ["Upright", "Put the bike straight up on level ground using a paddock stand or helper."],
  ["Nose down", "Raise the rear wheel or face downhill (>= 5 deg)."],
  ["Nose up", "Raise the front wheel or face uphill (>= 5 deg)."],
  ["Lean left", "Lean bike left (>= 10 deg, side stand is fine)."],
  ["Lean right", "Lean bike right (>= 10 deg) with a helper holding it."]
];

const VALID = ["Sensor OK", "No sensor", "Data stale", "Calibrate first", "Sensor failed"];
const CAN_STATES = ["STOPPED", "LISTEN-ONLY", "BUS-OFF", "RECOVERING", "AUTO-DETECT"];

const lamp = (r, label, cls = "") => `<button class="lamp ${cls}" data-relay="${r}"><span>${label}</span><span class="badge">OFF</span></button>`;
const num = (k, label, unit) => `<div class="num"><span>${label}</span><b><em style="font-style:normal" data-t="${k}">--</em><u>${unit}</u></b></div>`;

$("#app").innerHTML = `
<header>
  <div class="brand">
    <div class="logo-mark">DX</div>
    <button class="dev" id="devbtn" title="Connect Bluetooth controller or simulator">
      <b id="hname">${esc(prefs.appTitle)}</b>
      <small><i class="dot" id="hdot"></i><span id="hst">Disconnected</span></small>
    </button>
  </div>
  <div class="hdr-actions">
    <button class="queue-pill" id="queuePill" hidden>0 Queued</button>
    <span class="mode-text" id="modeText">OFFLINE</span>
    <button class="btn sm accent" id="hact">Connect</button>
  </div>
</header>

<!-- Dedicated solid non-overlapping side-by-side transparent PNG hero bay (Home tab only) -->
<div id="heroBay">
  <div class="hero-bay-inner">
    <div id="nsSvgWrap"></div>
  </div>
</div>

<main>
  <!-- 1. HOME (Redesigned High-Signal Telemetry Dashboard) -->
  <section id="home" class="on">
    <div class="card wide" id="kpiCard">
      <h2>Live Telemetry <span id="homeSub">Awaiting controller</span></h2>
      <div class="kpi-grid" id="homeKpis"></div>
    </div>

    <div class="card wide" id="relayStripCard">
      <h2>Active Relays <span id="relayCountBadge">0 / 11 ON</span></h2>
      <div class="relay-pills" id="relayPills"></div>
    </div>

    <div class="card wide" id="quickCard">
      <h2>Quick Actions <span>ESP32 Safety-Gated</span></h2>
      <div class="g2" id="quickGrid">
        ${lamp("MAIN", "Main Power")}${lamp("SW", "Kill / Wake")}
        <button class="btn accent" id="quick">Quick Start</button>
        <button class="btn" id="lockBtn">Lock Bike</button>
        <button class="btn" id="hazardBtn">Hazard</button>
        <button class="btn warn" id="allOffHome">All Off</button>
      </div>
      <div class="g2" style="margin-top:2px">
        <button class="hold start" id="ign"><span>START</span><small id="ignNote">Tap to arm (30 s)</small></button>
        <button class="hold horn" data-hold="HORN_PRESS" data-off="HORN_RELEASE"><span>HORN</span><small>Hold · GND before +12V</small></button>
      </div>
    </div>

    <div class="card wide" id="eventsCard">
      <h2>Recent Events <span id="homeEventCount">0 logged</span></h2>
      <div class="scroll" id="homeEvents"></div>
    </div>
  </section>

  <!-- 2. 3D RIDE (Upgraded Studio Multi-Angle Viewer + IMU Binding) -->
  <section id="ride">
    <div class="card">
      <h2>Motorcycle Attitude <span id="imuSt">--</span></h2>
      <div class="bike3d-wrap">
        <div class="bike3d-hud">
          <b id="rideBikeTitle">${esc(prefs.bikeName)}</b>
          <span>R 0.0° · P 0.0° · Y -38°</span>
        </div>
        <div class="bike3d-alert" hidden>FALL DETECTED</div>
        <canvas id="bike"></canvas>
        <div class="bike3d-dock" id="bikeDock">
          <button data-preset="hero" class="on">3/4</button>
          <button data-preset="side">Side</button>
          <button data-preset="front">Front</button>
          <button data-preset="rear">Rear</button>
          <button data-preset="top">Top</button>
        </div>
      </div>
      <div class="g3">${num("roll", "Roll", "°")}${num("pitch", "Pitch", "°")}${num("total", "Total Lean", "°")}</div>
      <p class="note">Drag to orbit · pinch/scroll to zoom · 100% offline Three.js WebGL viewer running <code>MotorBike_opt.glb</code> (live relay lights mapped to headlight, tail &amp; cluster meshes).</p>
    </div>
    <div class="card">
      <h2>Dynamics &amp; IMU</h2>
      <div class="g2">${num("lon", "Accel Lon", "g")}${num("lat", "Accel Lat", "g")}${num("vib", "Vibration", "g")}${num("temp", "IMU Temp", "°C")}</div>
      <canvas class="graph" id="g1"></canvas>
    </div>
    <div class="card wide">
      <h2>Decoded CAN Signals <span id="rideCanMode">No live decoded signals</span></h2>
      <div class="g3" id="rideDecoded"></div>
    </div>
  </section>

  <!-- 3. LIGHTS -->
  <section id="lights">
    <div class="card">
      <h2>Relay Control Centre (11 Ch) <span>Active-LOW · 80 ms rest</span></h2>
      <div class="g2">
        ${lamp("MAIN", "MAIN (GPIO13)")}${lamp("SW", "KILL / WAKE (GPIO14)")}
        ${lamp("FOG", "FOG LIGHTS (GPIO16)", "amber")}${lamp("HB", "HIGH BEAM (GPIO5)")}
        ${lamp("L_DRL", "DRL LEFT (GPIO19)")}${lamp("R_DRL", "DRL RIGHT (GPIO4)")}
        ${lamp("L_IND", "LEFT IND (GPIO23)", "green")}${lamp("R_IND", "RIGHT IND (GPIO26)", "green")}
      </div>
      <div class="row">
        <button class="btn sm" id="hazardBtn2">Toggle Hazard (450 ms)</button>
        <button class="btn sm warn" id="allOffLights">All Relays Off</button>
      </div>
    </div>
    <div class="card">
      <h2>Lighting Profiles <span>10 Firmware Modes</span></h2>
      <div class="g2" id="profileBtns">
        ${PROFILES.map(p => `<button class="btn sm" data-mode="${p[0]}" style="text-align:left;flex-direction:column;align-items:flex-start;gap:1px">${p[1]}<small style="color:var(--muted);font-weight:400">${p[2]}</small></button>`).join("")}
      </div>
      <h2>Custom Pattern <span id="patSt">Stopped</span></h2>
      <div class="chips" id="patCh">${["L_DRL","R_DRL","L_IND","R_IND","FOG","HB"].map((x,i)=>`<button data-b="${i}">${x}</button>`).join("")}</div>
      <div class="g3">
        <label class="field">Hz (1-5)<input id="pHz" type="number" min="1" max="5" value="${S.pat.hz}"></label>
        <label class="field">Dur ms<input id="pDur" type="number" min="100" max="10000" value="${S.pat.dur}"></label>
        <label class="field">Delay ms<input id="pDelay" type="number" min="0" max="20000" value="${S.pat.delay}"></label>
      </div>
      <div class="row"><button class="btn sm go" id="patGo">Start Pattern</button><button class="btn sm" id="patStop">Stop</button></div>
    </div>
  </section>

  <!-- 4. SECURITY -->
  <section id="security">
    <div class="card">
      <h2>Motorcycle Security Centre <span id="secProtBadge">UNLOCKED</span></h2>
      <div class="kv" id="secKv"></div>
      <div class="row">
        <button class="btn sm warn" id="secLock">Lock Motorcycle</button>
        <button class="btn sm go" id="secUnlock">Unlock</button>
        <button class="btn sm" id="secAck">Acknowledge</button>
        <button class="btn sm accent" id="secTest">Test Alarm</button>
      </div>
      <p class="note">Runs autonomously on ESP32 even when Bluetooth disconnects. Lock state and parked reference persist in NVS across power loss. Horn pulse requires bench-test verification.</p>
    </div>
    <div class="card">
      <h2>Security Thresholds &amp; Horn Safety <span>dx_security.cpp</span></h2>
      <div class="g2">
        <label class="field">Tilt Threshold (°)<input id="scTilt" type="number" step="0.5" min="2" max="45" value="5.0"></label>
        <label class="field">Debounce (ms)<input id="scDeb" type="number" min="100" max="5000" value="400"></label>
        <label class="field">Horn Pulse (ms)<input id="scPulse" type="number" min="100" max="2000" value="300"></label>
        <label class="field">Cooldown (ms)<input id="scCool" type="number" min="2000" max="30000" value="10000"></label>
        <label class="field">Max Repeats<input id="scRep" type="number" min="0" max="10" value="3"></label>
        <label class="field">Horn Circuit Verified<select id="scHorn"><option value="0">NO (Silent Alarm Only)</option><option value="1">YES (Bench Tested)</option></select></label>
      </div>
      <button class="btn accent" id="scSave">Save Security Config</button>
    </div>
  </section>

  <!-- 5. CAN / DIAGNOSTICS (Simplified PID/DTC Cards + Expandable Raw Frames Drawer) -->
  <section id="can">
    <div class="card wide">
      <h2>Diagnostics &amp; CAN Bus <span id="canBanner">LISTEN-ONLY SAFE</span></h2>
      <div class="g2">
        <label class="field">Vehicle Profile
          <select id="vehProfile">
            ${Object.entries(VEHICLE_PROFILES).map(([k, v]) => `<option value="${k}" ${prefs.vehicleProfile === k ? "selected" : ""}>${esc(v.label)}</option>`).join("")}
          </select>
        </label>
        <label class="field">Bus Bitrate
          <select id="canBr">
            <option value="0">125 kbit/s</option><option value="1">250 kbit/s</option>
            <option value="2" selected>500 kbit/s</option><option value="3">1 Mbit/s</option>
          </select>
        </label>
      </div>
      <p class="note" id="vehProfileNote">${esc((VEHICLE_PROFILES[prefs.vehicleProfile] || VEHICLE_PROFILES.ns400z_500k).note)}</p>
      <div class="row">
        <button class="btn sm go" id="canStartBtn">Start Listen-Only</button>
        <button class="btn sm warn" id="canStopBtn">Stop</button>
        <button class="btn sm accent" id="canAutoBtn">Auto-Detect</button>
      </div>
      <div class="g4" id="canStatsGrid"></div>
    </div>

    <div class="card wide">
      <h2>Live PID &amp; DTC Cards <span id="pidSummary">Euro-5 Listen-Only</span></h2>
      <div class="pid-grid" id="pidCards"></div>
      <p class="note">Only verified decoded CAN signals show numbers. Undecoded signals remain blank rather than showing fabricated figures.</p>
    </div>

    <div class="card wide">
      <details class="raw-drawer" id="rawFramesDrawer">
        <summary>
          <span>Raw CAN Frames Drawer (Power Users)</span>
          <span id="rawFrameCount" style="font-family:var(--mono);font-size:10.5px;color:var(--muted)">0 buffered</span>
        </summary>
        <div class="drawer-body">
          <div class="row">
            <button class="btn sm" id="canPauseBtn">Pause View</button>
            <button class="btn sm" id="canClearBtn">Clear</button>
          </div>
          <div class="g3">
            <label class="field">Filter ID (hex)<input id="fId" placeholder="e.g. 110"></label>
            <label class="field">Frame Type<select id="fType"><option value="all">All (STD + EXT)</option><option value="std">Standard (11-bit)</option><option value="ext">Extended (29-bit)</option></select></label>
            <label class="field">Filter Data Hex<input id="fData" placeholder="e.g. A5"></label>
          </div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Time</th><th>CAN ID</th><th>Type</th><th>DLC</th><th>Data (Hex)</th><th>Mode</th></tr></thead>
              <tbody id="canTbody"></tbody>
            </table>
          </div>
        </div>
      </details>
    </div>
  </section>

  <!-- 6. RECORDINGS -->
  <section id="rec">
    <div class="card">
      <h2>CAN Session Recorder <span id="recStateBadge">IDLE</span></h2>
      <label class="field">Session Name<input id="recName" placeholder="NS400Z Capture"></label>
      <label class="field">Operating Condition<select id="recCond">${CONDITIONS.map(c=>`<option>${c}</option>`).join("")}</select></label>
      <label class="field">Notes<input id="recNotes" placeholder="Optional observations"></label>
      <div class="row">
        <button class="btn sm go" id="recStartBtn">Start Recording</button>
        <button class="btn sm" id="recPauseBtn" disabled>Pause</button>
        <button class="btn sm warn" id="recStopBtn" disabled>Stop</button>
      </div>
      <div class="kv" id="recStatsKv"></div>
    </div>
    <div class="card">
      <h2>Saved Sessions &amp; Replay <span id="replayBadge"></span></h2>
      <div class="row">
        <button class="btn sm" id="recRefresh">Refresh</button>
        <button class="btn sm warn" id="replayStopBtn" style="display:none">Stop Replay</button>
      </div>
      <div class="scroll" id="recList" style="max-height:300px"></div>
    </div>
  </section>

  <!-- 7. SIGNAL LAB -->
  <section id="sig">
    <div class="card wide">
      <h2>CAN ID Statistics &amp; Reverse-Engineering <button class="btn sm" id="sigRefresh">Refresh</button></h2>
      <div class="table-wrap">
        <table>
          <thead><tr><th>CAN ID</th><th>Type</th><th>Count</th><th>FPS</th><th>Min/Avg/Max (ms)</th><th>DLC</th><th>Last Hex</th><th>Hypothesis</th></tr></thead>
          <tbody id="sigIdTbody"></tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <h2>Byte &amp; Bit Matrix <span id="sigSelLabel">Select a CAN ID</span></h2>
      <div class="byte-grid" id="byteGrid"></div>
      <canvas class="graph" id="sigGraph"></canvas>
    </div>
    <div class="card">
      <h2>Custom Signal Decoder</h2>
      <div class="g2">
        <label class="field">Signal Name<input id="decName" placeholder="e.g. Engine RPM"></label>
        <label class="field">CAN ID (hex)<input id="decId" placeholder="0x110"></label>
        <label class="field">Start Byte (0-7)<input id="decSb" type="number" min="0" max="7" value="0"></label>
        <label class="field">Start Bit (0-7)<input id="decSbit" type="number" min="0" max="7" value="0"></label>
        <label class="field">Bit Length (1-32)<input id="decLen" type="number" min="1" max="32" value="16"></label>
        <label class="field">Endianness<select id="decEnd"><option value="big">Motorola (Big-Endian)</option><option value="little">Intel (Little-Endian)</option></select></label>
        <label class="field">Scale<input id="decScale" type="number" step="0.01" value="1"></label>
        <label class="field">Offset<input id="decOff" type="number" step="0.1" value="0"></label>
        <label class="field">Unit<input id="decUnit" placeholder="rpm / km/h / °C / V"></label>
        <label class="field">Signed<select id="decSign"><option value="0">Unsigned</option><option value="1">Signed</option></select></label>
      </div>
      <div class="row">
        <button class="btn accent sm" id="decAdd">Add Decoder</button>
        <button class="btn sm" id="decExport">Export JSON</button>
        <button class="btn sm" id="decImport">Import JSON</button>
      </div>
      <div class="scroll" id="decList"></div>
    </div>
  </section>

  <!-- 8. ENGINEERING LAB -->
  <section id="lab">
    <div class="card"><h2>ESP32 &amp; Firmware Limits</h2><div class="kv" id="labEsp"></div></div>
    <div class="card"><h2>IMU Diagnostics</h2><div class="kv" id="labImu"></div></div>
    <div class="card"><h2>CAN Controller</h2><div class="kv" id="labCan"></div></div>
    <div class="card"><h2>Link &amp; Fault Counters</h2><div class="kv" id="labLink"></div></div>
    <div class="card wide"><h2>11-Channel Relay Cycle Counters <span>dx_core.cpp</span></h2><div class="g4" id="labCycles"></div></div>
    <div class="card wide">
      <h2>Technical Log Viewer <button class="btn sm" id="logExport">Share Log</button></h2>
      <div class="scroll" id="labLog"></div>
    </div>
  </section>

  <!-- 9. IMU / CALIBRATION -->
  <section id="diag">
    <div class="card">
      <h2>IMU 5-Position Calibration <span id="calSaved">--</span></h2>
      <div id="calDots" class="chips"></div>
      <div id="calNow"></div>
      <button class="btn warn sm" id="calReset">Reset Calibration</button>
    </div>
    <div class="card">
      <h2>Horn Circuit Individual Test</h2>
      <p class="note">Bench-test HORN GND (GPIO33) and HORN +12V (GPIO27) individually with a dummy load before enabling autonomous alarm.</p>
      <div class="g2">
        <button class="hold horn" data-hold="HORN_GND_ON" data-off="HORN_GND_OFF">Hold HORN GND</button>
        <button class="hold horn" data-hold="HORN_POS_ON" data-off="HORN_POS_OFF">Hold HORN +12V</button>
      </div>
    </div>
    <div class="card wide"><h2>Command ACKs / NACKs</h2><div class="scroll" id="dAck"></div></div>
  </section>

  <!-- 10. CUSTOMIZE & SETTINGS (Offline-First Full App Customization) -->
  <section id="set">
    <div class="card wide">
      <h2>Appearance &amp; Full App Customization <span>Saved Offline</span></h2>
      <div class="swatch-row" id="themeSwatches">
        ${THEME_PRESETS.map(([id, label, col]) => `<button class="swatch ${prefs.theme === id ? "on" : ""}" data-set-theme="${id}"><i style="background:${col}"></i>${label}</button>`).join("")}
      </div>
      <div class="g2">
        <label class="field">App Title<input id="custTitle" value="${esc(prefs.appTitle)}" maxlength="28"></label>
        <label class="field">Motorcycle Label<input id="custBike" value="${esc(prefs.bikeName)}" maxlength="28"></label>
      </div>
      <div class="row">
        <label style="display:flex;align-items:center;gap:7px;font-size:12px;cursor:pointer">
          <input type="checkbox" id="custCompact" ${prefs.compact ? "checked" : ""}> Compact density mode
        </label>
        <button class="btn sm accent" id="custSave">Save Customization</button>
        <button class="btn sm" id="custReset">Reset Defaults</button>
      </div>
      <div class="g2">
        <div>
          <p class="note" style="margin-bottom:6px"><b>Home Dashboard Sections</b></p>
          <div class="check-grid">
            <label><input type="checkbox" data-hw="kpis" ${prefs.homeWidgets.kpis ? "checked" : ""}> Live Telemetry KPIs</label>
            <label><input type="checkbox" data-hw="relays" ${prefs.homeWidgets.relays ? "checked" : ""}> Active Relay Pills</label>
            <label><input type="checkbox" data-hw="actions" ${prefs.homeWidgets.actions ? "checked" : ""}> Quick Actions</label>
            <label><input type="checkbox" data-hw="events" ${prefs.homeWidgets.events ? "checked" : ""}> Recent Events</label>
          </div>
        </div>
        <div>
          <p class="note" style="margin-bottom:6px"><b>Visible Bottom Tabs</b></p>
          <div class="check-grid">
            ${TABS.filter(([id]) => id !== "home" && id !== "set").map(([id, label]) => `<label><input type="checkbox" data-ht="${id}" ${prefs.hiddenTabs.includes(id) ? "" : "checked"}> ${esc(label)}</label>`).join("")}
          </div>
        </div>
      </div>
    </div>

    <div class="card">
      <h2>Offline Simulation Mode</h2>
      <p class="note">Test the full ESP32 RideX v2.0 ecosystem offline without hardware. Simulated frames are labeled SIMULATED.</p>
      <div class="row">
        <button class="btn sm accent" id="simStartBtn">Start Simulation</button>
        <button class="btn sm warn" id="simStopBtn">Stop Simulation</button>
      </div>
      <div class="g2">
        <button class="btn sm" id="simTilt0">Tilt 0° (Level)</button>
        <button class="btn sm warn" id="simTilt8">Inject 8.5° Tilt</button>
        <button class="btn sm" id="simImuOk">IMU Healthy</button>
        <button class="btn sm warn" id="simImuFail">Inject IMU Fault</button>
      </div>
    </div>

    <div class="card">
      <h2>Bluetooth &amp; Device</h2>
      <div class="kv" id="sDev"></div>
      <div class="row">
        <button class="btn sm go" id="sChoose">Choose Device</button>
        <button class="btn sm" id="sConn">Disconnect</button>
        <button class="btn sm" id="sName">Rename</button>
        <button class="btn sm" id="sPw">Password</button>
        <button class="btn sm warn" id="sOut">Logout</button>
      </div>
    </div>

    <div class="card">
      <h2>Offline OTA Firmware Update</h2>
      <p class="note" id="oText">Select a signed .bin firmware package stored locally on this phone.</p>
      <div class="row">
        <button class="btn sm" id="oPick">Choose Firmware</button>
        <button class="btn sm go" id="oGo" disabled>Install OTA</button>
      </div>
      <p class="note">Requires Main &amp; Kill/Wake relays OFF. Signature verified on ESP32 (mbedTLS).</p>
    </div>
  </section>
</main>
<nav>${TABS.map(t => `<button data-tab="${t[0]}">${t[1]}</button>`).join("")}</nav>
`;

/* ---------- helpers ---------- */
let toastT;
function toast(t, bad) { const e = $("#toast"); e.textContent = t; e.className = "on" + (bad ? " bad" : ""); clearTimeout(toastT); toastT = setTimeout(() => e.className = "", bad ? 3800 : 2200); }
function sheet(html, after) { const s = $("#sheet"); s.innerHTML = `<div>${html}</div>`; s.hidden = false; $$("[data-x]", s).forEach(b => b.onclick = closeSheet); after && after(s); }
function closeSheet() { $("#sheet").hidden = true; $("#sheet").innerHTML = ""; }
$("#sheet").addEventListener("click", e => { if (e.target.id === "sheet") closeSheet(); });
function input(title, note, type, yes, fn, val = "") {
  sheet(`<h3>${title}</h3><label class="field">${note}<input id="inp" type="${type}" value="${esc(val)}"></label><div class="row"><button class="btn sm" data-x>Cancel</button><button class="btn sm go" id="yes">${yes}</button></div>`, s => {
    const i = $("#inp", s); i.focus();
    $("#yes", s).onclick = () => { if (!i.value) return; closeSheet(); fn(i.value); };
  });
}
const online = () => S.st.auth && (S.st.st === "CONNECTED" || S.st.sim);
const kv = o => o.map(([a, b]) => `<span>${esc(a)}</span><b>${esc(b)}</b>`).join("");

/* ---------- Offline Command Queue (safe non-momentary commands only) ---------- */
// Momentary outputs must be held by the finger. A plain cmd() sends no hold id,
// which the firmware rejects as "Bad data in command", so route them to the hold buttons instead.
const MOMENTARY_ON = new Set(["IGN_ON", "HORN_GND_ON", "HORN_POS_ON", "HORN_PRESS"]);
function cmd(n) {
  if (MOMENTARY_ON.has(n)) return toast("Press and hold the START or HORN button", true);
  if (!online()) {
    if (NEVER_QUEUE.has(n)) {
      return toast("Connect first (safety: momentary commands are never queued)", true);
    }
    if (S.cmdQueue.length >= 16) S.cmdQueue.shift();
    S.cmdQueue.push({ name: n, at: Date.now() });
    save("cmdQueue", S.cmdQueue);
    renderQueuePill();
    return toast(`Queued "${n}" for reconnect`);
  }
  call("cmd", { id: C[n] });
}

function flushQueue() {
  if (!online() || !S.cmdQueue.length) return;
  const pending = [...S.cmdQueue];
  S.cmdQueue = [];
  save("cmdQueue", S.cmdQueue);
  renderQueuePill();
  pending.forEach(it => {
    if (C[it.name] !== undefined && !NEVER_QUEUE.has(it.name)) {
      call("cmd", { id: C[it.name] });
    }
  });
  toast(`Sent ${pending.length} queued command${pending.length > 1 ? "s" : ""}`);
}

function renderQueuePill() {
  const pill = $("#queuePill");
  if (!pill) return;
  pill.hidden = S.cmdQueue.length === 0;
  pill.textContent = `${S.cmdQueue.length} Queued`;
}

$("#queuePill").onclick = () => {
  const items = S.cmdQueue.map(it => `<div class="log-row"><span>${esc(it.name)}</span><small style="color:var(--muted)">pending</small></div>`).join("") || `<p class="note">Queue empty.</p>`;
  sheet(`<h3>Offline Command Queue</h3><div class="scroll">${items}</div><div class="row"><button class="btn sm go" id="qFlush" ${online() ? "" : "disabled"}>Send Now</button><button class="btn sm warn" id="qClear">Clear Queue</button><button class="btn sm" data-x>Close</button></div>`, s => {
    $("#qFlush", s).onclick = () => { closeSheet(); flushQueue(); };
    $("#qClear", s).onclick = () => { S.cmdQueue = []; save("cmdQueue", []); renderQueuePill(); closeSheet(); toast("Queue cleared"); };
  });
};

function tab(t) {
  S.tab = t;
  const bay = $("#heroBay");
  if (bay) bay.hidden = (t !== "home");
  $$("main>section").forEach(s => s.classList.toggle("on", s.id === t));
  $$("nav button").forEach(b => b.classList.toggle("on", b.dataset.tab === t));
  $("main").scrollTop = 0;
  if (t === "lab" || t === "diag") call("diag");
  if (t === "rec") refreshSessions();
  if (t === "sig") refreshAnalysis();
  if (t === "ride" && window.Bike3D) {
    const tr = S.telem || { roll: 0, pitch: 0 };
    Bike3D.draw($("#bike"), tr.roll, tr.pitch, S.yaw, false, S.relay.mask, { fall: Date.now() - S.lastFallAt < 10000, impact: Date.now() - S.lastImpactAt < 8000 });
  }
  render();
}
$$("nav button").forEach(b => b.onclick = () => tab(b.dataset.tab));

document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("#sheet").hidden) { closeSheet(); return; }
  const tag = (e.target && e.target.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  if (e.key >= "1" && e.key <= "9") {
    const idx = parseInt(e.key, 10) - 1;
    if (TABS[idx]) tab(TABS[idx][0]);
  } else if (e.key === "0" && TABS[9]) tab(TABS[9][0]);
});

applyThemeAndPrefs();
tab("home");

/* ---------- decode engine ---------- */
function decodeSignal(def, bytes) {
  if (!bytes || bytes.length < 8) return null;
  let raw = 0;
  const len = Math.max(1, Math.min(32, def.bitLength | 0));
  if (def.bigEndian) {
    let cb = def.startByte | 0, cbit = def.startBit | 0;
    for (let i = 0; i < len; i++) {
      raw = (raw * 2) + ((bytes[cb] >> cbit) & 1);
      if (--cbit < 0) { cbit = 7; cb++; }
    }
  } else {
    const bp0 = (def.startByte | 0) * 8 + (def.startBit | 0);
    for (let i = 0; i < len; i++) {
      const bp = bp0 + i;
      raw += (((bytes[bp >> 3] >> (bp & 7)) & 1) * Math.pow(2, i));
    }
  }
  if (def.signed && len < 32 && (raw & (1 << (len - 1)))) raw -= Math.pow(2, len);
  return raw * (def.scale || 1) + (def.offset || 0);
}

function findDecoded(keys) {
  const entries = Object.entries(S.decodedVals);
  for (const k of keys) {
    const hit = entries.find(([n]) => n.toLowerCase().includes(k));
    if (hit) return hit[1];
  }
  return null;
}

/* ---------- UI bindings ---------- */
$$(".lamp").forEach(b => b.onclick = () => {
  const r = b.dataset.relay;
  const isOn = (S.relay.mask & bit(r)) !== 0;
  cmd(r + (isOn ? "_OFF" : "_ON"));
});
$("#quick").onclick = () => cmd("QUICK_START");
$("#lockBtn").onclick = () => cmd(S.sec.locked ? "UNLOCK" : "LOCK");
$("#hazardBtn").onclick = $("#hazardBtn2").onclick = () => cmd(S.relay.hazard ? "HAZARD_OFF" : "HAZARD_ON");
$("#allOffHome").onclick = $("#allOffLights").onclick = () => cmd("ALL_OFF");
$("#secLock").onclick = () => cmd("LOCK");
$("#secUnlock").onclick = () => cmd("UNLOCK");
$("#secAck").onclick = () => cmd("SEC_ALARM_ACK");
$("#secTest").onclick = () => cmd("SEC_TEST_ALARM");

// 3D Camera Preset Dock
$("#bikeDock").onclick = e => {
  const btn = e.target.closest("button[data-preset]");
  if (!btn || !window.Bike3D) return;
  Bike3D.setPreset(btn.dataset.preset);
  const tr = S.telem || { roll: 0, pitch: 0 };
  Bike3D.draw($("#bike"), tr.roll, tr.pitch, S.yaw, false, S.relay.mask, { fall: Date.now() - S.lastFallAt < 10000, impact: Date.now() - S.lastImpactAt < 8000 });
};

$("#scSave").onclick = () => {
  call("secConfig", {
    tiltDeg: parseFloat($("#scTilt").value) || 5.0,
    debounceMs: parseInt($("#scDeb").value) || 400,
    pulseMs: parseInt($("#scPulse").value) || 300,
    cooldownMs: parseInt($("#scCool").value) || 10000,
    maxRepeats: parseInt($("#scRep").value) || 3,
    hornVerified: $("#scHorn").value === "1"
  });
  toast("Security config sent");
};

// Arm (30 s window) + Hold Start / Hold Horn
$("#ign").onclick = () => {
  if (!online()) return toast("Connect first", true);
  if (!S.relay.armed) cmd("ARM_START");
};
let holdTimer = null;
let holdNo = 0;   // every press gets its own hold id; the firmware refuses a re-press that reuses the last ended id
$$(".hold").forEach(b => {
  const onCmd = b.dataset.hold || "IGN_ON", offCmd = b.dataset.off || "IGN_OFF";
  let hid = 0;
  const start = e => {
    e.preventDefault();
    if (!online()) return;
    if (b.id === "ign" && !S.relay.armed) return;
    holdNo = (holdNo % 250) + 1;   // cycles 1..250, never 0, never repeats back-to-back
    hid = holdNo;
    b.classList.add("on");
    clearInterval(holdTimer);
    call("hold", { id: C[onCmd], hid });
    holdTimer = setInterval(() => call("hold", { id: C[onCmd], hid }), 180);
  };
  const stop = () => {
    if (!b.classList.contains("on")) return;
    b.classList.remove("on");
    clearInterval(holdTimer);
    cmd(offCmd);
  };
  b.addEventListener("pointerdown", start);
  b.addEventListener("pointerup", stop);
  b.addEventListener("pointercancel", stop);
});

$$("#profileBtns button").forEach(b => b.onclick = () => cmd(b.dataset.mode));
$$("#patCh button").forEach(b => {
  const idx = parseInt(b.dataset.b);
  if (S.pat.mask & (1 << idx)) b.classList.add("on");
  b.onclick = () => { S.pat.mask ^= (1 << idx); b.classList.toggle("on"); save("pat", S.pat); };
});
$("#patGo").onclick = () => call("pattern", { hz: parseInt($("#pHz").value) || 4, dur: parseInt($("#pDur").value) || 1000, delay: parseInt($("#pDelay").value) || 3000, mask: S.pat.mask || 3 });
$("#patStop").onclick = () => cmd("CUSTOM_STOP");

// CAN Explorer & Vehicle Profile controls
$("#vehProfile").onchange = () => {
  const key = $("#vehProfile").value;
  const prof = VEHICLE_PROFILES[key];
  if (!prof) return;
  prefs.vehicleProfile = key;
  persistPrefs();
  $("#canBr").value = String(prof.bitrate);
  $("#vehProfileNote").textContent = prof.note;
  if (online()) call("canBitrate", { br: prof.bitrate });
  toast(`Profile: ${prof.label}`);
};
$("#canStartBtn").onclick = () => call("canStart", { br: parseInt($("#canBr").value) });
$("#canStopBtn").onclick = () => call("canStop", {});
$("#canBr").onchange = () => call("canBitrate", { br: parseInt($("#canBr").value) });
$("#canAutoBtn").onclick = () => { call("canAutoDetect", {}); toast("Auto-detecting bitrate (listen-only)…"); };
$("#canPauseBtn").onclick = () => { S.canPaused = !S.canPaused; $("#canPauseBtn").textContent = S.canPaused ? "Resume View" : "Pause View"; };
$("#canClearBtn").onclick = () => { S.canFrames = []; call("canClearStats", {}); renderCanTable(); };
$("#fId").oninput = () => { S.canFilterId = $("#fId").value.trim().toLowerCase().replace(/^0x/, ""); renderCanTable(); };
$("#fType").onchange = () => { S.canFilterType = $("#fType").value; renderCanTable(); };
$("#fData").oninput = () => { S.canFilterData = $("#fData").value.trim().toUpperCase(); renderCanTable(); };

// Customization Center
$("#themeSwatches").onclick = e => {
  const btn = e.target.closest("[data-set-theme]");
  if (!btn) return;
  prefs.theme = btn.dataset.setTheme;
  persistPrefs();
  $$("#themeSwatches .swatch").forEach(s => s.classList.toggle("on", s === btn));
  applyThemeAndPrefs();
  render();
};
$("#custSave").onclick = () => {
  prefs.appTitle = ($("#custTitle").value || "").trim() || "Apex Ride Hub";
  prefs.bikeName = ($("#custBike").value || "").trim() || "Pulsar NS400Z";
  prefs.compact = $("#custCompact").checked;
  $$("[data-hw]").forEach(c => { prefs.homeWidgets[c.dataset.hw] = c.checked; });
  prefs.hiddenTabs = $$("[data-ht]").filter(c => !c.checked).map(c => c.dataset.ht);
  persistPrefs();
  applyThemeAndPrefs();
  render();
  toast("Customization saved offline");
};
$("#custReset").onclick = () => {
  Object.assign(prefs, JSON.parse(JSON.stringify(DEFAULT_PREFS)));
  persistPrefs();
  applyThemeAndPrefs();
  render();
  toast("Defaults restored");
};

// Recordings
$("#recStartBtn").onclick = () => {
  const res = call("recStart", { name: $("#recName").value || `${prefs.bikeName} Capture`, condition: $("#recCond").value, notes: $("#recNotes").value, bitrate: S.canStats.bitrate });
  if (res) { S.recPaused = false; toast("Recording started"); updateRecStats(); refreshSessions(); }
};
$("#recPauseBtn").onclick = () => { S.recPaused = !S.recPaused; call("recPause", { paused: S.recPaused }); $("#recPauseBtn").textContent = S.recPaused ? "Resume" : "Pause"; updateRecStats(); };
$("#recStopBtn").onclick = () => { call("recStop", {}); toast("Recording saved"); updateRecStats(); refreshSessions(); };
$("#recRefresh").onclick = refreshSessions;
$("#replayStopBtn").onclick = () => { call("replayStop", {}); S.replay.active = false; render(); };

function updateRecStats() {
  const st = JSON.parse(call("recStats", {}) || "{}");
  $("#recStartBtn").disabled = !!st.recording;
  $("#recPauseBtn").disabled = !st.recording;
  $("#recStopBtn").disabled = !st.recording;
  $("#recStateBadge").textContent = st.recording ? (st.paused ? "PAUSED" : `REC · ${st.sourceMode}`) : "IDLE";
  $("#recStatsKv").innerHTML = kv([
    ["Frames Recorded", st.frameCount || 0],
    ["Dropped Frames", st.droppedFrames || 0],
    ["Duration", ((st.durationMs || 0) / 1000).toFixed(1) + " s"],
    ["Storage Used", ((st.dbBytes || 0) / 1024).toFixed(1) + " KB"],
    ["Free Estimate", ((st.freeBytes || 0) / (1024 * 1024)).toFixed(1) + " MB"]
  ]);
}

function refreshSessions() {
  updateRecStats();
  const data = JSON.parse(call("recSessions", {}) || '{"sessions":[]}');
  $("#recList").innerHTML = (data.sessions || []).map(s => `
    <div class="log-row" style="flex-direction:column;align-items:stretch">
      <div class="row" style="justify-content:space-between">
        <b>${esc(s.name)} <span style="color:${s.sourceMode === "SIMULATED" ? "var(--warn)" : "var(--go)"};font-weight:400">· ${esc(s.sourceMode)}</span></b>
        <span>${s.frameCount} frames</span>
      </div>
      <small style="color:var(--muted)">${esc(s.condition)} · ${s.bitrate / 1000} kbps</small>
      <div class="row">
        <button class="btn sm accent" onclick="startReplay(${s.id})">Replay</button>
        <button class="btn sm" onclick="exportSess(${s.id},'csv')">CSV</button>
        <button class="btn sm" onclick="exportSess(${s.id},'json')">JSON</button>
        <button class="btn sm" onclick="exportSess(${s.id},'bin')">BIN</button>
        <button class="btn sm warn" onclick="delSess(${s.id})">Delete</button>
      </div>
    </div>`).join("") || `<p class="note">No saved sessions yet. Start a recording to capture CAN traffic.</p>`;
}
window.startReplay = id => { call("replayStart", { sessionId: id }); tab("can"); };
window.exportSess = (id, fmt) => call("recExport", { sessionId: id, format: fmt });
window.delSess = id => { call("recDelete", { sessionId: id }); refreshSessions(); };

// Signal Analysis & Custom Decoders
$("#sigRefresh").onclick = refreshAnalysis;
function refreshAnalysis() {
  const res = JSON.parse(call("canSummary", {}) || '{"ids":[]}');
  const ids = res.ids || [];
  $("#sigIdTbody").innerHTML = ids.map(it => `
    <tr class="${S.canSelectedId === it.id ? "sel" : ""}" onclick="selectCanId(${it.id})">
      <td>${esc(it.hexId)}</td><td>${it.ext ? "EXT" : "STD"}</td><td>${it.count}</td><td>${it.fps}</td>
      <td>${it.minInt}/${it.avgInt}/${it.maxInt}</td><td>${it.dlc}${it.dlcVar ? "*" : ""}</td><td>${esc(it.hex)}</td>
      <td>${it.counterByte >= 0 ? `Counter (B${it.counterByte})` : "Unverified"}</td>
    </tr>`).join("") || `<tr><td colspan="8" style="text-align:center;color:var(--muted)">No CAN IDs observed yet — connect controller or start Simulation.</td></tr>`;
  renderDecoders();
}
window.selectCanId = id => { S.canSelectedId = id; S.canByteHist = []; $("#sigSelLabel").textContent = "0x" + id.toString(16).toUpperCase().padStart(3, "0"); refreshAnalysis(); renderByteGrid(); };
function renderByteGrid() {
  const res = JSON.parse(call("canSummary", {}) || '{"ids":[]}');
  const it = (res.ids || []).find(x => x.id === S.canSelectedId);
  if (!it) { $("#byteGrid").innerHTML = ""; return; }
  const bytes = it.hex ? it.hex.split(" ").map(h => parseInt(h, 16)) : [];
  $("#byteGrid").innerHTML = Array.from({ length: 8 }, (_, i) => {
    const v = bytes[i] ?? 0, chg = (it.chgBytes >> i) & 1;
    const bin = v.toString(2).padStart(8, "0");
    return `<div class="byte-cell ${chg ? "chg" : ""} ${S.canSelectedByte === i ? "sel" : ""}" onclick="S.canSelectedByte=${i};S.canByteHist=[];renderByteGrid()">
      <b>B${i}</b> 0x${v.toString(16).toUpperCase().padStart(2, "0")} (${v})<br><small>${bin}</small><br><small style="color:var(--muted)">${it.minB[i]}..${it.maxB[i]}</small>
    </div>`;
  }).join("");
}

$("#decAdd").onclick = () => {
  const id = parseInt($("#decId").value.replace(/^0x/i, ""), 16);
  if (isNaN(id)) return toast("Invalid CAN ID", true);
  S.decoders.push({
    name: $("#decName").value || "Signal",
    canId: id,
    startByte: parseInt($("#decSb").value) || 0,
    startBit: parseInt($("#decSbit").value) || 0,
    bitLength: parseInt($("#decLen").value) || 16,
    bigEndian: $("#decEnd").value === "big",
    scale: parseFloat($("#decScale").value) || 1,
    offset: parseFloat($("#decOff").value) || 0,
    unit: $("#decUnit").value || "",
    signed: $("#decSign").value === "1"
  });
  save("decoders", S.decoders);
  renderDecoders();
  toast("Decoder added");
};
$("#decExport").onclick = () => call("share", { title: "Apex Ride Hub CAN Decoders", text: JSON.stringify(S.decoders, null, 2) });
$("#decImport").onclick = () => input("Import Decoders JSON", "Paste JSON array", "text", "Import", txt => {
  try { S.decoders = JSON.parse(txt); save("decoders", S.decoders); renderDecoders(); toast("Imported"); }
  catch (e) { toast("Invalid JSON", true); }
});
function renderDecoders() {
  $("#decList").innerHTML = S.decoders.map((d, i) => `
    <div class="log-row">
      <span><b>${esc(d.name)}</b> (0x${d.canId.toString(16).toUpperCase()} B${d.startByte}:${d.startBit} ${d.bitLength}b)</span>
      <button class="btn sm warn" onclick="S.decoders.splice(${i},1);save('decoders',S.decoders);renderDecoders()">Del</button>
    </div>`).join("") || `<p class="note">No custom decoders defined yet.</p>`;
}

// Simulation & Settings
$("#simStartBtn").onclick = () => { call("simStart", {}); toast("SIMULATED MODE active"); };
$("#simStopBtn").onclick = () => { call("simStop", {}); toast("Simulation stopped"); };
$("#simTilt0").onclick = () => call("simTilt", { roll: 0, pitch: 0 });
$("#simTilt8").onclick = () => call("simTilt", { roll: 8.5, pitch: 1.2 });
$("#simImuOk").onclick = () => call("simImu", { ok: true });
$("#simImuFail").onclick = () => call("simImu", { ok: false });

$("#oPick").onclick = () => call("otaPick", {});
$("#oGo").onclick = () => call("otaStart", {});
$("#logExport").onclick = () => call("share", { title: "Apex Ride Hub Log", text: S.log.map(e => `${e.ms} ${e.text}`).join("\n") });
$("#calReset").onclick = () => call("cal", { op: 8 });
$("#sConn").onclick = () => call("disconnect", {});
$("#sOut").onclick = () => call("logout", {});
$("#sName").onclick = () => input("Rename Device", "New Bluetooth name", "text", "Save", v => call("setName", { name: v }), S.st.name || "");
$("#sPw").onclick = () => input("Change Password", "Minimum 8 characters", "password", "Save", v => call("setPassword", { pw: v }));
$("#sChoose").onclick = $("#devbtn").onclick = $("#hact").onclick = () => {
  if (online() && !S.st.sim) { call("disconnect", {}); return; }
  sheet(`<h3>Controller Connection</h3><div id="btList" class="scroll"><div class="skeleton"></div><div class="skeleton" style="width:70%"></div></div><div class="row"><button class="btn sm" id="btScan">Scan</button><button class="btn sm" data-x>Close</button></div>`, s => {
    $("#btScan", s).onclick = () => call("bt", { do: "scan" });
    setTimeout(() => call("bt", { do: "paired" }), 120);
  });
};

/* ---------- event stream from native bridge ---------- */
window.DX = {
  on(msg) {
    const { t, d } = msg;
    if (t === "state") {
      const nowOn = d.auth && (d.st === "CONNECTED" || d.sim);
      S.st = d;
      if (nowOn && !S.wasOnline) setTimeout(flushQueue, 250);
      S.wasOnline = nowOn;
      render();
    }
    else if (t === "relay") { S.relay = d; render(); }
    else if (t === "telem") { S.telem = d; S.telemAt = Date.now(); S.hist.push(d); if (S.hist.length > 120) S.hist.shift(); renderRide(); renderHomeKpis(); }
    else if (t === "sec") { S.sec = d; renderSecurity(); render(); }
    else if (t === "secConfig") { S.secCfg = d; $("#scTilt").value = d.tiltDeg; $("#scDeb").value = d.debounceMs; $("#scPulse").value = d.pulseMs; $("#scCool").value = d.cooldownMs; $("#scRep").value = d.maxRepeats; $("#scHorn").value = d.hornVerified ? "1" : "0"; }
    else if (t === "canStats") { S.canStats = d; renderCanStats(); }
    else if (t === "canFrames") { onCanFrames(d.mode, d.frames || []); }
    else if (t === "replayState") { S.replay = d; $("#replayStopBtn").style.display = d.active ? "inline-block" : "none"; $("#replayBadge").textContent = d.active ? `REPLAY #${d.sessionId}` : ""; render(); }
    else if (t === "diag") { S.diag = d; renderLab(); }
    else if (t === "link") { S.link = d; renderLab(); }
    else if (t === "cal") { S.cal = d; renderCal(); }
    else if (t === "event") {
      S.log.unshift(d);
      if (S.log.length > 80) S.log.pop();
      const tx = String(d.text || "").toLowerCase();
      if (tx.includes("fall")) S.lastFallAt = Date.now();
      if (tx.includes("impact")) S.lastImpactAt = Date.now();
      renderEvents();
    }
    else if (t === "cmd") { S.acks.unshift(d); if (S.acks.length > 40) S.acks.pop(); renderAcks(); if (!d.ok && d.text) toast(d.text, true); }
    else if (t === "toast") { toast(d.text, d.bad); }
    else if (t === "found") {
      const l = $("#btList");
      if (l) {
        l.querySelectorAll(".skeleton, p").forEach(el => el.remove());
        if (!l.querySelector(`[data-a="${d.addr}"]`)) {
          const b = document.createElement("button");
          b.className = "btn sm accent"; b.dataset.a = d.addr;
          b.textContent = `${d.name || "Unknown"} (${d.addr})`;
          b.onclick = () => { closeSheet(); call("connect", { addr: d.addr, name: d.name || d.addr, pw: "" }); };
          l.appendChild(b);
        }
      }
    }
    else if (t === "needPassword") { input("Enter Controller Password", d.name, "password", "Login", pw => call("connect", { addr: d.addr, name: d.name, pw })); }
    else if (t === "ota") { $("#oText").textContent = d.text; }
    else if (t === "otaFile") { $("#oGo").disabled = false; $("#oText").textContent = `Ready: ${d.version} (${d.size} B)`; }
  }
};

function onCanFrames(mode, frames) {
  for (const f of frames) {
    if (f.b) {
      for (const dec of S.decoders) {
        if (dec.canId === f.id) {
          const val = decodeSignal(dec, f.b);
          if (val !== null) S.decodedVals[dec.name] = { val, unit: dec.unit, mode };
        }
      }
      if (f.id === S.canSelectedId) {
        S.canByteHist.push(f.b[S.canSelectedByte] || 0);
        if (S.canByteHist.length > 100) S.canByteHist.shift();
        if (S.tab === "sig") { renderByteGrid(); drawSigGraph(); }
      }
    }
    if (!S.canPaused) {
      S.canFrames.unshift(f);
      if (S.canFrames.length > 250) S.canFrames.pop();
    }
  }
  const cnt = $("#rawFrameCount");
  if (cnt) cnt.textContent = `${S.canFrames.length} buffered`;
  if (S.tab === "can") { renderPidCards(); if ($("#rawFramesDrawer").open) renderCanTable(); }
  if (S.tab === "home") renderHomeKpis();
  if (S.tab === "ride") renderRideDecoded();
  if (S.tab === "rec") updateRecStats();
}

function renderCanTable() {
  const rows = S.canFrames.filter(f => {
    if (S.canFilterType === "std" && f.ext) return false;
    if (S.canFilterType === "ext" && !f.ext) return false;
    if (S.canFilterId && !f.hexId.toLowerCase().includes(S.canFilterId)) return false;
    if (S.canFilterData && !f.hex.includes(S.canFilterData)) return false;
    return true;
  }).slice(0, 80);
  $("#canTbody").innerHTML = rows.map(f => `
    <tr onclick="S.canSelectedId=${f.id};tab('sig')">
      <td>${f.ts}</td><td>${esc(f.hexId)}</td><td>${f.ext ? "EXT" : "STD"}</td><td>${f.dlc}</td><td>${esc(f.hex)}</td><td>${esc(f.mode)}</td>
    </tr>`).join("") || `<tr><td colspan="6" style="text-align:center;color:var(--muted)">No CAN frames buffered</td></tr>`;
}

function renderCanStats() {
  const s = S.canStats;
  $("#canBanner").textContent = `${CAN_STATES[s.state] || "UNKNOWN"} · ${s.bitrate / 1000} kbps`;
  $("#canStatsGrid").innerHTML = [
    ["RX Frames", s.rxFrames], ["Extended", s.rxExt],
    ["RX/TX Err", `${s.rxErr}/${s.txErr}`], ["Dropped", s.dropped]
  ].map(([k, v]) => `<div class="num"><span>${k}</span><b>${v}</b></div>`).join("");
}

function renderPidCards() {
  const el = $("#pidCards");
  if (!el) return;
  const defs = [
    ["Engine RPM", ["rpm"], "rpm"],
    ["Vehicle Speed", ["speed", "kmh"], "km/h"],
    ["Coolant Temp", ["temp", "coolant"], "°C"],
    ["12V Battery Rail", ["volt", "batt", "12v"], "V"],
    ["Throttle Position", ["tps", "throttle"], "%"],
    ["Fuel Level", ["fuel"], "%"]
  ];
  const decodedCount = defs.filter(([, ks]) => findDecoded(ks)).length;
  const sum = $("#pidSummary");
  if (sum) sum.textContent = decodedCount ? `${decodedCount} live PIDs` : "Awaiting CAN decoders";
  el.innerHTML = defs.map(([label, keys, unit]) => {
    const v = findDecoded(keys);
    return `<div class="pid-card ${v ? "ok" : ""}">
      <small>${esc(label)}</small>
      <b>${v ? `${v.val.toFixed(1)} ${esc(v.unit || unit)}` : "--"}</b>
      <em>${v ? esc(v.mode) : "No decoder / No ADC"}</em>
    </div>`;
  }).join("");
}

function renderHomeKpis() {
  const el = $("#homeKpis");
  if (!el) return;
  const spd = findDecoded(["speed", "kmh"]);
  const rpm = findDecoded(["rpm"]);
  const bat = findDecoded(["volt", "batt", "12v"]);
  const roll = S.telem && typeof S.telem.roll === "number" ? S.telem.roll : null;

  el.innerHTML = `
    <div class="kpi m-sky ${spd ? "" : "unavail"}">
      <span>Speed</span>
      <b>${spd ? `${spd.val.toFixed(0)}<u>${esc(spd.unit || "km/h")}</u>` : "--"}</b>
      <small>${spd ? esc(spd.mode) : "CAN undecoded"}</small>
    </div>
    <div class="kpi m-red ${rpm ? "" : "unavail"}">
      <span>RPM</span>
      <b>${rpm ? `${rpm.val.toFixed(0)}` : "--"}</b>
      <small>${rpm ? esc(rpm.mode) : "CAN undecoded"}</small>
    </div>
    <div class="kpi m-go ${bat ? "" : "unavail"}">
      <span>12V Rail</span>
      <b>${bat ? `${bat.val.toFixed(1)}<u>V</u>` : "No ADC"}</b>
      <small>${bat ? esc(bat.mode) : "ESP32 telemetry reserved"}</small>
    </div>
    <div class="kpi ${roll !== null ? "" : "unavail"}">
      <span>Lean Angle</span>
      <b>${roll !== null ? `${roll.toFixed(1)}<u>°</u>` : "--"}</b>
      <small>${S.telem ? esc(VALID[S.telem.valid] || "IMU") : "IMU offline"}</small>
    </div>`;
}

function renderRelayPills() {
  const el = $("#relayPills");
  if (!el) return;
  let onCount = 0;
  el.innerHTML = RL.map((r, i) => {
    const isOn = (S.relay.mask & (1 << i)) !== 0;
    if (isOn) onCount++;
    const label = r[0];
    return `<button class="r-pill${isOn ? " on" : ""}" onclick="cmd('${label}_${isOn ? "OFF" : "ON"}')" title="${esc(r[2])} (GPIO${r[1]})">${esc(label)}${isOn ? " ●" : ""}</button>`;
  }).join("") + (S.sec.locked ? `<span class="r-pill lock">LOCKED</span>` : "");
  const badge = $("#relayCountBadge");
  if (badge) badge.textContent = `${onCount} / ${RL.length} ON`;
}

function renderRideDecoded() {
  const entries = Object.entries(S.decodedVals);
  $("#rideCanMode").textContent = entries.length ? `${entries.length} decoded signals` : "No custom decoders matching traffic";
  $("#rideDecoded").innerHTML = entries.map(([n, v]) => `<div class="num"><span>${esc(n)} · ${esc(v.mode)}</span><b>${v.val.toFixed(2)}<u>${esc(v.unit)}</u></b></div>`).join("") || `<p class="note">Add a decoder in Signal Lab to map live CAN bytes here.</p>`;
}

function renderSecurity() {
  const s = S.sec;
  const protNames = ["UNLOCKED", `ACTIVE (${S.secCfg.tiltDeg}° TILT)`, "DEGRADED (NO IMU)"];
  const almNames = ["IDLE", `PULSING (${s.alarmRepeats || 0}/${S.secCfg.maxRepeats})`, "COOLDOWN"];
  $("#secProtBadge").textContent = protNames[s.prot] || "UNLOCKED";
  $("#secKv").innerHTML = kv([
    ["Lock State", s.locked ? "LOCKED" : "UNLOCKED"],
    ["Protection", protNames[s.prot] || "UNLOCKED"],
    ["Parked Reference", s.refValid ? `${s.refRoll.toFixed(1)}° / ${s.refPitch.toFixed(1)}°` : "None"],
    ["Relative Tilt", `${s.relAngle.toFixed(2)}°`],
    ["Alarm State", almNames[s.alarm] || "IDLE"],
    ["Alarm Count", s.alarmCount],
    ["Horn Circuit", s.hornVerified ? "VERIFIED" : "UNVERIFIED (Silent)"]
  ]);
}

function renderRide() {
  const t = S.telem;
  if (!t) return;
  $("#imuSt").textContent = VALID[t.valid] || "Unknown";
  const setT = (k, v) => { const el = $(`[data-t="${k}"]`); if (el) el.textContent = v; };
  setT("roll", t.roll.toFixed(1)); setT("pitch", t.pitch.toFixed(1)); setT("total", t.total.toFixed(1));
  setT("lon", t.lon.toFixed(2)); setT("lat", t.lat.toFixed(2)); setT("vib", t.vib.toFixed(2)); setT("temp", t.temp.toFixed(1));
  if (S.tab === "ride" && window.Bike3D) {
    Bike3D.draw($("#bike"), t.roll, t.pitch, S.yaw, false, S.relay.mask, { fall: Date.now() - S.lastFallAt < 10000, impact: Date.now() - S.lastImpactAt < 8000 });
    drawRollPitchGraph();
  }
}

function drawRollPitchGraph() {
  const c = $("#g1"); if (!c || !c.clientWidth) return;
  c.width = c.clientWidth; c.height = c.clientHeight;
  const g = c.getContext("2d"); g.clearRect(0, 0, c.width, c.height);
  if (S.hist.length < 2) return;
  g.strokeStyle = "rgba(255,255,255,0.06)";
  g.beginPath(); g.moveTo(0, c.height / 2); g.lineTo(c.width, c.height / 2); g.stroke();
  const drawLine = (fn, col) => {
    g.strokeStyle = col; g.lineWidth = 2; g.beginPath();
    S.hist.forEach((p, i) => {
      const x = (i / (S.hist.length - 1)) * c.width;
      const y = c.height / 2 - (fn(p) / 60) * (c.height / 2);
      i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
    });
    g.stroke();
  };
  drawLine(p => p.roll, "#4DA3FF");
  drawLine(p => p.pitch, "#E32119");
}

function drawSigGraph() {
  const c = $("#sigGraph"); if (!c || !c.clientWidth) return;
  c.width = c.clientWidth; c.height = c.clientHeight;
  const g = c.getContext("2d"); g.clearRect(0, 0, c.width, c.height);
  if (S.canByteHist.length < 2) return;
  g.strokeStyle = "#22C55E"; g.lineWidth = 2; g.beginPath();
  S.canByteHist.forEach((v, i) => {
    const x = (i / (S.canByteHist.length - 1)) * c.width;
    const y = c.height - (v / 255) * (c.height - 12) - 6;
    i === 0 ? g.moveTo(x, y) : g.lineTo(x, y);
  });
  g.stroke();
}

function renderLab() {
  const d = S.diag || {}, l = S.link || {}, s = S.canStats;
  $("#labEsp").innerHTML = kv([
    ["Firmware", d.fw || S.st.fw || "2.0.0"],
    ["App Version", call("info", {}) || "2.1.0"],
    ["Uptime", d.up ? Math.round(d.up / 1000) + " s" : "--"],
    ["Free Heap", d.heap ? (d.heap / 1024).toFixed(1) + " KB" : "--"],
    ["Arm Window", "30 s (ARM_WINDOW_MS)"],
    ["Hold Lease", "500 ms (HOLD_LEASE_MS)"],
    ["Link Timeout", "3500 ms (LINK_LOSS_MS)"],
    ["Relay Rest", "80 ms (RELAY_MIN_REST_MS)"]
  ]);
  $("#labImu").innerHTML = kv([
    ["I2C Status", d.i2c ? "Connected" : "Offline"],
    ["I2C Address", d.addr ? "0x" + d.addr.toString(16) : "--"],
    ["WHO_AM_I", d.who ? "0x" + d.who.toString(16) : "--"],
    ["Validity", S.telem ? VALID[S.telem.valid] : "--"],
    ["Fall Cutoff", "50° (starter block)"]
  ]);
  $("#labCan").innerHTML = kv([
    ["State", CAN_STATES[s.state] || "--"],
    ["Bitrate", (s.bitrate / 1000) + " kbps"],
    ["Listen-Only", s.listenOnly ? "YES (TX=0)" : "NO"],
    ["RX Frames", s.rxFrames],
    ["Bus Errors", s.busErr]
  ]);
  $("#labLink").innerHTML = kv([
    ["BT RX/TX", `${l.rx || 0}/${l.tx || 0}`],
    ["CRC Errors", l.crc || 0],
    ["NACKs", d.nacks ?? 0],
    ["RTT", (l.rtt >= 0 ? l.rtt + " ms" : "--")],
    ["Last Cmd", d.lastCmd || l.lastCmd || "--"]
  ]);
  const cyc = Array.isArray(d.cycles) ? d.cycles : new Array(11).fill(0);
  $("#labCycles").innerHTML = RL.map((r, i) => `<div class="num"><span>${esc(r[2])} (GPIO${r[1]})</span><b>${cyc[i] || 0}</b></div>`).join("");
  $("#labLog").innerHTML = S.log.map(e => `<div class="log-row"><span>${e.ms} ms</span><b>${esc(e.text)}</b></div>`).join("") || `<p class="note">No controller log entries yet.</p>`;
}

function renderCal() {
  const c = S.cal; if (!c) return;
  $("#calSaved").textContent = c.saved ? "Calibrated" : "Not calibrated";
  $("#calDots").innerHTML = CALS.map((x, i) => `<button class="${(c.mask & (1 << (i + 1))) ? "on" : ""}" onclick="call('cal',{op:${i + 1}})">${x[0]}</button>`).join("");
  $("#calNow").innerHTML = `<div class="row"><button class="btn sm go" onclick="call('cal',{op:0})">Start</button><button class="btn sm accent" onclick="call('cal',{op:6})">Calculate</button><button class="btn sm go" onclick="call('cal',{op:7})">Save</button></div><p class="note">${esc(c.error || `Progress: ${c.progress}% · Quality: ${c.quality}%`)}</p>`;
}

function renderEvents() {
  const cnt = $("#homeEventCount");
  if (cnt) cnt.textContent = `${S.log.length} logged`;
  $("#homeEvents").innerHTML = S.log.slice(0, 6).map(e => `<div class="log-row"><span>${esc(e.text)}</span><small style="color:var(--muted)">${e.ms} ms</small></div>`).join("") || `<p class="note">No events yet. Connect or start Simulation Mode in Customize.</p>`;
}
function renderAcks() {
  $("#dAck").innerHTML = S.acks.slice(0, 15).map(a => `<div class="log-row"><span>${esc(a.name)}</span><b style="color:${a.ok ? "var(--go)" : "#FCA5A5"}">${a.ok ? "OK" : esc(a.text)}</b></div>`).join("") || `<p class="note">No command acknowledgements yet.</p>`;
}

function render() {
  const sim = !!S.st.sim, rep = !!S.replay.active;
  const mt = $("#modeText");
  mt.textContent = rep ? "REPLAY" : sim ? "SIM" : online() ? "LIVE" : "OFFLINE";
  mt.className = "mode-text " + (rep ? "replay" : sim ? "sim" : online() ? "live" : "");
  $("#hname").textContent = S.st.name || prefs.appTitle;
  $("#hst").textContent = sim ? "Simulated ESP32" : (S.st.st || "Disconnected");
  $("#hdot").className = "dot " + (online() ? "ok" : (S.st.st === "CONNECTING" ? "warn" : "bad"));
  $("#hact").textContent = online() && !sim ? "Disconnect" : "Connect";

  const sub = $("#homeSub");
  if (sub) sub.textContent = sim ? "ESP32 v2.0 simulator" : (online() ? (S.st.fw || "Connected") : "Offline-first");
  const rbt = $("#rideBikeTitle");
  if (rbt) rbt.textContent = prefs.bikeName;

  $("#nsSvgWrap").innerHTML = NS400Z.render(S.relay.mask, S.sec.locked, prefs.bikeName);

  $$(".lamp").forEach(b => {
    const isOn = (S.relay.mask & bit(b.dataset.relay)) !== 0;
    b.classList.toggle("on", isOn);
    b.querySelector(".badge").textContent = isOn ? "ON" : "OFF";
  });
  $("#ign").classList.toggle("armed", !!S.relay.armed);
  $("#ignNote").textContent = S.relay.armed ? `Armed (${S.relay.armLeft} s)` : "Tap to arm (30 s)";
  $("#lockBtn").textContent = S.sec.locked ? "Unlock Bike" : "Lock Bike";
  $("#patSt").textContent = S.relay.pat ? "Running" : "Stopped";
  $("#sDev").innerHTML = kv([["Name", S.st.name || "--"], ["Address", S.st.addr || "--"], ["Firmware", S.st.fw || "--"]]);

  renderQueuePill();
  renderHomeKpis();
  renderRelayPills();
  renderPidCards();
  renderSecurity();
  renderEvents();
  renderAcks();
}

render();
