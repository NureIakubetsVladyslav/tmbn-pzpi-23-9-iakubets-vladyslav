import { addressOf, canonical, isAddress, sha256, signText, verifyText, type KeyPair } from "./crypto.ts";
import { CHAIN_ID } from "./params.ts";

/** Переказ між користувачами. Суми – цілі числа, щоб не залежати від округлення дробів. */
export interface Transfer {
  kind: "transfer";
  from: string;
  to: string;
  amount: number;
  fee: number;
  nonce: number; // порядковий номер транзакції цього відправника, починаючи з 0
  publicKey: string;
  signature: string;
}

/** Винагорода майнеру. Завжди перша в блоці, підпису не має: її суму перевіряє кожен вузол. */
export interface Coinbase {
  kind: "coinbase";
  to: string;
  amount: number;
  height: number; // робить id унікальним, навіть якщо майнер і сума ті самі
}

export type Transaction = Transfer | Coinbase;

/** Байти, які підписує відправник: усі поля, крім самого підпису, плюс id мережі. */
export function signingText(tx: Omit<Transfer, "signature">): string {
  const { kind, from, to, amount, fee, nonce, publicKey } = tx;
  return canonical({ chainId: CHAIN_ID, kind, from, to, amount, fee, nonce, publicKey });
}

export const txId = (tx: Transaction): string =>
  sha256(tx.kind === "transfer" ? signingText(tx) : canonical({ chainId: CHAIN_ID, ...tx }));

/** Розмір транзакції в блоці, байтів. */
export const txSize = (tx: Transaction): number => Buffer.byteLength(canonical(tx));

export function createTransfer(keys: KeyPair, to: string, amount: number, fee: number, nonce: number): Transfer {
  const draft = { kind: "transfer" as const, from: addressOf(keys.publicKey), to, amount, fee, nonce, publicKey: keys.publicKey };
  return { ...draft, signature: signText(signingText(draft), keys.privateKey) };
}

export const createCoinbase = (to: string, amount: number, height: number): Coinbase => ({ kind: "coinbase", to, amount, height });

const isAmount = (v: unknown, min: number): boolean => Number.isSafeInteger(v) && (v as number) >= min;

/** Перевірка, для якої не потрібен стан ланцюга. Повертає причину відмови або null. */
export function checkTransfer(tx: Transfer): string | null {
  if (tx.kind !== "transfer") return "FORMAT: очікувався переказ";
  if (!isAddress(tx.from) || !isAddress(tx.to)) return "FORMAT: некоректна адреса";
  if (!isAmount(tx.amount, 1)) return "FORMAT: сума має бути цілим числом від 1";
  if (!isAmount(tx.fee, 0)) return "FORMAT: комісія має бути цілим числом від 0";
  if (!isAmount(tx.nonce, 0)) return "FORMAT: nonce має бути цілим числом від 0";
  if (typeof tx.publicKey !== "string" || addressOf(tx.publicKey) !== tx.from) return "SIGNATURE: публічний ключ не належить відправнику";
  if (typeof tx.signature !== "string" || !verifyText(signingText(tx), tx.signature, tx.publicKey)) return "SIGNATURE: підпис неправильний";
  return null;
}
