const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { DAY, REVIEW, ARBITRATION, S, spay, deploy, dealIn } = require("./helpers");

const NOW = () => time.latest();

describe("Escrow: створення угоди", () => {
  it("забирає гроші замовника і зберігає умови", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, token, customer, contractor } = ctx;
    const deadline = (await NOW()) + DAY;
    await expect(escrow.connect(customer).createDeal(contractor, spay(100), deadline, "Логотип"))
      .to.emit(escrow, "DealCreated").withArgs(1, customer.address, contractor.address, spay(100), deadline, "Логотип");
    expect(await token.balanceOf(escrow)).to.equal(spay(100));
    expect(await escrow.totalLocked()).to.equal(spay(100));
    const d = await escrow.getDeal(1);
    expect([d.customer, d.contractor, d.amount, d.state]).to.deep.equal([customer.address, contractor.address, spay(100), S.Funded]);
  });

  it("відхиляє угоду із самим собою, незареєстрованих і заблокованих", async () => {
    const { escrow, registry, customer, contractor, stranger } = await loadFixture(deploy);
    const deadline = (await NOW()) + DAY;
    await expect(escrow.connect(customer).createDeal(customer, 1, deadline, "x")).to.be.revertedWithCustomError(escrow, "SelfDeal");
    await expect(escrow.connect(customer).createDeal(stranger, 1, deadline, "x")).to.be.revertedWithCustomError(escrow, "CannotTrade").withArgs(stranger.address);
    await expect(escrow.connect(stranger).createDeal(customer, 1, deadline, "x")).to.be.revertedWithCustomError(escrow, "CannotTrade").withArgs(stranger.address);
    await registry.setBlocked(contractor, true);
    await expect(escrow.connect(customer).createDeal(contractor, 1, deadline, "x")).to.be.revertedWithCustomError(escrow, "CannotTrade").withArgs(contractor.address);
  });

  it("перевіряє суму: нуль і завелике число", async () => {
    const { escrow, customer, contractor } = await loadFixture(deploy);
    const deadline = (await NOW()) + DAY;
    for (const amount of [0n, 2n ** 96n])
      await expect(escrow.connect(customer).createDeal(contractor, amount, deadline, "x")).to.be.revertedWithCustomError(escrow, "BadAmount");
  });

  it("перевіряє межі терміну і тексту", async () => {
    const { escrow, customer, contractor } = await loadFixture(deploy);
    const c = escrow.connect(customer);
    await expect(c.createDeal(contractor, 1, (await NOW()) + 30, "x")).to.be.revertedWithCustomError(escrow, "BadPeriod");
    await expect(c.createDeal(contractor, 1, (await NOW()) + 366 * DAY, "x")).to.be.revertedWithCustomError(escrow, "BadPeriod");
    await expect(c.createDeal(contractor, 1, (await NOW()) + DAY, "")).to.be.revertedWithCustomError(escrow, "BadText");
    await expect(c.createDeal(contractor, 1, (await NOW()) + DAY, "x".repeat(281))).to.be.revertedWithCustomError(escrow, "BadText");
    await c.createDeal(contractor, 1, (await NOW()) + DAY, "x".repeat(280));
  });

  it("без дозволу на списання або без коштів угода не створюється", async () => {
    const { escrow, token, customer, contractor } = await loadFixture(deploy);
    await token.connect(customer).approve(escrow, 5);
    await expect(escrow.connect(customer).createDeal(contractor, 6, (await NOW()) + DAY, "x")).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
    await token.connect(customer).approve(escrow, ethers.MaxUint256);
    await expect(escrow.connect(customer).createDeal(contractor, spay(10_001), (await NOW()) + DAY, "x")).to.be.revertedWithCustomError(token, "ERC20InsufficientBalance");
    expect(await escrow.dealCount()).to.equal(0);
  });
});

