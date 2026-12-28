/** Три вузли окремими процесами: обмін блоками, штучне розгалуження і його розв'язання. */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { addressOf, generateKeys, type KeyPair } from "../src/crypto.ts";
import { createTransfer } from "../src/transaction.ts";

const PORTS = [4101, 4102, 4103];
const url = (p: number): string => `http://127.0.0.1:${p}`;
const dir = mkdtempSync(join(tmpdir(), "nc-demo-"));
const nodes = PORTS.map((p) => spawn(process.execPath, [fileURLToPath(new URL("../src/node.ts", import.meta.url)), String(p), ...PORTS.filter((x) => x !== p).map(url)],
  { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, NC_DATA_DIR: dir } }));

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
async function call(port: number, path: string, body?: unknown): Promise<any> {
  const r = await fetch(url(port) + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  const data = await r.json();
  if (!r.ok) throw new Error(data.error);
  return data;
}
async function show(title: string): Promise<string[]> {
  await sleep(500);
  console.log(`\n${title}`);
  const all = await Promise.all(PORTS.map((p) => call(p, "/status")));
  all.forEach((s, i) => console.log(`  вузол ${"ABC"[i]} :${PORTS[i]}  висота ${s.height}  останній блок ${s.tip.slice(0, 12)}…  робота ${s.work}  у черзі ${s.mempool}  ${s.online ? "" : "(від'єднано)"}`));
  return all.map((s) => s.tip);
}

const [A, B, C] = PORTS;
const [alice, bob, carol] = [generateKeys(), generateKeys(), generateKeys()];
const address = (k: KeyPair): string => addressOf(k.publicKey);
const same = (tips: string[]): boolean => new Set(tips).size === 1;

try {
  for (let i = 0; i < 50; i++) {
    try { await Promise.all(PORTS.map((p) => call(p, "/status"))); break; } catch { await sleep(200); }
  }
  const mineAt = async (port: number, who: KeyPair): Promise<void> => { await call(port, "/mine", { miner: address(who) }); await sleep(300); };
  const bobAt = async (port: number): Promise<number> => (await call(port, "/balance/" + address(bob))).balance;

  await mineAt(A, alice);
  await mineAt(B, alice);
  const first = await show("1. Блок 1 намайнив A, блок 2 намайнив B: ланцюг однаковий у всіх");

  await call(A, "/tx", createTransfer(alice, address(bob), 40, 2, 0));
  await show("2. Аліса надіслала Бобу 40 через вузол A: транзакція є в черзі кожного вузла");
  await mineAt(C, carol);
  await show("3. Блок 3 з цим переказом намайнив C, черга спорожніла");

  await call(C, "/online", { online: false });
  await call(A, "/tx", createTransfer(alice, address(bob), 5, 1, 1));
  await mineAt(A, alice);
  await mineAt(C, carol);
  await mineAt(C, carol);
  const split = await show("4. C від'єднано. A підтвердив у блоці 4 ще один переказ на 5, а C сам знайшов порожні блоки 4 і 5: розгалуження");
  console.log(`  баланс Боба: на A ${await bobAt(A)}, на C ${await bobAt(C)}`);

  await call(C, "/online", { online: true });
  const merged = await show("5. C повернувся: A і B відкинули свій блок 4, бо в гілці C більше роботи, а переказ на 5 знову в черзі");
  console.log(`  баланс Боба: на A ${await bobAt(A)}, на C ${await bobAt(C)}`);

  await mineAt(B, alice);
  const final = await show("6. B намайнив блок 6: переказ підтверджено вдруге, тепер на всіх вузлах");
  const balances = await Promise.all(PORTS.map(bobAt));
  const checks = await Promise.all(PORTS.map(async (p) => (await call(p, "/validate")).valid));
  console.log(`  баланс Боба на трьох вузлах: ${balances.join(", ")}; повна перевірка: ${checks.map((v) => (v ? "коректний" : "ЗІПСОВАНО")).join(", ")}`);

  const fine = same(first) && !same(split) && same(merged) && same(final) && checks.every(Boolean);
  console.log(fine ? "\nВузли прийшли до однієї історії" : "\nПОМИЛКА: вузли не узгодилися");
  process.exitCode = fine ? 0 : 1;
} finally {
  for (const n of nodes) n.kill();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
