import { Blockchain } from "../src/chain.ts";
import { addressOf, generateKeys, type KeyPair } from "../src/crypto.ts";
import { GENESIS_TIMESTAMP } from "../src/params.ts";
import { createTransfer, type Transfer } from "../src/transaction.ts";

export interface User { keys: KeyPair; address: string }

export function user(): User {
  const keys = generateKeys();
  return { keys, address: addressOf(keys.publicKey) };
}

/** Керований годинник: блоки в тестах ідуть рівно через step мілісекунд. */
export async function grow(chain: Blockchain, miner: string, count: number, step = 10_000): Promise<void> {
  for (let i = 0; i < count; i++) await chain.mineBlock(miner, chain.tip.header.timestamp + step);
}

export const pay = (from: User, to: User, amount: number, fee: number, nonce: number): Transfer =>
  createTransfer(from.keys, to.address, amount, fee, nonce);

/** Ланцюг, у якому Аліса вже намайнила 100 монет. */
export async function funded(): Promise<{ chain: Blockchain; alice: User; bob: User }> {
  const chain = new Blockchain();
  const alice = user();
  await grow(chain, alice.address, 2);
  return { chain, alice, bob: user() };
}

export { GENESIS_TIMESTAMP };
