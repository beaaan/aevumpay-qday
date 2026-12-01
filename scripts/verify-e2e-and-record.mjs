#!/usr/bin/env node
/**
 * End-to-end Playwright verification against LIVE QDay Aevum Testnet (Chain 44005)
 * + HD 1280x720 H.264 demo video capture via ffmpeg.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const PORT = 4173;
const URL = `http://127.0.0.1:${PORT}`;
const DEMO_DIR = join(process.cwd(), "demo");
mkdirSync(DEMO_DIR, { recursive: true });

// Start vite preview server
const server = spawn("bun", ["run", "preview", "--", "--host", "127.0.0.1", "--port", String(PORT)], {
  stdio: ["ignore", "pipe", "pipe"],
  shell: process.platform === "win32",
});

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // keep polling until preview boots
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not become ready at ${url}`);
}

let browser;
try {
  await waitForServer(URL);
  console.log(`Preview server live at ${URL}`);

  browser = await chromium.launch({
    channel: "msedge",
    headless: true,
  });

  // 1. Desktop 1280x720 walkthrough + HD video recording
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
    recordVideo: { dir: DEMO_DIR, size: { width: 1280, height: 720 } },
  });
  const page = await context.newPage();

  const consoleErrors = [];
  const pageErrors = [];
  const failedUrls = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const locUrl = msg.location()?.url ?? "";
      if (locUrl.includes("local.adguard.org")) return;
      consoleErrors.push(`${msg.text()} (${locUrl || "page"})`);
    }
  });
  page.on("requestfailed", (req) => {
    if (req.url().includes("local.adguard.org")) return;
    failedUrls.push(`${req.url()} :: ${req.failure()?.errorText}`);
  });
  page.on("response", (res) => {
    if (res.url().includes("local.adguard.org")) return;
    if (res.status() >= 400) failedUrls.push(`${res.url()} :: HTTP ${res.status()}`);
  });
  page.on("pageerror", (err) => pageErrors.push(String(err)));

  await page.goto(URL, { waitUntil: "networkidle" });

  // Wait for LIVE QDay Aevum RPC reads to finish
  await page.waitForFunction(
    () => {
      const blk = document.querySelector('[data-testid="kpi-block"]')?.textContent ?? "";
      const dom = document.querySelector('[data-testid="kpi-domain-match"]')?.textContent ?? "";
      return blk.startsWith("#") && dom.includes("VERIFIED MATCH");
    },
    { timeout: 20000 }
  );

  const liveBlock = await page.locator('[data-testid="kpi-block"]').textContent();
  const liveSupply = await page.locator('[data-testid="kpi-supply"]').textContent();
  const liveDomain = await page.locator('[data-testid="kpi-domain-match"]').textContent();
  const liveInspectorUsd = await page.locator('[data-testid="inspector-tusd8"]').textContent();

  console.log("LIVE TELEMETRY:", { liveBlock, liveSupply, liveDomain, liveInspectorUsd });
  if (!liveBlock?.startsWith("#")) throw new Error(`Expected live block number, got: ${liveBlock}`);
  if (!liveSupply?.includes("tUSD8")) throw new Error(`Expected live tUSD8 supply, got: ${liveSupply}`);
  if (liveDomain !== "VERIFIED MATCH") throw new Error(`Expected VERIFIED MATCH, got: ${liveDomain}`);

  // Check desktop horizontal overflow
  const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (desktopOverflow) throw new Error("Desktop 1280x720 has horizontal overflow!");

  await page.waitForTimeout(1600);

  // Tab 1: Sign Gasless EIP-3009 + ML-DSA-65 Dual Attestation
  await page.locator('[data-testid="sign-escrow-btn"]').click();
  await page.locator('[data-testid="escrow-signed-output"]').waitFor({ state: "visible", timeout: 10000 });
  const escrowText = await page.locator('[data-testid="escrow-signed-output"]').textContent();
  if (!escrowText?.includes("3,309 bytes") || !escrowText?.includes("verified: true")) {
    throw new Error(`Unexpected escrow signed output: ${escrowText}`);
  }
  await page.waitForTimeout(2000);
  await page.screenshot({ path: join(DEMO_DIR, "01-escrow-desktop.png"), fullPage: false });

  // Tab 2: Agentic Spend Guardrails
  await page.getByRole("tab", { name: /Agentic Spend Guardrails/i }).click();
  await page.waitForTimeout(1200);
  await page.locator('[data-testid="preset-cap-breach"]').click();
  const capBadge = await page.locator('[data-testid="policy-reason-badge"]').textContent();
  if (!capBadge?.includes("Reason code 4")) throw new Error(`Expected Reason code 4, got: ${capBadge}`);
  await page.waitForTimeout(1400);
  await page.locator('[data-testid="preset-missing-pq"]').click();
  const pqBadge = await page.locator('[data-testid="policy-reason-badge"]').textContent();
  if (!pqBadge?.includes("Reason code 7")) throw new Error(`Expected Reason code 7, got: ${pqBadge}`);
  await page.waitForTimeout(1600);
  await page.screenshot({ path: join(DEMO_DIR, "02-policy-guardrails.png"), fullPage: false });

  // Tab 3: ML-DSA-65 PQ Lab + 1-Byte Tamper Rejection
  await page.getByRole("tab", { name: /ML-DSA-65 PQ Lab/i }).click();
  await page.waitForTimeout(1000);
  await page.locator('[data-testid="pq-sign-btn"]').click();
  await page.locator('[data-testid="pq-verify-output"]').waitFor({ state: "visible", timeout: 10000 });
  await page.waitForTimeout(1200);
  await page.locator('[data-testid="pq-tamper-btn"]').click();
  await page.locator('[data-testid="pq-tamper-result"]').waitFor({ state: "visible", timeout: 10000 });
  const tamperText = await page.locator('[data-testid="pq-tamper-result"]').textContent();
  if (!tamperText?.includes("verify() = false (REJECTED)")) {
    throw new Error(`Expected tamper rejection, got: ${tamperText}`);
  }
  await page.waitForTimeout(1800);
  await page.screenshot({ path: join(DEMO_DIR, "03-ml-dsa-65-lab.png"), fullPage: false });

  // Tab 4: Live tUSD8 Activity
  await page.getByRole("tab", { name: /Live tUSD8 Activity/i }).click();
  await page.waitForTimeout(2200);
  const rowCount = await page.locator('[data-testid="activity-table"] tbody tr').count();
  console.log("LIVE ACTIVITY ROWS:", rowCount);
  if (rowCount < 1) throw new Error("Expected at least 1 live tUSD8 activity row");
  await page.screenshot({ path: join(DEMO_DIR, "04-live-activity.png"), fullPage: false });

  const videoPath = await page.video()?.path();
  await context.close();

  if (consoleErrors.length > 0 || pageErrors.length > 0 || failedUrls.length > 0) {
    console.error("FAILED URLS:", failedUrls);
    throw new Error(`Browser errors detected! console=${JSON.stringify(consoleErrors)} page=${JSON.stringify(pageErrors)} failed=${JSON.stringify(failedUrls)}`);
  }

  // 2. Mobile 390x844 responsive overflow check
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mobilePage = await mobileCtx.newPage();
  await mobilePage.goto(URL, { waitUntil: "networkidle" });
  await mobilePage.waitForTimeout(1200);
  const mobileOverflow = await mobilePage.evaluate(
    () => document.documentElement.scrollWidth > document.documentElement.clientWidth
  );
  if (mobileOverflow) throw new Error("Mobile 390x844 has horizontal overflow!");
  await mobilePage.screenshot({ path: join(DEMO_DIR, "05-mobile.png"), fullPage: false });
  await mobileCtx.close();

  // 3. Transcode WebM -> crisp H.264 1280x720 MP4 via ffmpeg
  if (!videoPath) throw new Error("Playwright did not produce a video file");
  const mp4Out = join(DEMO_DIR, "aevumpay-demo.mp4");
  const ff = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-i",
      videoPath,
      "-c:v",
      "libx264",
      "-preset",
      "medium",
      "-crf",
      "22",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      mp4Out,
    ],
    { stdio: "pipe" }
  );
  if (ff.status !== 0) {
    throw new Error(`ffmpeg failed: ${ff.stderr?.toString()}`);
  }
  rmSync(videoPath, { force: true });

  const stats = statSync(mp4Out);
  const probe = spawnSync(
    "ffprobe",
    ["-v", "error", "-show_entries", "format=duration:stream=width,height,codec_name", "-of", "json", mp4Out],
    { encoding: "utf8" }
  );
  console.log("DEMO VIDEO READY:", {
    path: mp4Out,
    sizeKB: Math.round(stats.size / 1024),
    probe: JSON.parse(probe.stdout || "{}"),
  });
  console.log("ALL PLAYWRIGHT E2E + RESPONSIVE + HD DEMO VIDEO CHECKS PASSED!");
} finally {
  if (browser) await browser.close();
  if (process.platform === "win32" && server.pid) {
    spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    server.kill("SIGTERM");
  }
}
process.exit(0);
