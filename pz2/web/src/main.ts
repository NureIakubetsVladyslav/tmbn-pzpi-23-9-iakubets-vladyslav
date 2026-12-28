import { formatEther, getAddress, id as keccakText, parseEther, type Contract, type TransactionResponse } from "ethers";
import { connectWallet, contractsOn, deployments, explain, NETWORK_NAMES, readProvider, switchNetwork, txLink, type Contracts, type Wallet } from "./chain.ts";
import { dealHistory, describe, type HistoryItem } from "./history.ts";
import "./style.css";

const STATE = ["", "Очікує виконавця", "У роботі", "Роботу здано", "Спір", "Завершено", "Гроші повернено", "Вирішено арбітром"];
interface Deal { id: bigint; customer: string; contractor: string; amount: bigint; dueAt: number; feeBps: number; state: number }
interface Profile { registered: boolean; blocked: boolean; completed: bigint; failed: bigint; disputesWon: bigint; disputesLost: bigint; name: string }

const saved = Number(localStorage.getItem("chainId"));
let chainId = deployments[saved] ? saved : deployments[11155111] ? 11155111 : 31337;
let wallet: Wallet | null = null;
let reader: Contracts;
let deals: Deal[] = [];
let names = new Map<string, Profile>();
let titles = new Map<bigint, string>();
let me = { profile: null as Profile | null, balance: 0n, credits: 0n, arbiter: false, pauser: false };
let paused = false, onlyMine = false, opened: bigint | null = null, history: { source: string; items: HistoryItem[] } | null = null;
let loadError = "";

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `<header><h1>Ескроу: безпечна оплата послуг</h1><div class="row" id="account"></div></header><div id="notice"></div><div id="profile"></div><div id="create"></div><div id="deals"></div><div id="toasts" role="status"></div>`;
const $ = (id: string): HTMLElement => document.getElementById(id)!;
const esc = (v: unknown): string => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const short = (a: string): string => `${a.slice(0, 6)}…${a.slice(-4)}`;
const spay = (v: bigint): string => `${Number(formatEther(v)).toLocaleString("uk-UA", { maximumFractionDigits: 4 })} SPAY`;
const when = (t: number): string => new Date(t * 1000).toLocaleString("uk-UA", { dateStyle: "short", timeStyle: "short" });
const same = (a: string, b?: string | null): boolean => !!b && a.toLowerCase() === b.toLowerCase();
const who = (a: string): string => `${esc(names.get(a)?.name ?? short(a))}${same(a, wallet?.address) ? " (ви)" : ""}`;
const ready = (): boolean => wallet !== null && wallet.chainId === chainId;

// ---------- статус транзакцій ----------

function toast(text: string, kind = ""): (text: string, kind?: string, hash?: string) => void {
  const el = document.createElement("div");
  const set = (t: string, k = "", hash?: string): void => {
    const link = hash && txLink(chainId, hash);
    el.className = `toast ${k}`;
    el.innerHTML = esc(t) + (link ? ` <a href="${link}" target="_blank" rel="noreferrer">Etherscan</a>` : hash ? ` <code>${short(hash)}</code>` : "");
    if (k) setTimeout(() => el.remove(), 9_000);
  };
  set(text, kind);
  $("toasts").append(el);
  return set;
}

async function send(title: string, run: (c: Contracts) => Promise<TransactionResponse>): Promise<boolean> {
  if (!ready()) { toast("Спершу підключіть гаманець у правильній мережі.", "bad"); return false; }
  const update = toast(`${title}: підтвердьте в гаманці`);
  try {
    const tx = await run(contractsOn(deployments[chainId], wallet!.signer));
    update(`${title}: очікує підтвердження мережі`, "", tx.hash);
    const receipt = await tx.wait();
    update(`${title}: підтверджено в блоці ${receipt!.blockNumber}`, "ok", tx.hash);
    await refresh();
    return true;
  } catch (e) {
    update(`${title}: ${explain(e)}`, "bad");
    return false;
  }
}

// ---------- читання стану ----------

async function readDeals(escrow: Contract): Promise<Deal[]> {
  const total = Number(await escrow.dealCount());
  const list: Deal[] = [];
  for (let offset = 0; offset < total; offset += 50)
    (await escrow.getDeals(offset, 50)).forEach((d: never[] & Record<string, never>, i: number) => list.push({
      id: BigInt(offset + i + 1), customer: d.customer, contractor: d.contractor, amount: d.amount, dueAt: Number(d.dueAt), feeBps: Number(d.feeBps), state: Number(d.state),
    }));
  return list.reverse();
}