describe("Escrow: головний сценарій", () => {
  it("створено → прийнято → здано → схвалено → гроші забрано", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, token, registry, customer, contractor, treasury } = ctx;
    const { id } = await dealIn(ctx, S.Funded);
    await expect(escrow.connect(contractor).accept(id)).to.emit(escrow, "DealAccepted").withArgs(id);
    const tx = await escrow.connect(contractor).submitWork(id, "https://example.org");
    await expect(tx).to.emit(escrow, "WorkSubmitted").withArgs(id, BigInt(await NOW()) + BigInt(REVIEW), "https://example.org");
    await expect(escrow.connect(customer).approveWork(id))
      .to.emit(escrow, "DealClosed").withArgs(id, S.Completed, spay(99), 0, spay(1), "approved")
      .to.emit(registry, "ReputationChanged").withArgs(contractor.address, 1, 0, 0, 0);
    expect(await escrow.totalLocked()).to.equal(0);
    // гроші не розсилаються: до withdraw вони лишаються в контракті
    expect(await token.balanceOf(contractor)).to.equal(0);
    await expect(escrow.connect(contractor).withdraw()).to.changeTokenBalances(token, [escrow, contractor], [-spay(99), spay(99)]);
    await expect(escrow.connect(treasury).withdraw()).to.emit(escrow, "Withdrawn").withArgs(treasury.address, spay(1));
    expect(await escrow.totalCredits()).to.equal(0);
  });

  it("замовник скасовує неприйняту угоду і повертає все", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, token, customer } = ctx;
    const { id } = await dealIn(ctx, S.Funded);
    await expect(escrow.connect(customer).cancel(id)).to.emit(escrow, "DealClosed").withArgs(id, S.Refunded, 0, spay(100), 0, "cancelled");
    await expect(escrow.connect(customer).withdraw()).to.changeTokenBalance(token, customer, spay(100));
  });

  it("удруге забрати ті самі гроші не можна", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, stranger } = ctx;
    const { id } = await dealIn(ctx, S.Funded);
    await escrow.connect(customer).cancel(id);
    await escrow.connect(customer).withdraw();
    for (const who of [customer, stranger]) await expect(escrow.connect(who).withdraw()).to.be.revertedWithCustomError(escrow, "NothingToWithdraw");
  });
});

