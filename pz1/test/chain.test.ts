import "./setup.ts";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { blockMerkleRoot, createGenesis, hashHeader, mine, targetOf, type Block } from "../src/block.ts";
import { Blockchain, expectedDifficulty, replay } from "../src/chain.ts";
import { BLOCK_REWARD, MAX_BLOCK_BYTES } from "../src/params.ts";
import { createCoinbase, txId, txSize, type Transaction, type Transfer } from "../src/transaction.ts";
import { funded, grow, pay, user } from "./helpers.ts";

const copy = (blocks: Block[]): Block[] => structuredClone(blocks);

/** Чесно перемайнює блок зі зміненими транзакціями: так діяв би підготовлений зловмисник. */
async function remine(block: Block, transactions: Transaction[]): Promise<Block> {
  const header = await mine({ ...block.header, merkleRoot: blockMerkleRoot(transactions) });
  return { header: header!, hash: hashHeader(header!), transactions };
}

test("генезис однаковий у всіх вузлів", () => {
  assert.deepEqual(createGenesis(), createGenesis());
  assert.equal(new Blockchain().tip.hash, new Blockchain().tip.hash);
});

test("знайдений хеш менший за ціль, а удвічі більша складність удвічі зменшує ціль", async () => {
  const { chain } = await funded();
  assert.ok(chain.tip.hash <= targetOf(chain.tip.header.difficulty));
  assert.equal(BigInt("0x" + targetOf(512)), BigInt("0x" + targetOf(256)) / 2n);
});

test("майнер отримує винагороду і комісії, баланси сходяться", async () => {
  const { chain, alice, bob } = await funded();
  const miner = user();
  chain.addTransaction(pay(alice, bob, 30, 2, 0));
  chain.addTransaction(pay(alice, bob, 10, 3, 1));
  await chain.mineBlock(miner.address);
  assert.equal(chain.account(alice.address).balance, 100 - 45);
  assert.equal(chain.account(bob.address).balance, 40);
  assert.equal(chain.account(miner.address).balance, BLOCK_REWARD + 5);
  assert.equal(chain.mempool.size, 0);
});

test("зміна суми в старому блоці виявляється", async () => {
  const { chain, alice, bob } = await funded();
  chain.addTransaction(pay(alice, bob, 10, 1, 0));
  await grow(chain, alice.address, 3);
  (chain.blocks[3].transactions[1] as Transfer).amount = 90;
  assert.match(chain.validate() ?? "", /блок 3: корінь Меркла/);
});

test("блок із перерахованим хешем і роботою розриває зв'язок з наступним", async () => {
  const { chain, alice, bob } = await funded();
  await grow(chain, alice.address, 3);
  chain.blocks[3] = await remine(chain.blocks[3], [createCoinbase(bob.address, BLOCK_REWARD, 3)]);
  assert.match(chain.validate() ?? "", /блок 4: посилання/);
});

test("завищена винагорода відхиляється навіть із правильною роботою", async () => {
  const { chain, alice } = await funded();
  const { header } = chain.template(alice.address, chain.tip.header.timestamp + 1);
  const greedy = await remine({ header, hash: "", transactions: [] }, [createCoinbase(alice.address, BLOCK_REWARD + 1, 3)]);
  assert.throws(() => chain.addBlock(greedy), /винагорода 51, а має бути 50/);
});

test("блок без роботи, з чужою складністю або з двома винагородами відхиляється", async () => {
  const { chain, alice } = await funded();
  const { header, transactions } = chain.template(alice.address, chain.tip.header.timestamp + 1);
  let nonce = 0;
  while (hashHeader({ ...header, nonce }) <= targetOf(header.difficulty)) nonce++;
  const lazy = { ...header, nonce };
  assert.throws(() => chain.addBlock({ header: lazy, hash: hashHeader(lazy), transactions }), /не задовольняє складність/);
  const easy = { ...header, difficulty: 1 };
  assert.throws(() => chain.addBlock({ header: easy, hash: hashHeader(easy), transactions }), /неправильна складність/);
  const twice = await remine({ header, hash: "", transactions }, [transactions[0], transactions[0]]);
  assert.throws(() => chain.addBlock(twice), /винагорода має бути одна/);
});

test("підробка всередині блоку: переказ понад баланс", async () => {
  const { chain, alice, bob } = await funded();
  const { header } = chain.template(alice.address, chain.tip.header.timestamp + 1);
  const txs = [createCoinbase(alice.address, BLOCK_REWARD + 1, 3), pay(alice, bob, 500, 1, 0)];
  const bad = await remine({ header, hash: "", transactions: [] }, txs);
  assert.throws(() => chain.addBlock(bad), /BALANCE: потрібно 501, доступно 100/);
});

