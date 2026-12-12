// video-capture — record the demo video's footage from the DEPLOYED app, one screencast per scene, in one browser
// session: the home headline, paste a wallet → live scan → the struck CoinGecko figure → the stamp, the biggest bite's
// row (pool, fee, reserves, pool maths vs Jupiter's live quote, sources), a "Can't be sold" row, what is kept off the
// stamp, the sell-size slider, a sale built and simulated on mainnet (nothing signed), the SOL deposits, this scan's
// CoinGecko meter, a wallet nobody picked, /proof (the accuracy test, the naive baseline, the real transaction) and the
// transaction on an explorer. Nothing is mocked: every scan, price, pool, quote and simulation is the live app's own.
//
// What the script adds on top of the page (pointer-events: none, drawn over the app, never inside it): a pointer, click
// rings and key caps (headless Chromium shows no cursor or keyboard), and a stopwatch pill during the scan that shows
// the REAL time from the request until the slip is on screen (the span the edit speeds up) and says the video is sped
// up there; when it stops it says so ("slip on screen") and holds before it hides.
// Capture runs in slow motion (app timers ×SLOW, CSS animation clock ÷SLOW); the edit plays it back SLOW× faster, so the
// app's animations show at real speed and only the network wait is shown faster (labelled on screen).
// Every text state at every pose (the visible slip, rail, sheet, /proof, explorer) goes to bench/video-figures-<UTC>.json,
// so each figure the video shows or speaks greps to bench/. Raw frames + event times go to --out (outside the repo).
//   npx tsx scripts/video-capture.ts --out <dir> [--base URL] [--wallet ADDR] [--other ADDR] [--slow 2]
//        [--width 1280] [--height 720] [--figures <file>] [--only hook,bite,...]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type BrowserContext, type Page } from "@playwright/test";
import { parseArgs, rejectUnknown, stamp, writeOut, fail } from "./cli-util";
import { repoRoot } from "../lib/keyfile";
import demo from "../seed/demo-wallets.json";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

