const { expect } = require("chai");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");
const { DAY, spay, deploy } = require("./helpers");

describe("UserRegistry", () => {
  it("реєструє один раз і перевіряє довжину імені", async () => {
    const { registry, stranger, customer } = await loadFixture(deploy);
    await expect(registry.connect(customer).register("ще раз")).to.be.revertedWithCustomError(registry, "AlreadyRegistered");
    for (const name of ["", "x".repeat(33)]) await expect(registry.connect(stranger).register(name)).to.be.revertedWithCustomError(registry, "BadName");
    await expect(registry.connect(stranger).register("x".repeat(32))).to.emit(registry, "Registered").withArgs(stranger.address, "x".repeat(32));
    expect(await registry.canTrade(stranger)).to.equal(true);
    expect(await registry.userCount()).to.equal(3);
  });

  it("блокує лише модератор", async () => {
    const { registry, customer, stranger } = await loadFixture(deploy);
    await expect(registry.connect(customer).setBlocked(customer, true)).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
    await expect(registry.setBlocked(stranger, true)).to.be.revertedWithCustomError(registry, "NotRegistered").withArgs(stranger.address);
    await expect(registry.setBlocked(customer, false)).to.be.revertedWithCustomError(registry, "BlockedUnchanged");
    await expect(registry.setBlocked(customer, true)).to.emit(registry, "BlockedSet").withArgs(customer.address, true);
    expect(await registry.canTrade(customer)).to.equal(false);
    await registry.setBlocked(customer, false);
    expect(await registry.canTrade(customer)).to.equal(true);
  });

  it("репутацію не може змінити навіть адміністратор", async () => {
    const { registry, admin, customer, contractor } = await loadFixture(deploy);
    for (const call of [() => registry.recordCompleted(customer, contractor), () => registry.recordFailed(contractor), () => registry.recordDispute(customer, contractor)])
      await expect(call()).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount").withArgs(admin.address, await registry.ESCROW_ROLE());
  });

  it("користувачі читаються частинами", async () => {
    const { registry, stranger, customer, contractor } = await loadFixture(deploy);
    await registry.connect(stranger).register("third");
    const names = async (offset, limit) => (await registry.getUsers(offset, limit)).profiles.map((p) => p.name);
    expect(await names(0, 2)).to.deep.equal(["olena", "web-studio"]);
    expect(await names(2, 5)).to.deep.equal(["third"]);
    expect(await names(0, 500)).to.have.length(3);
    expect(await names(3, 5)).to.deep.equal([]);
    expect((await registry.getUsers(0, 2)).users).to.deep.equal([customer.address, contractor.address]);
  });
});

describe("PayToken", () => {
  it("тестові токени видаються раз на добу", async () => {
    const { token, stranger } = await loadFixture(deploy);
    await expect(token.connect(stranger).claim()).to.emit(token, "Claimed").withArgs(stranger.address, spay(1_000));
    const next = (await time.latest()) + DAY;
    await time.setNextBlockTimestamp(next - 1);
    await expect(token.connect(stranger).claim()).to.be.revertedWithCustomError(token, "ClaimTooEarly").withArgs(next);
    await time.setNextBlockTimestamp(next);
    await token.connect(stranger).claim();
    expect(await token.balanceOf(stranger)).to.equal(spay(2_000));
  });

  it("випускати токени може лише роль MINTER", async () => {
    const { token, stranger } = await loadFixture(deploy);
    await expect(token.connect(stranger).mint(stranger, 1)).to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount");
  });
});
