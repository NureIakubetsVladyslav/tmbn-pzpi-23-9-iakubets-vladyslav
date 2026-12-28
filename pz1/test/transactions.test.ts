import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { addressOf, canonical, generateKeys, isAddress } from "../src/crypto.ts";
import { checkTransfer, createTransfer, txId } from "../src/transaction.ts";
import { funded, pay, user } from "./helpers.ts";

test("адреса виводиться з публічного ключа і має правильний формат", () => {
  const keys = generateKeys();
  assert.ok(isAddress(addressOf(keys.publicKey)));
  assert.equal(addressOf(keys.publicKey), addressOf(keys.publicKey));
  assert.notEqual(addressOf(keys.publicKey), addressOf(generateKeys().publicKey));
});

test("серіалізація не залежить від порядку полів", () => {
  assert.equal(canonical({ b: 1, a: { d: 2, c: [3, "x"] } }), canonical({ a: { c: [3, "x"], d: 2 }, b: 1 }));
});

test("правильний підпис приймається", () => {
  assert.equal(checkTransfer(pay(user(), user(), 5, 1, 0)), null);
});

test("зміна будь-якого поля після підписання ламає підпис", () => {
  const tx = pay(user(), user(), 5, 1, 0);
  for (const change of [{ amount: 6 }, { fee: 0 }, { nonce: 1 }, { to: user().address }])
    assert.match(checkTransfer({ ...tx, ...change }) ?? "", /^SIGNATURE/);
});

test("чужий ключ не може підписати переказ з цієї адреси", () => {
  const victim = user(), thief = user();
  const forged = { ...createTransfer(thief.keys, thief.address, 5, 1, 0), from: victim.address };
  assert.match(checkTransfer(forged) ?? "", /^SIGNATURE: публічний ключ/);
});

test("дробова, від'ємна і нульова сума відхиляються", () => {
  for (const amount of [0, -5, 1.5, NaN]) assert.match(checkTransfer(pay(user(), user(), amount, 1, 0)) ?? "", /^FORMAT/);
});

test("мемпул: дублікат, баланс, пропущений і старий nonce", async () => {
  const { chain, alice, bob } = await funded();
  const first = pay(alice, bob, 60, 1, 0);
  chain.addTransaction(first);
  assert.throws(() => chain.addTransaction(first), /^Error: DUPLICATE/);
  assert.throws(() => chain.addTransaction(pay(alice, bob, 1, 1, 2)), /NONCE: отримано 2, очікується 1/);
  assert.throws(() => chain.addTransaction(pay(alice, bob, 2, 1, 0)), /NONCE: отримано 0, очікується 1/);
  // 100 монет, 61 уже в черзі: на рахунку гроші ще є, але вони обіцяні
  assert.throws(() => chain.addTransaction(pay(alice, bob, 60, 1, 1)), /BALANCE: потрібно 61, доступно 39/);
});

test("подвійна витрата: друга транзакція на весь баланс відхиляється", async () => {
  const { chain, alice, bob } = await funded();
  chain.addTransaction(pay(alice, bob, 99, 1, 0));
  assert.throws(() => chain.addTransaction(pay(alice, user(), 99, 1, 1)), /BALANCE/);
});

test("підтверджену транзакцію не можна надіслати вдруге", async () => {
  const { chain, alice, bob } = await funded();
  const tx = pay(alice, bob, 10, 1, 0);
  chain.addTransaction(tx);
  await chain.mineBlock(bob.address);
  assert.throws(() => chain.addTransaction(tx), /NONCE: .*вже є в блоці 3/);
  assert.equal(chain.findTransaction(txId(tx))?.block.header.index, 3);
});