async function readTitles(escrow: Contract): Promise<void> {
  if (deals.every((d) => titles.has(d.id))) return;
  const d = deployments[chainId], head = await escrow.runner!.provider!.getBlockNumber();
  for (let from = d.fromBlock; from <= head; from += 5_000)
    for (const e of await escrow.queryFilter(escrow.filters.DealCreated(), from, Math.min(from + 4_999, head)))
      if ("args" in e) titles.set(e.args.id, e.args.description);
}

async function refresh(): Promise<void> {
  try {
    const { token, registry, escrow } = reader;
    const users = await registry.getUsers(0, 100);
    names = new Map(users.users.map((a: string, i: number) => [a, users.profiles[i]]));
    [deals, paused] = await Promise.all([readDeals(escrow), escrow.paused()]);
    if (wallet) {
      const a = wallet.address;
      const [balance, credits, arbiter, pauser] = await Promise.all([token.balanceOf(a), escrow.credits(a), escrow.hasRole(keccakText("ARBITER_ROLE"), a), escrow.hasRole(keccakText("PAUSER_ROLE"), a)]);
      me = { profile: names.get(a) ?? null, balance, credits, arbiter, pauser };
    }
    loadError = "";
    render();
    await readTitles(escrow);
    if (opened !== null) history = await dealHistory(escrow, deployments[chainId], opened);
  } catch (e) {
    loadError = `Не вдалося прочитати мережу «${NETWORK_NAMES[chainId]}»: ${explain(e)}`;
  }
  render();
}

function useNetwork(id: number): void {
  chainId = id;
  localStorage.setItem("chainId", String(id));
  reader?.escrow.runner?.provider?.destroy();
  reader = contractsOn(deployments[id], readProvider(id));
  [deals, titles, opened, history] = [[], new Map(), null, null];
  // будь-яка подія трьох контрактів, зокрема від чужого акаунта, оновлює сторінку
  let timer = 0;
  const soon = (): void => { clearTimeout(timer); timer = window.setTimeout(() => void refresh(), 300); };
  for (const c of Object.values(reader)) void c.on("*", soon);
  void refresh();
}

async function connect(): Promise<void> {
  try {
    wallet = await connectWallet();
    if (deployments[wallet.chainId] && wallet.chainId !== chainId) useNetwork(wallet.chainId); else await refresh();
  } catch (e) { toast(explain(e), "bad"); }
}

// ---------- відображення ----------

/** Оновлює блок, лише якщо він змінився і користувач зараз у ньому нічого не вводить. */
function put(id: string, html: string): void {
  const el = $(id);
  if (el.dataset.html === html) return;
  if (el.contains(document.activeElement) && /INPUT|TEXTAREA|SELECT/.test(document.activeElement!.tagName)) return;
  el.innerHTML = html;
  el.dataset.html = html;
}

function dealActions(d: Deal): string {
  const customer = same(d.customer, wallet?.address), contractor = same(d.contractor, wallet?.address), late = Date.now() / 1000 > d.dueAt;
  const button = (act: string, text: string, main = false): string => `<button data-act="${act}" data-id="${d.id}" class="${main ? "main" : ""}">${text}</button>`;
  const field = (name: string, text: string): string => `<input name="${name}" maxlength="280" placeholder="${text}" aria-label="${text}">`;
  const out: string[] = [];
  if (d.state === 1 && contractor && !late) out.push(button("accept", "Прийняти умови", true));
  if (d.state === 1 && customer) out.push(button("cancel", "Скасувати"));
  if (d.state === 2 && contractor && !late) out.push(field("text", "Посилання на результат"), button("submit", "Здати роботу", true));
  if (d.state === 3 && customer) out.push(button("approve", "Прийняти роботу", true));
  if (d.state === 3 && customer && !late) out.push(field("text", "Що не так?"), button("dispute", "Відкрити спір"));
  if (d.state === 4 && me.arbiter) out.push(`<input name="share" type="number" min="0" max="100" value="50" aria-label="Частка виконавця, %" style="flex:0 0 90px;min-width:0"> % виконавцю`, field("text", "Обґрунтування"), button("resolve", "Вирішити спір", true));
  if (late && [2, 3, 4].includes(d.state)) out.push(button("settle", ["", "", "Повернути гроші замовнику: термін минув", "Виплатити виконавцю: перевірку пропущено", "Поділити порівну: арбітр не відповів"][d.state]));
  return out.length ? `<div class="row actions">${out.join("")}</div>` : "";
}

