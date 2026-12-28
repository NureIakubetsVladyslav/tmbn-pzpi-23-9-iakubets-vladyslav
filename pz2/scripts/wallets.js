/** Створює .env з новими тестовими гаманцями. Ключі на екран не виводяться, лише адреси. */
const { existsSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const { Wallet } = require("ethers");

const file = join(__dirname, "..", ".env");
const names = ["DEPLOYER", "CUSTOMER", "CONTRACTOR", "ARBITER"];
if (!existsSync(file)) {
  writeFileSync(file, "# Тестові гаманці для Sepolia. Справжні гроші сюди не надсилати.\n" + names.map((n) => `${n}_PRIVATE_KEY=${Wallet.createRandom().privateKey}\n`).join(""), { mode: 0o600 });
  console.log("Створено .env");
}
require("dotenv").config({ path: file, quiet: true });
for (const n of names) console.log(n.padEnd(11), process.env[`${n}_PRIVATE_KEY`] ? new Wallet(process.env[`${n}_PRIVATE_KEY`]).address : "немає в .env");
