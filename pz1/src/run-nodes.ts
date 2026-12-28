/** Запускає мережу з трьох вузлів, кожен – окремий процес: node src/run-nodes.ts [--fresh] */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PORTS = [4001, 4002, 4003];
const url = (port: number): string => `http://127.0.0.1:${port}`;

if (process.argv.includes("--fresh")) {
  for (const p of PORTS) rmSync(new URL(`../data/node-${p}.json`, import.meta.url), { force: true });
}
const children = PORTS.map((port) =>
  spawn(process.execPath, [fileURLToPath(new URL("node.ts", import.meta.url)), String(port), ...PORTS.filter((p) => p !== port).map(url)], { stdio: "inherit" }));

const stop = (): void => { for (const c of children) c.kill(); };
process.on("SIGINT", () => { stop(); process.exit(0); });
for (const c of children) c.on("exit", (code) => { if (code) { stop(); process.exit(code); } });
console.log(`Оглядач блоків: ${url(PORTS[0])}\nЗупинити мережу: Ctrl+C\n`);