function render(): void {
  const wrong = wallet && wallet.chainId !== chainId;
  put("account", `<select id="network" aria-label="Мережа">${Object.values(deployments).map((d) => `<option value="${d.chainId}" ${d.chainId === chainId ? "selected" : ""}>${NETWORK_NAMES[d.chainId]}</option>`).join("")}</select>`
    + (wallet ? `<code>${short(wallet.address)}</code>` : `<button class="main" data-act="connect">Підключити MetaMask</button>`));
  put("notice", (loadError ? `<section class="banner">${esc(loadError)}</section>` : "")
    + (wrong ? `<section class="banner row between">Гаманець підключено до іншої мережі (${wallet!.chainId}).<button data-act="switch">Перемкнути на «${NETWORK_NAMES[chainId]}»</button></section>` : "")
    + (paused ? `<section class="banner">Адміністратор зупинив нові угоди. Здати роботу, прийняти її та забрати гроші можна й зараз.</section>` : ""));

  const p = me.profile;
  const pauseButton = me.pauser ? `<button data-act="${paused ? "unpause" : "pause"}">${paused ? "Зняти паузу" : "Пауза"}</button>` : "";
  put("profile", !wallet ? `<section><p>Замовник вносить гроші в контракт, виконавець бачить, що вони там є, і береться до роботи. Гроші перейдуть йому, коли роботу прийнято. Якщо сторони не згодні, вирішує арбітр.</p><p class="soft">Щоб створити угоду, підключіть гаманець.</p></section>`
    : !p && (me.arbiter || me.pauser) ? `<section><div class="row between"><h2>${[me.arbiter && "Арбітр", me.pauser && "Адміністратор"].filter(Boolean).join(", ")}</h2>${pauseButton}</div></section>`
    : !p ? `<section><h2>Реєстрація</h2><form class="row" data-form="register"><input name="name" required maxlength="32" placeholder="Псевдонім, його бачитимуть усі" aria-label="Псевдонім" style="flex:1;min-width:220px;width:auto"><button class="main">Зареєструватися</button></form></section>`
    : `<section><div class="row between"><div><h2>${esc(p.name)}${p.blocked ? " (заблоковано)" : ""}</h2><p class="soft small">Завершено угод: ${p.completed}. Не здано вчасно: ${p.failed}. Спори: виграно ${p.disputesWon}, програно ${p.disputesLost}.${me.arbiter ? " Ви арбітр." : ""}</p></div>
        <div class="row"><strong>${spay(me.balance)}</strong><button data-act="claim">Отримати 1000 тестових SPAY</button>${me.credits > 0n ? `<button class="main" data-act="withdraw">Забрати ${spay(me.credits)}</button>` : ""}${pauseButton}</div></div></section>`);

  const partners = [...names].filter(([a, x]) => !same(a, wallet?.address) && !x.blocked);
  put("create", !p || p.blocked ? "" : `<section><h2>Нова угода</h2><form class="form" data-form="create">
      <label>Виконавець<input name="contractor" list="users" required placeholder="0x… або зі списку"><datalist id="users">${partners.map(([a, x]) => `<option value="${a}">${esc(x.name)}</option>`).join("")}</datalist></label>
      <label>Сума, SPAY<input name="amount" type="number" min="0.0001" step="any" required value="100"></label>
      <label>Здати до<input name="deadline" type="datetime-local" required></label>
      <label class="wide">Що потрібно зробити<input name="text" required maxlength="280"></label>
      <button class="main">Створити і внести гроші</button></form></section>`);
  const input = document.querySelector<HTMLInputElement>('[name="deadline"]');
  if (input && !input.value) input.value = new Date(Date.now() + 7 * 86_400_000 - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

  const shown = deals.filter((d) => !onlyMine || same(d.customer, wallet?.address) || same(d.contractor, wallet?.address));
  put("deals", `<section><div class="row between"><h2>Угоди</h2>${wallet ? `<button data-act="mine">${onlyMine ? "Показати всі" : "Лише мої"}</button>` : ""}</div>`
    + (shown.length ? shown.map((d) => `<div class="deal"><div class="row between"><h3>№ ${d.id}. ${esc(titles.get(d.id) ?? "…")}</h3><span class="state s${d.state}">${STATE[d.state]}</span></div>
      <p class="soft small">${who(d.customer)} → ${who(d.contractor)}, ${spay(d.amount)}, комісія ${d.feeBps / 100} %${d.state <= 4 ? `, термін ${when(d.dueAt)}` : ""}</p>
      <button data-act="history" data-id="${d.id}">${opened === d.id ? "Сховати історію" : "Історія"}</button>${dealActions(d)}
      ${opened === d.id ? historyView() : ""}</div>`).join("") : `<p class="soft">Угод ще немає.</p>`) + "</section>");
}

function historyView(): string {
  if (!history) return `<p class="soft small">Завантаження…</p>`;
  return `<ul class="history">${history.items.map((e) => {
    const [title, more] = describe(e), link = txLink(chainId, e.tx);
    return `<li><strong>${title}</strong> <span class="soft small">${when(e.time)}, ${link ? `<a href="${link}" target="_blank" rel="noreferrer">блок ${e.block}</a>` : `блок ${e.block}`}</span><br>${esc(more)}</li>`;
  }).join("")}</ul><p class="soft small">Джерело: ${history.source}, подій: ${history.items.length}</p>`;
}

// ---------- дії ----------

const simple: Record<string, [string, (c: Contracts, id: string, text: string, share: number) => Promise<TransactionResponse>]> = {
  claim: ["Тестові токени", (c) => c.token.claim()],
  withdraw: ["Виплата", (c) => c.escrow.withdraw()],
  pause: ["Пауза", (c) => c.escrow.pause()],
  unpause: ["Зняття паузи", (c) => c.escrow.unpause()],
  accept: ["Прийняття угоди", (c, id) => c.escrow.accept(id)],
  cancel: ["Скасування", (c, id) => c.escrow.cancel(id)],
  submit: ["Здача роботи", (c, id, text) => c.escrow.submitWork(id, text)],
  approve: ["Прийняття роботи", (c, id) => c.escrow.approveWork(id)],
  dispute: ["Спір", (c, id, text) => c.escrow.openDispute(id, text)],
  resolve: ["Рішення спору", (c, id, text, share) => c.escrow.resolveDispute(id, Math.round(share * 100), text)],
  settle: ["Завершення за терміном", (c, id) => c.escrow.settleExpired(id)],
};

app.addEventListener("click", async (event) => {
  const b = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-act]");
  if (!b) return;
  const { act = "", id = "" } = b.dataset;
  if (act === "connect") return void connect();
  if (act === "switch") return void switchNetwork(chainId).then(connect).catch((e) => toast(explain(e), "bad"));
  if (act === "mine") { onlyMine = !onlyMine; return render(); }
  if (act === "history") {
    [opened, history] = [opened === BigInt(id) ? null : BigInt(id), null];
    render();
    if (opened !== null) { history = await dealHistory(reader.escrow, deployments[chainId], opened).catch(() => ({ source: "помилка читання", items: [] })); render(); }
    return;
  }
  const box = b.closest(".deal");
  const value = (name: string): string => box?.querySelector<HTMLInputElement>(`[name="${name}"]`)?.value.trim() ?? "";
  b.disabled = true;
  await send(simple[act][0] + (id ? ` № ${id}` : ""), (c) => simple[act][1](c, id, value("text"), Number(value("share"))));
  b.disabled = false;
});

