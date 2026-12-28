import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { blockMerkleRoot, createGenesis, hashHeader, meetsDifficulty, mine, type Block, type BlockHeader } from "./block.ts";
import { isAddress } from "./crypto.ts";
import {
  BLOCK_REWARD, INITIAL_DIFFICULTY, MAX_BLOCK_BYTES, MAX_FUTURE_MS, MAX_RETARGET_FACTOR, MIN_DIFFICULTY,
  RETARGET_INTERVAL, TARGET_BLOCK_MS,
} from "./params.ts";
import { checkTransfer, createCoinbase, txId, txSize, type Transaction, type Transfer } from "./transaction.ts";

export interface Account {
  balance: number;
  nonce: number; // скільки транзакцій цього відправника вже в ланцюгу
}
export type State = Map<string, Account>;

/** Помилка, яку вузол показує користувачеві: чому саме відхилено транзакцію або блок. */
export class Rejected extends Error {}

const accountIn = (state: State, address: string): Account => state.get(address) ?? { balance: 0, nonce: 0 };

function credit(state: State, address: string, amount: number): void {
  const a = accountIn(state, address);
  state.set(address, { ...a, balance: a.balance + amount });
}

/** Перевіряє переказ проти стану і застосовує його. Nonce іде першим: він відбиває повторне надсилання. */
function applyTransfer(state: State, tx: Transfer): void {
  const problem = checkTransfer(tx);
  if (problem) throw new Rejected(problem);
  const sender = accountIn(state, tx.from);
  if (tx.nonce !== sender.nonce) throw new Rejected(`NONCE: отримано ${tx.nonce}, очікується ${sender.nonce}`);
  const total = tx.amount + tx.fee;
  if (total > sender.balance) throw new Rejected(`BALANCE: потрібно ${total}, доступно ${sender.balance}`);
  state.set(tx.from, { balance: sender.balance - total, nonce: sender.nonce + 1 });
  credit(state, tx.to, tx.amount);
}

/** Складність блоку, який іде після blocks. Перераховується на кожному десятому блоці. */
export function expectedDifficulty(blocks: Block[]): number {
  const next = blocks.length;
  const last = blocks[next - 1].header;
  if (next === 1) return INITIAL_DIFFICULTY;
  if (next % RETARGET_INTERVAL !== 0) return last.difficulty;
  // Генезис створено задовго до запуску мережі, тому його час у розрахунок не входить.
  const first = blocks[Math.max(1, next - RETARGET_INTERVAL)].header;
  const actual = Math.max(1, last.timestamp - first.timestamp);
  const wanted = (last.index - first.index) * TARGET_BLOCK_MS;
  const factor = Math.min(MAX_RETARGET_FACTOR, Math.max(1 / MAX_RETARGET_FACTOR, wanted / actual));
  return Math.max(MIN_DIFFICULTY, Math.round(last.difficulty * factor));
}

/** Перевіряє блок за всіма правилами і застосовує його транзакції до state. */
function applyBlock(state: State, block: Block, previous: Block[]): void {
  const { header, transactions } = block;
  const parent = previous[previous.length - 1];
  const fail = (why: string): never => { throw new Rejected(`блок ${header.index}: ${why}`); };

  if (header.index !== parent.header.index + 1) fail("неправильний номер");
  if (header.prevHash !== parent.hash) fail("посилання не збігається з хешем попереднього блоку");
  if (hashHeader(header) !== block.hash) fail("хеш не відповідає заголовку");
  if (header.difficulty !== expectedDifficulty(previous)) fail("неправильна складність");
  if (!meetsDifficulty(block.hash, header.difficulty)) fail("хеш не задовольняє складність");
  if (!(header.timestamp > parent.header.timestamp)) fail("час не пізніший за попередній блок");
  if (blockMerkleRoot(transactions) !== header.merkleRoot) fail("корінь Меркла не збігається з транзакціями");
  if (transactions.reduce((n, t) => n + txSize(t), 0) > MAX_BLOCK_BYTES) fail("перевищено розмір блоку");

  const [reward, ...transfers] = transactions;
  if (reward?.kind !== "coinbase" || transfers.some((t) => t.kind !== "transfer")) fail("винагорода має бути одна і стояти першою");
  if (reward.kind !== "coinbase") return;
  let fees = 0;
  for (const tx of transfers as Transfer[]) {
    try {
      applyTransfer(state, tx);
    } catch (e) {
      fail(`транзакція ${txId(tx).slice(0, 10)}…: ${(e as Error).message}`);
    }
    fees += tx.fee;
  }
  if (!isAddress(reward.to) || reward.height !== header.index) fail("некоректна винагорода");
  if (reward.amount !== BLOCK_REWARD + fees) fail(`винагорода ${reward.amount}, а має бути ${BLOCK_REWARD + fees}`);
  credit(state, reward.to, reward.amount);
}

