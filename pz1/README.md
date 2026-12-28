# ПЗ 1. Власний блокчейн з нуля

Навчальна криптовалюта Nurecoin на TypeScript. Сторонніх бібліотек немає: хеш SHA-256, підпис Ed25519,
HTTP-сервер і тести беруться зі стандартних модулів Node.js, решту написано власноруч.

Потрібен лише **Node.js 22.18 або новіший**: він сам виконує файли `.ts`, `npm install` не потрібен.

## Запуск трьох вузлів

```bash
cd pz1
node src/run-nodes.ts --fresh
```

Оглядач блоків: http://127.0.0.1:4001. Без `--fresh` вузли продовжують збережений ланцюг (`data/`).

У другому терміналі:

```bash
node src/cli.ts wallet alice
node src/cli.ts wallet bob
node src/cli.ts mine alice
node src/cli.ts send alice bob 10 --fee 2
node src/cli.ts mempool --node 4003
node src/cli.ts mine bob --node 4002
node src/cli.ts balance bob
node src/cli.ts chain
node src/cli.ts validate
node src/cli.ts proof <id транзакції>
```

Розгалуження вручну: `node src/cli.ts offline --node 4003`, намайнити блоки по обидва боки, потім
`node src/cli.ts online --node 4003`.

## Тести, атаки, експеримент

```bash
node --test test/*.test.ts      # 34 тести
node tools/attacks.ts           # п'ять атак
node tools/fork-demo.ts         # три процеси: розгалуження і його розв'язання
node tools/experiment.ts        # час майнінгу залежно від складності, до кількох хвилин
```

У PowerShell замість `test/*.test.ts` можна написати просто `node --test`.

## Модулі

| Файл | Що робить |
|---|---|
| `src/params.ts` | параметри мережі |
| `src/crypto.ts` | ключі, адреса, підпис, детермінована серіалізація |
| `src/transaction.ts` | переказ, винагорода майнеру, перевірка підпису |
| `src/merkle.ts` | корінь Меркла і доказ включення |
| `src/block.ts` | заголовок, хеш, ціль, майнінг |
| `src/chain.ts` | стан рахунків, мемпул, перевірка, складність, вибір гілки, файл |
| `src/node.ts` | вузол: REST API і обмін із сусідами |
| `src/cli.ts` | консольний клієнт, ключі лишаються в ньому |
| `public/explorer.html` | оглядач блоків |

Результати запусків лежать у `results/`.
