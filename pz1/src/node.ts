import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Block } from "./block.ts";
import { Blockchain, Rejected } from "./chain.ts";
import { merkleProof } from "./merkle.ts";
import { txId, type Transfer } from "./transaction.ts";

interface Reply { status: number; body: unknown }
type Body = Record<string, unknown>;

const EXPLORER = new URL("../public/explorer.html", import.meta.url);

async function readBody(req: IncomingMessage): Promise<Body> {
  let text = "";
  for await (const part of req) {
    text += part;
    if (text.length > 1_000_000) throw new Rejected("запит завеликий");
  }
  try { return text ? JSON.parse(text) : {}; } catch { throw new Rejected("тіло запиту не є JSON"); }
}

/** Вузол мережі: один HTTP-сервер обслуговує і користувача, і сусідні вузли (/p2p/...). */
export class Node {
  readonly url: string;
  readonly chain: Blockchain;
  readonly peers = new Set<string>();
  online = true; // false – штучно від'єднаний від мережі, щоб показати розгалуження
  mining = false;
  private port: number;
  private server = createServer((req, res) => void this.handle(req, res));

  constructor(port: number, file: string | null, peers: string[] = []) {
    this.port = port;
    this.url = `http://127.0.0.1:${port}`;
    this.chain = new Blockchain(file);
    for (const p of peers) this.peers.add(p);
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.port, "127.0.0.1", () => { this.log(`вузол працює: ${this.url}`); resolve(); });
    });
  }

  close(): void { this.server.close(); this.server.closeAllConnections(); }

  private log(text: string): void {
    console.log(`${new Date().toLocaleTimeString("uk-UA")} [${this.port}] ${text}`);
  }

  // ---------- обмін із сусідами ----------

  private async ask<T>(peer: string, path: string, body?: unknown): Promise<T | null> {
    if (!this.online) return null;
    try {
      const init = body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
      const r = await fetch(peer + path, { ...init, signal: AbortSignal.timeout(5_000) });
      return r.ok ? ((await r.json()) as T) : null;
    } catch {
      return null; // сусід вимкнений або від'єднаний: мережа працює далі без нього
    }
  }

  private broadcast(path: string, body: Body, except?: unknown): void {
    for (const p of this.peers) if (p !== except) void this.ask(p, path, { ...body, from: this.url });
  }

  /** Питає сусідів, скільки роботи в їхніх ланцюгах, і переходить на найважчий коректний. */
  async sync(): Promise<string[]> {
    const report: string[] = [];
    for (const peer of this.peers) {
      const status = await this.ask<{ work: number }>(peer, "/p2p/status");
      if (!status) { report.push(`${peer}: недоступний`); continue; }
      if (status.work <= this.chain.work) { report.push(`${peer}: наш ланцюг не слабший`); continue; }
      report.push(await this.adopt(peer));
    }
    // Якщо важчий ланцюг у нас, сусіди дізнаються про це з останнього блоку і завантажать його самі.
    if (this.chain.tip.header.index > 0) this.broadcast("/p2p/block", { block: this.chain.tip });
    return report;
  }

  private async adopt(peer: string): Promise<string> {
    const remote = await this.ask<{ blocks: Block[] }>(peer, "/p2p/chain");
    if (!remote) return `${peer}: недоступний`;
    try {
      const r = this.chain.replaceWith(remote.blocks);
      if (!r) return `${peer}: наш ланцюг не слабший`;
      const text = r.removed
        ? `розгалуження: відкинуто ${r.removed} бл., прийнято ${r.added} бл. з більшою роботою, у мемпул повернуто ${r.returned} тр.`
        : `отримано ${r.added} бл.`;
      this.log(`${text} (від ${peer})`);
      this.broadcast("/p2p/block", { block: this.chain.tip }, peer);
      // Про транзакції, які повернулися в чергу, переможна гілка могла не знати.
      if (r.returned) for (const tx of this.chain.mempool.values()) this.broadcast("/p2p/tx", { tx });
      return `${peer}: ${text}`;
    } catch (e) {
      this.log(`ланцюг від ${peer} відхилено: ${(e as Error).message}`);
      return `${peer}: ланцюг некоректний – ${(e as Error).message}`;
    }
  }

  private async receiveBlock(block: Block, from: unknown): Promise<string> {
    if (this.chain.blocks.some((b) => b.hash === block.hash)) return "вже відомий";
    if (block.header.prevHash === this.chain.tip.hash) {
      this.chain.addBlock(block);
      this.log(`прийнято блок ${block.header.index} від ${from}`);
      this.broadcast("/p2p/block", { block }, from);
      return "прийнято";
    }
    // Блок не продовжує наш ланцюг: або ми відстали, або це розгалуження.
    return typeof from === "string" && this.peers.has(from) ? await this.adopt(from) : "невідомий сусід";
  }

  // ---------- команди користувача ----------

  submit(tx: Transfer, from?: unknown): string {
    const id = this.chain.addTransaction(tx);
    this.log(`транзакція ${id.slice(0, 10)}… у черзі${from ? ` (від ${from})` : ""}`);
    this.broadcast("/p2p/tx", { tx }, from);
    return id;
  }

  async mine(miner: string): Promise<Block | null> {
    if (this.mining) throw new Rejected("майнінг уже триває");
    this.mining = true;
    try {
      const started = Date.now();
      const block = await this.chain.mineBlock(miner);
      if (!block) { this.log("майнінг зупинено: інший вузол знайшов блок раніше"); return null; }
      this.log(`намайнено блок ${block.header.index} за ${((Date.now() - started) / 1000).toFixed(2)} с, ${block.transactions.length - 1} переказів`);
      this.broadcast("/p2p/block", { block });
      return block;
    } finally {
      this.mining = false;
    }
  }

  status(): Body {
    const { chain } = this;
    return {
      url: this.url, online: this.online, mining: this.mining, height: chain.tip.header.index, tip: chain.tip.hash,
      work: chain.work, difficulty: chain.tip.header.difficulty, mempool: chain.mempool.size, peers: [...this.peers],
    };
  }

  // ---------- маршрути ----------

  private async route(method: string, path: string, query: URLSearchParams, body: Body): Promise<Reply> {
    const ok = (value: unknown): Reply => ({ status: 200, body: value });
    const missing = (what: string): Reply => ({ status: 404, body: { error: `${what} не знайдено` } });
    const [, name, arg] = path.split("/");
    const { chain } = this;

    if (name === "p2p") {
      if (!this.online) return { status: 503, body: { error: "вузол від'єднано від мережі" } };
      if (arg === "status") return ok({ work: chain.work });
      if (arg === "chain") return ok({ blocks: chain.blocks });
      if (arg === "tx" && method === "POST") {
        if (chain.mempool.has(txId(body.tx as Transfer))) return ok({ result: "вже відома" });
        return ok({ id: this.submit(body.tx as Transfer, body.from) });
      }
      if (arg === "block" && method === "POST") return ok({ result: await this.receiveBlock(body.block as Block, body.from) });
      return missing("маршрут");
    }

    switch (`${method} /${name}`) {
      case "GET /status": return ok(this.status());
      case "GET /blocks": {
        const limit = Math.min(Number(query.get("limit") ?? 20), 100);
        const before = Number(query.get("before") ?? chain.blocks.length);
        return ok(chain.blocks.slice(Math.max(0, before - limit), before).reverse());
      }
      case "GET /headers": return ok(chain.blocks.map((b) => ({ ...b.header, hash: b.hash })));
      case "GET /tx": {
        const found = chain.findTransaction(arg ?? "");
        if (found) return ok({ block: found.block.header.index, transaction: found.block.transactions[found.position] });
        const waiting = chain.mempool.get(arg ?? "");
        return waiting ? ok({ block: null, transaction: waiting }) : missing("транзакцію");
      }
      case "GET /proof": {
        const found = chain.findTransaction(arg ?? "");
        if (!found) return missing("транзакцію");
        return ok({ block: found.block.header.index, proof: merkleProof(found.block.transactions.map(txId), found.position) });
      }
      case "GET /balance": return ok({ address: arg, ...chain.account(arg ?? ""), pending: chain.pending(arg ?? "") });
      case "GET /mempool": return ok([...chain.mempool].map(([id, tx]) => ({ id, ...tx })));
      case "GET /validate": {
        const problem = chain.validate();
        return ok({ valid: problem === null, problem, blocks: chain.blocks.length });
      }
      case "POST /tx": return ok({ id: this.submit(body as unknown as Transfer) });
      case "POST /mine": return ok({ block: await this.mine(String(body.miner)) });
      case "POST /peers": {
        const url = String(body.url).replace(/\/$/, "");
        if (!/^https?:\/\/[\w.:-]+$/.test(url) || url === this.url) throw new Rejected("некоректна адреса сусіда");
        this.peers.add(url);
        return ok({ peers: [...this.peers] });
      }
      case "POST /sync": return ok({ report: await this.sync() });
      case "POST /online": {
        this.online = body.online === true;
        this.log(this.online ? "знову в мережі" : "від'єднано від мережі");
        return ok({ online: this.online, report: this.online ? await this.sync() : [] });
      }
      default: return missing("маршрут");
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Оглядач відкрито з одного вузла, а читає він усі три, тому дозволяємо запити з інших портів.
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    if (req.method === "OPTIONS") { res.end(); return; }
    const url = new URL(req.url ?? "/", this.url);
    if (url.pathname === "/") {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.end(readFileSync(EXPLORER));
      return;
    }
    let reply: Reply;
    try {
      reply = await this.route(req.method ?? "GET", url.pathname, url.searchParams, req.method === "POST" ? await readBody(req) : {});
    } catch (e) {
      const known = e instanceof Rejected;
      if (!known) console.error(e);
      reply = { status: known ? 400 : 500, body: { error: known ? e.message : "внутрішня помилка вузла" } };
      if (known && req.method === "POST") this.log(`відхилено: ${e.message}`);
    }
    res.statusCode = reply.status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify(reply.body));
  }
}

// node src/node.ts <порт> [сусід ...]
if (import.meta.main) {
  const [port, ...peers] = process.argv.slice(2);
  const dir = process.env.NC_DATA_DIR ?? fileURLToPath(new URL("../data", import.meta.url));
  const node = new Node(Number(port), join(dir, `node-${port}.json`), peers);
  await node.listen();
  await node.sync();
}