const OVERLAY = String.raw`(() => {
  if (window.__vc) return;
  const now = () => performance.timeOrigin + performance.now();
  const B = { ev: [], mark(type, data) { B.ev.push(Object.assign({ type, t: now(), path: location.pathname }, data || {})); } };
  window.__vc = B;
  const SLOW = window.__vcSlow || 1;
  if (SLOW !== 1) {
    const st = window.setTimeout.bind(window), si = window.setInterval.bind(window);
    window.setTimeout = (fn, d, ...a) => st(fn, (Number(d) || 0) * SLOW, ...a);
    window.setInterval = (fn, d, ...a) => si(fn, (Number(d) || 0) * SLOW, ...a);
  }
  const of = window.fetch.bind(window);
  window.fetch = (...args) => {
    const u = String((args[0] && args[0].url) || args[0]);
    const p = of(...args);
    const api = (u.match(/\/api\/([a-z-]+)/) || [])[1];
    if (api) {
      B.mark('api-request', { api });
      if (api === 'scan') B.clockStart();
      p.then((r) => {
        B.mark('api-response', { api, status: r.status });
        if (api === 'scan') {
          r.clone().json().then((j) => { const c = !!(j && j.scan && j.scan.cached); B.mark('scan-cached', { cached: c }); if (c && watch) watch.querySelector('span').textContent = 'cached scan'; }).catch(() => {});
        }
      }, () => B.mark('api-error', { api }));
    }
    return p;
  };
  const css = ` + "`" + String.raw`
#vc-ui{position:fixed;inset:0;pointer-events:none;z-index:2147483647}
#vc-ptr{position:absolute;left:0;top:0;width:28px;height:28px;display:none;will-change:transform}
#vc-ptr svg{display:block;transform-origin:4px 3px;transition:transform 90ms ease-out;filter:drop-shadow(0 2px 2.5px rgba(29,27,22,.38))}
#vc-ptr.down svg{transform:scale(.84)}
.vc-ring{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2.5px solid #1d1b16;animation:vc-ring 560ms cubic-bezier(.22,1,.36,1) forwards}
@keyframes vc-ring{from{transform:scale(.3);opacity:.75}to{transform:scale(1.3);opacity:0}}
.vc-key{position:absolute;display:flex;align-items:center;gap:8px;font:700 19px/1 var(--font-data),"Courier New",monospace;color:#1d1b16;animation:vc-key 1100ms cubic-bezier(.22,1,.36,1) forwards}
.vc-key kbd{display:inline-flex;align-items:center;justify-content:center;min-width:36px;height:36px;padding:0 10px;border-radius:9px;background:#faf5e8;border:1.5px solid #1d1b16;box-shadow:0 3px 0 #1d1b16;font:inherit}
.vc-key span{font:700 18px/1 var(--font-body),system-ui,sans-serif;color:#3f3a30;letter-spacing:.02em}
@keyframes vc-key{0%{opacity:0;transform:translateY(6px)}14%{opacity:1;transform:none}78%{opacity:1}100%{opacity:0}}
#vc-watch{position:absolute;left:50%;bottom:26px;white-space:nowrap;transform:translate(-50%,8px);display:flex;align-items:center;gap:14px;padding:13px 26px 13px 20px;border-radius:999px;background:#1d1b16;color:#faf5e8;font:700 25px/1 var(--font-data),"Courier New",monospace;opacity:0;transition:opacity 160ms ease,transform 160ms ease;box-shadow:0 12px 28px -12px rgba(29,27,22,.65)}
#vc-watch.off{transition:none}
#vc-watch.on{opacity:1;transform:translate(-50%,0)}
#vc-watch b{font-variant-numeric:tabular-nums;min-width:4.2ch;text-align:right;font-weight:700}
#vc-watch i{font:800 19px/1 var(--font-body),system-ui,sans-serif;font-style:normal;color:#f2dd9b;letter-spacing:.04em;text-transform:uppercase}
` + "`" + String.raw`;
  let ui, ptr, watch, watchT0 = 0, watching = false;
  function mount() {
    if (ui && document.body.contains(ui)) return;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    ui = document.createElement('div'); ui.id = 'vc-ui'; ui.setAttribute('aria-hidden', 'true');
    ui.innerHTML = '<div id="vc-ptr"><svg width="28" height="28" viewBox="0 0 28 28"><path d="M4 3 L4 22.5 L9.2 17.6 L12.6 25.2 L15.9 23.8 L12.6 16.3 L19.6 16.3 Z" fill="#1d1b16" stroke="#faf5e8" stroke-width="1.6" stroke-linejoin="round"/></svg></div>'
      + '<div id="vc-watch"><svg width="32" height="20" viewBox="0 0 22 14"><path d="M1 1 L10 7 L1 13 Z M11 1 L20 7 L11 13 Z" fill="#faf5e8"/></svg><span>live scan, real time</span><b>0.0 s</b><i>video sped up here</i></div>';
    document.body.appendChild(ui);
    ptr = ui.querySelector('#vc-ptr'); watch = ui.querySelector('#vc-watch');
    if (B.ptrAt) { ptr.style.display = 'block'; ptr.style.transform = 'translate(' + (B.ptrAt[0] - 4) + 'px,' + (B.ptrAt[1] - 3) + 'px)'; }
  }
  const ready = () => { mount(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true }); else ready();
  addEventListener('mousemove', (e) => { B.ptrAt = [e.clientX, e.clientY]; mount(); ptr.style.display = 'block'; ptr.style.transform = 'translate(' + (e.clientX - 4) + 'px,' + (e.clientY - 3) + 'px)'; }, true);
  addEventListener('mousedown', (e) => {
    mount(); ptr.classList.add('down');
    const r = document.createElement('div'); r.className = 'vc-ring'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
    ui.appendChild(r); setTimeout(() => r.remove(), 700);
    B.mark('mousedown', { x: e.clientX, y: e.clientY });
  }, true);
  addEventListener('mouseup', () => ptr && ptr.classList.remove('down'), true);
  B.key = (keys, label, x, y) => {
    mount();
    ui.querySelectorAll('.vc-key').forEach((o) => o.remove());
    const k = document.createElement('div'); k.className = 'vc-key';
    k.innerHTML = keys.map((c) => '<kbd>' + c + '</kbd>').join('') + (label ? '<span>' + label + '</span>' : '');
    k.style.left = x + 'px'; k.style.top = y + 'px'; ui.appendChild(k); setTimeout(() => k.remove(), 1200);
    B.mark('key', { keys: keys.join('+') });
  };
  B.watchStart = () => { mount(); watch.querySelector('b').textContent = '0.0 s'; watch.querySelector('i').textContent = 'video sped up here'; watch.classList.remove('off'); watch.classList.add('on'); B.mark('watch-start'); };
  B.watchStop = (done) => { stopWatch(); if (watch && done) watch.querySelector('i').textContent = done; return watch ? watch.querySelector('b').textContent : ''; };
  B.watchHide = () => { if (!watch) return; watch.classList.add('off'); watch.classList.remove('on'); B.mark('watch-hide'); };
  B.clockStart = () => { if (watching || !watch) return; watchT0 = now(); watching = true; B.mark('clock-start'); tick(); };
  function stopWatch() {
    if (!watching) return;
    watching = false; B.mark('watch-stop', { ms: Math.round(now() - watchT0) });
    watch.querySelector('b').textContent = ((now() - watchT0) / 1000).toFixed(1) + ' s';
  }
  function tick() {
    if (!watching) return;
    watch.querySelector('b').textContent = ((now() - watchT0) / 1000).toFixed(1) + ' s';
    requestAnimationFrame(tick);
  }
  // every CSS animation start/end with its element, so the edit can put a sound on the exact frame (strike, stamp)
  const nameOf = (el) => (el && el.className && typeof el.className === 'string' ? el.className.split(/\s+/).slice(0, 3).join('.') : el && el.tagName) || '';
  const hidden = (el) => !el || !el.getClientRects().length || (el.closest && el.closest('.saved-slip') && location.pathname.startsWith('/w/'));
  for (const ph of ['animationstart', 'animationend']) addEventListener(ph, (e) => {
    const el = e.target; if (!el || (el.closest && el.closest('#vc-ui'))) return;
    B.mark(ph === 'animationstart' ? 'anim-start' : 'anim-end', { name: e.animationName, el: nameOf(el), saved: !!(el.closest && el.closest('.saved-slip')), visible: !hidden(el) });
  }, true);
})();`;

type Pt = { x: number; y: number };
type Ev = { type: string; t: number; [k: string]: unknown };
type VC = { __vc: { ev: Ev[]; mark: (t: string, d?: Record<string, unknown>) => void; key: (k: string[], l: string, x: number, y: number) => void; watchStart: () => void; watchStop: (done?: string) => string; watchHide: () => void } };

async function glide(page: Page, from: Pt, to: Pt, ms: number): Promise<Pt> {
  const n = Math.max(6, Math.round(ms / 33));
  const t0 = Date.now();
  for (let i = 1; i <= n; i++) {
    const k = ease(i / n);
    const arc = Math.sin(Math.PI * (i / n)) * Math.min(40, Math.hypot(to.x - from.x, to.y - from.y) * 0.08);
    await page.mouse.move(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k - arc);
    const wait = t0 + (ms * i) / n - Date.now();
    if (wait > 0) await sleep(wait);
  }
  return to;
}

