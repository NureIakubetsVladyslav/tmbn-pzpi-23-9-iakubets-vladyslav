/** П'ять атак із завдання: що робить зловмисник і як відповідає система. */
import { blockMerkleRoot, hashHeader, mine } from "../src/block.ts";
import { Blockchain } from "../src/chain.ts";
import { addressOf, generateKeys, type KeyPair } from "../src/crypto.ts";
import { createTransfer, txId, type Transfer } from "../src/transaction.ts";

const chain = new Blockchain();
const [alice, bob, eve] = [generateKeys(), generateKeys(), generateKeys()];
const address = (k: KeyPair): string => addressOf(k.publicKey);
let failed = 0;

function report(n: number, title: string, action: string, answer: string | null): void {
  if (answer === null) failed++;
  console.log(`\nАтака ${n}. ${title}\n  зловмисник: ${action}\n  система:    ${answer === null ? "НЕ ПОМІТИЛА" : "ВІДХИЛЕНО – " + answer}`);
}
const attempt = (tx: Transfer): string | null => {
  try { chain.addTransaction(tx); return null; } catch (e) { return (e as Error).message; }
};

console.log("Підготовка: Аліса майнить 2 блоки, платить Бобу 30, ще 2 блоки зверху");
await chain.mineBlock(address(alice));
await chain.mineBlock(address(alice));
const paid = createTransfer(alice, address(bob), 30, 1, 0);
chain.addTransaction(structuredClone(paid)); // копія: атака 1 псуватиме блок, а не наш оригінал
await chain.mineBlock(address(alice));
await chain.mineBlock(address(alice));
console.log(`Ланцюг із ${chain.blocks.length} блоків, перевірка: ${chain.validate() ?? "коректний"}`);

const original = structuredClone(chain.blocks[3]);

const victim = chain.blocks[3].transactions[1] as Transfer;
victim.amount = 3;
report(1, "Зміна суми в старому блоці", `у блоці 3 змінює суму переказу з 30 на 3 (id ${txId(paid).slice(0, 10)}…)`, chain.validate());

// Змінений переказ видав би зламаний підпис, тому зловмисник хитріший: викидає переказ із блоку зовсім
const only = [{ ...original.transactions[0], amount: 50 }];
const redone = await mine({ ...original.header, merkleRoot: blockMerkleRoot(only) });
chain.blocks[3] = { header: redone!, hash: hashHeader(redone!), transactions: only };
report(2, "Зміна з перерахунком хешу цього блоку",
  `викидає переказ із блоку 3 і заново його майнить: ${original.hash.slice(0, 10)}… → ${chain.blocks[3].hash.slice(0, 10)}…`, chain.validate());

chain.blocks[3] = original;
console.log(`\nБлок 3 повернуто, перевірка: ${chain.validate() ?? "коректний"}`);

const balance = chain.account(address(alice)).balance;
report(3, "Підроблений підпис", "Єва підписує переказ від імені Аліси своїм ключем",
  attempt({ ...createTransfer(eve, address(eve), 100, 1, 1), from: address(alice), publicKey: alice.publicKey }));

chain.addTransaction(createTransfer(alice, address(bob), balance - 1, 1, 1));
report(4, "Подвійна витрата", `Аліса вже надіслала Бобу всі ${balance} монет і одразу надсилає їх ще раз Єві`,
  attempt(createTransfer(alice, address(eve), balance - 1, 1, 2)));

report(5, "Повторне надсилання", "Боб удруге надсилає вже підтверджену транзакцію Аліси на 30 монет", attempt(paid));

console.log(failed ? `\nПропущено атак: ${failed}` : "\nУсі 5 атак відбито");
process.exitCode = failed;
