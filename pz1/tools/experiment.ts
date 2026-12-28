/** Час майнінгу залежно від складності. Результат: results/mining.json і графік results/mining.svg */
import { writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { createGenesis, mine } from "../src/block.ts";
import { sha256 } from "../src/crypto.ts";

const BITS = [8, 10, 12, 14, 16, 18, 20]; // 4 біти = один шістнадцятковий нуль
const RUNS = 30;

const median = (xs: number[]): number => { const s = [...xs].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
const mean = (xs: number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length;
const std = (xs: number[]): number => { const m = mean(xs); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)); };

await mine({ ...createGenesis().header, difficulty: 2 ** 18 }); // прогрів: перший запуск повільніший через компіляцію коду

const rows = [];
for (const bits of BITS) {
  const times: number[] = [], hashes: number[] = [];
  for (let run = 0; run < RUNS; run++) {
    const header = { ...createGenesis().header, difficulty: 2 ** bits, merkleRoot: sha256(`${bits}-${run}`) };
    const start = performance.now();
    const found = await mine(header);
    times.push(performance.now() - start);
    hashes.push(found!.nonce + 1);
  }
  const row = { bits, hexZeros: bits / 4, difficulty: 2 ** bits, meanMs: mean(times), stdMs: std(times), medianMs: median(times), minMs: Math.min(...times), maxMs: Math.max(...times), meanHashes: mean(hashes), times };
  rows.push(row);
  console.log(`${String(row.hexZeros).padStart(4)} нулів  складність ${String(row.difficulty).padStart(8)}  середній ${row.meanMs.toFixed(2).padStart(9)} мс ± ${row.stdMs.toFixed(2).padStart(8)}  медіана ${row.medianMs.toFixed(2).padStart(8)}  хешів ${Math.round(row.meanHashes)}`);
}
const rate = rows.slice(-3).reduce((s, r) => s + r.meanHashes * RUNS, 0) / rows.slice(-3).reduce((s, r) => s + (r.meanMs * RUNS) / 1000, 0);
console.log(`швидкість: ${Math.round(rate / 1000)} тис. хешів/с, ${cpus()[0].model.trim()}, Node.js ${process.version}`);
writeFileSync(new URL("../results/mining.json", import.meta.url), JSON.stringify({ runs: RUNS, hashesPerSecond: Math.round(rate), cpu: cpus()[0].model.trim(), node: process.version, rows }, null, 1));

// ---------- графік ----------
const [W, H, L, R, T, B] = [900, 520, 90, 30, 30, 70];
const lo = -2, hi = 5; // степені 10 на осі часу, мс
const x = (bits: number): number => L + ((bits - 7) / (21 - 7)) * (W - L - R);
const y = (ms: number): number => H - B - ((Math.log10(Math.max(ms, 10 ** lo)) - lo) / (hi - lo)) * (H - T - B);
const parts: string[] = [];
for (let p = lo; p <= hi; p++) parts.push(`<line x1="${L}" x2="${W - R}" y1="${y(10 ** p)}" y2="${y(10 ** p)}" stroke="#ddd"/><text x="${L - 10}" y="${y(10 ** p) + 5}" text-anchor="end">${10 ** p}</text>`);
for (const r of rows) parts.push(`<text x="${x(r.bits)}" y="${H - B + 24}" text-anchor="middle">${String(r.hexZeros).replace(".", ",")}</text>`);
parts.push(`<path d="${rows.map((r, i) => `${i ? "L" : "M"}${x(r.bits)},${y((r.difficulty / rate) * 1000)}`).join("")}" stroke="#999" stroke-dasharray="7 5" fill="none" stroke-width="2"/>`);
for (const r of rows) {
  for (const t of r.times) parts.push(`<circle cx="${x(r.bits)}" cy="${y(t)}" r="3" fill="#2f6fb3" opacity="0.25"/>`);
  const low = Math.max(r.meanMs - r.stdMs, r.minMs);
  parts.push(`<path d="M${x(r.bits)},${y(r.meanMs + r.stdMs)}V${y(low)}m-8,0h16M${x(r.bits) - 8},${y(r.meanMs + r.stdMs)}h16" stroke="#c0392b" stroke-width="2"/><circle cx="${x(r.bits)}" cy="${y(r.meanMs)}" r="6" fill="#c0392b"/>`);
}
parts.push(`<text x="${(W + L) / 2}" y="${H - 18}" text-anchor="middle">Складність, шістнадцяткових нулів</text>`,
  `<text transform="translate(24 ${H / 2}) rotate(-90)" text-anchor="middle">Час майнінгу, мс (логарифмічна вісь)</text>`,
  `<g transform="translate(${L + 20} ${T + 14})"><circle r="6" fill="#c0392b"/><text x="14" y="5">середнє ± стандартне відхилення (n = ${RUNS})</text><circle cy="24" r="3" fill="#2f6fb3" opacity="0.5"/><text x="14" y="29">окремий запуск</text><path d="M-9,48h18" stroke="#999" stroke-width="2" stroke-dasharray="7 5"/><text x="14" y="53">теорія: складність / швидкість</text></g>`);
writeFileSync(new URL("../results/mining.svg", import.meta.url), `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" font-family="Arial, sans-serif" font-size="15"><rect width="100%" height="100%" fill="#fff"/>${parts.join("\n")}</svg>\n`);