/** Eased scroll of the window (or of a scrollable element) to y over ms (wall time), one step per ~33 ms. */
async function scrollTo(page: Page, y: number, ms: number, sel?: string) {
  const from = await page.evaluate((s) => (s ? (document.querySelector(s) as HTMLElement).scrollTop : window.scrollY), sel ?? null);
  const max = await page.evaluate((s) => (s ? ((el) => el.scrollHeight - el.clientHeight)(document.querySelector(s) as HTMLElement) : document.documentElement.scrollHeight - innerHeight), sel ?? null);
  const to = Math.max(0, Math.min(max, y));
  const n = Math.max(6, Math.round(ms / 33));
  const t0 = Date.now();
  for (let i = 1; i <= n; i++) {
    const v = from + (to - from) * ease(i / n);
    await page.evaluate(([s, v]) => (s ? ((document.querySelector(s as string) as HTMLElement).scrollTop = v as number) : window.scrollTo(0, v as number)), [sel ?? null, v] as const);
    const wait = t0 + (ms * i) / n - Date.now();
    if (wait > 0) await sleep(wait);
  }
}

/** CDP screencast → JPEG frames (kept in memory, written at stop), each with its swap timestamp (epoch seconds). */
async function startScreencast(page: Page, dir: string, dev: { w: number; h: number }) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const index: { i: number; ts: number }[] = [];
  const bufs: Buffer[] = [];
  let size: { w: number; h: number } | null = null;
  cdp.on("Page.screencastFrame", (ev: { data: string; sessionId: number; metadata: { timestamp?: number; deviceWidth: number; deviceHeight: number } }) => {
    cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {});
    index.push({ i: index.length, ts: ev.metadata.timestamp ?? Date.now() / 1000 });
    bufs.push(Buffer.from(ev.data, "base64"));
    size ??= { w: ev.metadata.deviceWidth, h: ev.metadata.deviceHeight };
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 90, everyNthFrame: 1, maxWidth: dev.w, maxHeight: dev.h });
  for (let i = 0; i < 300 && index.length === 0; i++) await sleep(20);
  return {
    index,
    size: () => size,
    stop: async () => {
      await cdp.send("Page.stopScreencast").catch(() => {});
      await cdp.detach().catch(() => {});
      bufs.forEach((b, i) => writeFileSync(join(dir, `${String(i).padStart(5, "0")}.jpg`), b));
      bufs.length = 0;
    },
  };
}

