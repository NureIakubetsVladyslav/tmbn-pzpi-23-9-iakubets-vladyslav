const { expect } = require("chai");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { DAY, S, spay, deploy } = require("./helpers");

/** Генератор псевдовипадкових чисел із фіксованим зерном: невдалу послідовність можна повторити. */
function random(seed) {
  return (n) => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return Math.floor((seed / 2 ** 32) * n); };
}

describe("Інваріанти на випадкових послідовностях дій", () => {
  for (const seed of [1, 7, 23, 101, 2026]) {
    it(`зерно ${seed}: баланс контракту завжди дорівнює заблокованому плюс доступному до виплати`, async () => {
      const ctx = await loadFixture(deploy);
      const { escrow, token, customer, contractor, arbiter, treasury, stranger } = ctx;
      const pick = random(seed);
      let passed = 0, rejected = 0;
      const actions = [
        async () => escrow.connect(customer).createDeal(contractor, spay(1 + pick(50)) + BigInt(pick(9999)), (await time.latest()) + 60 + pick(5 * DAY), "x"),
        async (id) => escrow.connect(contractor).accept(id),
        async (id) => escrow.connect(contractor).submitWork(id, "x"),
        async (id) => escrow.connect(customer).approveWork(id),
        async (id) => escrow.connect(customer).openDispute(id, "x"),
        async (id) => escrow.connect(arbiter).resolveDispute(id, pick(10_002), "x"),
        async (id) => escrow.connect(customer).cancel(id),
        async (id) => escrow.connect(stranger).settleExpired(id),
        async () => escrow.connect([customer, contractor, treasury][pick(3)]).withdraw(),
        async () => time.increase(pick(DAY)),
      ];
      for (let step = 0; step < 120; step++) {
        const count = Number(await escrow.dealCount());
        try { await actions[pick(actions.length)](1 + pick(count + 1)); passed++; } catch (e) {
          if (!/custom error/.test(e.message)) throw e;
          rejected++;
        }
        const locked = await escrow.totalLocked(), credits = await escrow.totalCredits();
        expect(await token.balanceOf(escrow), `крок ${step}`).to.equal(locked + credits);
      }
      const deals = await escrow.getDeals(0, 100);
      const open = deals.filter((d) => d.state < S.Completed).reduce((sum, d) => sum + d.amount, 0n);
      expect(await escrow.totalLocked()).to.equal(open);
      const owed = (await Promise.all([customer, contractor, treasury].map((u) => escrow.credits(u)))).reduce((a, b) => a + b, 0n);
      expect(await escrow.totalCredits()).to.equal(owed);
      expect(passed).to.be.greaterThan(20);
      expect(rejected).to.be.greaterThan(20);

      // з будь-якого стану гроші можна вивести повністю
      await time.increase(400 * DAY);
      for (let id = 1; id <= deals.length; id++) {
        const { state } = await escrow.getDeal(id);
        if (state === S.Funded) await escrow.connect(customer).cancel(id);
        else if (state < S.Completed) await escrow.settleExpired(id);
      }
      for (const u of [customer, contractor, treasury]) if ((await escrow.credits(u)) > 0n) await escrow.connect(u).withdraw();
      expect(await token.balanceOf(escrow)).to.equal(0);
    });
  }
});
