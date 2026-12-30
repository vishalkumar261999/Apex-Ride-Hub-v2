import express from "express";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { getPublicRegistry } from "./server/ai-registry.js";
import { runAiAnalysis, streamAiAnalysis, validateAnalyzeInput } from "./server/ai-service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.join(__dirname, "DeviceX_RideX_v2.0", "android", "app", "src", "main", "assets");
const PUBLIC_DIR = path.join(__dirname, "public");
const EXPORTS_DIR = path.join(__dirname, "exports");
const ZIP_PATH = path.join(EXPORTS_DIR, "Apex_Ride_Hub_v2.1.zip");
const ZIP_LITE_PATH = path.join(EXPORTS_DIR, "Apex_Ride_Hub_v2.1_code_only.zip");
const APK_PATH = path.join(__dirname, "DeviceX_RideX_v2.0", "android", "DeviceX_1.01.0.apk");
const PROTOCOL_PATH = path.join(__dirname, "DeviceX_RideX_v2.0", "protocol", "protocol.json");
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";

const app = express();
app.use(express.json({ limit: "1mb" }));

function hasBin(bin) {
  try {
    execSync(`command -v ${bin}`, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

// ---------- API Routes ----------

app.get("/api/ai/models", (_req, res) => {
  res.json(getPublicRegistry());
});

app.post("/api/ai/analyze", async (req, res) => {
  const parsed = validateAnalyzeInput(req.body);
  if (!parsed.ok) {
    return res.status(400).json({ error: parsed.error, code: "INVALID_INPUT" });
  }
  const { prompt, mode, modelId, context } = parsed.value;

  if (mode === "stream") {
    try {
      await streamAiAnalysis({ prompt, modelId, context, res });
    } catch (err) {
      if (!res.headersSent) {
        return res.status(err.status || 500).json({
          error: err.message || "Streaming analysis failed.",
          code: err.code || "AI_ERROR"
        });
      }
      res.end();
    }
    return;
  }

  try {
    const result = await runAiAnalysis({ prompt, mode, modelId, context });
    return res.json(result);
  } catch (err) {
    return res.status(err.status || 500).json({
      error: err.message || "AI analysis failed.",
      code: err.code || "AI_ERROR"
    });
  }
});

app.get("/api/firmware/spec", (_req, res) => {
  try {
    const protocol = JSON.parse(fs.readFileSync(PROTOCOL_PATH, "utf8"));
    res.json({
      fwVersion: "2.0.0",
      board: "ESP32 DevKit V1 (30-pin)",
      imu: { model: "MPU6050", sda: 21, scl: 22, hz: 100000 },
      can: { transceiver: "SN65HVD230 TWAI", tx: 18, rx: 34, listenOnly: true, queueLen: 64, batchMax: 12 },
      safety: {
        holdLeaseMs: 500,
        linkLossMs: 3500,
        armWindowMs: 30000,
        ignCooldownMs: 1000,
        relayMinRestMs: 80,
        patternMaxHz: 5,
        patternMaxRunMs: 600000,
        cmdBurstPerSec: 30,
        hazardPeriodMs: 450,
        otaConfirmMs: 300000,
        otaIdleMs: 15000,
        fallCutoffDeg: 50
      },
      securityDefaults: {
        tiltDeg: 5.0,
        debounceMs: 400,
        pulseMs: 300,
        cooldownMs: 10000,
        maxRepeats: 3
      },
      protocol
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to load firmware specification." });
  }
});

app.get("/api/export/status", (_req, res) => {
  const zipExists = fs.existsSync(ZIP_PATH);
  const zipLiteExists = fs.existsSync(ZIP_LITE_PATH);
  const apkExists = fs.existsSync(APK_PATH);
  const apkToolchain = {
    java: hasBin("java"),
    javac: hasBin("javac"),
    aapt: hasBin("aapt"),
    apksigner: hasBin("apksigner"),
    zipalign: hasBin("zipalign")
  };
  res.json({
    zip: {
      available: zipExists,
      filename: "Apex_Ride_Hub_v2.1.zip",
      bytes: zipExists ? fs.statSync(ZIP_PATH).size : 0,
      downloadUrl: "/api/export/zip"
    },
    zipLite: {
      available: zipLiteExists,
      filename: "Apex_Ride_Hub_v2.1_code_only.zip",
      bytes: zipLiteExists ? fs.statSync(ZIP_LITE_PATH).size : 0,
      downloadUrl: "/api/export/zip-lite"
    },
    apk: {
      available: apkExists,
      canBuildLocally: Object.values(apkToolchain).every(Boolean),
      toolchain: apkToolchain,
      workflowPath: ".github/workflows/build-apk.yml",
      buildScript: "DeviceX_RideX_v2.0/android/build_apk.sh",
      assetsSynced: fs.existsSync(path.join(ASSETS_DIR, "ns400z_side.png")) && fs.existsSync(path.join(ASSETS_DIR, "ns400z_front.png"))
    }
  });
});

app.get("/api/export/zip", (_req, res) => {
  if (!fs.existsSync(ZIP_PATH)) {
    return res.status(404).json({ error: "Export ZIP has not been generated yet." });
  }
  res.download(ZIP_PATH, "Apex_Ride_Hub_v2.1.zip");
});

app.get("/api/export/zip-lite", (_req, res) => {
  if (!fs.existsSync(ZIP_LITE_PATH)) {
    return res.status(404).json({ error: "Code-only ZIP has not been generated yet." });
  }
  res.download(ZIP_LITE_PATH, "Apex_Ride_Hub_v2.1_code_only.zip");
});

// ---------- HTML & Static Serving ----------

function serveIndex(_req, res) {
  const indexPath = path.join(ASSETS_DIR, "index.html");
  let html = fs.readFileSync(indexPath, "utf8");

  const metaTags = [
    '<meta name="description" content="Bajaj Pulsar NS400Z electronics cockpit featuring 11-channel relay control, tilt security, 3D IMU telemetry, listen-only CAN Bus Explorer, signal analysis, custom decoders, and offline simulation mode.">',
    '<meta property="og:title" content="Apex Ride Hub">',
    '<meta property="og:description" content="Bajaj Pulsar NS400Z electronics cockpit featuring 11-channel relay control, tilt security, 3D IMU telemetry, listen-only CAN Bus Explorer, signal analysis, custom decoders, and offline simulation mode.">'
  ].join("\n  ");

  const importMap = `<script type="importmap">
  {
    "imports": {
      "three": "/vendor/three/three.module.js",
      "three/addons/": "/vendor/three-jsm/"
    }
  }
  </script>`;

  html = html.replace('<meta name="theme-color" content="#07080B">', `<meta name="theme-color" content="#07080B">\n  ${metaTags}`);
  html = html.replace('<link rel="stylesheet" href="bike-theme.css">', `<link rel="stylesheet" href="bike-theme.css">\n  ${importMap}`);
  html = html.replace('<script src="app.js"></script>', '<script src="dx-bridge.js"></script>\n  <script src="app.js"></script>\n  <script type="module" src="bike3d-three.js"></script>');

  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.send(html);
}

app.get("/", serveIndex);
app.get("/index.html", serveIndex);

app.use("/vendor/three", express.static(path.join(__dirname, "node_modules", "three", "build"), { index: false }));
app.use("/vendor/three-jsm", express.static(path.join(__dirname, "node_modules", "three", "examples", "jsm"), { index: false }));
app.use(express.static(PUBLIC_DIR, { index: false }));
app.use(express.static(ASSETS_DIR, { index: false }));

app.get("*", (_req, res) => serveIndex(_req, res));

app.listen(PORT, HOST, () => {
  console.log(`Apex Ride Hub running at http://${HOST}:${PORT}`);
});