async function main() {
  const known = ["base", "wallet", "other", "out", "width", "height", "slow", "figures", "only", "to"];
  const args = parseArgs(process.argv.slice(2), known);
  rejectUnknown(args, [...known, "warm"]);
  const base = (args.values.get("base") ?? "https://landed-slip.vercel.app").replace(/\/$/, "");
  const d = demo as { buildWallet?: { address: string }; unselected?: { address: string } };
  const wallet = args.values.get("wallet") ?? d.buildWallet?.address;
  const other = args.values.get("other") ?? d.unselected?.address;
  const outArg = args.values.get("out");
  if (!wallet || !other) fail("no --wallet/--other and none in seed/demo-wallets.json");
  if (!outArg) fail("--out <dir> is required (raw frames stay outside the repo)");
  const out = resolve(outArg);
  if (out.startsWith(repoRoot())) fail("--out must be outside the repo: raw frames are not committed");
  const W = Number(args.values.get("width") ?? 1280);
  const H = Number(args.values.get("height") ?? 720);
  const SLOW = Number(args.values.get("slow") ?? 2);
  const toPct = Number(args.values.get("to") ?? 25);
  const only = args.values.get("only")?.split(",");
  const want = (s: string) => !only || only.includes(s);
  const figuresFile = args.values.get("figures") ? resolve(args.values.get("figures")!) : join(repoRoot(), "bench", `video-figures-${stamp()}.json`);
  const nap = (ms: number) => sleep(ms * SLOW);
  const DSF = 2;

  const browser = await chromium.launch({ ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}), args: [`--force-device-scale-factor=${DSF}`] });
  const node: Ev[] = [];
  const mark = (type: string, data: Record<string, unknown> = {}) => {
    node.push({ type, t: Date.now(), ...data });
    console.error(`[${new Date().toISOString().slice(11, 23)}] ${type}${data.scene ? " " + data.scene : ""}${data.note ? " — " + data.note : ""}`);
  };
  const scenes: { name: string; dir: string; frames: { i: number; ts: number }[]; size: unknown; t0: number; t1: number; ok: boolean; err?: string }[] = [];
  const stopwatch: { scene: string; shown: string }[] = [];
  const poses: { scene: string; label: string; t: number; url: string; scrollY: number; boxes: Record<string, number[] | null>; text: Record<string, string> }[] = [];
  let ctx: BrowserContext | null = null;
  try {
    ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: DSF, reducedMotion: "no-preference", colorScheme: "light" });
    await ctx.addInitScript(`window.__vcSlow = ${SLOW};`);
    await ctx.addInitScript(OVERLAY);
    let page = await ctx.newPage();
    page.setDefaultTimeout(120_000);
    page.setDefaultNavigationTimeout(120_000);
    const slowAnimations = async (p: Page) => {
      const anim = await p.context().newCDPSession(p);
      await anim.send("Animation.enable");
      await anim.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
    };
    await slowAnimations(page);
    let at: Pt = { x: W * 0.62, y: H * 0.5 };
    const g = async (to: Pt, ms: number) => {
      at = await glide(page, at, to, ms * SLOW);
      return at;
    };
    const press = async () => {
      await page.mouse.down();
      await sleep(85 * SLOW);
      await page.mouse.up();
    };
    const box = async (sel: string, p: Page = page, timeout = 1500) => {
      const b = await p.locator(sel).filter({ visible: true }).first().boundingBox({ timeout }).catch(() => null);
      return b ? [b.x, b.y, b.width, b.height].map((v) => Math.round(v * 10) / 10) : null;
    };
    const center = async (sel: string) => {
      const b = await box(sel, page, 15_000);
      if (!b) throw new Error(`no box for ${sel}`);
      return { x: b[0] + b[2] / 2, y: b[1] + b[3] / 2 };
    };
    /** a pose: the visible text of the given regions + element boxes, at this instant (the figures file). */
    const pose = async (scene: string, label: string, texts: Record<string, string>, boxes: Record<string, string> = {}, p: Page = page) => {
      const text = await p.evaluate((sels) => {
        const o: Record<string, string> = {};
        for (const [k, s] of Object.entries(sels)) {
          const el = [...document.querySelectorAll(s)].find((e) => e.getClientRects().length && !(e.closest(".saved-slip") && location.pathname.startsWith("/w/"))) as HTMLElement | undefined;
          if (el) o[k] = (el.innerText || el.textContent || "").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim();
        }
        return o;
      }, texts);
      const bx: Record<string, number[] | null> = {};
      for (const [k, s] of Object.entries(boxes)) bx[k] = await box(s, p);
      const scrollY = await p.evaluate(() => window.scrollY);
      poses.push({ scene, label, t: Date.now(), url: p.url(), scrollY, boxes: bx, text });
      mark("pose", { scene, label });
    };
    const scene = async (name: string, fn: () => Promise<void>, p: () => Page = () => page) => {
      if (!want(name)) return;
      const dir = join(out, `${String(scenes.length + 1).padStart(2, "0")}_${name}`);
      const rec = await startScreencast(p(), join(dir, "frames"), { w: W * DSF, h: H * DSF });
      const t0 = Date.now();
      mark("scene-start", { scene: name });
      let ok = true;
      let err: string | undefined;
      try {
        await fn();
      } catch (e) {
        ok = false;
        err = (e as Error).message.slice(0, 400);
        mark("scene-error", { scene: name, note: err });
      }
      const t1 = Date.now();
      mark("scene-end", { scene: name });
      await rec.stop();
      scenes.push({ name, dir, frames: rec.index, size: rec.size(), t0, t1, ok, ...(err ? { err } : {}) });
    };
    const vc = (p: Page = page) => p.evaluate(() => (window as unknown as VC).__vc.ev);
    const waitEv = async (type: string, after: number, timeout = 120_000, extra?: (e: Ev) => boolean) => {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const ev = await vc().catch(() => [] as Ev[]);
        const hit = ev.find((e) => e.type === type && e.t >= after && (!extra || extra(e)));
        if (hit) return hit;
        await sleep(120);
      }
      throw new Error(`timeout waiting for ${type}`);
    };
    const SLIP = { claim: ".claim", stamp: ".stamp-fig", stampCap: ".stamp-cap", loss: ".loss", band: ".band", bandSub: ".band-sub", head: ".slip-head", scope: ".scope", bites: ".bites", stub: ".stub", total: ".slip-total" };

    // ── pre-roll: the home page loads before the first scene; the hook scene reloads it so its headline animates on camera
    await page.goto(`${base}/`, { waitUntil: "load" });
    mark("home-preloaded");
    await nap(600);

    // 1 · hook: home headline (strike + stamp), paste the wallet, the live scan, the slip's strike and stamp
    await scene("hook", async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      mark("home-reload");
      await page.waitForSelector("#addr");
      await page.mouse.move(at.x, at.y);
      await nap(1700); // the headline's strike (900 ms) and stamp finish
      await pose("hook", "home", { h1: "h1", lede: ".lede", saved: ".saved-slip", tries: ".tries" }, { h1: "h1", form: ".paste-form", saved: ".saved-slip" });
      const input = await center("#addr");
      await g({ x: input.x - 60, y: input.y + 3 }, 520);
      await press();
      await nap(160);
      const ib = (await box("#addr"))!;
      const keyAt = [ib[0] + 8, ib[1] + ib[3] + 10];
      await page.evaluate(([x, y]) => (window as unknown as VC).__vc.key(["⌘", "V"], "paste", x as number, y as number), keyAt);
      await nap(140);
      const tPaste = Date.now();
      await page.evaluate((a) => {
        const B = (window as unknown as VC).__vc;
        const dt = new DataTransfer();
        dt.setData("text/plain", a);
        B.mark("paste");
        B.watchStart();
        document.querySelector("#addr")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
      }, wallet!);
      mark("paste");
      await g({ x: W - 34, y: H - 46 }, 900); // the pointer leaves the slip before it paints
      await page.waitForURL(`**/w/${wallet}`);
      // the claim is on screen → hide the pill; then wait for the stamp to settle
      await page.waitForFunction(() => [...document.querySelectorAll(".claim")].some((e) => e.getClientRects().length && !e.closest(".saved-slip") && (e.textContent || "").includes("$")), null, { timeout: 120_000 });
      stopwatch.push({ scene: "hook", shown: await page.evaluate(() => (window as unknown as VC).__vc.watchStop("slip on screen")) });
      mark("claim-visible");
      await waitEv("anim-end", tPaste, 120_000, (e) => e.name === "slam" && !e.saved);
      mark("stamp-settled");
      await nap(1400);
      await page.evaluate(() => (window as unknown as VC).__vc.watchHide());
      mark("watch-hidden");
      await nap(1200);
      await pose("hook", "slip", SLIP, { claim: ".claim", stamp: ".stamp", loss: ".loss", band: ".band", rule: ".slip-head", bites: ".bites", rail: "aside" });
    });

    // pick the biggest bite whose live quote agrees closely (the bites list is sorted by dollar loss)
    const bites = await page.locator(".bites li").evaluateAll((lis) =>
      lis.map((li) => ({ sym: (li.querySelector("strong")?.textContent || "").trim(), badge: (li.querySelector(".badge-inline")?.textContent || "").trim(), figs: (li.querySelector(".bite-figs")?.textContent || "").trim() })),
    ).catch(() => [] as { sym: string; badge: string; figs: string }[]);
    const within = (b: { badge: string }) => Number((b.badge.match(/within ([\d.]+)%/) || [])[1] ?? 99);
    const bite = bites.find((b) => within(b) <= 2) ?? bites[0];
    mark("bite-picked", { note: JSON.stringify({ bites, pick: bite?.sym }) });
    // tag the bite's row once (a plain CSS selector works both in Playwright and inside the page)
    const rowSel = (sym: string) => `li.row[data-vc-row="${sym.replace(/[^A-Za-z0-9_-]/g, "_")}"]`;
    const tagRow = (sym: string) =>
      page.evaluate((s) => {
        const li = [...document.querySelectorAll("li.row")].find((l) => (l.querySelector("summary .tok strong")?.textContent || "").trim() === s && l.getClientRects().length);
        if (li) li.setAttribute("data-vc-row", s.replace(/[^A-Za-z0-9_-]/g, "_"));
        return !!li;
      }, sym);

    // 2 · the biggest bite: its row, the drawer (pool, kind, fee, reserves, pool maths vs the live quote), its sources
    await scene("bite", async () => {
      if (!bite) throw new Error("no bites on the slip");
      if (!(await tagRow(bite.sym))) throw new Error(`no row for ${bite.sym}`);
      await nap(500);
      const bitesBox = (await box(".bites"))!;
      await scrollTo(page, (await page.evaluate(() => window.scrollY)) + bitesBox[1] - 150, 900 * SLOW);
      await nap(900);
      await pose("bite", "bites", { bites: ".bites" }, { bites: ".bites" });
      const row = page.locator(rowSel(bite.sym)).first();
      const rb = await row.boundingBox({ timeout: 10_000 }).catch(() => null);
      if (!rb) throw new Error(`no row for ${bite.sym}`);
      await scrollTo(page, (await page.evaluate(() => window.scrollY)) + rb.y - 170, 1100 * SLOW);
      await nap(400);
      const sum = await center(`${rowSel(bite.sym)} > details > summary`);
      await g({ x: sum.x - 120, y: sum.y }, 620);
      await nap(150);
      await press();
      mark("row-open", { note: bite.sym });
      await nap(1200);
      await pose("bite", "drawer", { row: rowSel(bite.sym) }, { row: rowSel(bite.sym), drawer: `${rowSel(bite.sym)} .drawer`, dl: `${rowSel(bite.sym)} .drawer > dl`, maths: `${rowSel(bite.sym)} .drawer > dl dt:has-text("Pool maths")`, quote: `${rowSel(bite.sym)} .drawer > dl dd:has-text("vs the quote")` });
      const src = await center(`${rowSel(bite.sym)} .drawer details > summary`);
      const db = (await box(`${rowSel(bite.sym)} .drawer`))!;
      if (db[1] + db[3] > H - 40) await scrollTo(page, (await page.evaluate(() => window.scrollY)) + (db[1] + db[3]) - H + 150, 800 * SLOW);
      const src2 = await center(`${rowSel(bite.sym)} .drawer details > summary`).catch(() => src);
      await g({ x: src2.x - 10, y: src2.y }, 560);
      await nap(120);
      await press();
      mark("sources-open");
      await nap(1600);
      await pose("bite", "sources", { row: rowSel(bite.sym) }, { row: rowSel(bite.sym), drawer: `${rowSel(bite.sym)} .drawer`, sources: `${rowSel(bite.sym)} .drawer details .ledger` });
    });

    // 7 · this scan's CoinGecko meter (rail): every CoinGecko call this visit
    await scene("meter", async () => {
      // the rail is sticky and capped to the viewport height: with the window at the top its bottom card is cut off,
      // so scroll the window until the rail sticks (fully in view), then scroll the rail itself
      await scrollTo(page, 300, 900 * SLOW);
      await nap(300);
      const railSel = await page.evaluate(() => {
        const s = document.querySelector(".scan-more");
        let el: HTMLElement | null = s as HTMLElement | null;
        while (el && el !== document.body) {
          const cs = getComputedStyle(el);
          if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 4) {
            el.setAttribute("data-vc-scroll", "1");
            return "[data-vc-scroll]";
          }
          el = el.parentElement;
        }
        return null;
      });
      const sm = await box(".scan-more");
      if (railSel && sm) {
        const cur = await page.evaluate((s) => (document.querySelector(s) as HTMLElement).scrollTop, railSel);
        await scrollTo(page, cur + sm[1] - 260, 1100 * SLOW, railSel);
      } else if (sm && sm[1] > H - 80) {
        await scrollTo(page, (await page.evaluate(() => window.scrollY)) + sm[1] - 300, 1100 * SLOW);
      }
      await nap(300);
      const s2 = await center(".scan-more > summary");
      await g({ x: s2.x - 60, y: s2.y }, 620);
      await nap(120);
      await press();
      mark("meter-open");
      await nap(1200);
      const over = await page.evaluate(() => { const r = (document.querySelector(".scan-more")?.closest("aside") ?? null) as HTMLElement | null; return r ? { ov: r.scrollWidth - r.clientWidth, sl: r.scrollLeft } : null; });
      if (over && (over.ov > 2 || over.sl)) {
        mark("rail-overflow", { note: JSON.stringify(over) });
        await page.evaluate(() => { const r = (document.querySelector(".scan-more")?.closest("aside") ?? null) as HTMLElement | null; if (r) r.scrollLeft = 0; });
      }
      const sm2 = await box(".scan-more");
      if (railSel && sm2) {
        const cur = await page.evaluate((s) => (document.querySelector(s) as HTMLElement).scrollTop, railSel);
        await scrollTo(page, cur + sm2[1] - 160, 1000 * SLOW, railSel);
      }
      await nap(1600);
      await pose("meter", "meter", { card: "aside .card:has(.scan-more)" }, { card: "aside .card:has(.scan-more)", list: ".meter-list" });
    });

    // 3 · a "Can't be sold" row, opened
    await scene("stuck", async () => {
      const sb = await box("#b-stuck");
      if (!sb) throw new Error("no Can't be sold bucket");
      await scrollTo(page, (await page.evaluate(() => window.scrollY)) + sb[1] - 120, 1300 * SLOW);
      await nap(500);
      // hover, not open: the row's own reason line says why ("no route at this size right now")
      const first = page.locator("#b-stuck li.row > details > summary").first();
      const fb = await first.boundingBox({ timeout: 5000 }).catch(() => null);
      if (fb) {
        await g({ x: fb.x + fb.width * 0.62, y: fb.y + fb.height / 2 }, 700);
        await nap(1300);
      }
      await pose("stuck", "stuck", { bucket: "#b-stuck" }, { bucket: "#b-stuck", row: "#b-stuck li.row" });
    });

    // 4 · what is kept off the stamp (named lines)
    await scene("excluded", async () => {
      const eb = await box("#b-excluded");
      if (!eb) throw new Error("no excluded section");
      await scrollTo(page, (await page.evaluate(() => window.scrollY)) + eb[1] - 120, 1100 * SLOW);
      await nap(1500);
      await pose("excluded", "excluded", { excluded: "#b-excluded", rent: "#b-rent" }, { excluded: "#b-excluded", rent: "#b-rent" });
    });

    // between scenes (not captured): fold the meter's "More about this scan" back and reset the rail's own scroll on both
    // axes; its long endpoint paths can scroll the rail sideways, which slides the slider's thumb out from under the pointer
    await page.evaluate(() => {
      const d = document.querySelector("details.scan-more") as HTMLDetailsElement | null;
      if (d) d.open = false;
      const r = document.querySelector("[data-vc-scroll]") as HTMLElement | null;
      if (r) { r.scrollLeft = 0; r.scrollTop = 0; }
    });
    await nap(500);

    // 5 · the sell-size slider, 100% → toPct, with the biggest bites in view: every figure recomputes in the browser
    await scene("slider", async () => {
      await scrollTo(page, 0, 1300 * SLOW);
      // the stamp (whose figure changes) fully in view, the bites and the cost ladder under it
      const st = await box(".stamp");
      if (st) await scrollTo(page, (await page.evaluate(() => window.scrollY)) + st[1] - 70, 700 * SLOW);
      // the meter scene scrolled the sticky rail's own container down; bring the slider (top of the rail) back into view
      if (await page.locator("[data-vc-scroll]").count()) await scrollTo(page, 0, 800 * SLOW, "[data-vc-scroll]");
      await nap(400);
      await pose("slider", "before", { ...SLIP, out: "output[for=sell-frac]" }, { bites: ".bites", slider: "#sell-frac", stamp: ".stamp" });
      const sb = (await page.locator("#sell-frac").boundingBox({ timeout: 10_000 }))!;
      if (sb.y < 8 || sb.y + sb.height > H - 8) throw new Error(`slider off screen at y=${Math.round(sb.y)}`);
      const thumb = 24;
      const xAt = (v: number) => sb.x + thumb / 2 + ((v - 5) / 95) * (sb.width - thumb);
      const yS = sb.y + sb.height / 2;
      await g({ x: xAt(100), y: yS }, 620);
      await nap(150);
      const hit = await page.evaluate(([x, y]) => (document.elementFromPoint(x, y) as HTMLElement | null)?.id ?? "", [xAt(100), yS] as const);
      if (hit !== "sell-frac") throw new Error(`the slider thumb is not under the pointer (hit: ${hit || "no id"})`);
      await page.mouse.down();
      mark("drag-start");
      await g({ x: xAt(toPct), y: yS }, 1700);
      await page.mouse.up();
      mark("drag-end");
      const v = Number(await page.locator("#sell-frac").inputValue());
      if (!(v < 95)) throw new Error(`the slider did not move (value ${v})`);
      await nap(1800);
      await pose("slider", "after", { ...SLIP, out: "output[for=sell-frac]", ladder: ".ladder" }, { bites: ".bites", slider: "#sell-frac", stamp: ".stamp", out: "output[for=sell-frac]" });
    });

    // 6 · preview a sale of the biggest bite at the slider's size: built, quoted, simulated on mainnet, nothing signed
    await scene("preview", async () => {
      if (!bite) throw new Error("no bite");
      await tagRow(bite.sym);
      const row = page.locator(rowSel(bite.sym)).first();
      const rb = (await row.boundingBox({ timeout: 10_000 }))!;
      await scrollTo(page, (await page.evaluate(() => window.scrollY)) + rb.y - 120, 1200 * SLOW);
      await nap(300);
      // the slider re-sorts and re-renders the rows, which closes the drawer opened in the bite scene: reopen it
      if (!(await page.evaluate((sel) => !!document.querySelector(`${sel} > details[open]`), rowSel(bite.sym)))) {
        const sp = await center(`${rowSel(bite.sym)} > details > summary`);
        await g(sp, 700);
        await nap(120);
        await press();
        mark("row-reopen", { note: bite.sym });
        await nap(1400);
      }
      const pv = page.locator(`${rowSel(bite.sym)} button.linkish`, { hasText: "Preview this sale" }).filter({ visible: true }).first();
      let pb = await pv.boundingBox({ timeout: 10_000 }).catch(() => null);
      if (pb && pb.y + pb.height > H - 30) {
        await scrollTo(page, (await page.evaluate(() => window.scrollY)) + pb.y + pb.height - H + 120, 700 * SLOW);
        pb = await pv.boundingBox({ timeout: 10_000 }).catch(() => null);
      }
      if (!pb) throw new Error("no preview button");
      await pose("preview", "row", { row: rowSel(bite.sym) }, { row: rowSel(bite.sym), preview: `${rowSel(bite.sym)} button.linkish` });
      await g({ x: pb.x + Math.min(160, pb.width / 2), y: pb.y + pb.height / 2 }, 700);
      await nap(150);
      await press();
      mark("preview-click");
      await page.waitForSelector("dialog[open]", { timeout: 20_000 });
      await page.waitForFunction(() => {
        const t = (document.querySelector("dialog[open]") as HTMLElement | null)?.innerText || "";
        return /at least the worst case|failed|refus|cannot|could not|no route/i.test(t);
      }, null, { timeout: 120_000 });
      mark("preview-settled");
      await nap(2400);
      await pose("preview", "sheet", { sheet: "dialog[open]" }, { sheet: "dialog[open]", steps: "dialog[open] .steps, dialog[open] ol, dialog[open] ul" });
      const x = await center("dialog[open] .sheet-x");
      await g(x, 650);
      await nap(120);
      await press();
      await nap(700);
    });

    // 8 · a wallet nobody picked, from the home page's list
    await scene("other", async () => {
      await scrollTo(page, 0, 1000 * SLOW); // the masthead is not sticky: bring it into view before clicking it
      await nap(250);
      const t = await center('.masthead a[href="/#try"], a[href="/#try"]');
      await g(t, 700);
      await nap(120);
      await press();
      await page.waitForURL(`${base}/#try`, { timeout: 8000 }).catch(() => {});
      await nap(1400);
      await pose("other", "try-list", { tries: ".tries" }, { tries: ".tries", other: `a.try[href="/w/${other}"]` });
      const o = await center(`a.try[href="/w/${other}"]`);
      await g({ x: o.x - 80, y: o.y }, 700);
      await nap(120);
      const t0 = Date.now();
      await press();
      await page.evaluate(() => (window as unknown as VC).__vc.watchStart());
      await page.waitForURL(`**/w/${other}`);
      // the home page's own stamp is still on screen during the client-side navigation: wait for this scan's response,
      // then for the new slip's figure (else the pill stops at 0.0 s and the sped-up wait goes unlabelled)
      await waitEv("api-response", t0, 120_000, (e) => e.api === "scan");
      await page.waitForFunction((w) => location.pathname === `/w/${w}` && [...document.querySelectorAll(".claim, .stamp-fig, .empty, .failure")].some((e) => e.getClientRects().length && !e.closest(".saved-slip") && !e.closest(".hero, .home, header")), other, { timeout: 120_000 });
      stopwatch.push({ scene: "other", shown: await page.evaluate(() => (window as unknown as VC).__vc.watchStop("slip on screen")) });
      mark("other-claim");
      await waitEv("anim-end", t0, 60_000, (e) => e.name === "slam" && !e.saved).catch(() => mark("no-slam", { scene: "other" }));
      await nap(1400);
      await page.evaluate(() => (window as unknown as VC).__vc.watchHide());
      mark("watch-hidden");
      await nap(1000);
      await pose("other", "slip", SLIP, { claim: ".claim", stamp: ".stamp", loss: ".loss", head: ".slip-head", bites: ".bites" });
    });

    // 9 · /proof: the accuracy test, the naive baseline, the real transaction
    await scene("proof", async () => {
      await scrollTo(page, 0, 900 * SLOW);
      await nap(250);
      const p = await center('.masthead a[href="/proof"]');
      await g(p, 700);
      await nap(120);
      await press();
      await page.waitForURL(`${base}/proof`, { timeout: 30_000 });
      await nap(1500);
      await pose("proof", "top", { h1: "main h1", k2: "#k2 ~ *" }, { h1: "main h1", k2: "#k2" });
      for (const id of ["k2", "naive", "tx"]) {
        const b = await box(`#${id}`);
        if (!b) continue;
        const sy = await page.evaluate(() => window.scrollY);
        let y = sy + b[1] - 90;
        // the usage counter ("Who has used it") sits right under the receipts; keep it below the fold while it reads 0
        const who = id === "tx" ? await box("#who") : null;
        if (who) y = Math.min(y, sy + who[1] - H - 40);
        await scrollTo(page, y, 1300 * SLOW);
        await nap(1700);
        const sec = `section:has(> #${id}), section:has(#${id})`;
        await pose("proof", id, { section: sec }, { section: sec, h2: `#${id}` });
      }
    });

    // 10 · the receipt's transaction on the explorer the app links (Solscan); the official Solana Explorer if blocked
    let ex: Page | null = null;
    if (want("explorer")) {
      const link = page.locator("a.pf-sig").first();
      const lb = await link.boundingBox({ timeout: 5000 }).catch(() => null);
      if (lb) {
        await scene("tx-click", async () => {
          await g({ x: lb.x + Math.min(120, lb.width / 2), y: lb.y + lb.height / 2 }, 700);
          await nap(200);
          mark("tx-link-hover");
          await nap(600);
        });
        const href = (await link.getAttribute("href")) ?? "";
        const sig = href.split("/tx/")[1]?.split(/[?#]/)[0] ?? "";
        ex = await ctx.newPage();
        await slowAnimations(ex);
        ex.setDefaultTimeout(90_000);
        await ex.goto(href, { waitUntil: "domcontentloaded" }).catch((e) => mark("explorer-error", { note: String(e).slice(0, 200) }));
        await sleep(9000);
        let title = await ex.title().catch(() => "");
        let explorer = "solscan";
        const body = (await ex.evaluate(() => document.body?.innerText?.slice(0, 2000) ?? "").catch(() => "")) || "";
        if (/just a moment|verify you are human|attention required|access denied|cloudflare/i.test(title + " " + body) || !body.includes(sig.slice(0, 8))) {
          mark("solscan-blocked", { note: title });
          explorer = "solana-explorer";
          await ex.goto(`https://explorer.solana.com/tx/${sig}`, { waitUntil: "domcontentloaded" });
          await sleep(9000);
          title = await ex.title().catch(() => "");
        }
        mark("explorer", { note: `${explorer} · ${title}` });
        const exPage = ex;
        await scene(
          "explorer",
          async () => {
            await exPage.mouse.move(W * 0.7, H * 0.6);
            await sleep(2500 * SLOW);
            const bt = (await exPage.evaluate(() => document.body.innerText.replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").slice(0, 6000)).catch(() => "")) || "";
            poses.push({ scene: "explorer", label: explorer, t: Date.now(), url: exPage.url(), scrollY: 0, boxes: {}, text: { body: bt } });
            // the receipt's +USDC change: the leaf that shows it, its row, and the section around it ("Tokens" on the
            // redesigned Solana Explorer, "Token Balances" on the old one)
            const find = () => {
              const leaf = [...document.querySelectorAll("body *")].find((e) => e.children.length === 0 && /^\+2\.98/.test((e.textContent || "").trim()));
              if (!leaf) return null;
              let row: HTMLElement | null = leaf as HTMLElement, sec: HTMLElement | null = null;
              for (let el = leaf.parentElement; el && el !== document.body; el = el.parentElement) {
                const txt = (el.innerText || "").trim();
                if (!sec && /^(tokens|token balances)\b/i.test(txt)) sec = el;
                if (el.getBoundingClientRect().width < 700) row = el;
              }
              while (row && row.parentElement && row.parentElement.getBoundingClientRect().width >= 700 && row.parentElement !== sec && row.getBoundingClientRect().width < 700) row = row.parentElement;
              return { leaf: leaf as HTMLElement, row: row ? (row.parentElement as HTMLElement) : null, sec };
            };
            const tb = await exPage.evaluate((fs) => {
              const f = new Function(`return (${fs})`)()();
              if (!f) return null;
              const r = (f.sec || f.leaf).getBoundingClientRect(), l = f.leaf.getBoundingClientRect();
              return { y: (f.sec ? r.top : l.top - 200) + window.scrollY, leafY: l.top + window.scrollY };
            }, find.toString()).catch(() => null);
            if (tb) {
              await scrollTo(exPage, Math.max(0, Math.max(tb.y - 72, tb.leafY - H + 220)), 1800 * SLOW);
              await sleep(700 * SLOW);
              const bx = await exPage.evaluate((fs) => {
                const f = new Function(`return (${fs})`)()();
                const [card, row, leaf] = [f?.sec, f?.row, f?.leaf].map((el: Element | null | undefined) => { if (!el) return null; const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map((v) => Math.round(v * 10) / 10); });
                return { boxes: { card, row, leaf }, text: { balances: ((f?.sec || f?.row)?.innerText || "").replace(/[ \t]+/g, " ").replace(/\n{2,}/g, "\n").trim().slice(0, 3000) }, scrollY: window.scrollY };
              }, find.toString()).catch(() => null);
              if (bx) poses.push({ scene: "explorer", label: "balances", t: Date.now(), url: exPage.url(), scrollY: bx.scrollY, boxes: bx.boxes, text: bx.text });
              mark("explorer-balances");
            } else {
              mark("explorer-no-balances");
              await scrollTo(exPage, 420, 1600 * SLOW);
            }
            await sleep(2400 * SLOW);
          },
          () => exPage,
        );
      }
    }

    // 11 · /integrations/coingecko: the endpoints the app calls
    if (want("integrations")) {
      if (ex) await ex.close().catch(() => {});
      page = page;
      await scene("integrations", async () => {
        await page.bringToFront();
        await scrollTo(page, 0, 600 * SLOW);
        const c = await center('.masthead a[href="/integrations/coingecko"], a[href="/integrations/coingecko"]');
        await g(c, 700);
        await nap(120);
        await press();
        await page.waitForURL(`${base}/integrations/coingecko`, { timeout: 30_000 });
        await nap(1800);
        await pose("integrations", "top", { main: "main" }, { h1: "main h1" });
        await scrollTo(page, 520, 1800 * SLOW);
        await nap(1500);
        await pose("integrations", "scrolled", { main: "main" }, {});
      });
    }

    const take = { base, wallet, other, slow: SLOW, viewport: { W, H, dsf: DSF }, node, scenes, poses };
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "take.json"), JSON.stringify(take, null, 1));
    const pageEv = await vc().catch(() => [] as Ev[]);
    writeFileSync(join(out, "page-events.json"), JSON.stringify(pageEv, null, 1));
    const t0 = scenes[0]?.t0 ?? Date.now();
    writeOut(figuresFile, {
      what: "the deployed app's visible text at every pose of the demo-video take (assets/demo, kitchen edit): each figure the video shows or speaks; scripts/video-capture.ts",
      base,
      wallet,
      other,
      takeStart: new Date(t0).toISOString(),
      sliderTo: `${toPct}%`,
      capture: `slow motion ×${SLOW} (app timers + CSS animation clock), played back ×${SLOW} faster in the edit; network waits are the only parts shown faster than real time, labelled on screen`,
      scenes: scenes.map((s) => ({ name: s.name, ok: s.ok, err: s.err ?? null, ms: [s.t0 - t0, s.t1 - t0], frames: s.frames.length })),
      stopwatch: stopwatch.map((w) => ({ ...w, what: "the pill's final reading: real time from the scan request until the slip is on screen" })),
      poses: poses.map((p) => ({ scene: p.scene, label: p.label, ms: p.t - t0, url: p.url, text: p.text })),
    });
    console.log(`scenes: ${scenes.map((s) => `${s.name}${s.ok ? "" : "(ERR)"}:${s.frames.length}`).join(" ")}`);
    console.log(`figures: ${poses.length} poses → ${figuresFile}`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
