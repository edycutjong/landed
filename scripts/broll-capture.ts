// broll-capture — record the README b-roll (docs/broll.gif) from the DEPLOYED app: one real take of paste a wallet → live
// scan → the struck CoinGecko figure → the stamp → the sell-size slider → back home. Nothing is mocked: the scan, the
// prices, the pools and every figure are the live app's own.
//
// What the script adds on top of the page, and why (all pointer-events: none, drawn over the app, never inside it):
//   - a pointer, click rings and key caps: headless Chromium shows no cursor or keyboard, so these mark the real input
//     events the script sends (mouse moves, clicks, the paste);
//   - a stopwatch label during the scan: the edit speeds the wait up, so the label shows the REAL elapsed time and says
//     "sped up".
// Every distinct figure the slip shows during the take is written to bench/broll-figures-<UTC>.json, so each number in
// the GIF greps to bench/. Raw frames + event times go to --out (outside the repo; the edit happens there).
//   npx tsx scripts/broll-capture.ts --out <dir> [--base URL] [--wallet ADDRESS] [--width 1280] [--height 800] [--to 10]
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium, type Page } from "@playwright/test";
import { parseArgs, rejectUnknown, stamp, writeOut, fail } from "./cli-util";
import { repoRoot } from "../lib/keyfile";
import demo from "../seed/demo-wallets.json";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

