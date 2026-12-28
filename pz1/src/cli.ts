/**
 * Консольний клієнт. Приватний ключ лишається у файлі wallets/<ім'я>.json: вузол отримує вже підписану транзакцію.
 *
 *   node src/cli.ts wallet alice                створити гаманець
 *   node src/cli.ts send alice bob 10 --fee 2   надіслати 10 монет (bob – ім'я гаманця або адреса)
 *   node src/cli.ts mine alice                  намайнити блок
 *   node src/cli.ts balance alice | chain | mempool | validate | status
 *   node src/cli.ts peer http://127.0.0.1:4004 | sync | offline | online
 *   node src/cli.ts proof <id>                  легкий клієнт: перевірка транзакції лише за заголовками
 *
 * Інший вузол: --node 4002
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { hashHeader, type Block, type BlockHeader } from "./block.ts";
import { addressOf, generateKeys, isAddress, type KeyPair } from "./crypto.ts";
import { verifyProof, type ProofStep } from "./merkle.ts";
import { createTransfer, txId, type Transfer } from "./transaction.ts";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { node: { type: "string", default: "4001" }, fee: { type: "string", default: "1" }, nonce: { type: "string" } },
});
const [command, ...args] = positionals;
const base = /^\d+$/.test(values.node) ? `http://127.0.0.1:${values.node}` : values.node;

const walletFile = (name: string): URL => {
  if (!/^[\w-]+$/.test(name)) throw new Error("ім'я гаманця: лише латинські літери, цифри, - і _");
  return new URL(`../wallets/${name}.json`, import.meta.url);
};
function loadKeys(name: string): KeyPair {
  if (!existsSync(walletFile(name))) throw new Error(`гаманця «${name}» немає, створіть його: node src/cli.ts wallet ${name}`);
  return JSON.parse(readFileSync(walletFile(name), "utf8"));
}
const resolveAddress = (who: string): string => (isAddress(who) ? who : addressOf(loadKeys(who).publicKey));

async function api<T>(path: string, body?: unknown): Promise<T> {
  const init = body === undefined ? {} : { method: "POST", body: JSON.stringify(body) };
  const r = await fetch(base + path, init).catch(() => { throw new Error(`вузол ${base} не відповідає`); });
  const data = await r.json();
  if (!r.ok) throw new Error(`вузол відхилив запит: ${data.error}`);
  return data as T;
}

function need(count: number, usage: string): void {
  if (args.length < count) throw new Error(`використання: node src/cli.ts ${usage}`);
}
const time = (ms: number): string => new Date(ms).toLocaleString("uk-UA");

const commands: Record<string, () => Promise<void>> = {
  async wallet() {
    need(1, "wallet <ім'я>");
    if (!existsSync(walletFile(args[0]))) {
      mkdirSync(new URL("../wallets/", import.meta.url), { recursive: true });
      writeFileSync(walletFile(args[0]), JSON.stringify(generateKeys(), null, 2), { mode: 0o600 });
      console.log("гаманець створено");
    }
    console.log(`${args[0]}: ${resolveAddress(args[0])}`);
  },
  async send() {
    need(3, "send <від> <кому> <сума> [--fee 1]");
    const keys = loadKeys(args[0]);
    const { pending } = await api<{ pending: { nonce: number } }>(`/balance/${addressOf(keys.publicKey)}`);
    const nonce = values.nonce === undefined ? pending.nonce : Number(values.nonce);
    const { id } = await api<{ id: string }>("/tx", createTransfer(keys, resolveAddress(args[1]), Number(args[2]), Number(values.fee), nonce));
    console.log(`у черзі: ${id} (nonce ${nonce})`);
  },
  async mine() {
    need(1, "mine <гаманець або адреса>");
    const { block } = await api<{ block: Block | null }>("/mine", { miner: resolveAddress(args[0]) });
    console.log(block ? `блок ${block.header.index}: ${block.hash}\nпереказів ${block.transactions.length - 1}, винагорода ${(block.transactions[0]).amount}` : "інший вузол знайшов блок раніше");
  },
  async balance() {
    need(1, "balance <гаманець або адреса>");
    const b = await api<{ balance: number; nonce: number; pending: { balance: number } }>(`/balance/${resolveAddress(args[0])}`);
    console.log(`баланс ${b.balance}, з урахуванням черги ${b.pending.balance}, підтверджених переказів ${b.nonce}`);
  },
  async chain() {
    for (const b of (await api<Block[]>("/blocks?limit=100")).reverse())
      console.log(`${String(b.header.index).padStart(4)}  ${b.hash.slice(0, 16)}…  ← ${b.header.prevHash.slice(0, 8)}…  складність ${b.header.difficulty}  переказів ${Math.max(0, b.transactions.length - 1)}  ${time(b.header.timestamp)}`);
  },
  async mempool() {
    const list = await api<(Transfer & { id: string })[]>("/mempool");
    for (const t of list) console.log(`${t.id.slice(0, 16)}…  ${t.from.slice(0, 10)}… → ${t.to.slice(0, 10)}…  ${t.amount} + комісія ${t.fee}  nonce ${t.nonce}`);
    if (list.length === 0) console.log("черга порожня");
  },
  async validate() {
    const r = await api<{ valid: boolean; problem: string | null; blocks: number }>("/validate");
    console.log(r.valid ? `ланцюг коректний, перевірено блоків: ${r.blocks}` : `ЛАНЦЮГ ЗІПСОВАНО: ${r.problem}`);
  },
  async status() { console.log(await api("/status")); },
  async peer() { need(1, "peer <url>"); console.log(await api("/peers", { url: args[0] })); },
  async sync() { console.log((await api<{ report: string[] }>("/sync", {})).report.join("\n")); },
  async offline() { await api("/online", { online: false }); console.log("вузол від'єднано від мережі"); },
  async online() { console.log(["вузол знову в мережі", ...(await api<{ report: string[] }>("/online", { online: true })).report].join("\n")); },
  async proof() {
    need(1, "proof <id транзакції>");
    // Легкий клієнт не завантажує блоки: лише заголовки, саму транзакцію і короткий доказ.
    const headers = await api<(BlockHeader & { hash: string })[]>("/headers");
    headers.forEach((h, i) => {
      if (hashHeader(h) !== h.hash || (i > 0 && h.prevHash !== headers[i - 1].hash)) throw new Error(`заголовок ${i} некоректний`);
    });
    const { transaction } = await api<{ transaction: Transfer }>(`/tx/${args[0]}`);
    const { block, proof } = await api<{ block: number; proof: ProofStep[] }>(`/proof/${args[0]}`);
    const fine = txId(transaction) === args[0] && verifyProof(args[0], proof, headers[block].merkleRoot);
    console.log(fine ? `транзакція справді входить у блок ${block}, доказ із ${proof.length} хешів` : "ДОКАЗ НЕПРАВИЛЬНИЙ");
  },
};

try {
  const run = commands[command ?? ""];
  if (!run) throw new Error(`команди: ${Object.keys(commands).join(", ")}`);
  await run();
} catch (e) {
  console.error(`Помилка: ${(e as Error).message}`);
  process.exitCode = 1;
}
