import { hash as fastHash } from "node:crypto";
import { merkleRoot } from "./merkle.ts";
import { GENESIS_TIMESTAMP, INITIAL_DIFFICULTY } from "./params.ts";
import { txId, type Transaction } from "./transaction.ts";

export interface BlockHeader {
  index: number;
  timestamp: number; // мс
  prevHash: string;
  merkleRoot: string;
  difficulty: number; // очікувана кількість хешів на блок
  nonce: number;
}

export interface Block {
  header: BlockHeader;
  hash: string;
  transactions: Transaction[];
}

const MAX_HASH = 2n ** 256n - 1n;

/** Найбільший дозволений хеш для складності: що вона більша, то менше підходящих хешів. */
export const targetOf = (difficulty: number): string => (MAX_HASH / BigInt(difficulty)).toString(16).padStart(64, "0");

/** Рядки hex однакової довжини порівнюються так само, як числа. */
export const meetsDifficulty = (hash: string, difficulty: number): boolean => hash <= targetOf(difficulty);

/** Усе, крім nonce. Під час майнінгу ця частина не змінюється. */
const headerPrefix = (h: BlockHeader): string => `${h.index}|${h.timestamp}|${h.prevHash}|${h.merkleRoot}|${h.difficulty}|`;

export const hashHeader = (h: BlockHeader): string => fastHash("sha256", headerPrefix(h) + h.nonce);

export const blockMerkleRoot = (txs: Transaction[]): string => merkleRoot(txs.map(txId));

export function createGenesis(): Block {
  const header: BlockHeader = {
    index: 0,
    timestamp: GENESIS_TIMESTAMP,
    prevHash: "0".repeat(64),
    merkleRoot: merkleRoot([]),
    difficulty: INITIAL_DIFFICULTY,
    nonce: 0,
  };
  return { header, hash: hashHeader(header), transactions: [] };
}

/**
 * Proof of Work: перебирає nonce, доки хеш не стане меншим за ціль.
 * Кожні batch спроб віддає керування циклу подій, щоб вузол під час майнінгу відповідав на запити.
 * Повертає null, якщо isStale() повідомив, що блок уже не актуальний.
 */
export async function mine(header: BlockHeader, isStale: () => boolean = () => false, batch = 20_000): Promise<BlockHeader | null> {
  const prefix = headerPrefix(header);
  const target = targetOf(header.difficulty);
  for (let nonce = 0; ; nonce++) {
    if (fastHash("sha256", prefix + nonce) <= target) return { ...header, nonce };
    if (nonce % batch === batch - 1) {
      await new Promise((resolve) => setImmediate(resolve));
      if (isStale()) return null;
    }
  }
}
