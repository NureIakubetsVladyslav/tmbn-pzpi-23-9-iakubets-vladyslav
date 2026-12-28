import { formatEther, type Contract, type EventLog } from "ethers";
import type { Deployment } from "./chain.ts";

export interface HistoryItem { event: string; args: Record<string, string>; block: number; index: number; tx: string; time: number }

const INDEXER = "http://127.0.0.1:8090";
const CHUNK = 5_000;

/** Події угоди: спершу з індексатора, а якщо він не запущений (наприклад, на хостингу) – прямо з вузла мережі. */
export async function dealHistory(escrow: Contract, d: Deployment, id: bigint): Promise<{ source: string; items: HistoryItem[] }> {
  try {
    const status = await (await fetch(`${INDEXER}/status`, { signal: AbortSignal.timeout(700) })).json();
    if (status.escrow === d.Escrow && status.chainId === d.chainId) return { source: "індексатор", items: await (await fetch(`${INDEXER}/events?deal=${id}`)).json() };
  } catch { /* індексатора немає, читаємо самі */ }
  const provider = escrow.runner!.provider!;
  const head = await provider.getBlockNumber();
  const topic = "0x" + id.toString(16).padStart(64, "0");
  const items: HistoryItem[] = [];
  for (let from = d.fromBlock; from <= head; from += CHUNK) {
    for (const log of await provider.getLogs({ address: d.Escrow, topics: [null, topic], fromBlock: from, toBlock: Math.min(from + CHUNK - 1, head) })) {
      const parsed = escrow.interface.parseLog(log);
      if (!parsed || parsed.fragment.inputs[0].name !== "id") continue;
      const args = Object.fromEntries(parsed.fragment.inputs.map((x, i) => [x.name, String(parsed.args[i])]));
      items.push({ event: parsed.name, args, block: log.blockNumber, index: (log as unknown as EventLog).index, tx: log.transactionHash, time: (await provider.getBlock(log.blockNumber))!.timestamp });
    }
  }
  return { source: "вузол мережі", items };
}

const spay = (v: string): string => `${formatEther(v)} SPAY`;
const when = (v: string): string => new Date(Number(v) * 1000).toLocaleString("uk-UA");
const NOTES: Record<string, string> = {
  cancelled: "замовник скасував угоду", approved: "замовник прийняв роботу", "work deadline missed": "роботу не здано вчасно",
  "review deadline missed": "замовник не відповів вчасно", "arbitration deadline missed": "арбітр не відповів вчасно, сума поділена порівну",
};

/** Подія людською мовою: заголовок і подробиці. */
export function describe(e: HistoryItem): [string, string] {
  const a = e.args;
  switch (e.event) {
    case "DealCreated": return ["Угоду створено", `${spay(a.amount)} внесено в контракт. «${a.description}»`];
    case "DealAccepted": return ["Виконавець прийняв угоду", ""];
    case "WorkSubmitted": return ["Роботу здано", `${a.result}. Перевірити до ${when(a.reviewDeadline)}`];
    case "DisputeOpened": return ["Відкрито спір", `«${a.reason}». Рішення до ${when(a.arbitrationDeadline)}`];
    case "DealClosed": return ["Угоду завершено", `${NOTES[a.note] ?? `рішення арбітра: «${a.note}»`}. Виконавцю ${spay(a.toContractor)}, замовнику ${spay(a.toCustomer)}, комісія ${spay(a.fee)}`];
    default: return [e.event, ""];
  }
}
