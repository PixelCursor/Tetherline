/// <reference lib="dom" />
/**
 * The link preview (public/og.jpg): the autopilot plays a real round, then the finished base is photographed
 * without the HUD and with the game's name on it. Same seed, same picture.
 *   npm run og [-- --seed 7 --minutes 70 --zoom 0.58 --x 61 --y 124 --out public/og.jpg]
 * --x/--y is the tile in the middle (the defaults put this round's Space Elevator on the right). A JPEG, because 256 colours band the sky.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { content } from '../src/content';
import { recordToText, toSaveRecord } from '../src/save/serialize';
import { playRound } from '../src/sim/bot-run';
// @ts-expect-error plain JS helper without types
import { BASE_URL, ROOT, build, launchBrowser, openGame, startPreview } from './lib/preview.mjs';

const { values } = parseArgs({
  options: {
    seed: { type: 'string', default: '7' },
    minutes: { type: 'string', default: '70' },
    zoom: { type: 'string', default: '0.58' },
    x: { type: 'string', default: '61' },
    y: { type: 'string', default: '124' },
    out: { type: 'string', default: 'public/og.jpg' },
    'no-build': { type: 'boolean', default: false },
  },
});

const round = playRound(content, { seed: Number(values.seed), size: 'medium', minutes: Number(values.minutes) });
console.log(`round: ${round.world.state.buildings.length} buildings, won at minute ${round.won ?? '-'}`);
const save = recordToText(toSaveRecord(round.world, 0));

/** Puts the save into slot 1 of a fresh browser profile (runs in the page; mirrors textToRecord and the store of save/slots.ts). */
async function storeSave(text: string): Promise<void> {
  const record: unknown = JSON.parse(text, (_key, v) => {
    if (!v?.$typed) return v;
    const bytes = Uint8Array.from(atob(v.b64), (c) => c.charCodeAt(0));
    return new (globalThis as never as Record<string, new (b: ArrayBuffer) => unknown>)[v.$typed]!(bytes.buffer);
  });
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('groundbreak', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('saves');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('saves', 'readwrite');
    tx.objectStore('saves').put(record, 'v2-slot-1');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

const TITLE = `<div style="position:fixed;inset:0;z-index:9;display:flex;flex-direction:column;justify-content:flex-end;padding:0 0 52px 60px;color:#fff;
  background:linear-gradient(78deg,rgb(11 16 32/.94) 0%,rgb(11 16 32/.8) 26%,rgb(11 16 32/0) 58%)">
  <div style="font:800 104px/1 var(--font-display);letter-spacing:-.035em">Tetherline</div>
  <div style="font:600 34px/1.3 var(--font-body);margin-top:18px;color:#d5e6ee">Build a factory.<br>Raise a Space Elevator.</div></div>`;

if (!values['no-build']) build();
const stop = await startPreview();
const browser = await launchBrowser();
try {
  const context = await browser.newContext({ viewport: { width: 1200, height: 630 } });
  const blank = await context.newPage();
  await blank.goto(`${BASE_URL}favicon.svg`); // same origin, without starting the game
  await blank.evaluate(storeSave, save);
  await blank.close();
  const errors: string[] = [];
  const page = await openGame(context, `${BASE_URL}?slot=1&dev&manual&zoom=${values.zoom}`, errors);
  await page.evaluate(
    ({ x, y, title }: { x: number; y: number; title: string }) => {
      const { view, step } = (window as never as { groundbreak: { view: { centreOnCore(): void; screenOfTile(x: number, y: number): { x: number; y: number }; camera: { x: number; y: number; zoom: number } }; step(n: number): void } }).groundbreak;
      view.centreOnCore();
      step(1);
      const at = view.screenOfTile(x, y);
      view.camera.x += (at.x - innerWidth / 2) / view.camera.zoom;
      view.camera.y += (at.y - innerHeight / 2) / view.camera.zoom;
      step(60);
      document.getElementById('ui')!.style.display = 'none';
      document.body.insertAdjacentHTML('beforeend', title);
    },
    { x: Number(values.x), y: Number(values.y), title: TITLE },
  );
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(ROOT, values.out), type: 'jpeg', quality: 90 });
  if (errors.length) throw new Error(errors.join('\n'));
  console.log(`saved ${values.out}`);
} finally {
  await browser.close();
  stop();
}