/** Повна перевірка ланцюга від генезису. Повертає стан рахунків або кидає Rejected. */
export function replay(blocks: Block[]): State {
  if (JSON.stringify(blocks[0]) !== JSON.stringify(createGenesis())) throw new Rejected("блок 0: чужий генезис");
  const state: State = new Map();
  for (let i = 1; i < blocks.length; i++) applyBlock(state, blocks[i], blocks.slice(0, i));
  return state;
}

export const totalWork = (blocks: Block[]): number => blocks.reduce((sum, b) => sum + b.header.difficulty, 0);

export interface Reorg {
  removed: number; // скільки власних блоків відкинуто
  added: number;
  returned: number; // скільки транзакцій повернулося в мемпул
}

export class Blockchain {
  blocks: Block[] = [createGenesis()];
  mempool: Map<string, Transfer> = new Map();
  private state: State = new Map();
  private file: string | null;

  constructor(file: string | null = null) {
    this.file = file;
    if (file && existsSync(file)) {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { blocks: Block[]; mempool: Transfer[] };
      this.state = replay(saved.blocks); // файл міг хтось змінити, тому довіри до нього немає
      this.blocks = saved.blocks;
      for (const tx of saved.mempool) this.tryAdd(tx);
    }
  }

  get tip(): Block { return this.blocks[this.blocks.length - 1]; }
  get work(): number { return totalWork(this.blocks); }

  account(address: string): Account { return accountIn(this.state, address); }

  /** Стан з урахуванням транзакцій, що чекають у черзі. */
  pending(address: string): Account {
    const a = this.account(address);
    let { balance, nonce } = a;
    for (const tx of this.mempool.values()) if (tx.from === address) { balance -= tx.amount + tx.fee; nonce++; }
    return { balance, nonce };
  }

  /** Чотири перевірки мемпулу: підпис, дублікат, nonce, баланс. */
  addTransaction(tx: Transfer): string {
    const problem = checkTransfer(tx);
    if (problem) throw new Rejected(problem);
    const id = txId(tx);
    if (this.mempool.has(id)) throw new Rejected("DUPLICATE: транзакція вже чекає в черзі");
    const { balance, nonce } = this.pending(tx.from);
    if (tx.nonce !== nonce) {
      const at = this.findTransaction(id)?.block.header.index;
      throw new Rejected(`NONCE: отримано ${tx.nonce}, очікується ${nonce}` + (at === undefined ? "" : ` (транзакція вже є в блоці ${at})`));
    }
    const total = tx.amount + tx.fee;
    if (total > balance) throw new Rejected(`BALANCE: потрібно ${total}, доступно ${balance} з урахуванням черги`);
    if (txSize(tx) > MAX_BLOCK_BYTES / 2) throw new Rejected("FORMAT: транзакція завелика");
    this.mempool.set(id, tx);
    this.save();
    return id;
  }

  private tryAdd(tx: Transfer): boolean {
    try { this.addTransaction(tx); return true; } catch { return false; }
  }

  /**
   * Відбір транзакцій у блок: спершу ті, що платять більше за байт.
   * Транзакції одного відправника беруться лише по порядку nonce, інакше блок був би некоректним.
   */
  selectTransactions(limit = MAX_BLOCK_BYTES): Transfer[] {
    const queues = new Map<string, Transfer[]>();
    for (const tx of this.mempool.values()) queues.set(tx.from, [...(queues.get(tx.from) ?? []), tx]);
    for (const q of queues.values()) q.sort((a, b) => a.nonce - b.nonce);
    const rate = (tx: Transfer): number => tx.fee / txSize(tx);
    const chosen: Transfer[] = [];
    for (let free = limit; ;) {
      const heads = [...queues.values()].filter((q) => q.length > 0 && txSize(q[0]) <= free);
      if (heads.length === 0) return chosen;
      const best = heads.reduce((a, b) => (rate(b[0]) > rate(a[0]) ? b : a));
      const tx = best.shift() as Transfer;
      chosen.push(tx);
      free -= txSize(tx);
    }
  }

