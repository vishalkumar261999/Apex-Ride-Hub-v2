"use strict";
/*
 * Browser shim for Android's DXNative JavascriptInterface.
 * Faithfully mirrors the ESP32 RideX v2.0 firmware (config.h, dx_core.cpp,
 * dx_security.cpp, hw_can.cpp) so the web cockpit matches real controller safety
 * limits, relay arbitration, tilt-alarm state machine, and CAN listen-only logic.
 */
(() => {
  const C = (typeof IDS !== "undefined" && IDS.C) || {};
  const RL = (typeof IDS !== "undefined" && IDS.R) || [];
  if (typeof Bike3D !== "undefined" && !window.Bike3D) window.Bike3D = Bike3D;

  const PREF_PREFIX = "dx_pref_";
  const SESSIONS_KEY = "dx_can_sessions_v2";
  const MAX_FRAMES_PER_SESSION = 5000;
  const BITRATES = [125000, 250000, 500000, 1000000];
  const CMD_NAMES = Object.fromEntries(Object.entries(C).map(([k, v]) => [v, k]));

  // Exact ESP32 firmware constants from DeviceX_RideX_v2.0/firmware/DeviceX_RideX/config.h
  const FW = {
    version: "2.0.0-SIM",
    HOLD_LEASE_MS: 500,
    LINK_LOSS_MS: 3500,
    ARM_WINDOW_MS: 30000,
    IGN_COOLDOWN_MS: 1000,
    RELAY_MIN_REST_MS: 80,
    PATTERN_MAX_HZ: 5,
    PATTERN_MAX_RUN_MS: 600000,
    CMD_BURST: 30,
    HAZARD_PERIOD_MS: 450,
    FALL_CUTOFF_DEG: 50,
    AUTO_DETECT_DWELL_MS: 1500
  };

  // Exact ESP32 DXE_* error codes from dx_ids.h
  const DXE_TEXT = {
    1: "Unknown command",
    2: "Invalid payload",
    3: "Not authenticated",
    4: "Blocked: Motorcycle is security locked",
    5: "Blocked: OTA update active",
    6: "Rate limit / relay rest window (80 ms)",
    7: "Conflict with active pattern or horn hold",
    8: "Starter is not armed",
    9: "Not defined",
    10: "Safety cutoff: lean angle exceeds 50 deg",
    11: "Default password must be changed first",
    12: "NVS storage error",
    13: "Calibration unstable",
    14: "Calibration incomplete (capture all 5 poses)",
    15: "Calibration geometry invalid",
    16: "Motion sensor unavailable",
    21: "Starter cooldown active (1 s)",
    22: "Stale sequence",
    23: "CAN transceiver unavailable",
    24: "Hold session ended",
    25: "Turn MAIN and SW off before OTA",
    26: "Horn circuit unverified (silent alarm mode)",
    27: "CAN TX blocked (listen-only enforced)"
  };

  function emit(t, d) {
    if (window.DX && typeof window.DX.on === "function") {
      window.DX.on({ t, d });
    }
  }

  function hexByte(v) {
    return (v & 0xff).toString(16).toUpperCase().padStart(2, "0");
  }

  function hexId(id, ext) {
    return "0x" + (id >>> 0).toString(16).toUpperCase().padStart(ext ? 8 : 3, "0");
  }

  function formatBytes(arr, dlc) {
    const out = [];
    for (let i = 0; i < Math.min(8, dlc); i++) out.push(hexByte(arr[i] || 0));
    return out.join(" ");
  }

  function parseHexBytes(hex) {
    const out = new Array(8).fill(0);
    if (!hex) return out;
    const parts = String(hex).trim().split(/\s+/);
    for (let i = 0; i < Math.min(8, parts.length); i++) {
      const n = parseInt(parts[i], 16);
      if (!Number.isNaN(n)) out[i] = n & 0xff;
    }
    return out;
  }

  function countBits(n) {
    let x = n | 0;
    let c = 0;
    while (x) { c += x & 1; x >>>= 1; }
    return c;
  }

  function wrapDeg(d) {
    let x = d;
    while (x > 180) x -= 360;
    while (x < -180) x += 360;
    return x;
  }

  function downloadFile(filename, content, mime) {
    try {
      const blob = new Blob([content], { type: mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return true;
    } catch (_e) {
      return false;
    }
  }

  // ---------- CanAnalyzer (port of CanAnalyzer.java) ----------
  const analyzer = {
    map: new Map(),
    clear() { this.map.clear(); },
    feed(tsMs, canId, ext, dlc, data) {
      const key = `${ext ? 1 : 0}:${canId}`;
      let st = this.map.get(key);
      if (!st) {
        const lastData = new Array(8).fill(0);
        const minByte = new Array(8).fill(0);
        const maxByte = new Array(8).fill(0);
        for (let i = 0; i < 8; i++) {
          const v = i < data.length ? (data[i] & 0xff) : 0;
          lastData[i] = v;
          minByte[i] = v;
          maxByte[i] = v;
        }
        this.map.set(key, {
          canId,
          extended: !!ext,
          firstSeenMs: tsMs,
          lastSeenMs: tsMs,
          count: 1,
          minIntMs: Infinity,
          maxIntMs: 0,
          avgIntMs: 0,
          dlcMask: 1 << Math.min(8, dlc),
          lastDlc: dlc,
          lastData,
          changedBits: new Array(8).fill(0),
          minByte,
          maxByte,
          changedBytesMask: 0,
          possibleCounter: false,
          counterByte: -1,
          counterHits: 0
        });
        return;
      }
      const dt = tsMs - st.lastSeenMs;
      if (dt >= 0 && st.count > 0) {
        if (dt < st.minIntMs) st.minIntMs = dt;
        if (dt > st.maxIntMs) st.maxIntMs = dt;
        st.avgIntMs = ((st.avgIntMs * (st.count - 1)) + dt) / st.count;
      }
      st.lastSeenMs = tsMs;
      st.count++;
      st.lastDlc = dlc;
      st.dlcMask |= 1 << Math.min(8, dlc);
      for (let i = 0; i < 8; i++) {
        const oldV = st.lastData[i] & 0xff;
        const newV = i < data.length ? (data[i] & 0xff) : 0;
        const diff = oldV ^ newV;
        if (diff !== 0) {
          st.changedBytesMask |= 1 << i;
          st.changedBits[i] |= diff;
          if (((oldV + 1) & 0xff) === newV || ((oldV + 1) & 0x0f) === (newV & 0x0f)) {
            st.counterHits++;
            if (st.counterHits > 5) {
              st.possibleCounter = true;
              st.counterByte = i;
            }
          }
        }
        if (newV < st.minByte[i]) st.minByte[i] = newV;
        if (newV > st.maxByte[i]) st.maxByte[i] = newV;
        st.lastData[i] = newV;
      }
    },
    summaryList() {
      return Array.from(this.map.values())
        .sort((a, b) => a.canId - b.canId)
        .map(st => ({
          id: st.canId,
          hexId: hexId(st.canId, st.extended),
          ext: st.extended,
          count: st.count,
          first: st.firstSeenMs,
          last: st.lastSeenMs,
          fps: st.avgIntMs > 0.1 ? Math.round((1000 / st.avgIntMs) * 10) / 10 : 0,
          minInt: st.minIntMs === Infinity ? 0 : Math.round(st.minIntMs),
          maxInt: Math.round(st.maxIntMs),
          avgInt: Math.round(st.avgIntMs),
          dlc: st.lastDlc,
          dlcVar: countBits(st.dlcMask) > 1,
          chgBytes: st.changedBytesMask,
          counterByte: st.possibleCounter ? st.counterByte : -1,
          hex: formatBytes(st.lastData, st.lastDlc),
          chgBits: st.changedBits.slice(),
          minB: st.minByte.slice(),
          maxB: st.maxByte.slice()
        }));
    }
  };

  // ---------- CAN Recorder (in-memory + localStorage persistence) ----------
  const recorder = {
    sessions: loadSessions(),
    activeId: 0,
    paused: false,
    startedAt: 0,
    dropped: 0,
    nextId: 1,
    init() {
      let maxId = 0;
      for (const s of this.sessions) if (s.id > maxId) maxId = s.id;
      this.nextId = maxId + 1;
    },
    persist() {
      try {
        const compact = this.sessions.map(s => ({
          id: s.id,
          name: s.name,
          condition: s.condition,
          notes: s.notes,
          bitrate: s.bitrate,
          sourceMode: s.sourceMode,
          createdAt: s.createdAt,
          frameCount: s.frames.length,
          frames: s.frames.slice(-400)
        }));
        localStorage.setItem(SESSIONS_KEY, JSON.stringify(compact));
      } catch (_e) {}
    },
    active() {
      return this.activeId ? this.sessions.find(s => s.id === this.activeId) : null;
    },
    start(name, condition, notes, bitrate, sourceMode) {
      this.stop();
      const id = this.nextId++;
      const s = {
        id,
        name: name || "NS400Z Capture",
        condition: condition || "Ignition ON",
        notes: notes || "",
        bitrate: bitrate || 500000,
        sourceMode: sourceMode || "SIMULATED",
        createdAt: Date.now(),
        frames: []
      };
      this.sessions.unshift(s);
      this.activeId = id;
      this.paused = false;
      this.startedAt = Date.now();
      this.dropped = 0;
      this.persist();
      return id;
    },
    pause(p) { this.paused = !!p; },
    stop() {
      if (!this.activeId) return;
      this.activeId = 0;
      this.paused = false;
      this.persist();
    },
    enqueue(ts, id, ext, dlc, data, mode) {
      const s = this.active();
      if (!s || this.paused) return;
      if (s.frames.length >= MAX_FRAMES_PER_SESSION) {
        this.dropped++;
        return;
      }
      s.frames.push({ ts, id, flags: ext ? 1 : 0, dlc, hex: formatBytes(data, dlc), mode });
    },
    stats() {
      const s = this.active();
      let dbBytes = 0;
      try { dbBytes = (localStorage.getItem(SESSIONS_KEY) || "").length; } catch (_e) {}
      if (!s) for (const sess of this.sessions) dbBytes += sess.frames.length * 40;
      return {
        recording: !!s,
        paused: this.paused,
        sourceMode: s ? s.sourceMode : "",
        frameCount: s ? s.frames.length : 0,
        droppedFrames: this.dropped,
        durationMs: s ? Math.max(0, Date.now() - this.startedAt) : 0,
        dbBytes,
        freeBytes: 5 * 1024 * 1024 - Math.min(dbBytes, 5 * 1024 * 1024)
      };
    },
    list() {
      return this.sessions.map(s => ({
        id: s.id,
        name: s.name,
        condition: s.condition,
        notes: s.notes,
        bitrate: s.bitrate,
        sourceMode: s.sourceMode,
        createdAt: s.createdAt,
        frameCount: s.frames.length
      }));
    },
    delete(id) {
      if (this.activeId === id) this.stop();
      this.sessions = this.sessions.filter(s => s.id !== id);
      this.persist();
    },
    export(id, fmt) {
      const s = this.sessions.find(x => x.id === id);
      if (!s) return "";
      const safeName = (s.name || "capture").replace(/[^a-zA-Z0-9_-]+/g, "_");
      if (fmt === "csv") {
        const lines = ["timestamp_ms,can_id,extended,dlc,data_hex,source_mode"];
        for (const f of s.frames) {
          lines.push(`${f.ts},${hexId(f.id, (f.flags & 1) !== 0)},${(f.flags & 1) !== 0},${f.dlc},"${f.hex}",${f.mode || s.sourceMode}`);
        }
        const csv = lines.join("\n");
        downloadFile(`${safeName}_${id}.csv`, csv, "text/csv");
        return csv;
      }
      if (fmt === "bin") {
        const buf = new ArrayBuffer(s.frames.length * 20);
        const dv = new DataView(buf);
        s.frames.forEach((f, idx) => {
          const off = idx * 20;
          dv.setFloat64(off, f.ts, true);
          dv.setUint32(off + 8, f.id >>> 0, true);
          dv.setUint8(off + 12, f.flags & 0xff);
          dv.setUint8(off + 13, f.dlc & 0xff);
          const bytes = parseHexBytes(f.hex);
          for (let i = 0; i < 6; i++) dv.setUint8(off + 14 + i, bytes[i]);
        });
        downloadFile(`${safeName}_${id}.bin`, buf, "application/octet-stream");
        return `Binary exported: ${safeName}_${id}.bin (${buf.byteLength} bytes)`;
      }
      const json = JSON.stringify({
        session: { id: s.id, name: s.name, condition: s.condition, notes: s.notes, bitrate: s.bitrate, sourceMode: s.sourceMode },
        frames: s.frames
      }, null, 2);
      downloadFile(`${safeName}_${id}.json`, json, "application/json");
      return json;
    }
  };

  function loadSessions() {
    try {
      const raw = localStorage.getItem(SESSIONS_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr.map(s => ({ ...s, frames: Array.isArray(s.frames) ? s.frames : [] })) : [];
    } catch (_e) {
      return [];
    }
  }
  recorder.init();

  // ---------- Replay ----------
  let replayTimer = null;
  let replaying = false;

  function stopReplay(sessionId) {
    if (replayTimer) { clearInterval(replayTimer); replayTimer = null; }
    const was = replaying;
    replaying = false;
    if (was) emit("replayState", { active: false, sessionId: sessionId || 0 });
  }

  function startReplay(sessionId) {
    stopReplay(sessionId);
    const s = recorder.sessions.find(x => x.id === sessionId);
    if (!s || !s.frames.length) {
      emit("toast", { text: "No frames in selected session", bad: true });
      return;
    }
    replaying = true;
    analyzer.clear();
    emit("replayState", { active: true, sessionId });
    let offset = 0;
    replayTimer = setInterval(() => {
      if (!replaying || offset >= s.frames.length) {
        stopReplay(sessionId);
        return;
      }
      const slice = s.frames.slice(offset, offset + 25);
      offset += slice.length;
      const ui = slice.map(row => {
        const ext = (row.flags & 1) !== 0;
        const b = parseHexBytes(row.hex);
        analyzer.feed(row.ts, row.id, ext, row.dlc, b);
        return { ts: row.ts, id: row.id, hexId: hexId(row.id, ext), ext, dlc: row.dlc, hex: row.hex, mode: "REPLAY", b };
      });
      emit("canFrames", { mode: "REPLAY", frames: ui });
    }, 150);
  }

  // ---------- ESP32 Firmware-Accurate SimEngine ----------
  const PAT_RELAY = [7, 8, 9, 10, 5, 6]; // L_DRL, R_DRL, L_IND, R_IND, FOG, HB (matches dx_core.cpp)
  const AUTO_ORDER = [2, 1, 0, 3]; // 500k, 250k, 125k, 1M (matches hw_can.cpp)
  const bootTime = Date.now();

  const sim = {
    running: false,
    canRunning: true,
    bitrateIdx: 2,
    autoDetecting: false,
    autoIdx: 0,
    autoAt: 0,
    autoFound: -1,
    locked: false,
    hazard: false,
    hazardAt: 0,
    hazardLit: false,
    armed: false,
    armEndsAt: 0,
    refRoll: 0,
    refPitch: 0,
    roll: 0,
    pitch: 0,
    imuOk: true,
    relayMask: 0,
    relayOffAt: new Array(11).fill(0),
    relayCycles: new Array(11).fill(0),
    ignEndAt: 0,
    hornHoldAt: 0,
    ignHoldAt: 0,
    alarmState: 0, // 0=IDLE, 1=PULSING, 2=COOLDOWN
    alarmRepeats: 0,
    alarmStateAt: 0,
    tiltSince: 0,
    alarmCount: 0,
    rxCount: 0,
    tickPhase: 0,
    activeMode: 0,
    timer: null,
    patActive: false,
    patCfg: { hz: 4, dur: 1000, delay: 3000, mask: 3 },
    patStartAt: 0,
    secCfg: {
      tiltDeg: 5.0,
      debounceMs: 400,
      pulseMs: 300,
      cooldownMs: 10000,
      maxRepeats: 3,
      hornVerified: false
    },
    cal: { saved: false, mask: 0, progress: 0, quality: 0, error: "" },
    rxPkts: 0,
    txPkts: 0,
    nacks: 0,
    lastErr: 0,
    lastCmd: "--",

    setRelayBit(r, on, now) {
      if (r < 0 || r >= 11) return 2;
      const cur = ((this.relayMask >> r) & 1) !== 0;
      if (cur === on) return 0;
      if (on && this.relayOffAt[r] && (now - this.relayOffAt[r] < FW.RELAY_MIN_REST_MS)) {
        return 6; // DXE_RATE_LIMIT (80 ms min rest)
      }
      if (on) {
        this.relayMask |= 1 << r;
        this.relayCycles[r]++;
      } else {
        this.relayMask &= ~(1 << r);
        this.relayOffAt[r] = now;
      }
      return 0;
    },

    allOff(now) {
      this.hornHoldAt = 0;
      this.ignHoldAt = 0;
      this.patActive = false;
      this.hazard = false;
      this.hazardLit = false;
      this.activeMode = 0;
      this.armed = false;
      for (let i = 0; i < 11; i++) {
        if ((this.relayMask >> i) & 1) {
          this.relayMask &= ~(1 << i);
          this.relayOffAt[i] = now;
        }
      }
    },

    start() {
      if (this.running) { this.emitState(); return; }
      this.running = true;
      this.emitState();
      this.emitEvent(1, "[SIM] ESP32 RideX v2.0 firmware simulator online");
      this.emitSecConfig();
      this.emitDiag();
      this.emitCal();
      this.timer = setInterval(() => this.tick(), 50);
    },

    stop() {
      if (this.timer) { clearInterval(this.timer); this.timer = null; }
      this.allOff(Date.now());
      this.running = false;
      emit("state", {
        st: "DISCONNECTED",
        note: "Simulation stopped",
        name: "Apex Ride Hub",
        addr: "",
        uid: "",
        fw: "",
        slot: 1,
        auth: false,
        want: false,
        retry: 0,
        sim: false
      });
    },

    applyLightMode(modeId, now) {
      if (this.patActive) {
        this.patActive = false;
        this.emitEvent(21, "[SIM] Custom pattern stopped for lighting mode");
      }
      this.hazard = false;
      this.hazardLit = false;
      this.activeMode = modeId;
      let ld = false, rd = false, fog = false, hb = false;
      switch (modeId) {
        case C.MODE_12A:      ld = rd = true; break;
        case C.MODE_12B:      ld = rd = fog = true; break;
        case C.MODE_5:        ld = rd = true; this.hazard = true; this.hazardAt = now; break;
        case C.MODE_34:       ld = rd = fog = true; break;
        case C.MODE_SYNC:     ld = rd = fog = hb = true; break;
        case C.MODE_ALTER:    ld = rd = hb = true; break;
        case C.MODE_COMB:     ld = rd = fog = hb = true; break;
        case C.MODE_SOLO_DRL: ld = rd = true; break;
        case C.MODE_SOLO_IND: this.hazard = true; this.hazardAt = now; break;
        case C.MODE_FJ_CUSTOM: ld = rd = fog = true; break;
        default: return 1;
      }
      this.setRelayBit(7, ld, now);
      this.setRelayBit(8, rd, now);
      this.setRelayBit(5, fog, now);
      this.setRelayBit(6, hb, now);
      this.setRelayBit(9, false, now);
      this.setRelayBit(10, false, now);
      return 0;
    },

    startPattern(hz, dur, delay, mask) {
      if (this.locked) { this.emitAck(C.CUSTOM_START, false, DXE_TEXT[4]); return; }
      const safeHz = Math.max(1, Math.min(FW.PATTERN_MAX_HZ, hz || 4));
      const safeDur = Math.max(100, Math.min(10000, dur || 1000));
      const safeDelay = Math.max(0, Math.min(20000, delay ?? 3000));
      const safeMask = mask & 0x3f;
      if (!safeMask) { this.emitAck(C.CUSTOM_START, false, DXE_TEXT[2]); return; }
      this.hazard = false;
      this.hazardLit = false;
      this.patCfg = { hz: safeHz, dur: safeDur, delay: safeDelay, mask: safeMask };
      this.patActive = true;
      this.patStartAt = Date.now();
      this.emitEvent(21, `[SIM] Pattern started (${safeHz} Hz, ${safeDur} ms on / ${safeDelay} ms delay)`);
      this.emitAck(C.CUSTOM_START, true, "");
      this.emitRelay();
    },

    stopPattern(why) {
      if (!this.patActive) return;
      const now = Date.now();
      this.patActive = false;
      for (let i = 0; i < 6; i++) {
        if ((this.patCfg.mask >> i) & 1) this.setRelayBit(PAT_RELAY[i], false, now);
      }
      this.emitEvent(21, why === 2 ? "[SIM] Pattern stopped (10 min relay limit)" : "[SIM] Pattern stopped");
    },

    emitEvent(id, text) {
      emit("event", { id, ms: Date.now() - bootTime, text, old: false });
    },

    emitAck(id, ok, text) {
      if (!ok) this.nacks++;
      emit("cmd", { id, name: CMD_NAMES[id] || `CMD_${id}`, ok, text: text || "" });
    },

    emitState() {
      emit("state", {
        st: "CONNECTED",
        note: "SIMULATED MODE",
        name: "DeviceX-RideX-SIM",
        addr: "SIM:00:00:00",
        uid: "SIM001",
        fw: FW.version,
        slot: 1,
        auth: true,
        want: false,
        retry: 0,
        sim: true
      });
      this.emitRelay();
      this.emitSec();
      this.emitCanStats();
    },

    emitRelay() {
      const armLeft = this.armed ? Math.max(0, Math.ceil((this.armEndsAt - Date.now()) / 1000)) : 0;
      if (this.armed && armLeft === 0) this.armed = false;
      emit("relay", {
        mask: this.relayMask,
        armed: this.armed,
        locked: this.locked,
        pat: this.patActive,
        ota: false,
        mustChange: false,
        hazard: this.hazard,
        patMask: this.patActive ? this.patCfg.mask : this.activeMode,
        armLeft,
        sim: true
      });
    },

    emitSec() {
      const dr = wrapDeg(this.roll - this.refRoll);
      const dp = wrapDeg(this.pitch - this.refPitch);
      const rel = this.locked ? Math.hypot(dr, dp) : 0;
      const prot = !this.locked ? 0 : (this.imuOk ? 1 : 2);
      emit("sec", {
        locked: this.locked,
        prot,
        alarm: this.alarmState,
        refValid: this.locked,
        hornVerified: this.secCfg.hornVerified,
        refRoll: this.refRoll,
        refPitch: this.refPitch,
        relAngle: Math.round(rel * 100) / 100,
        alarmCount: this.alarmCount,
        alarmRepeats: this.alarmRepeats,
        sim: true
      });
    },

    emitSecConfig() {
      emit("secConfig", { ...this.secCfg });
    },

    emitCanStats() {
      const st = this.autoDetecting ? 4 : (this.canRunning ? 1 : 0);
      emit("canStats", {
        state: st,
        bitrate: BITRATES[this.bitrateIdx] || 500000,
        listenOnly: true,
        autoDetect: this.autoFound,
        rxFrames: this.rxCount,
        rxExt: 0,
        rxErr: 0,
        txErr: 0,
        busErr: 0,
        arbLost: 0,
        dropped: 0,
        sim: true
      });
    },

    emitDiag() {
      emit("diag", {
        fw: this.running ? FW.version : "Offline",
        up: Date.now() - bootTime,
        heap: 214016,
        boots: 1,
        i2c: this.running && this.imuOk,
        addr: this.running ? 0x68 : 0,
        who: this.running && this.imuOk ? 0x70 : 0,
        nacks: this.nacks,
        lastErr: this.lastErr,
        lastCmd: this.lastCmd,
        cycles: this.relayCycles.slice()
      });
      emit("link", {
        rx: this.rxPkts,
        tx: this.txPkts,
        crc: 0,
        rtt: this.running ? 14 : -1,
        lastCmd: this.lastCmd
      });
    },

    emitCal() {
      emit("cal", { ...this.cal });
    },

    command(id, isHoldKeepalive = false) {
      if (!this.running) return;
      const now = Date.now();
      this.txPkts++;
      this.rxPkts++;
      this.lastCmd = CMD_NAMES[id] || `CMD_${id}`;

      const plain = id >= C.MAIN_ON && id <= C.R_IND_OFF;
      const rl = Math.floor((id - 1) / 2);
      const on = plain && (id & 1) === 1;
      const isOff = (plain && !on) || id === C.HORN_RELEASE || id === C.ALL_OFF || id === C.CUSTOM_STOP ||
        id === C.HAZARD_OFF || id === C.CAN_STOP || id === C.UNLOCK || id === C.SEC_ALARM_ACK;

      // Exact dx_core.cpp lock arbitration
      if (!isOff && this.locked && id !== C.UNLOCK && id !== C.LOCK && id !== C.SEC_ALARM_ACK &&
          id !== C.SEC_TEST_ALARM && id !== C.CAN_START && id !== C.CAN_STOP &&
          id !== C.CAN_SET_BITRATE && id !== C.CAN_AUTODETECT) {
        this.lastErr = 4;
        this.emitAck(id, false, DXE_TEXT[4]);
        return;
      }

      let err = 0;

      if (plain) {
        if (rl === 2) {
          // Starter relay safety checks from dx_core.cpp
          if (on) {
            if (!isHoldKeepalive && this.ignEndAt && now - this.ignEndAt < FW.IGN_COOLDOWN_MS) err = 21;
            else if (!this.armed) err = 8;
            else if (this.imuOk && Math.hypot(this.roll, this.pitch) > FW.FALL_CUTOFF_DEG) err = 10;
            else {
              this.ignHoldAt = now;
              err = this.setRelayBit(2, true, now);
            }
          } else {
            this.ignHoldAt = 0;
            this.ignEndAt = now;
            err = this.setRelayBit(2, false, now);
          }
        } else {
          // Pattern conflict check
          for (let i = 0; this.patActive && i < 6; i++) {
            if (PAT_RELAY[i] === rl && ((this.patCfg.mask >> i) & 1)) err = 7;
          }
          if (!err) {
            if (this.hazard && (rl === 9 || rl === 10)) { this.hazard = false; this.hazardLit = false; }
            this.activeMode = 0;
            err = this.setRelayBit(rl, on, now);
          }
        }
      } else if (id === C.QUICK_START) {
        err = this.setRelayBit(0, true, now) || this.setRelayBit(1, true, now);
      } else if (id === C.ALL_OFF) {
        this.allOff(now);
      } else if (id === C.HAZARD_ON) {
        if (this.patActive) this.stopPattern(0);
        this.hazard = true;
        this.hazardAt = now;
        this.hazardLit = true;
        this.setRelayBit(9, true, now);
        this.setRelayBit(10, true, now);
      } else if (id === C.HAZARD_OFF) {
        this.hazard = false;
        this.hazardLit = false;
        this.setRelayBit(9, false, now);
        this.setRelayBit(10, false, now);
      } else if (id === C.ARM_START) {
        this.armed = true;
        this.armEndsAt = now + FW.ARM_WINDOW_MS;
        this.emitEvent(22, `[SIM] Starter armed for ${FW.ARM_WINDOW_MS / 1000} s`);
      } else if (id === C.HORN_PRESS) {
        this.hornHoldAt = now;
        // GND closes first, +12V second (firmware sequencing)
        err = this.setRelayBit(3, true, now) || this.setRelayBit(4, true, now);
      } else if (id === C.HORN_RELEASE) {
        this.hornHoldAt = 0;
        // +12V opens first, GND second
        this.setRelayBit(4, false, now);
        this.setRelayBit(3, false, now);
      } else if (id === C.LOCK) {
        if (!this.imuOk) {
          this.lastErr = 16;
          this.emitAck(id, false, DXE_TEXT[16]);
          return;
        }
        this.allOff(now);
        this.locked = true;
        this.refRoll = this.roll;
        this.refPitch = this.pitch;
        this.alarmState = 0;
        this.alarmRepeats = 0;
        this.tiltSince = 0;
        this.emitEvent(22, `[SIM] Locked (ref ${this.refRoll.toFixed(1)}° / ${this.refPitch.toFixed(1)}°)`);
      } else if (id === C.UNLOCK) {
        this.locked = false;
        this.alarmState = 0;
        this.alarmRepeats = 0;
        this.tiltSince = 0;
        this.setRelayBit(4, false, now);
        this.setRelayBit(3, false, now);
        this.emitEvent(23, "[SIM] Unlocked");
      } else if (id === C.SEC_ALARM_ACK) {
        this.alarmState = 0;
        this.alarmRepeats = 0;
        this.tiltSince = 0;
        this.setRelayBit(4, false, now);
        this.setRelayBit(3, false, now);
        this.emitEvent(23, "[SIM] Security alarm acknowledged");
      } else if (id === C.SEC_TEST_ALARM) {
        if (!this.locked) {
          err = 4;
          this.emitAck(id, false, "Lock motorcycle first to test alarm");
          return;
        }
        this.alarmCount++;
        this.alarmStateAt = now;
        if (this.secCfg.hornVerified) {
          this.alarmState = 1;
          this.alarmRepeats = 1;
          this.setRelayBit(3, true, now);
          this.setRelayBit(4, true, now);
          this.emitEvent(28, "[SIM] Test alarm pulsing horn");
        } else {
          this.alarmState = 2;
          this.emitEvent(28, "[SIM] Test alarm (silent — horn unverified)");
        }
      } else if (id === C.CAN_START) {
        this.autoDetecting = false;
        this.canRunning = true;
        this.emitEvent(31, `[SIM] CAN listen-only started (${BITRATES[this.bitrateIdx] / 1000} kbps)`);
      } else if (id === C.CAN_STOP) {
        this.autoDetecting = false;
        this.canRunning = false;
        this.emitEvent(32, "[SIM] CAN stopped");
      } else if (id === C.CAN_AUTODETECT) {
        this.canRunning = true;
        this.autoDetecting = true;
        this.autoIdx = 0;
        this.autoFound = -1;
        this.autoAt = now;
        this.bitrateIdx = AUTO_ORDER[0];
        this.emitEvent(31, "[SIM] Auto-detecting CAN bitrate (listen-only)...");
      } else if (id === C.CUSTOM_STOP) {
        this.stopPattern(0);
      } else if (id >= C.MODE_12A && id <= C.MODE_FJ_CUSTOM) {
        err = this.applyLightMode(id, now);
      } else {
        err = 1;
      }

      if (err) {
        this.lastErr = err;
        this.emitAck(id, false, DXE_TEXT[err] || `Error ${err}`);
      } else {
        this.emitAck(id, true, "");
      }
      this.emitRelay();
      this.emitSec();
      this.emitCanStats();
    },

    tick() {
      if (!this.running) return;
      this.tickPhase++;
      const now = Date.now();
      this.rxPkts++;

      // Hold lease safety cutoff (500 ms) from dx_core.cpp
      if (this.ignHoldAt && now - this.ignHoldAt > FW.HOLD_LEASE_MS) {
        this.ignHoldAt = 0;
        this.ignEndAt = now;
        this.setRelayBit(2, false, now);
        this.emitEvent(7, "[SIM] Starter hold lease timeout (500 ms)");
        this.emitRelay();
      }
      if (this.hornHoldAt && now - this.hornHoldAt > FW.HOLD_LEASE_MS) {
        this.hornHoldAt = 0;
        this.setRelayBit(4, false, now);
        this.setRelayBit(3, false, now);
        this.emitEvent(8, "[SIM] Horn hold lease timeout (500 ms)");
        this.emitRelay();
      }

      // Starter arm window expiry (30 s)
      if (this.armed && now >= this.armEndsAt) {
        this.armed = false;
        this.setRelayBit(2, false, now);
        this.emitRelay();
      }

      // Hazard flasher tick (450 ms period) from dx_core.cpp::hazardTick
      if (this.hazard) {
        const lit = Math.floor((now - this.hazardAt) / FW.HAZARD_PERIOD_MS) % 2 === 0;
        if (lit !== this.hazardLit) {
          this.hazardLit = lit;
          this.setRelayBit(9, lit, now);
          this.setRelayBit(10, lit, now);
          this.emitRelay();
        }
      }

      // Custom pattern tick matching dx_core.cpp::patternTick
      if (this.patActive) {
        const elapsed = now - this.patStartAt;
        if (elapsed > FW.PATTERN_MAX_RUN_MS) {
          this.stopPattern(2);
          this.emitRelay();
        } else {
          const cycle = this.patCfg.dur + this.patCfg.delay;
          const t = elapsed % cycle;
          const lit = t < this.patCfg.dur && (Math.floor((t * this.patCfg.hz * 2) / 1000) % 2 === 0);
          let changed = false;
          for (let i = 0; i < 6; i++) {
            if ((this.patCfg.mask >> i) & 1) {
              const prev = ((this.relayMask >> PAT_RELAY[i]) & 1) !== 0;
              if (prev !== lit) { this.setRelayBit(PAT_RELAY[i], lit, now); changed = true; }
            }
          }
          if (changed) this.emitRelay();
        }
      }

      // CAN auto-detect tick matching hw_can.cpp
      if (this.autoDetecting && now - this.autoAt >= FW.AUTO_DETECT_DWELL_MS) {
        this.autoFound = this.bitrateIdx;
        this.autoDetecting = false;
        this.emitEvent(31, `[SIM] Confirmed ${BITRATES[this.autoFound] / 1000} kbps (listen-only)`);
        this.emitCanStats();
      }

      // SecurityManager::tick() state machine (debounce -> pulse -> cooldown -> repeat)
      if (this.locked && this.imuOk) {
        const dr = wrapDeg(this.roll - this.refRoll);
        const dp = wrapDeg(this.pitch - this.refPitch);
        const rel = Math.hypot(dr, dp);
        const over = rel >= this.secCfg.tiltDeg;

        if (over) {
          if (!this.tiltSince) this.tiltSince = now;
        } else {
          this.tiltSince = 0;
        }

        if (this.alarmState === 0) {
          if (this.tiltSince && (now - this.tiltSince) >= this.secCfg.debounceMs) {
            this.alarmCount++;
            this.alarmStateAt = now;
            if (this.secCfg.hornVerified && this.secCfg.maxRepeats > 0) {
              this.alarmState = 1;
              this.alarmRepeats = 1;
              this.setRelayBit(3, true, now);
              this.setRelayBit(4, true, now);
              this.emitEvent(28, `[SIM] Tilt alarm pulsing horn (${rel.toFixed(1)}°)`);
            } else {
              this.alarmState = 2;
              this.alarmRepeats = this.secCfg.maxRepeats;
              this.emitEvent(28, `[SIM] Tilt alarm triggered — silent cooldown (${rel.toFixed(1)}°)`);
            }
            this.emitSec();
            this.emitRelay();
          }
        } else if (this.alarmState === 1) {
          if (!this.secCfg.hornVerified || (now - this.alarmStateAt) >= this.secCfg.pulseMs) {
            this.setRelayBit(4, false, now);
            this.setRelayBit(3, false, now);
            this.alarmState = 2;
            this.alarmStateAt = now;
            this.emitSec();
            this.emitRelay();
          }
        } else if (this.alarmState === 2) {
          if ((now - this.alarmStateAt) >= this.secCfg.cooldownMs) {
            if (over && this.secCfg.hornVerified && this.alarmRepeats < this.secCfg.maxRepeats) {
              this.alarmRepeats++;
              this.alarmState = 1;
              this.alarmStateAt = now;
              this.setRelayBit(3, true, now);
              this.setRelayBit(4, true, now);
              this.emitEvent(28, `[SIM] Tilt alarm repeat #${this.alarmRepeats}`);
            } else {
              this.alarmState = 0;
              this.alarmRepeats = 0;
              this.tiltSince = 0;
            }
            this.emitSec();
            this.emitRelay();
          }
        }
      }

      // Emit IMU telemetry at 5 Hz (every 200 ms)
      if (this.tickPhase % 4 === 0) {
        const vib = 0.03 + 0.01 * Math.sin(this.tickPhase * 0.25);
        emit("telem", {
          seq: this.tickPhase / 4,
          ms: now - bootTime,
          valid: this.imuOk ? 0 : 4,
          flags: Math.hypot(this.roll, this.pitch) > FW.FALL_CUTOFF_DEG ? 1 : 0,
          roll: this.roll,
          pitch: this.pitch,
          total: Math.hypot(this.roll, this.pitch),
          ax: 0.01, ay: 0, az: 1,
          gx: 0.1, gy: -0.1, gz: 0,
          lon: 0.02 * Math.sin(this.tickPhase * 0.07),
          lat: 0.01 * Math.cos(this.tickPhase * 0.06),
          vib,
          temp: 32.5 + 0.3 * Math.sin(this.tickPhase * 0.03),
          peak: 1.05,
          sim: true
        });
      }

      // Periodic status sync every 1 s (matches dx_core.cpp)
      if (this.tickPhase % 20 === 0) {
        this.emitSec();
        this.emitCanStats();
        if (this.armed) this.emitRelay();
      }

      // Simulated CAN batch every 100 ms (FICTIONAL TEST DATASET)
      if (this.canRunning && !replaying && this.tickPhase % 2 === 0) {
        const p = this.tickPhase / 2;
        const rpm = Math.round(1450 + 350 * Math.sin(p * 0.15));
        const spd = Math.round(Math.max(0, 38 + 18 * Math.sin(p * 0.08)));
        const ctr = p & 0x0f;
        const frames = [
          makeSimFrame(now - bootTime, 0x110, [(rpm >> 8) & 0xff, rpm & 0xff, (p * 3) & 0x7f, ctr, 0, 0, 0, (ctr ^ 0xa5) & 0xff]),
          makeSimFrame(now - bootTime, 0x220, [spd, 0, 0, 0, this.relayMask & 0xff, (this.relayMask >> 8) & 0xff, ctr, 0])
        ];
        if (p % 5 === 0) {
          frames.push(makeSimFrame(now - bootTime, 0x330, [78 + (p % 5), 65, 128, 0, 0, 0, 0, 0]));
        }
        this.rxCount += frames.length;
        for (const f of frames) {
          analyzer.feed(f.ts, f.id, f.ext, f.dlc, f.b);
          recorder.enqueue(f.ts, f.id, f.ext, f.dlc, f.b, "SIMULATED");
        }
        emit("canFrames", { mode: "SIMULATED", frames });
      }
    }
  };

  function makeSimFrame(ts, id, b) {
    return {
      ts,
      id,
      hexId: hexId(id, false),
      ext: false,
      dlc: 8,
      hex: formatBytes(b, 8),
      mode: "SIMULATED",
      b
    };
  }

  function handleCal(op) {
    if (op === 0) {
      sim.cal = { saved: false, mask: 0, progress: 10, quality: 0, error: "Hold bike upright and tap Upright." };
    } else if (op >= 1 && op <= 5) {
      const mask = sim.cal.mask | (1 << op);
      const done = countBits(mask & 0x3e);
      sim.cal = { saved: false, mask, progress: done * 20, quality: done === 5 ? 96 : done * 18, error: "" };
    } else if (op === 6) {
      const done = countBits(sim.cal.mask & 0x3e);
      sim.cal.error = done < 5 ? DXE_TEXT[14] : "Calibration matrix ready (96% quality).";
      sim.cal.progress = done * 20;
      sim.cal.quality = done === 5 ? 96 : done * 18;
    } else if (op === 7) {
      sim.cal.saved = true;
      sim.cal.error = "Calibration saved (SIMULATED).";
      sim.emitEvent(16, "[SIM] Calibration saved");
    } else if (op === 8) {
      sim.cal = { saved: false, mask: 0, progress: 0, quality: 0, error: "Calibration reset." };
    }
    sim.emitCal();
  }

  function pickFirmwareFile() {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".bin";
    input.onchange = () => {
      const f = input.files && input.files[0];
      if (!f) return;
      emit("otaFile", { version: f.name, size: f.size });
      emit("ota", { phase: "ready", pct: 0, text: `Selected ${f.name} (${f.size} B). Real flashing requires the Android APK + Bluetooth SPP.` });
    };
    input.click();
  }

  window.DXNative = {
    call(method, jsonStr) {
      let a = {};
      try { a = jsonStr ? JSON.parse(jsonStr) : {}; } catch (_e) {}

      switch (method) {
        case "get": {
          try { return localStorage.getItem(PREF_PREFIX + a.k) || ""; } catch (_e) { return ""; }
        }
        case "set": {
          try { localStorage.setItem(PREF_PREFIX + a.k, String(a.v ?? "")); } catch (_e) {}
          return "";
        }
        case "info":
          return "2.1.0";
        case "simStart":
          sim.start();
          return "";
        case "simStop":
          sim.stop();
          return "";
        case "simTilt":
          sim.roll = Number(a.roll) || 0;
          sim.pitch = Number(a.pitch) || 0;
          sim.emitSec();
          return "";
        case "simImu":
          sim.imuOk = !!a.ok;
          sim.emitSec();
          sim.emitDiag();
          return "";
        case "cmd":
          if (sim.running) sim.command(Number(a.id), false);
          else emit("toast", { text: "Connect or start Simulation Mode first", bad: true });
          return "";
        case "hold":
          if (sim.running) sim.command(Number(a.id), true);
          return "";
        case "pattern":
          if (sim.running) sim.startPattern(Number(a.hz), Number(a.dur), Number(a.delay), Number(a.mask));
          else emit("toast", { text: "Connect or start Simulation Mode first", bad: true });
          return "";
        case "secConfig":
          sim.secCfg = {
            tiltDeg: Math.max(2, Math.min(45, Number(a.tiltDeg) || 5.0)),
            debounceMs: Math.max(100, Math.min(5000, Number(a.debounceMs) || 400)),
            pulseMs: Math.max(100, Math.min(2000, Number(a.pulseMs) || 300)),
            cooldownMs: Math.max(2000, Math.min(30000, Number(a.cooldownMs) || 10000)),
            maxRepeats: Math.max(0, Math.min(10, Number(a.maxRepeats) ?? 3)),
            hornVerified: !!a.hornVerified
          };
          sim.emitSecConfig();
          sim.emitSec();
          return "";
        case "canStart":
          if (typeof a.br === "number" && BITRATES[a.br]) sim.bitrateIdx = a.br;
          sim.command(C.CAN_START);
          return "";
        case "canStop":
          sim.command(C.CAN_STOP);
          return "";
        case "canBitrate":
          if (typeof a.br === "number" && BITRATES[a.br]) sim.bitrateIdx = a.br;
          sim.emitCanStats();
          return "";
        case "canAutoDetect":
          sim.command(C.CAN_AUTODETECT);
          return "";
        case "canClearStats":
          analyzer.clear();
          sim.rxCount = 0;
          sim.emitCanStats();
          return "ok";
        case "canSummary":
          return JSON.stringify({ ids: analyzer.summaryList() });
        case "recStart": {
          const mode = sim.running ? "SIMULATED" : "LIVE";
          const sid = recorder.start(a.name, a.condition, a.notes, a.bitrate || BITRATES[sim.bitrateIdx], mode);
          return JSON.stringify({ sessionId: sid });
        }
        case "recPause":
          recorder.pause(!!a.paused);
          return "";
        case "recStop":
          recorder.stop();
          return "";
        case "recStats":
          return JSON.stringify(recorder.stats());
        case "recSessions":
          return JSON.stringify({ sessions: recorder.list() });
        case "recDelete":
          recorder.delete(Number(a.sessionId));
          return "";
        case "recExport":
          recorder.export(Number(a.sessionId), String(a.format || "json"));
          return "";
        case "replayStart":
          startReplay(Number(a.sessionId));
          return "";
        case "replayStop":
          stopReplay();
          return "";
        case "diag":
          sim.emitDiag();
          return "";
        case "cal":
          handleCal(Number(a.op));
          return "";
        case "bt":
          emit("found", { addr: "SIM:00:00:00", name: "DeviceX-RideX-SIM (Web Simulator)", paired: true, rssi: -35 });
          emit("toast", { text: "Browser preview has no Bluetooth SPP — select the simulator", bad: false });
          return "";
        case "connect":
          if (a.addr === "SIM:00:00:00") sim.start();
          else emit("toast", { text: "Direct Bluetooth SPP requires the Android APK", bad: true });
          return "";
        case "disconnect":
        case "logout":
          sim.stop();
          return "";
        case "setName":
          emit("toast", { text: "Device rename requires a live Bluetooth controller", bad: true });
          return "";
        case "setPassword":
          emit("toast", { text: "Password change requires a live Bluetooth controller", bad: true });
          return "";
        case "otaPick":
          pickFirmwareFile();
          return "";
        case "otaStart":
          emit("ota", { phase: "failed", pct: 0, text: "OTA flashing requires a live Bluetooth SPP connection to the ESP32." });
          return "";
        case "share": {
          const text = String(a.text || "");
          const title = String(a.title || "devicex-export").replace(/[^a-zA-Z0-9_-]+/g, "_");
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).catch(() => {});
          }
          downloadFile(`${title}.txt`, text, "text/plain");
          emit("toast", { text: "Exported file and copied to clipboard", bad: false });
          return "";
        }
        default:
          return "";
      }
    }
  };

  setTimeout(() => {
    sim.emitSecConfig();
    sim.emitDiag();
    sim.emitCal();
  }, 0);
})();
