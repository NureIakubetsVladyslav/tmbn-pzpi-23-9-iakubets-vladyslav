import "./setup.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Node } from "../src/node.ts";
import { txId } from "../src/transaction.ts";
import { pay, user } from "./helpers.ts";

const PORTS = [4201, 4202, 4203];
const url = (p: number): string => `http://127.0.0.1:${p}`;
const nodes = PORTS.map((p) => new Node(p, null, PORTS.filter((x) => x !== p).map(url)));
const [a, b, c] = nodes;
const alice = user(), bob = user();
console.log = () => {}; // журнал вузлів у виводі тестів зайвий

async function until(what: () => boolean): Promise<void> {
  for (let i = 0; i < 100; i++) { if (what()) return; await new Promise((r) => setTimeout(r, 30)); }
  assert.fail("вузли не узгодилися за 3 секунди");
}
const post = (path: string, body: unknown): Promise<Response> => fetch(url(PORTS[0]) + path, { method: "POST", body: JSON.stringify(body) });

before(() => Promise.all(nodes.map((n) => n.listen())));
after(() => nodes.forEach((n) => n.close()));

test("блок і транзакція доходять до всіх трьох вузлів", async () => {
  await a.mine(alice.address);
  await until(() => nodes.every((n) => n.chain.tip.hash === a.chain.tip.hash));
  const id = b.submit(pay(alice, bob, 10, 1, 0));
  await until(() => nodes.every((n) => n.chain.mempool.has(id)));
});

test("після від'єднання перемагає гілка з більшою роботою, а переказ повертається в чергу всіх вузлів", async () => {
  c.online = false;
  await a.mine(alice.address);
  await until(() => b.chain.tip.hash === a.chain.tip.hash);
  const late = a.submit(pay(alice, bob, 3, 1, 1));
  await a.mine(alice.address);
  c.chain.mempool.clear();
  for (let i = 0; i < 3; i++) await c.mine(bob.address);
  c.online = true;
  await c.sync();
  await until(() => nodes.every((n) => n.chain.tip.hash === c.chain.tip.hash && n.chain.mempool.has(late)));
  assert.equal(a.chain.account(bob.address).balance, 150);
});

test("API пояснює причину відмови", async () => {
  const bad = { ...pay(alice, bob, 1, 1, 9) };
  const r = await post("/tx", bad);
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /NONCE: отримано 9/);
  assert.equal((await post("/tx", "сміття")).status, 400);
  assert.equal((await post("/mine", { miner: "xyz" })).status, 400);
  assert.equal((await fetch(url(PORTS[0]) + "/tx/" + txId(bad))).status, 404);
});

test("підроблений блок від сусіда не приймається", async () => {
  const height = a.chain.blocks.length;
  const block = structuredClone(a.chain.tip);
  block.header.index++;
  block.header.prevHash = a.chain.tip.hash;
  block.hash = "0".repeat(64); // «ідеальний» хеш, який не відповідає заголовку
  assert.equal((await post("/p2p/block", { block, from: url(PORTS[1]) })).status, 400);
  assert.equal(a.chain.blocks.length, height);
});
