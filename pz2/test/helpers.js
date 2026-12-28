const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const DAY = 86_400;
const REVIEW = 2 * DAY;
const ARBITRATION = 3 * DAY;
const FEE = 100n; // 1 %
const spay = (n) => ethers.parseEther(String(n));
const S = { Funded: 1n, Active: 2n, Submitted: 3n, Disputed: 4n, Completed: 5n, Refunded: 6n, Resolved: 7n };

async function deploy() {
  const [admin, customer, contractor, arbiter, treasury, stranger] = await ethers.getSigners();
  const token = await ethers.deployContract("PayToken", [admin.address]);
  const registry = await ethers.deployContract("UserRegistry", [admin.address]);
  const escrow = await ethers.deployContract("Escrow", [token, registry, admin.address, treasury.address, FEE, REVIEW, ARBITRATION]);
  await registry.grantRole(await registry.ESCROW_ROLE(), escrow);
  await escrow.grantRole(await escrow.ARBITER_ROLE(), arbiter.address);
  await registry.connect(customer).register("olena");
  await registry.connect(contractor).register("web-studio");
  await token.mint(customer.address, spay(10_000));
  await token.connect(customer).approve(escrow, ethers.MaxUint256);
  return { admin, customer, contractor, arbiter, treasury, stranger, token, registry, escrow };
}

/** Створює угоду і доводить її до потрібного стану. */
async function dealIn(ctx, state, amount = spay(100)) {
  const { escrow, customer, contractor } = ctx;
  const deadline = (await time.latest()) + 7 * DAY;
  await escrow.connect(customer).createDeal(contractor, amount, deadline, "Лендінг для кав'ярні");
  const id = await escrow.dealCount();
  if (state >= S.Active) await escrow.connect(contractor).accept(id);
  if (state >= S.Submitted) await escrow.connect(contractor).submitWork(id, "https://example.org/demo");
  if (state >= S.Disputed) await escrow.connect(customer).openDispute(id, "Немає мобільної версії");
  return { id, deadline: BigInt(deadline) };
}

module.exports = { DAY, REVIEW, ARBITRATION, FEE, S, spay, deploy, dealIn };
