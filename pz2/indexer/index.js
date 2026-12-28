/**
 * Індексатор подій: читає журнали трьох контрактів, зберігає їх у файл і віддає історію за HTTP.
 *   node indexer/index.js 31337      локальна мережа
 *   node indexer/index.js 11155111   Sepolia
 *   GET /events?deal=1   GET /events?user=0x…   GET /status
 */
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { join } = require("node:path");
const { Contract, JsonRpcProvider } = require("ethers");

const chainId = Number(process.argv[2] ?? 31337);
const { abi, networks } = JSON.parse(readFileSync(join(__dirname, "../web/src/contracts.json"), "utf8"));
const deployment = networks[chainId];
if (!deployment) throw new Error(`у мережі ${chainId} контракти не розгорнуто`);
const rpc = process.env.RPC_URL ?? (chainId === 31337 ? "http://127.0.0.1:8545" : "https://ethereum-sepolia-rpc.publicnode.com");
const provider = new JsonRpcProvider(rpc, chainId, { staticNetwork: true });
const contracts = ["PayToken", "UserRegistry", "Escrow"].map((name) => ({ name, c: new Contract(deployment[name], abi[name], provider) }));

const PORT = Number(process.env.PORT ?? 8090);
const CHUNK = 5_000; // публічні вузли обмежують діапазон одного запиту
const REWIND = chainId === 31337 ? 0 : 12; // останні блоки можуть змінитися, тому їх перечитуємо
const file = join(__dirname, "data", `${chainId}-${deployment.Escrow}.json`);
const empty = (anchor) => ({ anchor, next: deployment.fromBlock, events: [] });
let store = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : empty(null);

const plain = (v) => (typeof v === "bigint" ? v.toString() : v);
const times = new Map();
async function timeOf(block) {
  if (!times.has(block)) times.set(block, (await provider.getBlock(block)).timestamp);
  return times.get(block);
}

async function update() {
  const head = await provider.getBlockNumber();
  // Локальну мережу перезапускають, і адреси контрактів у ній ті самі. Хеш блоку покаже, що це вже інша мережа.
  const anchor = (await provider.getBlock(deployment.fromBlock + 1))?.hash ?? null;
  if (store.anchor !== anchor) { store = empty(anchor); times.clear(); }
  const from = Math.max(deployment.fromBlock, store.next - REWIND);
  if (from > head) return;
  const fresh = [];
  for (let start = from; start <= head; start += CHUNK) {
    const end = Math.min(start + CHUNK - 1, head);
    for (const { name, c } of contracts) {
      for (const log of await c.queryFilter("*", start, end)) {
        if (!log.fragment) continue;
        const args = Object.fromEntries(log.fragment.inputs.map((input, i) => [input.name, plain(log.args[i])]));
        fresh.push({ contract: name, event: log.fragment.name, args, block: log.blockNumber, index: log.index, tx: log.transactionHash, time: await timeOf(log.blockNumber) });
      }
    }
  }
  store.events = [...store.events.filter((e) => e.block < from), ...fresh].sort((a, b) => a.block - b.block || a.index - b.index);
  store.next = head + 1;
  mkdirSync(join(__dirname, "data"), { recursive: true });
  writeFileSync(file, JSON.stringify(store));
  if (fresh.length) console.log(`${new Date().toLocaleTimeString("uk-UA")} блок ${head}, подій у базі ${store.events.length}`);
}

function select(query) {
  const deal = query.get("deal"), user = query.get("user")?.toLowerCase();
  if (deal) return store.events.filter((e) => e.contract === "Escrow" && e.args.id === deal);
  if (!user) return store.events;
  // події угоди, крім першої, не містять адрес сторін, тому спершу шукаємо угоди користувача
  const mine = new Set(store.events.filter((e) => e.event === "DealCreated" && [e.args.customer, e.args.contractor].some((a) => a.toLowerCase() === user)).map((e) => e.args.id));
  return store.events.filter((e) => (e.args.id && mine.has(e.args.id)) || Object.values(e.args).some((v) => String(v).toLowerCase() === user));
}

createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (url.pathname === "/events") res.end(JSON.stringify(select(url.searchParams)));
  else if (url.pathname === "/status") res.end(JSON.stringify({ chainId, escrow: deployment.Escrow, next: store.next, events: store.events.length }));
  else { res.statusCode = 404; res.end('{"error":"немає такого маршруту"}'); }
}).listen(PORT, "127.0.0.1", () => console.log(`Індексатор мережі ${chainId}: http://127.0.0.1:${PORT}/events`));

(async () => {
  for (;;) {
    await update().catch((e) => console.error(`помилка читання: ${e.shortMessage ?? e.message}`));
    await new Promise((r) => setTimeout(r, chainId === 31337 ? 1_000 : 6_000));
  }
})();
