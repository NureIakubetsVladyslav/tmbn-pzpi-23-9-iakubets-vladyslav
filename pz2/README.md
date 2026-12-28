# ПЗ 2. Ескроу для оплати послуг (сценарій B)

Замовник вносить гроші в контракт, виконавець здає роботу, після схвалення забирає оплату. Якщо сторони не
згодні, суму ділить арбітр. Якщо хтось мовчить, угоду завершує термін, тому гроші не застрягають.

| Контракт | Призначення |
|---|---|
| `PayToken` | платіжний токен SPAY (ERC-20), раз на добу видає 1000 тестових токенів |
| `UserRegistry` | користувачі та їхня репутація, змінює її лише контракт угод |
| `Escrow` | угоди: депозит, здача, схвалення, спір, завершення за терміном, виплати через `withdraw()` |

У `contracts/attack/` лежать навмисно вразлива копія та контракт-атакувальник для тестів. Їх не розгортають.

## Запуск

Потрібен Node.js 22 або новіший.

```bash
cd pz2
npm ci
npm ci --prefix web
node scripts/start-local.js
```

Сайт: http://127.0.0.1:5175. Для MetaMask додайте мережу `http://127.0.0.1:8545`, chain ID `31337`, та
імпортуйте тестові акаунти з `hardhat-node.log`. У PowerShell замість `npm` і `npx` пишіть `npm.cmd` і `npx.cmd`.

## Тести й аналіз

```bash
npx hardhat test                              # 40 тестів
npx hardhat coverage                          # покриття
npx hardhat run scripts/gas-bench.js          # газ на сталому сценарії
slither . --filter-paths "node_modules|attack"
```

## Sepolia

```bash
node scripts/wallets.js                       # створює .env з тестовими гаманцями
npx hardhat run scripts/deploy.js --network sepolia
npx hardhat run scripts/scenario.js --network sepolia
node indexer/index.js 11155111
```

Параметри розгортання (`FEE_BPS`, `REVIEW_PERIOD`, `ARBITRATION_PERIOD`, `ARBITER_ADDRESS`, `TREASURY_ADDRESS`)
задаються змінними середовища. Ключі лежать лише у `.env`, у репозиторій він не потрапляє.
