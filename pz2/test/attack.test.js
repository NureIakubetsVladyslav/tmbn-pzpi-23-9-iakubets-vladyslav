const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { DAY, spay, deploy } = require("./helpers");

/** Однаковий хід атаки для обох версій контракту. Повертає транзакцію крадіжки. */
async function attack(ctx, escrow) {
  const { token, registry, customer, stranger: thief } = ctx;
  const rogue = await ethers.deployContract("RogueContractor", [escrow, token, registry], thief);
  await token.connect(customer).approve(escrow, ethers.MaxUint256);
  await escrow.connect(customer).createDeal(rogue, spay(1_000), (await time.latest()) + DAY, "Інтернет-магазин");
  await rogue.connect(thief).takeJob(1);
  await escrow.connect(customer).openDispute(1, "Роботу не зроблено");
  return { rogue, steal: () => rogue.connect(thief).steal(1) };
}

describe("Атака: пропущена перевірка ролі арбітра", () => {
  it("вразлива версія: злодій сам вирішує спір і забирає гроші замовника", async () => {
    const ctx = await loadFixture(deploy);
    const bad = await ethers.deployContract("VulnerableEscrow", [ctx.token, ctx.registry, ctx.admin, ctx.treasury]);
    await ctx.registry.grantRole(await ctx.registry.ESCROW_ROLE(), bad);
    const { steal } = await attack(ctx, bad);
    await expect(steal()).to.changeTokenBalances(ctx.token, [bad, ctx.stranger], [-spay(990), spay(990)]);
  });

  it("правильна версія: та сама атака відхиляється, гроші лишаються в контракті", async () => {
    const ctx = await loadFixture(deploy);
    const { steal } = await attack(ctx, ctx.escrow);
    await expect(steal()).to.be.revertedWithCustomError(ctx.escrow, "AccessControlUnauthorizedAccount");
    expect(await ctx.token.balanceOf(ctx.escrow)).to.equal(spay(1_000));
    await ctx.escrow.connect(ctx.arbiter).resolveDispute(1, 0, "Роботи немає");
    await expect(ctx.escrow.connect(ctx.customer).withdraw()).to.changeTokenBalance(ctx.token, ctx.customer, spay(1_000));
  });
});