app.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target as HTMLFormElement, data = Object.fromEntries(new FormData(form)) as Record<string, string>;
  const button = form.querySelector("button")!;
  button.disabled = true;
  if (form.dataset.form === "register") await send("Реєстрація", (c) => c.registry.register(data.name.trim()));
  else {
    try {
      const contractor = getAddress(data.contractor.trim()), amount = parseEther(data.amount), deadline = Math.floor(new Date(data.deadline).getTime() / 1000);
      const allowance: bigint = await reader.token.allowance(wallet!.address, deployments[chainId].Escrow);
      // дозвіл даємо рівно на суму угоди, а не безмежний
      const allowed = allowance >= amount || (await send("Дозвіл на списання", (c) => c.token.approve(deployments[chainId].Escrow, amount)));
      if (allowed && (await send("Нова угода", (c) => c.escrow.createDeal(contractor, amount, deadline, data.text.trim())))) form.reset();
    } catch (e) { toast((e as { code?: string }).code === "INVALID_ARGUMENT" ? "Перевірте адресу виконавця і суму." : explain(e), "bad"); }
  }
  button.disabled = false;
  render();
});

app.addEventListener("change", (event) => { const el = event.target as HTMLSelectElement; if (el.id === "network") { el.blur(); useNetwork(Number(el.value)); } });
window.ethereum?.on?.("accountsChanged", () => { if (wallet) void connect(); });
window.ethereum?.on?.("chainChanged", () => { if (wallet) void connect(); });
useNetwork(chainId);
