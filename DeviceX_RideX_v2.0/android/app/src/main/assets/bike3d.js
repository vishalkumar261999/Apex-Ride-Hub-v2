"use strict";
/*
 * Apex Ride Hub / Shadow Drive — Showroom Offline Three.js GLB 3D Viewer (Bike3D)
 * Loads bundled `MotorBike_opt.glb` (4.6 MB, pure glTF v2, zero CDN).
 * Maps ESP32 RideX v2.0 relay bitmask directly onto the GLB's named materials:
 *   - farol         -> headlight/DRL emissive glow + SpotLight beam cone
 *   - luzes_de_tras -> tail/brake emissive red glow when MAIN+SW active
 *   - PAINEL        -> subtle sky-blue instrument cluster glow on ignition
 * Fixes:
 *   - Separate IMU roll/pitch targets from camera orbit yaw/pitch/dist targets.
 *   - Loads GLB via XMLHttpRequest ArrayBuffer + loader.parse() so it works
 *     both under https://appassets.local/ and file:// WebViews.
 *   - Uses a fresh 2D fallback canvas if WebGL fails (never calls getContext("2d")
 *     on a WebGL canvas).
 */
const Bike3D = (() => {
  const DEG = Math.PI / 180;
  const PRESETS = {
    hero:  { label: "3/4",   yaw: 0.68,  pitch: 0.24, dist: 3.15 },
    side:  { label: "Side",  yaw: 0.0,   pitch: 0.12, dist: 3.25 },
    front: { label: "Front", yaw: 1.57,  pitch: 0.16, dist: 2.85 },
    rear:  { label: "Rear",  yaw: -1.57, pitch: 0.22, dist: 2.95 },
    top:   { label: "Top",   yaw: 0.55,  pitch: 1.12, dist: 3.65 }
  };

  const st = {
    mode: "init", // "init" | "webgl" | "fallback"
    loaded: false,
    loadStatus: "Loading 3D…",
    canvas: null,
    fallbackCanvas: null,
    renderer: null,
    scene: null,
    camera: null,
    pivot: null,
    model: null,
    ringMat: null,
    alertRing: null,
    headLight: null,
    fogLight: null,
    indLeft: null,
    indRight: null,
    tailLight: null,
    mats: { farol: [], tail: [], painel: [] },
    // IMU attitude state (separate from camera!)
    curRoll: 0, curPitch: 0,
    imuGoalRoll: 0, imuGoalPitch: 0,
    // Camera orbit state
    orbitYaw: PRESETS.hero.yaw, orbitPitch: PRESETS.hero.pitch, orbitDist: PRESETS.hero.dist,
    camGoalYaw: PRESETS.hero.yaw, camGoalPitch: PRESETS.hero.pitch, camGoalDist: PRESETS.hero.dist,
    preset: "hero",
    lightMask: 0,
    dim: false,
    fall: false,
    impact: false,
    dragging: false,
    lastX: 0, lastY: 0,
    pinchDist: 0,
    pointers: new Map(),
    raf: 0,
    frontImg: null
  };

  function setHud(txt) {
    if (!st.canvas || !st.canvas.parentElement) return;
    const hud = st.canvas.parentElement.querySelector(".bike3d-hud span");
    if (hud) hud.textContent = txt;
  }

  function updateDockUI() {
    if (!st.canvas || !st.canvas.parentElement) return;
    const dock = st.canvas.parentElement.querySelector(".bike3d-dock");
    if (!dock) return;
    dock.querySelectorAll("button[data-preset]").forEach(b => {
      b.classList.toggle("on", b.dataset.preset === st.preset);
    });
  }

  function setPreset(name) {
    const p = PRESETS[name];
    if (!p) return;
    st.preset = name;
    st.camGoalYaw = p.yaw;
    st.camGoalPitch = p.pitch;
    st.camGoalDist = p.dist;
    updateDockUI();
  }

  function bindInput(cv) {
    if (cv.__dxBound) return;
    cv.__dxBound = true;

    cv.addEventListener("pointerdown", e => {
      st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (st.pointers.size === 1) {
        st.dragging = true;
        st.lastX = e.clientX;
        st.lastY = e.clientY;
      } else if (st.pointers.size === 2) {
        const pts = Array.from(st.pointers.values());
        st.pinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      }
      try { cv.setPointerCapture(e.pointerId); } catch (_) {}
    });

    cv.addEventListener("pointermove", e => {
      if (!st.pointers.has(e.pointerId)) return;
      st.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (st.pointers.size === 2) {
        const pts = Array.from(st.pointers.values());
        const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
        if (st.pinchDist > 0) {
          st.camGoalDist = Math.max(1.75, Math.min(5.6, st.camGoalDist * (st.pinchDist / d)));
        }
        st.pinchDist = d;
        return;
      }

      if (!st.dragging) return;
      const dx = e.clientX - st.lastX;
      const dy = e.clientY - st.lastY;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
      st.camGoalYaw -= dx * 0.0095;
      st.camGoalPitch = Math.max(0.05, Math.min(1.42, st.camGoalPitch + dy * 0.0075));
      st.preset = "custom";
      updateDockUI();
    });

    const up = e => {
      st.pointers.delete(e.pointerId);
      if (st.pointers.size < 2) st.pinchDist = 0;
      if (st.pointers.size === 0) st.dragging = false;
    };
    cv.addEventListener("pointerup", up);
    cv.addEventListener("pointercancel", up);

    cv.addEventListener("wheel", e => {
      e.preventDefault();
      st.camGoalDist = Math.max(1.75, Math.min(5.6, st.camGoalDist + e.deltaY * 0.0022));
    }, { passive: false });
  }

  function applyThemeLights() {
    if (!st.scene) return;
    const isLight = document.body.classList.contains("light") || document.body.dataset.theme === "light";
    st.scene.background = null;
    if (st.ringMat) {
      st.ringMat.color.setHex(isLight ? 0x0066b1 : 0x4da3ff);
      st.ringMat.opacity = isLight ? 0.28 : 0.34;
    }
  }

  function updateRelayLights() {
    const on = b => (st.lightMask & (1 << b)) !== 0;
    const ignOn = on(0) && on(1);
    const fogOn = on(5);
    const hbOn = on(6);
    const drlOn = on(7) || on(8);
    const lInd = on(9);
    const rInd = on(10);
    const blink = (Math.floor(Date.now() / 450) % 2) === 0;

    for (const m of st.mats.farol) {
      if (m.emissive) {
        if (hbOn) { m.emissive.setHex(0xdbeafe); m.emissiveIntensity = 2.6; }
        else if (drlOn) { m.emissive.setHex(0xf1f5f9); m.emissiveIntensity = 1.25; }
        else { m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
      }
    }
    for (const m of st.mats.tail) {
      if (m.emissive) {
        if (ignOn) { m.emissive.setHex(0xe32119); m.emissiveIntensity = 2.1; }
        else { m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
      }
    }
    for (const m of st.mats.painel) {
      if (m.emissive) {
        if (ignOn) { m.emissive.setHex(0x4da3ff); m.emissiveIntensity = 0.85; }
        else { m.emissive.setHex(0x000000); m.emissiveIntensity = 0; }
      }
    }

    if (st.headLight) st.headLight.intensity = hbOn ? 6.5 : drlOn ? 2.2 : 0;
    if (st.fogLight) st.fogLight.intensity = fogOn ? 4.2 : 0;
    if (st.tailLight) st.tailLight.intensity = ignOn ? 2.4 : 0;
    if (st.indLeft) st.indLeft.intensity = (lInd && blink) ? 3.4 : 0;
    if (st.indRight) st.indRight.intensity = (rInd && blink) ? 3.4 : 0;

    if (st.alertRing) {
      if (st.fall) {
        st.alertRing.visible = true;
        st.alertRing.material.color.setHex(0xe32119);
        st.alertRing.material.opacity = 0.55 + 0.35 * Math.sin(Date.now() / 130);
      } else if (st.impact) {
        st.alertRing.visible = true;
        st.alertRing.material.color.setHex(0xf59e0b);
        st.alertRing.material.opacity = 0.45 + 0.35 * Math.sin(Date.now() / 160);
      } else {
        st.alertRing.visible = false;
      }
    }
  }

  function resize() {
    if (!st.renderer || !st.camera || !st.canvas) return;
    const W = st.canvas.clientWidth;
    const H = st.canvas.clientHeight;
    if (!W || !H) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    st.renderer.setPixelRatio(dpr);
    st.renderer.setSize(W, H, false);
    st.camera.aspect = W / H;
    st.camera.updateProjectionMatrix();
  }

  function startLoop() {
    if (st.raf) return;
    const loop = () => {
      if (!st.canvas || st.mode !== "webgl") { st.raf = 0; return; }
      st.raf = requestAnimationFrame(loop);

      const rideSec = document.getElementById("ride");
      if (rideSec && !rideSec.classList.contains("on")) return;

      resize();
      applyThemeLights();

      // Smoothly damp IMU attitude separately from camera orbit
      st.curRoll += (st.imuGoalRoll - st.curRoll) * 0.16;
      st.curPitch += (st.imuGoalPitch - st.curPitch) * 0.16;
      st.orbitYaw += (st.camGoalYaw - st.orbitYaw) * 0.14;
      st.orbitPitch += (st.camGoalPitch - st.orbitPitch) * 0.14;
      st.orbitDist += (st.camGoalDist - st.orbitDist) * 0.14;

      if (st.pivot) {
        st.pivot.rotation.order = "YXZ";
        st.pivot.rotation.x = st.curRoll * DEG;
        st.pivot.rotation.z = st.curPitch * DEG;
      }

      const cx = Math.cos(st.orbitPitch) * Math.cos(st.orbitYaw) * st.orbitDist;
      const cy = Math.max(0.22, Math.sin(st.orbitPitch) * st.orbitDist + 0.52);
      const cz = Math.cos(st.orbitPitch) * Math.sin(st.orbitYaw) * st.orbitDist;
      st.camera.position.set(cx, cy, cz);
      st.camera.lookAt(0, 0.62, 0);

      updateRelayLights();
      st.renderer.render(st.scene, st.camera);

      setHud(`R ${st.curRoll.toFixed(1)}° · P ${st.curPitch.toFixed(1)}°${st.loaded ? "" : " · " + st.loadStatus}`);
      const alert = st.canvas.parentElement && st.canvas.parentElement.querySelector(".bike3d-alert");
      if (alert) {
        if (st.fall) { alert.hidden = false; alert.textContent = "FALL DETECTED"; }
        else if (st.impact) { alert.hidden = false; alert.textContent = "IMPACT ALERT"; }
        else { alert.hidden = true; }
      }
    };
    st.raf = requestAnimationFrame(loop);
  }

  function switchToFallback(reason) {
    console.warn("Bike3D fallback:", reason);
    st.mode = "fallback";
    st.loadStatus = reason || "PNG fallback";
    if (st.canvas && st.canvas.parentElement) {
      st.canvas.style.display = "none";
      if (!st.fallbackCanvas) {
        const fc = document.createElement("canvas");
        fc.id = "bikeFallback";
        fc.style.width = "100%";
        fc.style.height = "330px";
        fc.style.display = "block";
        st.canvas.parentElement.insertBefore(fc, st.canvas.nextSibling);
        st.fallbackCanvas = fc;
      }
      st.fallbackCanvas.style.display = "block";
    }
    setHud(`R ${st.imuGoalRoll.toFixed(1)}° · P ${st.imuGoalPitch.toFixed(1)}° · 2D Fallback`);
    drawFallback(st.fallbackCanvas, st.imuGoalRoll, st.imuGoalPitch, st.dim, st.lightMask);
  }

  function loadGlbViaXhr(loader, url, onGltf, onErr) {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", url, true);
    xhr.responseType = "arraybuffer";
    xhr.onprogress = e => {
      if (e.lengthComputable && e.total > 0) {
        st.loadStatus = `Loading ${Math.round((e.loaded / e.total) * 100)}%`;
      }
    };
    xhr.onload = () => {
      if ((xhr.status === 0 || (xhr.status >= 200 && xhr.status < 300)) && xhr.response && xhr.response.byteLength > 0) {
        st.loadStatus = "Parsing GLB…";
        try {
          loader.parse(xhr.response, "", onGltf, onErr);
        } catch (e) {
          onErr(e);
        }
      } else {
        onErr(new Error("GLB HTTP " + xhr.status));
      }
    };
    xhr.onerror = () => onErr(new Error("GLB XHR error"));
    xhr.send();
  }

  function initWebGL(cv) {
    if (!window.THREE || !window.DX_GLTFLoader) {
      switchToFallback("Three.js missing");
      return false;
    }
    try {
      const THREE = window.THREE;
      const renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true, powerPreference: "high-performance" });
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.22;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      if ("outputColorSpace" in renderer) renderer.outputColorSpace = THREE.SRGBColorSpace;

      const scene = new THREE.Scene();

      if (window.DX_RoomEnvironment) {
        const pmrem = new THREE.PMREMGenerator(renderer);
        scene.environment = pmrem.fromScene(new window.DX_RoomEnvironment(), 0.04).texture;
        pmrem.dispose();
      }

      const camera = new THREE.PerspectiveCamera(36, 16 / 9, 0.05, 50);

      const hemi = new THREE.HemisphereLight(0xcfe4ff, 0x0b0f18, 1.0);
      scene.add(hemi);

      const key = new THREE.DirectionalLight(0xffffff, 2.3);
      key.position.set(3.2, 5.2, 3.6);
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.camera.near = 0.5;
      key.shadow.camera.far = 14;
      const d = 2.6;
      key.shadow.camera.left = -d; key.shadow.camera.right = d;
      key.shadow.camera.top = d; key.shadow.camera.bottom = -d;
      key.shadow.bias = -0.0005;
      scene.add(key);

      const rimBlue = new THREE.DirectionalLight(0x4da3ff, 1.55);
      rimBlue.position.set(-4.0, 2.2, -3.2);
      scene.add(rimBlue);

      const rimRed = new THREE.DirectionalLight(0xe32119, 0.5);
      rimRed.position.set(-3.2, 1.1, 3.2);
      scene.add(rimRed);

      const floor = new THREE.Mesh(
        new THREE.CircleGeometry(3.2, 64),
        new THREE.ShadowMaterial({ opacity: 0.42 })
      );
      floor.rotation.x = -Math.PI / 2;
      floor.receiveShadow = true;
      scene.add(floor);

      const ringMat = new THREE.MeshBasicMaterial({ color: 0x4da3ff, side: THREE.DoubleSide, transparent: true, opacity: 0.34 });
      const ring = new THREE.Mesh(new THREE.RingGeometry(1.46, 1.485, 80), ringMat);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.004;
      scene.add(ring);

      const innerRing = new THREE.Mesh(
        new THREE.RingGeometry(1.02, 1.032, 64),
        new THREE.MeshBasicMaterial({ color: 0x003d7a, side: THREE.DoubleSide, transparent: true, opacity: 0.45 })
      );
      innerRing.rotation.x = -Math.PI / 2;
      innerRing.position.y = 0.003;
      scene.add(innerRing);

      const alertRing = new THREE.Mesh(
        new THREE.RingGeometry(1.54, 1.62, 64),
        new THREE.MeshBasicMaterial({ color: 0xe32119, side: THREE.DoubleSide, transparent: true, opacity: 0.75 })
      );
      alertRing.rotation.x = -Math.PI / 2;
      alertRing.position.y = 0.006;
      alertRing.visible = false;
      scene.add(alertRing);

      const pivot = new THREE.Group();
      scene.add(pivot);

      const headLight = new THREE.SpotLight(0xe0f2fe, 0, 8, Math.PI / 6, 0.55, 1.5);
      headLight.position.set(0.75, 0.88, 0);
      headLight.target.position.set(4.0, 0.25, 0);
      pivot.add(headLight); pivot.add(headLight.target);

      const fogLight = new THREE.PointLight(0xfbbf24, 0, 3.2);
      fogLight.position.set(0.62, 0.52, 0);
      pivot.add(fogLight);

      const tailLight = new THREE.PointLight(0xe32119, 0, 2.5);
      tailLight.position.set(-1.05, 0.88, 0);
      pivot.add(tailLight);

      const indLeft = new THREE.PointLight(0x22c55e, 0, 1.8);
      indLeft.position.set(0.65, 0.86, 0.28);
      pivot.add(indLeft);

      const indRight = new THREE.PointLight(0x22c55e, 0, 1.8);
      indRight.position.set(0.65, 0.86, -0.28);
      pivot.add(indRight);

      st.renderer = renderer;
      st.scene = scene;
      st.camera = camera;
      st.pivot = pivot;
      st.ringMat = ringMat;
      st.alertRing = alertRing;
      st.headLight = headLight;
      st.fogLight = fogLight;
      st.tailLight = tailLight;
      st.indLeft = indLeft;
      st.indRight = indRight;
      st.mode = "webgl";

      const loader = new window.DX_GLTFLoader();
      loadGlbViaXhr(
        loader,
        "MotorBike_opt.glb",
        gltf => {
          const root = gltf.scene;
          const box = new THREE.Box3().setFromObject(root);
          const size = new THREE.Vector3();
          box.getSize(size);

          // Align bike longest axis along +X (forward headlight at +X, tail at -X)
          if (size.z > size.x * 1.15) {
            root.rotation.y = Math.PI / 2;
            root.updateMatrixWorld(true);
            box.setFromObject(root);
            box.getSize(size);
          }

          const maxDim = Math.max(size.x, size.y, size.z) || 1;
          root.scale.setScalar(2.15 / maxDim);
          root.updateMatrixWorld(true);

          const box2 = new THREE.Box3().setFromObject(root);
          const c2 = new THREE.Vector3();
          box2.getCenter(c2);
          root.position.set(-c2.x, -box2.min.y, -c2.z);

          st.mats = { farol: [], tail: [], painel: [] };
          root.traverse(obj => {
            if (!obj.isMesh) return;
            obj.castShadow = true;
            obj.receiveShadow = true;
            const arr = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of arr) {
              if (!m) continue;
              const nm = String(m.name || obj.name || "").toLowerCase();
              if (nm.includes("farol") || nm.includes("headlight") || nm.includes("drl")) st.mats.farol.push(m);
              if (nm.includes("luzes") || nm.includes("tras") || nm.includes("tail")) st.mats.tail.push(m);
              if (nm.includes("painel") || nm.includes("dash") || nm.includes("cluster")) st.mats.painel.push(m);
            }
          });

          pivot.add(root);
          st.model = root;
          st.loaded = true;
          st.loadStatus = "Ready";
        },
        err => switchToFallback(err && err.message ? err.message : "GLB load failed")
      );

      startLoop();
      return true;
    } catch (err) {
      switchToFallback(err && err.message ? err.message : "WebGL init failed");
      return false;
    }
  }

  function drawFallback(cv, rollDeg, pitchDeg, dim, lightMask) {
    if (!cv) return;
    if (!st.frontImg) {
      st.frontImg = new Image();
      st.frontImg.onload = () => drawFallback(cv, st.imuGoalRoll, st.imuGoalPitch, st.dim, st.lightMask);
      st.frontImg.src = "ns400z_front.png";
    }
    const d = Math.min(2, window.devicePixelRatio || 1);
    const W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * d) || cv.height !== Math.round(H * d)) {
      cv.width = Math.round(W * d);
      cv.height = Math.round(H * d);
    }
    const g = cv.getContext("2d");
    if (!g) return;
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, W, H);
    const img = st.frontImg;
    if (img.complete && img.naturalWidth) {
      const h = H * 0.78, w = h * (img.naturalWidth / img.naturalHeight);
      g.save();
      g.translate(W / 2, H * 0.52);
      g.rotate(((rollDeg || 0) * 0.7 * Math.PI) / 180);
      g.globalAlpha = dim ? 0.48 : 1;
      g.drawImage(img, -w / 2, -h / 2, w, h);
      g.restore();
    }
    if (lightMask & (1 << 6)) {
      const gr = g.createRadialGradient(W / 2, H * 0.42, 2, W / 2, H * 0.42, 52);
      gr.addColorStop(0, "rgba(219,234,254,0.85)");
      gr.addColorStop(1, "rgba(77,163,255,0)");
      g.fillStyle = gr;
      g.beginPath(); g.arc(W / 2, H * 0.42, 52, 0, Math.PI * 2); g.fill();
    }
  }

  function draw(cv, rollDeg = 0, pitchDeg = 0, _yawDeg = 0, dim = false, lightMask = 0, opts = null) {
    if (!cv) return;
    st.canvas = cv;
    st.imuGoalRoll = Number(rollDeg) || 0;
    st.imuGoalPitch = Number(pitchDeg) || 0;
    st.dim = !!dim;
    st.lightMask = lightMask | 0;
    st.fall = !!(opts && opts.fall);
    st.impact = !!(opts && opts.impact);
    bindInput(cv);

    if (st.mode === "init") {
      initWebGL(cv);
    }
    if (st.mode === "webgl") {
      startLoop();
      return;
    }
    if (st.fallbackCanvas) {
      drawFallback(st.fallbackCanvas, st.imuGoalRoll, st.imuGoalPitch, st.dim, st.lightMask);
    }
  }

  return { draw, setPreset, PRESETS };
})();

window.Bike3D = Bike3D;