describe("Escrow: чужі дії та неприпустимі переходи", () => {
  it("кожну дію може виконати лише своя сторона", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor, stranger } = ctx;
    const funded = (await dealIn(ctx, S.Funded)).id, active = (await dealIn(ctx, S.Active)).id, submitted = (await dealIn(ctx, S.Submitted)).id;
    for (const who of [customer, stranger]) {
      await expect(escrow.connect(who).accept(funded)).to.be.revertedWithCustomError(escrow, "NotContractor");
      await expect(escrow.connect(who).submitWork(active, "x")).to.be.revertedWithCustomError(escrow, "NotContractor");
    }
    for (const who of [contractor, stranger]) {
      await expect(escrow.connect(who).cancel(funded)).to.be.revertedWithCustomError(escrow, "NotCustomer");
      await expect(escrow.connect(who).approveWork(submitted)).to.be.revertedWithCustomError(escrow, "NotCustomer");
      await expect(escrow.connect(who).openDispute(submitted, "x")).to.be.revertedWithCustomError(escrow, "NotCustomer");
    }
  });

  it("жодна дія не проходить зі стану, для якого її не передбачено", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor, arbiter } = ctx;
    const actions = {
      accept: [S.Funded, (id) => escrow.connect(contractor).accept(id)],
      cancel: [S.Funded, (id) => escrow.connect(customer).cancel(id)],
      submitWork: [S.Active, (id) => escrow.connect(contractor).submitWork(id, "x")],
      approveWork: [S.Submitted, (id) => escrow.connect(customer).approveWork(id)],
      openDispute: [S.Submitted, (id) => escrow.connect(customer).openDispute(id, "x")],
      resolveDispute: [S.Disputed, (id) => escrow.connect(arbiter).resolveDispute(id, 0, "x")],
    };
    for (const state of [S.Funded, S.Active, S.Submitted, S.Disputed]) {
      const { id } = await dealIn(ctx, state);
      for (const [name, [allowed, run]] of Object.entries(actions))
        if (allowed !== state) await expect(run(id), `${name} зі стану ${state}`).to.be.revertedWithCustomError(escrow, "WrongState").withArgs(id, state);
    }
    const { id } = await dealIn(ctx, S.Submitted);
    await escrow.connect(customer).approveWork(id);
    for (const [, run] of Object.values(actions)) await expect(run(id)).to.be.revertedWithCustomError(escrow, "WrongState").withArgs(id, S.Completed);
    await expect(escrow.settleExpired(id)).to.be.revertedWithCustomError(escrow, "WrongState").withArgs(id, S.Completed);
  });

  it("неіснуюча угода", async () => {
    const { escrow, customer } = await loadFixture(deploy);
    await expect(escrow.getDeal(1)).to.be.revertedWithCustomError(escrow, "UnknownDeal").withArgs(1);
    await expect(escrow.connect(customer).cancel(0)).to.be.revertedWithCustomError(escrow, "UnknownDeal").withArgs(0);
    await expect(escrow.settleExpired(9)).to.be.revertedWithCustomError(escrow, "UnknownDeal").withArgs(9);
  });

  it("порожній результат і порожня причина спору не приймаються", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor, arbiter } = ctx;
    await expect(escrow.connect(contractor).submitWork((await dealIn(ctx, S.Active)).id, "")).to.be.revertedWithCustomError(escrow, "BadText");
    await expect(escrow.connect(customer).openDispute((await dealIn(ctx, S.Submitted)).id, "")).to.be.revertedWithCustomError(escrow, "BadText");
    await expect(escrow.connect(arbiter).resolveDispute((await dealIn(ctx, S.Disputed)).id, 1, "")).to.be.revertedWithCustomError(escrow, "BadText");
  });
});

describe("Escrow: терміни", () => {
  it("остання секунда терміну ще дозволена, наступна вже ні", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, contractor } = ctx;
    const a = await dealIn(ctx, S.Active);
    const late = await dealIn(ctx, S.Active);
    await time.setNextBlockTimestamp(a.deadline);
    await escrow.connect(contractor).submitWork(a.id, "вчасно");
    await time.setNextBlockTimestamp(late.deadline + 1n);
    await expect(escrow.connect(contractor).submitWork(late.id, "пізно")).to.be.revertedWithCustomError(escrow, "DeadlinePassed").withArgs(late.deadline);
  });

  it("прийняти угоду після терміну не можна", async () => {
    const ctx = await loadFixture(deploy);
    const { id, deadline } = await dealIn(ctx, S.Funded);
    await time.increaseTo(deadline + 1n);
    await expect(ctx.escrow.connect(ctx.contractor).accept(id)).to.be.revertedWithCustomError(ctx.escrow, "DeadlinePassed");
  });

  it("роботу не здано: будь-хто повертає гроші замовнику після терміну, але не раніше", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, registry, stranger, customer, contractor } = ctx;
    const { id, deadline } = await dealIn(ctx, S.Active);
    await time.setNextBlockTimestamp(deadline);
    await expect(escrow.connect(stranger).settleExpired(id)).to.be.revertedWithCustomError(escrow, "DeadlineNotReached").withArgs(deadline);
    await time.setNextBlockTimestamp(deadline + 1n);
    await escrow.connect(stranger).settleExpired(id);
    expect(await escrow.credits(customer)).to.equal(spay(100));
    expect((await registry.getProfile(contractor)).failed).to.equal(1);
  });

  it("замовник мовчить: після перевірки гроші отримує виконавець", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor } = ctx;
    const { id } = await dealIn(ctx, S.Submitted);
    await expect(escrow.settleExpired(id)).to.be.revertedWithCustomError(escrow, "DeadlineNotReached");
    await time.increase(REVIEW + 1);
    await expect(escrow.connect(customer).openDispute(id, "запізно")).to.be.revertedWithCustomError(escrow, "DeadlinePassed");
    await expect(escrow.settleExpired(id)).to.emit(escrow, "DealClosed").withArgs(id, S.Completed, spay(99), 0, spay(1), "review deadline missed");
    expect(await escrow.credits(contractor)).to.equal(spay(99));
  });

  it("арбітр мовчить: сума ділиться порівну", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor } = ctx;
    const { id } = await dealIn(ctx, S.Disputed);
    await time.increase(ARBITRATION + 1);
    await escrow.settleExpired(id);
    expect(await escrow.credits(customer)).to.equal(spay(50));
    expect(await escrow.credits(contractor)).to.equal(spay("49.5"));
  });

  it("неприйняту угоду settleExpired не чіпає: її скасовує замовник", async () => {
    const ctx = await loadFixture(deploy);
    const { id, deadline } = await dealIn(ctx, S.Funded);
    await time.increaseTo(deadline + 1n);
    await expect(ctx.escrow.settleExpired(id)).to.be.revertedWithCustomError(ctx.escrow, "WrongState").withArgs(id, S.Funded);
    await ctx.escrow.connect(ctx.customer).cancel(id);
  });
});

