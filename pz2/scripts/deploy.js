/**
 * Розгортання. Параметри – у змінних середовища, ключі – лише в .env:
 *   npx hardhat run scripts/deploy.js --network localhost
 *   FEE_BPS=100 REVIEW_PERIOD=600 ARBITRATION_PERIOD=600 npx hardhat run scripts/deploy.js --network sepolia
 */
const { ethers, network, run } = require("hardhat");
const { mkdirSync, writeFileSync } = require("node:fs");
const { exportWeb } = require("./export-web");

const number = (name, fallback) => {
  const v = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${name}: очікується невід'ємне ціле число`);
  return v;
};

async function main() {
  const [admin, , , arbiterSigner] = await ethers.getSigners();
  if (!admin) throw new Error("немає DEPLOYER_PRIVATE_KEY у .env");
  const arbiter = process.env.ARBITER_ADDRESS || (arbiterSigner ?? admin).address;
  const treasury = process.env.TREASURY_ADDRESS || admin.address;
  const settings = [treasury, number("FEE_BPS", 100), number("REVIEW_PERIOD", 600), number("ARBITRATION_PERIOD", 600)];
  const fromBlock = await ethers.provider.getBlockNumber();
  console.log(`Мережа ${network.name}, адміністратор ${admin.address}, баланс ${ethers.formatEther(await ethers.provider.getBalance(admin))} ETH`);

  const put = async (name, args) => {
    const c = await ethers.deployContract(name, args);
    const receipt = await c.deploymentTransaction().wait(network.name === "sepolia" ? 2 : 1);
    console.log(`${name.padEnd(13)} ${await c.getAddress()}  газ ${receipt.gasUsed}  tx ${receipt.hash}`);
    return c;
  };
  const token = await put("PayToken", [admin.address]);
  const registry = await put("UserRegistry", [admin.address]);
  const escrowArgs = [await token.getAddress(), await registry.getAddress(), admin.address, ...settings];
  const escrow = await put("Escrow", escrowArgs);
  await (await registry.grantRole(await registry.ESCROW_ROLE(), escrow)).wait();
  await (await escrow.grantRole(await escrow.ARBITER_ROLE(), arbiter)).wait();
  console.log(`Ролі: ESCROW_ROLE → Escrow, ARBITER_ROLE → ${arbiter}`);

  const deployment = {
    network: network.name, chainId: Number((await ethers.provider.getNetwork()).chainId), fromBlock,
    PayToken: escrowArgs[0], UserRegistry: escrowArgs[1], Escrow: await escrow.getAddress(), admin: admin.address, arbiter, treasury,
  };
  mkdirSync("deployments", { recursive: true });
  writeFileSync(`deployments/${network.name}.json`, JSON.stringify(deployment, null, 2) + "\n");
  exportWeb();

  if (network.name === "sepolia") {
    for (const [address, constructorArguments] of [[deployment.PayToken, [admin.address]], [deployment.UserRegistry, [admin.address]], [deployment.Escrow, escrowArgs]])
      await run("verify:verify", { address, constructorArguments }).catch((e) => console.log(`верифікація ${address}: ${e.message.split("\n")[0]}`));
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