// Overlay + in-page recorder. Runs before the app's scripts on every document; client-side navigation keeps it.
const OVERLAY = String.raw`(() => {
  if (window.__broll) return;
  const now = () => performance.timeOrigin + performance.now();
  const B = { ev: [], figs: [], mark(type, data) { B.ev.push(Object.assign({ type, t: now(), path: location.pathname }, data || {})); } };
  window.__broll = B;
  // slow motion for a load-proof capture: the app's timers run SLOW× longer (CSS animations are slowed by the CDP
  // Animation domain); the edit plays the take back SLOW× faster, so every animation shows at its real speed
  const SLOW = window.__brollSlow || 1;
  if (SLOW !== 1) {
    const st = window.setTimeout.bind(window), si = window.setInterval.bind(window);
    window.setTimeout = (fn, d, ...a) => st(fn, (Number(d) || 0) * SLOW, ...a);
    window.setInterval = (fn, d, ...a) => si(fn, (Number(d) || 0) * SLOW, ...a);
  }
  // observe (never alter) the scan request: the stopwatch stops when the scan's data arrives
  const of = window.fetch.bind(window);
  window.fetch = (...args) => {
    const u = String((args[0] && args[0].url) || args[0]);
    const p = of(...args);
    if (u.includes('/api/scan')) {
      B.mark('scan-request', { url: u }); B.clockStart();
      p.then((r) => {
        B.mark('scan-response', { status: r.status }); stopWatch();
        r.clone().json().then((j) => { const c = !!(j && j.scan && j.scan.cached); B.mark('scan-cached', { cached: c }); if (c && watch) watch.querySelector('span').textContent = 'cached scan'; }).catch(() => {});
      }, () => B.mark('scan-error'));
    }
    return p;
  };
  const css = ` + "`" + String.raw`
#broll-ui{position:fixed;inset:0;pointer-events:none;z-index:2147483647}
#broll-ptr{position:absolute;left:0;top:0;width:28px;height:28px;display:none;will-change:transform}
#broll-ptr svg{display:block;transform-origin:4px 3px;transition:transform 90ms ease-out;filter:drop-shadow(0 2px 2.5px rgba(29,27,22,.38))}
#broll-ptr.down svg{transform:scale(.84)}
.broll-ring{position:absolute;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;border:2.5px solid #1d1b16;animation:broll-ring 560ms cubic-bezier(.22,1,.36,1) forwards}
@keyframes broll-ring{from{transform:scale(.3);opacity:.75}to{transform:scale(1.3);opacity:0}}
.broll-key{position:absolute;display:flex;align-items:center;gap:8px;font:700 19px/1 var(--font-data),"Courier New",monospace;color:#1d1b16;animation:broll-key 1000ms cubic-bezier(.22,1,.36,1) forwards}
.broll-key kbd{display:inline-flex;align-items:center;justify-content:center;min-width:36px;height:36px;padding:0 10px;border-radius:9px;background:#faf5e8;border:1.5px solid #1d1b16;box-shadow:0 3px 0 #1d1b16;font:inherit}
.broll-key span{font:700 18px/1 var(--font-body),system-ui,sans-serif;color:#3f3a30;letter-spacing:.02em}
@keyframes broll-key{0%{opacity:0;transform:translateY(6px)}14%{opacity:1;transform:none}78%{opacity:1}100%{opacity:0}}
#broll-watch{position:absolute;left:50%;bottom:30px;white-space:nowrap;transform:translate(-50%,8px);display:flex;align-items:center;gap:14px;padding:15px 28px 15px 21px;border-radius:999px;background:#1d1b16;color:#faf5e8;font:700 29px/1 var(--font-data),"Courier New",monospace;opacity:0;transition:opacity 160ms ease,transform 160ms ease;box-shadow:0 12px 28px -12px rgba(29,27,22,.65)}
#broll-watch.off{transition:none}
#broll-watch.on{opacity:1;transform:translate(-50%,0)}
#broll-watch svg{flex:none}
#broll-watch b{font-variant-numeric:tabular-nums;min-width:4.2ch;text-align:right;font-weight:700}
#broll-watch i{font:800 22px/1 var(--font-body),system-ui,sans-serif;font-style:normal;color:#f2dd9b;letter-spacing:.04em;text-transform:uppercase}
` + "`" + String.raw`;
  let ui, ptr, watch, watchT0 = 0, watching = false;
  function mount() {
    if (ui && document.body.contains(ui)) return;
    const st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    ui = document.createElement('div'); ui.id = 'broll-ui'; ui.setAttribute('aria-hidden', 'true');
    ui.innerHTML = '<div id="broll-ptr"><svg width="28" height="28" viewBox="0 0 28 28"><path d="M4 3 L4 22.5 L9.2 17.6 L12.6 25.2 L15.9 23.8 L12.6 16.3 L19.6 16.3 Z" fill="#1d1b16" stroke="#faf5e8" stroke-width="1.6" stroke-linejoin="round"/></svg></div>'
      + '<div id="broll-watch"><svg width="35" height="22" viewBox="0 0 22 14"><path d="M1 1 L10 7 L1 13 Z M11 1 L20 7 L11 13 Z" fill="#faf5e8"/></svg><span>live scan, real time</span><b>0.0 s</b><i>video sped up here</i></div>';
    document.body.appendChild(ui);
    ptr = ui.querySelector('#broll-ptr'); watch = ui.querySelector('#broll-watch');
  }
  const ready = () => { mount(); observe(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true }); else ready();
  addEventListener('mousemove', (e) => { if (!ptr) return; ptr.style.display = 'block'; ptr.style.transform = 'translate(' + (e.clientX - 4) + 'px,' + (e.clientY - 3) + 'px)'; }, true);
  addEventListener('mousedown', (e) => {
    if (!ptr) return; ptr.classList.add('down');
    const r = document.createElement('div'); r.className = 'broll-ring'; r.style.left = e.clientX + 'px'; r.style.top = e.clientY + 'px';
    ui.appendChild(r); setTimeout(() => r.remove(), 700);
  }, true);
  addEventListener('mouseup', () => ptr && ptr.classList.remove('down'), true);
  B.key = (keys, label, x, y) => {
    mount();
    ui.querySelectorAll('.broll-key').forEach((o) => o.remove());
    const k = document.createElement('div'); k.className = 'broll-key';
    k.innerHTML = keys.map((c) => '<kbd>' + c + '</kbd>').join('') + (label ? '<span>' + label + '</span>' : '');
    k.style.left = x + 'px'; k.style.top = y + 'px'; ui.appendChild(k); setTimeout(() => k.remove(), 1100);
    B.mark('key', { keys: keys.join('+') });
  };
  // the pill shows from the paste (the sped-up stretch); the clock counts only the scan request -> response (network +
  // server), so the number it shows does not include this capture machine's rendering time
  B.watchStart = () => { mount(); watch.classList.add('on'); B.mark('watch-start'); };
  B.clockStart = () => { if (watching || !watch) return; watchT0 = now(); watching = true; B.mark('clock-start'); tick(); };
  function stopWatch() {
    if (!watching) return;
    watching = false; B.mark('watch-stop');
    watch.querySelector('b').textContent = ((now() - watchT0) / 1000).toFixed(1) + ' s';
  }
  function tick() {
    if (!watching) return;
    watch.querySelector('b').textContent = ((now() - watchT0) / 1000).toFixed(1) + ' s';
    requestAnimationFrame(tick);
  }
  // the figures on screen, every time they change (claim, stamp, loss, band, reconciliation, slider, stub, bites)
  const SEL = ['.slip-head', '.scope', '.claim', '.stamp-cap', '.stamp-fig', '.loss', '.band', '.band-sub', '.slip-total', '.stub', '.bites', '.ladder', 'output[for=sell-frac]', '.counting'];
  let last = '', queued = false, seenClaim = false, seenSlam = false, lastPath = location.pathname;
  const live = (s) => { for (const el of document.querySelectorAll(s)) if (!el.closest('.saved-slip') && el.getClientRects().length) return el; return null; };
  function snap() {
    queued = false;
    if (location.pathname !== lastPath) { lastPath = location.pathname; if (ui) ui.querySelectorAll('.broll-key').forEach((o) => o.remove()); }
    const f = {};
    // only the live slip: the home page stays mounted (hidden) after a client-side visit, and its saved slip has the
    // same class names; a hidden element has no client rects
    for (const s of SEL) { const el = live(s); if (el) f[s] = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim(); }
    const claim = f['.claim'] || '';
    if (!seenClaim && claim && location.pathname.startsWith('/w/')) {
      seenClaim = true; stopWatch(); B.mark('claim-first');
      watch.classList.add('off'); watch.classList.remove('on');
    }
    if (!seenSlam && location.pathname.startsWith('/w/') && live('.stamp.slam')) { seenSlam = true; B.mark('slam'); }
    const j = JSON.stringify(f);
    if (j !== last) { last = j; B.figs.push({ t: now(), path: location.pathname, f }); }
  }
  function observe() {
    new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(snap); } }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'value'] });
    snap();
  }
  addEventListener('animationend', (e) => { const el = e.target; if (el && el.classList && el.classList.contains('stamp') && e.animationName === 'slam' && !el.closest('.saved-slip') && location.pathname.startsWith('/w/')) B.mark('stamp-settled'); }, true);
})();`;

