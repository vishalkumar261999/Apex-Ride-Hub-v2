"use strict";
/*
 * Compact side-by-side transparent PNG Bajaj Pulsar NS400Z showcase
 * with live SVG light overlays mapped directly to the ESP32 relay bitmask.
 * Uses relative PNG paths so both the Express web server and Android WebView resolve identically.
 */
const NS400Z = {
  render(mask, locked, bikeName = "Pulsar NS400Z") {
    const on = b => (mask & (1 << b)) !== 0;
    const mainOn = on(0) && on(1);
    const fog = on(5), hb = on(6), ld = on(7), rd = on(8), li = on(9), ri = on(10);

    const activeLights = [
      ld ? "L-DRL" : null,
      rd ? "R-DRL" : null,
      hb ? "HB" : null,
      fog ? "FOG" : null,
      (li && ri) ? "HAZARD" : li ? "L-IND" : ri ? "R-IND" : null
    ].filter(Boolean);

    return `
<div class="ns-stage">
  <div class="ns-slot ns-side-slot">
    <div class="ns-cutout ns-side-cutout">
      <img
        class="ns-png ns-png-side"
        src="ns400z_side.png"
        alt="Bajaj Pulsar NS400Z side profile"
        draggable="false"
        referrerpolicy="no-referrer"
      />
      <svg class="ns-overlay" viewBox="0 0 755 501" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <defs>
          <linearGradient id="nsHbBeam" x1="0" y1="0.5" x2="1" y2="0.5">
            <stop offset="0%" stop-color="rgba(186,230,253,0.75)"/>
            <stop offset="40%" stop-color="rgba(96,165,250,0.28)"/>
            <stop offset="100%" stop-color="rgba(56,189,248,0)"/>
          </linearGradient>
          <linearGradient id="nsFogBeam" x1="0" y1="0.5" x2="1" y2="0.5">
            <stop offset="0%" stop-color="rgba(253,224,71,0.72)"/>
            <stop offset="42%" stop-color="rgba(245,158,11,0.26)"/>
            <stop offset="100%" stop-color="rgba(245,158,11,0)"/>
          </linearGradient>
          <radialGradient id="nsWhiteGlow">
            <stop offset="0%" stop-color="rgba(255,255,255,0.95)"/>
            <stop offset="45%" stop-color="rgba(186,230,253,0.52)"/>
            <stop offset="100%" stop-color="rgba(56,189,248,0)"/>
          </radialGradient>
          <radialGradient id="nsAmberGlow">
            <stop offset="0%" stop-color="rgba(254,240,138,0.95)"/>
            <stop offset="45%" stop-color="rgba(245,158,11,0.5)"/>
            <stop offset="100%" stop-color="rgba(245,158,11,0)"/>
          </radialGradient>
          <radialGradient id="nsIndGlow">
            <stop offset="0%" stop-color="rgba(134,239,172,0.98)"/>
            <stop offset="45%" stop-color="rgba(34,197,94,0.58)"/>
            <stop offset="100%" stop-color="rgba(34,197,94,0)"/>
          </radialGradient>
          <radialGradient id="nsTailGlow">
            <stop offset="0%" stop-color="rgba(255,110,130,0.95)"/>
            <stop offset="50%" stop-color="rgba(239,68,68,0.45)"/>
            <stop offset="100%" stop-color="rgba(239,68,68,0)"/>
          </radialGradient>
        </defs>

        ${hb ? `
          <polygon points="592,148 755,82 755,260 594,186" fill="url(#nsHbBeam)"/>
          <circle cx="592" cy="166" r="28" fill="url(#nsWhiteGlow)"/>
        ` : ""}

        ${fog ? `
          <polygon points="520,232 755,208 755,340 520,260" fill="url(#nsFogBeam)"/>
          <circle cx="518" cy="245" r="24" fill="url(#nsAmberGlow)"/>
        ` : ""}

        ${(ld || rd) ? `
          <path d="M578,136 Q590,158 594,184" fill="none" stroke="rgba(248,250,252,0.92)" stroke-width="3.6" stroke-linecap="round"/>
          <circle cx="589" cy="160" r="18" fill="url(#nsWhiteGlow)" opacity="0.58"/>
        ` : ""}

        ${mainOn ? `
          <ellipse cx="102" cy="141" rx="26" ry="12" fill="url(#nsTailGlow)"/>
        ` : ""}

        ${(li || ri) ? `
          <g class="dx-blink">
            <circle cx="586" cy="169" r="18" fill="url(#nsIndGlow)"/>
            <circle cx="37" cy="191" r="18" fill="url(#nsIndGlow)"/>
          </g>
        ` : ""}
      </svg>
    </div>
    <div class="ns-meta">
      <span class="ns-model">${String(bikeName || "Pulsar NS400Z").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]))}</span>
      <span class="ns-sep" aria-hidden="true">·</span>
      <span class="ns-state${locked ? " is-lock" : mainOn ? " is-on" : ""}">${locked ? "Security Locked" : mainOn ? "Ignition On" : "Standby"}</span>
      ${activeLights.length ? `<span class="ns-sep" aria-hidden="true">·</span><span class="ns-lights-text">${activeLights.join(" / ")}</span>` : ""}
    </div>
  </div>

  <div class="ns-slot ns-front-slot">
    <div class="ns-cutout ns-front-cutout">
      <img
        class="ns-png ns-png-front"
        src="ns400z_front.png"
        alt="Bajaj Pulsar NS400Z front view"
        draggable="false"
        referrerpolicy="no-referrer"
      />
      <svg class="ns-overlay" viewBox="0 0 383 585" preserveAspectRatio="xMidYMid meet" aria-hidden="true">
        <defs>
          <radialGradient id="nfHb">
            <stop offset="0%" stop-color="rgba(255,255,255,1)"/>
            <stop offset="35%" stop-color="rgba(147,197,253,0.75)"/>
            <stop offset="100%" stop-color="rgba(56,189,248,0)"/>
          </radialGradient>
          <radialGradient id="nfFog">
            <stop offset="0%" stop-color="rgba(254,249,195,0.98)"/>
            <stop offset="40%" stop-color="rgba(245,158,11,0.7)"/>
            <stop offset="100%" stop-color="rgba(245,158,11,0)"/>
          </radialGradient>
          <radialGradient id="nfInd">
            <stop offset="0%" stop-color="rgba(187,247,208,1)"/>
            <stop offset="45%" stop-color="rgba(34,197,94,0.72)"/>
            <stop offset="100%" stop-color="rgba(34,197,94,0)"/>
          </radialGradient>
          <filter id="nfGlow" x="-45%" y="-45%" width="190%" height="190%">
            <feGaussianBlur stdDeviation="3" result="b"/>
            <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
          </filter>
        </defs>

        ${ld ? `
          <g filter="url(#nfGlow)">
            <polyline points="148,176 168,187 156,199 170,228" fill="none" stroke="#ffffff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
          </g>
        ` : ""}
        ${rd ? `
          <g filter="url(#nfGlow)">
            <polyline points="235,176 215,187 227,199 213,228" fill="none" stroke="#ffffff" stroke-width="4.2" stroke-linecap="round" stroke-linejoin="round"/>
          </g>
        ` : ""}

        ${hb ? `
          <circle cx="192" cy="212" r="36" fill="url(#nfHb)"/>
          <circle cx="192" cy="212" r="9" fill="#ffffff"/>
        ` : ""}

        ${li ? `
          <g class="dx-blink">
            <ellipse cx="119" cy="150" rx="22" ry="13" fill="url(#nfInd)"/>
            <rect x="107" y="147" width="22" height="5" rx="2.5" fill="#86efac"/>
          </g>
        ` : ""}
        ${ri ? `
          <g class="dx-blink">
            <ellipse cx="260" cy="151" rx="22" ry="13" fill="url(#nfInd)"/>
            <rect x="249" y="148" width="22" height="5" rx="2.5" fill="#86efac"/>
          </g>
        ` : ""}

        ${fog ? `
          <circle cx="103" cy="325" r="28" fill="url(#nfFog)"/>
          <circle cx="280" cy="327" r="28" fill="url(#nfFog)"/>
          <circle cx="103" cy="325" r="7" fill="#fef08a"/>
          <circle cx="280" cy="327" r="7" fill="#fef08a"/>
        ` : ""}
      </svg>
    </div>
    <div class="ns-front-readout">
      <span class="${ld ? "is-drl" : ""}">L-DRL</span>
      <span class="ns-sep">·</span>
      <span class="${hb ? "is-hb" : ""}">HB</span>
      <span class="ns-sep">·</span>
      <span class="${fog ? "is-fog" : ""}">FOG</span>
      <span class="ns-sep">·</span>
      <span class="${rd ? "is-drl" : ""}">R-DRL</span>
    </div>
  </div>
</div>`;
  }
};
