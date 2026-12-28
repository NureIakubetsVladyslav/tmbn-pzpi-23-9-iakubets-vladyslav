/** Повний сценарій від імені різних акаунтів: угода без спору і угода зі спором. */
const { ethers, network } = require("hardhat");
const { readFileSync } = require("node:fs");

async function main() {
  const d = JSON.parse(readFileSync(`deployments/${network.name}.json`, "utf8"));
  const [admin, customer, contractor, arbiter] = await ethers.getSigners();
  const [token, registry, escrow] = await Promise.all(["PayToken", "UserRegistry", "Escrow"].map((n) => ethers.getContractAt(n, d[n])));
  const link = (hash) => (network.name === "sepolia" ? `https://sepolia.etherscan.io/tx/${hash}` : hash);
  let total = 0n;
  const step = async (who, title, tx) => {
    const r = await (await tx).wait();
    total += r.gasUsed;
    console.log(`${who.padEnd(10)} ${title.padEnd(34)} газ ${String(r.gasUsed).padStart(7)}  ${link(r.hash)}`);
    return r;
  };
  const spay = (n) => ethers.parseEther(String(n));

  // роздати трохи ефіру на газ, якщо в акаунтів його немає
  const gasMoney = ethers.parseEther(process.env.GAS_MONEY ?? "0.01");
  for (const [name, s] of [["замовник", customer], ["виконавець", contractor], ["арбітр", arbiter]])
    if ((await ethers.provider.getBalance(s)) < gasMoney / 2n) await step("адмін", `ефір на газ: ${name}`, admin.sendTransaction({ to: s.address, value: gasMoney }));

  for (const [name, s, nick] of [["замовник", customer, "olena"], ["виконавець", contractor, "web-studio"]])
    if (!(await registry.getProfile(s)).registered) await step(name, `реєстрація «${nick}»`, registry.connect(s).register(nick));
  if ((await token.balanceOf(customer)) < spay(150)) await step("замовник", "тестові токени", token.connect(customer).claim());
  await step("замовник", "дозвіл на 150 SPAY", token.connect(customer).approve(escrow, spay(150)));

  const open = async (amount, text) => {
    const { timestamp } = await ethers.provider.getBlock("latest");
    const r = await step("замовник", `угода на ${amount} SPAY`, escrow.connect(customer).createDeal(contractor, spay(amount), timestamp + 86_400, text));
    return r.logs.map((l) => { try { return escrow.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "DealCreated").args.id;
  };
  const first = await open(100, "Верстка лендінгу за макетом Figma");
  await step("виконавець", `угоду ${first} прийнято`, escrow.connect(contractor).accept(first));
  await step("виконавець", "роботу здано", escrow.connect(contractor).submitWork(first, "https://example.org/landing-v1"));
  await step("замовник", "роботу схвалено", escrow.connect(customer).approveWork(first));
  await step("виконавець", "гроші забрано", escrow.connect(contractor).withdraw());

  const second = await open(50, "Логотип у трьох варіантах");
  await step("виконавець", `угоду ${second} прийнято`, escrow.connect(contractor).accept(second));
  await step("виконавець", "роботу здано", escrow.connect(contractor).submitWork(second, "https://example.org/logo-v1"));
  await step("замовник", "відкрито спір", escrow.connect(customer).openDispute(second, "Здано лише один варіант із трьох"));
  await step("арбітр", "рішення: 40 % виконавцю", escrow.connect(arbiter).resolveDispute(second, 4_000, "Зроблено один варіант і чернетку другого"));
  await step("замовник", "повернення забрано", escrow.connect(customer).withdraw());
  await step("виконавець", "свою частку забрано", escrow.connect(contractor).withdraw());
  console.log(`Разом газу: ${total}. Баланси SPAY: замовник ${ethers.formatEther(await token.balanceOf(customer))}, виконавець ${ethers.formatEther(await token.balanceOf(contractor))}, у контракті ${ethers.formatEther(await token.balanceOf(escrow))}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