type Pt = { x: number; y: number };

async function centerOf(page: Page, sel: string): Promise<Pt> {
  const b = await page.locator(sel).filter({ visible: true }).first().boundingBox(); // the kept home page is hidden, not gone
  if (!b) throw new Error(`no box for ${sel}`);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
}

/** Glide the pointer along an eased path (a person's hand, not a teleport). */
async function glide(page: Page, from: Pt, to: Pt, ms: number): Promise<Pt> {
  const n = Math.max(6, Math.round(ms / 33));
  const t0 = Date.now();
  for (let i = 1; i <= n; i++) {
    const k = ease(i / n);
    // a slight arc so the move reads as a hand
    const arc = Math.sin(Math.PI * (i / n)) * Math.min(40, Math.hypot(to.x - from.x, to.y - from.y) * 0.08);
    await page.mouse.move(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k - arc);
    const due = t0 + (ms * i) / n;
    const wait = due - Date.now();
    if (wait > 0) await sleep(wait);
  }
  return to;
}

async function press(page: Page, slow = 1) {
  await page.mouse.down();
  await sleep(85 * slow);
  await page.mouse.up();
}

/** CDP screencast → raw JPEG frames on disk, each with its own swap timestamp (epoch seconds). */
async function startScreencast(page: Page, dir: string, dev: { w: number; h: number }) {
  mkdirSync(dir, { recursive: true });
  const cdp = await page.context().newCDPSession(page);
  const index: { i: number; ts: number; recvMs: number }[] = [];
  const bufs: Buffer[] = []; // kept in memory during the take: a disk write per frame stalls input under load
  let size: { w: number; h: number } | null = null;
  cdp.on("Page.screencastFrame", (ev: { data: string; sessionId: number; metadata: { timestamp?: number; deviceWidth: number; deviceHeight: number } }) => {
    cdp.send("Page.screencastFrameAck", { sessionId: ev.sessionId }).catch(() => {});
    const i = index.length;
    bufs.push(Buffer.from(ev.data, "base64"));
    index.push({ i, ts: ev.metadata.timestamp ?? Date.now() / 1000, recvMs: Date.now() });
    size ??= { w: ev.metadata.deviceWidth, h: ev.metadata.deviceHeight };
  });
  await cdp.send("Page.startScreencast", { format: "jpeg", quality: 92, everyNthFrame: 1, maxWidth: dev.w, maxHeight: dev.h });
  for (let i = 0; i < 200 && index.length === 0; i++) await sleep(20);
  if (!index.length) throw new Error("no screencast frame within 4 s");
  return {
    index,
    size: () => size,
    stop: async () => {
      await cdp.send("Page.stopScreencast").catch(() => {});
      await cdp.detach().catch(() => {});
      bufs.forEach((b, i) => writeFileSync(join(dir, `${String(i).padStart(5, "0")}.jpg`), b));
    },
  };
}