test("складність: швидкі блоки підвищують її не більше ніж у 4 рази, повільні знижують", async () => {
  const fast = new Blockchain(), slow = new Blockchain(), exact = new Blockchain(), who = user().address;
  await grow(fast, who, 9, 100);
  await grow(exact, who, 9, 10_000);
  assert.equal(expectedDifficulty(fast.blocks), 1024);
  assert.equal(expectedDifficulty(exact.blocks), 256);
  await grow(fast, who, 10, 20_000); // блоки 10–19 удвічі повільніші за ціль
  assert.equal(fast.tip.header.difficulty, 1024);
  assert.equal(expectedDifficulty(fast.blocks), 512);
  await grow(slow, who, 9, 100_000);
  assert.equal(expectedDifficulty(slow.blocks), 256, "нижче мінімуму складність не падає");
});

test("ланцюг і мемпул відновлюються з файлу, а змінений файл не завантажується", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nc-"));
  try {
    const file = join(dir, "chain.json");
    const chain = new Blockchain(file), alice = user(), bob = user();
    await grow(chain, alice.address, 2);
    chain.addTransaction(pay(alice, bob, 7, 1, 0));
    const again = new Blockchain(file);
    assert.equal(again.tip.hash, chain.tip.hash);
    assert.equal(again.account(alice.address).balance, 100);
    assert.equal(again.mempool.size, 1);
    writeFileSync(file, readFileSync(file, "utf8").replace('"amount":50', '"amount":51'));
    assert.throws(() => new Blockchain(file), /блок 1/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("розгалуження: перемагає ланцюг з більшою роботою, транзакції повертаються в чергу", async () => {
  const { chain: a, alice, bob } = await funded();
  const b = new Blockchain();
  b.replaceWith(copy(a.blocks));
  const tx = pay(alice, bob, 25, 1, 0);
  a.addTransaction(tx);
  await grow(a, alice.address, 1); // гілка A: один блок з переказом
  await grow(b, bob.address, 2); // гілка B: два порожні блоки
  assert.equal(b.replaceWith(copy(a.blocks)), null, "слабшу гілку вузол не бере");
  assert.deepEqual(a.replaceWith(copy(b.blocks)), { removed: 1, added: 2, returned: 1 });
  assert.equal(a.tip.hash, b.tip.hash);
  assert.ok(a.mempool.has(txId(tx)));
  await grow(a, alice.address, 1);
  assert.equal(a.account(bob.address).balance, 2 * BLOCK_REWARD + 25);
});

test("коротший ланцюг з більшою роботою перемагає довший", async () => {
  const long = new Blockchain(), heavy = new Blockchain(), who = user().address;
  await grow(long, who, 14, 40_000); // складність лишається мінімальною
  await grow(heavy, who, 9, 100); // після дев'яти швидких блоків складність зростає в 4 рази
  await grow(heavy, who, 3, 100);
  assert.ok(heavy.blocks.length < long.blocks.length && heavy.work > long.work);
  assert.ok(long.replaceWith(copy(heavy.blocks)));
  assert.equal(long.blocks.length, 13);
});

test("ланцюг з підробленим блоком не приймається, скільки б роботи в ньому не було", async () => {
  const { chain, alice } = await funded();
  const other = new Blockchain();
  await grow(other, alice.address, 4);
  const forged = copy(other.blocks);
  (forged[2].transactions[0] as { amount: number }).amount = 5000;
  assert.throws(() => chain.replaceWith(forged), /блок 2/);
  assert.equal(chain.blocks.length, 3);
});

test("відбір за комісією: дорожчі йдуть першими, порядок nonce не порушується, ліміт дотримано", async () => {
  const chain = new Blockchain(), rich = user(), poor = user(), bob = user();
  await grow(chain, rich.address, 2);
  await grow(chain, poor.address, 1);
  chain.addTransaction(pay(poor, bob, 1, 1, 0));
  chain.addTransaction(pay(rich, bob, 1, 2, 0));
  chain.addTransaction(pay(rich, bob, 1, 9, 1)); // найдорожча, але чекає на попередню свого відправника
  assert.deepEqual(chain.selectTransactions().map((t) => t.fee), [2, 9, 1]);
  const one = txSize(chain.selectTransactions()[0]);
  assert.deepEqual(chain.selectTransactions(one + 10).map((t) => t.fee), [2]);
  for (let n = 1; n <= 20; n++) chain.addTransaction(pay(poor, bob, 1, 0, n));
  const { transactions } = chain.template(bob.address);
  assert.ok(transactions.length < chain.mempool.size, "усі не вміщуються");
  assert.ok(transactions.reduce((s, t) => s + txSize(t), 0) <= MAX_BLOCK_BYTES);
});

test("replay повертає ті самі баланси, що й поступове додавання", async () => {
  const { chain, alice, bob } = await funded();
  chain.addTransaction(pay(alice, bob, 40, 2, 0));
  await chain.mineBlock(bob.address);
  assert.deepEqual(replay(chain.blocks).get(alice.address), chain.account(alice.address));
});