describe("Escrow: спір", () => {
  it("рішення на користь кожної зі сторін і нічия", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, registry, customer, contractor, arbiter } = ctx;
    const judge = async (bps) => { const { id } = await dealIn(ctx, S.Disputed); return escrow.connect(arbiter).resolveDispute(id, bps, "рішення"); };
    await expect(judge(7_000)).to.emit(escrow, "DealClosed").withArgs(1, S.Resolved, spay("69.3"), spay(30), spay("0.7"), "рішення");
    await judge(0);
    await judge(5_000);
    const c = await registry.getProfile(contractor), k = await registry.getProfile(customer);
    expect([c.disputesWon, c.disputesLost, k.disputesWon, k.disputesLost]).to.deep.equal([1n, 1n, 1n, 1n]);
  });

  it("подія про спір містить новий термін", async () => {
    const ctx = await loadFixture(deploy);
    const { id } = await dealIn(ctx, S.Submitted);
    const tx = await ctx.escrow.connect(ctx.customer).openDispute(id, "не працює форма");
    await expect(tx).to.emit(ctx.escrow, "DisputeOpened").withArgs(id, (await NOW()) + ARBITRATION, "не працює форма");
  });

  it("вирішує лише арбітр, частка не більша за 100 %", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, admin, customer, contractor, arbiter } = ctx;
    const { id } = await dealIn(ctx, S.Disputed);
    for (const who of [admin, customer, contractor])
      await expect(escrow.connect(who).resolveDispute(id, 1, "x")).to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.connect(arbiter).resolveDispute(id, 10_001, "x")).to.be.revertedWithCustomError(escrow, "BadShare");
  });

  it("арбітр не може судити власну угоду", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor } = ctx;
    const { id } = await dealIn(ctx, S.Disputed);
    for (const party of [customer, contractor]) {
      await escrow.grantRole(await escrow.ARBITER_ROLE(), party);
      await expect(escrow.connect(party).resolveDispute(id, 5_000, "x")).to.be.revertedWithCustomError(escrow, "ArbiterIsParty");
    }
  });
});