async function main() {
  const known = ["base", "wallet", "out", "width", "height", "to", "slow"];
  const flags = ["cold"];
  const args = parseArgs(process.argv.slice(2), known);
  rejectUnknown(args, [...known, ...flags]);
  const warm = !args.flags.has("cold");
  const base = (args.values.get("base") ?? "https://landed-slip.vercel.app").replace(/\/$/, "");
  const wallet = args.values.get("wallet") ?? (demo as { buildWallet?: { address: string } }).buildWallet?.address;
  const outArg = args.values.get("out");
  if (!wallet) fail("no --wallet and no buildWallet in seed/demo-wallets.json");
  if (!outArg) fail("--out <dir> is required (raw frames stay outside the repo)");
  const out = resolve(outArg);
  if (out.startsWith(repoRoot())) fail("--out must be outside the repo: raw frames are not committed");
  const W = Number(args.values.get("width") ?? 1280);
  const H = Number(args.values.get("height") ?? 800);
  const toPct = Number(args.values.get("to") ?? 10);
  const SLOW = Number(args.values.get("slow") ?? 3); // capture in slow motion; the edit plays it back SLOW× faster
  const nap = (ms: number) => sleep(ms * SLOW);

  const browser = await chromium.launch({ ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}), args: ["--force-device-scale-factor=2"] });
  try {
    const ctx = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, reducedMotion: "no-preference", colorScheme: "light" });
    const page = await ctx.newPage();
    page.setDefaultTimeout(180_000);
    page.setDefaultNavigationTimeout(180_000);
    await page.addInitScript(`window.__brollSlow = ${SLOW};`);
    await page.addInitScript(OVERLAY);
    const node: { type: string; t: number; [k: string]: unknown }[] = [];
    const mark = (type: string, data: Record<string, unknown> = {}) => {
      node.push({ type, t: Date.now(), ...data });
      console.error(`[${new Date().toISOString().slice(11, 23)}] ${type}`);
    };

    await page.goto(`${base}/`, { waitUntil: "load" });
    mark("home-loaded");
    const anim = await page.context().newCDPSession(page);
    await anim.send("Animation.enable");
    await anim.send("Animation.setPlaybackRate", { playbackRate: 1 / SLOW });
    await nap(1800); // the home headline's strike + stamp finish drawing
    // pre-roll: the address typed into the field, NOT submitted, then blurred. The app keeps a visited page's state
    // (cacheComponents), so the logo click at the end returns to exactly this: the loop point. The slip route is
    // still unvisited, so its stamp animates in full.
    if (warm) {
      // warm cache: the take's slip then paints the deepened scan at once (no mid-reveal refinement) and says
      // "(reused: scanned under 10 min ago)" from its first frame; the pill shows the warm request time
      for (const api of ["scan", "deepen"]) {
        const r = await ctx.request.get(`${base}/api/${api}?address=${wallet}`, { timeout: 120_000 });
        mark(`warm-${api}`, { status: r.status() });
      }
    }
    await page.locator("#addr").fill(wallet!);
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await nap(300);
    let at = await centerOf(page, ".brand");
    await page.mouse.move(at.x, at.y);
    await nap(400);

    // a glide = pointer travel with a planned duration; marks let the edit hold it to the plan if moves lag under load
    const g = async (from: Pt, to: Pt, ms: number) => {
      mark("glide-start", { ms });
      const r = await glide(page, from, to, ms * SLOW);
      mark("glide-end", { ms });
      return r;
    };
    const rec = await startScreencast(page, join(out, "frames"), { w: W * 2, h: H * 2 });
    mark("take-start");
    await nap(80);

    // 1. clear the field and paste a wallet address (the app's own onPaste opens the slip at once)
    const input = await centerOf(page, "#addr");
    at = await g(at, { x: input.x - 40, y: input.y + 3 }, 480);
    await press(page, SLOW);
    mark("input-click");
    await nap(120);
    const ib = (await page.locator("#addr").boundingBox())!;
    const bb = (await page.locator(".paste-form button").boundingBox())!;
    const keyAt = [bb.x, Math.max(ib.y + ib.height, bb.y + bb.height) + 7]; // under the button, clear of the Try list label
    type BW = { __broll: { key: (k: string[], l: string, x: number, y: number) => void; mark: (t: string) => void; watchStart: () => void } };
    const cap = (keys: string[], label: string) => page.evaluate(([k, l, x, y]) => (window as unknown as BW).__broll.key(k as string[], l as string, x as number, y as number), [keys, label, keyAt[0], keyAt[1]] as const);
    await cap(["⌘", "A"], "select");
    await page.keyboard.press("ControlOrMeta+A");
    const selected = await page.evaluate(() => {
      const el = document.querySelector("#addr") as HTMLInputElement;
      return el.selectionStart === 0 && el.selectionEnd === el.value.length;
    });
    if (!selected) await page.evaluate(() => (document.querySelector("#addr") as HTMLInputElement).select());
    mark("select-all", { viaKey: selected });
    await nap(300);
    await cap(["⌫"], "clear");
    await page.keyboard.press("Backspace");
    mark("cleared", { empty: await page.evaluate(() => (document.querySelector("#addr") as HTMLInputElement).value === "") });
    await nap(380);
    await cap(["⌘", "V"], "paste");
    await nap(100);
    await page.evaluate((a) => {
      const B = (window as unknown as BW).__broll;
      const dt = new DataTransfer();
      dt.setData("text/plain", a);
      B.mark("paste");
      B.watchStart();
      document.querySelector("#addr")!.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, wallet!);
    mark("paste");

    // 2. the live scan, the struck CoinGecko figure, the stamp
    await page.waitForURL(`**/w/${wallet}`);
    await page.waitForFunction(() => (window as unknown as { __broll: { ev: { type: string }[] } }).__broll.ev.some((e) => e.type === "stamp-settled" && String((e as { path?: string }).path).startsWith("/w/")), null, { timeout: 180_000 });
    mark("stamp-settled");
    await nap(1700); // hold the stamped slip: the moment to read

    // 3. the sell-size slider: every figure recomputes in the browser (no quote is sent)
    const sb = (await page.locator("#sell-frac").boundingBox())!;
    const thumb = 24;
    const xAt = (v: number) => sb.x + thumb / 2 + ((v - 5) / 95) * (sb.width - thumb);
    const yS = sb.y + sb.height / 2;
    at = await g(at, { x: xAt(100), y: yS }, 560);
    await nap(120);
    await page.mouse.down();
    mark("drag-start");
    await g({ x: xAt(100), y: yS }, { x: xAt(toPct), y: yS }, 1500);
    mark("drag-low");
    await nap(450);
    await g({ x: xAt(toPct), y: yS }, { x: xAt(100), y: yS }, 900);
    await page.mouse.up();
    mark("drag-end");
    at = { x: xAt(100), y: yS };
    await nap(80);

    // 4. home again (the loop point): the logo returns to the pre-roll state the take started on
    const brand = await centerOf(page, ".brand");
    at = await g(at, brand, 480);
    await press(page, SLOW);
    mark("home-click");
    await page.waitForURL(`${base}/`);
    await page.waitForSelector("#addr");
    mark("home-rendered");
    // the kept home page replays its CSS animations when shown again: the headline strike (900 ms) and the saved
    // slip's stamp (450 ms delay + 750 ms slam); both settle before the loop point, so the last frame matches the first
    await nap(1400);
    await page.mouse.move(brand.x + 0.5, brand.y); // refresh :hover under a still pointer
    await nap(150);
    mark("take-end");
    await rec.stop();

    const pageEv = await page.evaluate(() => (window as unknown as { __broll: { ev: unknown[]; figs: unknown[] } }).__broll);
    const take = { base, wallet, slow: SLOW, viewport: { W, H, dsf: 2 }, frameSize: rec.size(), node, page: pageEv.ev, frames: rec.index };
    writeFileSync(join(out, "take.json"), JSON.stringify(take, null, 1));

    // figures: every distinct state of the slip's figures during the take, relative to the take start
    const t0 = node.find((e) => e.type === "take-start")!.t;
    const figs = (pageEv.figs as { t: number; path: string; f: Record<string, string> }[]).filter((x) => x.t >= t0 && x.path.startsWith("/w/"));
    const file = join(repoRoot(), "bench", `broll-figures-${stamp()}.json`);
    writeOut(file, {
      what: "every distinct state of the figures on the deployed slip during the b-roll take (docs/broll.gif), read from the page as it rendered them; scripts/broll-capture.ts",
      url: `${base}/w/${wallet}`,
      wallet,
      takeStart: new Date(t0).toISOString(),
      sliderSweep: `100% → ${toPct}% → 100%`,
      cache: warm ? "warm (the scan and its deepened pools were fetched just before the take; the slip says cached)" : "cold",
      capture: `slow motion ×${SLOW} (app timers + CSS animation clock), played back ×${SLOW} faster in the edit; the scan wait is the one part shown faster than real time, labelled on screen`,
      events: (pageEv.ev as { type: string; t: number }[]).filter((e) => e.t >= t0).map((e) => ({ type: e.type, ms: Math.round(e.t - t0) })),
      states: figs.map((x) => ({ ms: Math.round(x.t - t0), ...x.f })),
    });
    console.log(`frames: ${rec.index.length} (${JSON.stringify(rec.size())}) → ${join(out, "frames")}`);
    console.log(`figures: ${figs.length} states → ${file}`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
