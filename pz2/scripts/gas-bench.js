/** Газ на сталому сценарії з реалістичними текстами: LABEL=final npx hardhat run scripts/gas-bench.js */
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const { writeFileSync } = require("node:fs");
const { S, deploy, dealIn, spay, DAY, REVIEW } = require("../test/helpers");

async function main() {
  const ctx = await deploy();
  const { escrow, registry, token, customer, contractor, arbiter, stranger, treasury } = ctx;
  const gas = {};
  const run = async (name, tx) => { (gas[name] ??= []).push(Number((await (await tx).wait()).gasUsed)); };
  for (const [name, c] of Object.entries({ PayToken: token, UserRegistry: registry, Escrow: escrow }))
    gas[`розгортання ${name}`] = [Number((await c.deploymentTransaction().wait()).gasUsed)];

  const text = "Верстка лендінгу за макетом Figma, адаптивна, до 5 секцій";
  const result = "https://github.com/example/landing/releases/tag/v1.0";
  await run("register", registry.connect(stranger).register("designer"));
  await run("claim", token.connect(stranger).claim());
  await run("approve", token.connect(stranger).approve(escrow, spay(1)));
  const create = async () => { await run("createDeal", escrow.connect(customer).createDeal(contractor, spay(100), (await time.latest()) + 7 * DAY, text)); return escrow.dealCount(); };
  for (let i = 0; i < 3; i++) {
    const id = await create();
    await run("accept", escrow.connect(contractor).accept(id));
    await run("submitWork", escrow.connect(contractor).submitWork(id, result));
    await run("approveWork", escrow.connect(customer).approveWork(id));
    await run("withdraw", escrow.connect(contractor).withdraw());
    const bad = (await dealIn(ctx, S.Submitted)).id;
    await run("openDispute", escrow.connect(customer).openDispute(bad, "Немає мобільної версії, хоча вона є в умовах"));
    await run("resolveDispute", escrow.connect(arbiter).resolveDispute(bad, 7_000, "Мобільна версія частково працює"));
    const late = (await dealIn(ctx, S.Submitted)).id;
    await time.increase(REVIEW + 1);
    await run("settleExpired", escrow.connect(stranger).settleExpired(late));
    await run("cancel", escrow.connect(customer).cancel(await create()));
  }
  await run("setBlocked", registry.setBlocked(stranger, true));
  await run("setSettings", escrow.setSettings(treasury, 200, DAY, DAY));
  await run("pause", escrow.pause());
  await run("unpause", escrow.unpause());

  const rows = Object.fromEntries(Object.entries(gas).map(([k, v]) => [k, Math.round(v.reduce((a, b) => a + b, 0) / v.length)]));
  console.table(rows);
  if (process.env.LABEL) writeFileSync(`results/gas_${process.env.LABEL}.json`, JSON.stringify(rows, null, 1) + "\n");
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
