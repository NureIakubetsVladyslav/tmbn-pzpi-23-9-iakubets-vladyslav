/** Записує ABI та адреси для сайту й індексатора: web/src/contracts.json */
const { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const root = join(__dirname, "..");
function exportWeb() {
  const abi = {};
  for (const name of ["PayToken", "UserRegistry", "Escrow"])
    abi[name] = JSON.parse(readFileSync(join(root, `artifacts/contracts/${name}.sol/${name}.json`), "utf8")).abi;
  const dir = join(root, "deployments");
  const networks = {};
  if (existsSync(dir)) for (const f of readdirSync(dir)) { const d = JSON.parse(readFileSync(join(dir, f), "utf8")); networks[d.chainId] = d; }
  mkdirSync(join(root, "web/src"), { recursive: true });
  writeFileSync(join(root, "web/src/contracts.json"), JSON.stringify({ abi, networks }) + "\n");
}
module.exports = { exportWeb };
if (require.main === module) exportWeb();