  /** Заготовка наступного блоку: винагорода, вибрані транзакції і заголовок без nonce. */
  template(miner: string, now = Date.now()): { header: BlockHeader; transactions: Transaction[] } {
    const index = this.tip.header.index + 1;
    const reserve = txSize(createCoinbase(miner, Number.MAX_SAFE_INTEGER, index));
    const transfers = this.selectTransactions(MAX_BLOCK_BYTES - reserve);
    const fees = transfers.reduce((sum, t) => sum + t.fee, 0);
    const transactions: Transaction[] = [createCoinbase(miner, BLOCK_REWARD + fees, index), ...transfers];
    const header: BlockHeader = {
      index,
      timestamp: Math.max(now, this.tip.header.timestamp + 1),
      prevHash: this.tip.hash,
      merkleRoot: blockMerkleRoot(transactions),
      difficulty: expectedDifficulty(this.blocks),
      nonce: 0,
    };
    return { header, transactions };
  }

  /** Майнить блок і додає його. Повертає null, якщо за цей час ланцюг змінився. */
  async mineBlock(miner: string, now?: number): Promise<Block | null> {
    if (!isAddress(miner)) throw new Rejected("FORMAT: некоректна адреса майнера");
    const { header, transactions } = this.template(miner, now);
    const solved = await mine(header, () => this.tip.hash !== header.prevHash);
    if (!solved || this.tip.hash !== header.prevHash) return null;
    const block: Block = { header: solved, hash: hashHeader(solved), transactions };
    this.addBlock(block);
    return block;
  }

  addBlock(block: Block): void {
    if (block.header.timestamp > Date.now() + MAX_FUTURE_MS) throw new Rejected(`блок ${block.header.index}: час із майбутнього`);
    const next: State = new Map(this.state);
    applyBlock(next, block, this.blocks);
    this.blocks.push(block);
    this.state = next;
    for (const tx of block.transactions) this.mempool.delete(txId(tx));
    this.refreshMempool([...this.mempool.values()]);
    this.save();
  }

  /** Повна перевірка власного ланцюга. Повертає null або опис першої знайденої проблеми. */
  validate(): string | null {
    try { replay(this.blocks); return null; } catch (e) { return (e as Error).message; }
  }

  /** Переходить на інший ланцюг, якщо він коректний і в нього вкладено більше роботи. */
  replaceWith(candidate: Block[]): Reorg | null {
    if (totalWork(candidate) <= this.work) return null;
    if (candidate[candidate.length - 1].header.timestamp > Date.now() + MAX_FUTURE_MS) throw new Rejected("час із майбутнього");
    const state = replay(candidate);
    let common = 0;
    while (common < this.blocks.length && this.blocks[common].hash === candidate[common]?.hash) common++;
    const dropped = this.blocks.slice(common);
    const orphans = dropped.flatMap((b) => b.transactions).filter((t): t is Transfer => t.kind === "transfer");
    const waiting = [...this.mempool.values()];
    this.blocks = candidate;
    this.state = state;
    this.refreshMempool([...orphans, ...waiting]);
    const returned = orphans.filter((t) => this.mempool.has(txId(t))).length;
    this.save();
    return { removed: dropped.length, added: candidate.length - common, returned };
  }

  /** Перевіряє чергу заново: після нового блоку частина транзакцій могла стати некоректною. */
  private refreshMempool(txs: Transfer[]): void {
    this.mempool = new Map();
    for (const tx of txs.sort((a, b) => a.nonce - b.nonce)) this.tryAdd(tx);
  }

  findTransaction(id: string): { block: Block; position: number } | null {
    for (const block of this.blocks) {
      const position = block.transactions.findIndex((t) => txId(t) === id);
      if (position >= 0) return { block, position };
    }
    return null;
  }

  /** Запис через тимчасовий файл: якщо вузол зупинити посередині, старий ланцюг не зіпсується. */
  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file + ".tmp", JSON.stringify({ blocks: this.blocks, mempool: [...this.mempool.values()] }));
    renameSync(this.file + ".tmp", this.file);
  }
}
