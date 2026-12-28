import "./setup.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { sha256 } from "../src/crypto.ts";
import { merkleProof, merkleRoot, verifyProof } from "../src/merkle.ts";

const ids = (n: number): string[] => Array.from({ length: n }, (_, i) => sha256(`tx${i}`));
const pair = (a: string, b: string): string => sha256(Buffer.from(a + b, "hex"));

test("один хеш сам є коренем", () => {
  assert.equal(merkleRoot(ids(1)), ids(1)[0]);
});

test("парна кількість: корінь збігається з порахованим вручну", () => {
  const [a, b, c, d] = ids(4);
  assert.equal(merkleRoot([a, b, c, d]), pair(pair(a, b), pair(c, d)));
});

test("непарна кількість: останній хеш дублюється", () => {
  const [a, b, c] = ids(3);
  assert.equal(merkleRoot([a, b, c]), pair(pair(a, b), pair(c, c)));
});

test("непарний рівень усередині дерева теж дублюється", () => {
  const [a, b, c, d, e, f] = ids(6);
  const right = pair(e, f);
  assert.equal(merkleRoot([a, b, c, d, e, f]), pair(pair(pair(a, b), pair(c, d)), pair(right, right)));
});

test("порядок транзакцій впливає на корінь", () => {
  const [a, b] = ids(2);
  assert.notEqual(merkleRoot([a, b]), merkleRoot([b, a]));
});

test("доказ включення працює для кожної транзакції в дереві будь-якого розміру", () => {
  for (let n = 1; n <= 9; n++) {
    const list = ids(n), root = merkleRoot(list);
    list.forEach((id, i) => assert.ok(verifyProof(id, merkleProof(list, i), root), `${i} з ${n}`));
    assert.equal(verifyProof(sha256("чужа"), merkleProof(list, 0), root), false);
  }
});
