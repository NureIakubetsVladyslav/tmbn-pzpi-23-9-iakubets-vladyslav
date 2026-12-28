/** Локальна мережа, контракти, індексатор і сайт однією командою: node scripts/start-local.js */
const { spawn, spawnSync } = require("node:child_process");
const { openSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
const hardhat = join(root, "node_modules/hardhat/internal/cli/bootstrap.js");
const children = [];
const start = (args, cwd = root, stdio = "inherit") => { const c = spawn(process.execPath, args, { cwd, stdio }); children.push(c); return c; };
const stop = () => children.forEach((c) => c.kill());
process.on("SIGINT", () => { stop(); process.exit(0); });

async function nodeReady() {
  for (let i = 0; i < 60; i++) {
    const r = await fetch("http://127.0.0.1:8545", { method: "POST", headers: { "Content-Type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_chainId"}' }).catch(() => null);
    if (r?.ok) return;
    await new Promise((x) => setTimeout(x, 500));
  }
  throw new Error("вузол Hardhat не запустився, подробиці в hardhat-node.log");
}

(async () => {
  const log = openSync(join(root, "hardhat-node.log"), "w"); // тут є тестові акаунти Hardhat з ключами
  start([hardhat, "node"], root, ["ignore", log, log]);
  await nodeReady();
  const deploy = spawnSync(process.execPath, [hardhat, "run", "scripts/deploy.js", "--network", "localhost"], { cwd: root, stdio: "inherit" });
  if (deploy.status) throw new Error("розгортання не вдалося");
  start([join(root, "indexer/index.js"), "31337"]);
  start([join(root, "web/node_modules/vite/bin/vite.js")], join(root, "web"));
  console.log("\nСайт: http://127.0.0.1:5175   Індексатор: http://127.0.0.1:8090/events   Зупинити: Ctrl+C");
})().catch((e) => { console.error(e.message); stop(); process.exitCode = 1; });