describe("Escrow: адміністрування", () => {
  it("пауза блокує нові угоди й рішення, але не заважає здати роботу і забрати гроші", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, contractor, arbiter, stranger } = ctx;
    const funded = (await dealIn(ctx, S.Funded)).id, active = (await dealIn(ctx, S.Active)).id, disputed = (await dealIn(ctx, S.Disputed)).id;
    await expect(escrow.connect(stranger).pause()).to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.connect(stranger).unpause()).to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.pause()).to.emit(escrow, "Paused");
    const soon = (await NOW()) + DAY;
    const blocked = [
      () => escrow.connect(customer).createDeal(contractor, 1, soon, "x"),
      () => escrow.connect(contractor).accept(funded),
      () => escrow.connect(arbiter).resolveDispute(disputed, 1, "x"),
      () => escrow.settleExpired(active),
    ];
    for (const call of blocked) await expect(call()).to.be.revertedWithCustomError(escrow, "EnforcedPause");
    await escrow.connect(contractor).submitWork(active, "готово");
    await escrow.connect(customer).approveWork(active);
    await escrow.connect(contractor).withdraw();
    await escrow.connect(customer).cancel(funded);
    await expect(escrow.unpause()).to.emit(escrow, "Unpaused");
    await escrow.connect(arbiter).resolveDispute(disputed, 1, "x");
  });

  it("нова комісія не змінює вже створені угоди", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow, customer, treasury } = ctx;
    const { id } = await dealIn(ctx, S.Submitted);
    await expect(escrow.setSettings(treasury, 500, REVIEW, ARBITRATION)).to.emit(escrow, "SettingsChanged").withArgs(treasury.address, 500, REVIEW, ARBITRATION);
    await escrow.connect(customer).approveWork(id);
    expect(await escrow.credits(treasury)).to.equal(spay(1));
  });

  it("перевіряє налаштування і права", async () => {
    const { escrow, token, registry, admin, treasury, stranger } = await loadFixture(deploy);
    const zero = ethers.ZeroAddress, year = 366 * DAY;
    await expect(escrow.connect(stranger).setSettings(treasury, 1, DAY, DAY)).to.be.revertedWithCustomError(escrow, "AccessControlUnauthorizedAccount");
    await expect(escrow.setSettings(zero, 1, DAY, DAY)).to.be.revertedWithCustomError(escrow, "ZeroAddress");
    await expect(escrow.setSettings(treasury, 501, DAY, DAY)).to.be.revertedWithCustomError(escrow, "BadFee");
    for (const [r, a] of [[59, DAY], [year, DAY], [DAY, 59], [DAY, year]])
      await expect(escrow.setSettings(treasury, 1, r, a)).to.be.revertedWithCustomError(escrow, "BadPeriod");
    for (const args of [[zero, registry, admin], [token, zero, admin], [token, registry, zero]])
      await expect(ethers.deployContract("Escrow", [...args, treasury, 1, DAY, DAY])).to.be.revertedWithCustomError(escrow, "ZeroAddress");
  });

  it("угоди читаються частинами", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow } = ctx;
    for (let i = 1; i <= 5; i++) await dealIn(ctx, S.Funded, BigInt(i));
    const amounts = async (offset, limit) => (await escrow.getDeals(offset, limit)).map((d) => d.amount);
    expect(await amounts(0, 2)).to.deep.equal([1n, 2n]);
    expect(await amounts(3, 10)).to.deep.equal([4n, 5n]);
    expect(await amounts(0, 1_000)).to.have.length(5);
    expect(await amounts(5, 10)).to.deep.equal([]);
  });
});

describe("Escrow: тексти поза сховищем", () => {
  it("хеш у контракті збігається з текстом із події", async () => {
    const ctx = await loadFixture(deploy);
    const { escrow } = ctx;
    const { id } = await dealIn(ctx, S.Submitted);
    const [created] = await escrow.queryFilter(escrow.filters.DealCreated(id));
    const [submitted] = await escrow.queryFilter(escrow.filters.WorkSubmitted(id));
    const d = await escrow.getDeal(id);
    expect(d.descriptionHash).to.equal(ethers.id(created.args.description));
    expect(d.resultHash).to.equal(ethers.id(submitted.args.result));
  });
});
