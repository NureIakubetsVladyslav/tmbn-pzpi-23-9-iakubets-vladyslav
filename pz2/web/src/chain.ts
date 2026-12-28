import { BrowserProvider, Contract, Interface, JsonRpcProvider, type ContractRunner, type JsonRpcSigner } from "ethers";
import config from "./contracts.json";

export interface Deployment { network: string; chainId: number; fromBlock: number; PayToken: string; UserRegistry: string; Escrow: string; admin: string; arbiter: string; treasury: string }
type ContractName = "PayToken" | "UserRegistry" | "Escrow";
export interface Contracts { token: Contract; registry: Contract; escrow: Contract }

export const deployments = config.networks as unknown as Record<string, Deployment>;
const abi = config.abi as unknown as Record<ContractName, never[]>;
const interfaces = Object.values(abi).map((a) => new Interface(a));

export const NETWORK_NAMES: Record<number, string> = { 31337: "Локальна мережа", 11155111: "Sepolia" };
const RPC: Record<number, string> = { 31337: "http://127.0.0.1:8545", 11155111: "https://ethereum-sepolia-rpc.publicnode.com" };

export const txLink = (chainId: number, hash: string): string | null => (chainId === 11155111 ? `https://sepolia.etherscan.io/tx/${hash}` : null);

export const readProvider = (chainId: number): JsonRpcProvider =>
  new JsonRpcProvider(RPC[chainId], chainId, { staticNetwork: true, pollingInterval: chainId === 31337 ? 1_000 : 6_000 });

export function contractsOn(d: Deployment, runner: ContractRunner): Contracts {
  return { token: new Contract(d.PayToken, abi.PayToken, runner), registry: new Contract(d.UserRegistry, abi.UserRegistry, runner), escrow: new Contract(d.Escrow, abi.Escrow, runner) };
}

interface Eip1193 { request(a: { method: string; params?: unknown[] }): Promise<unknown>; on?(event: string, cb: () => void): void }
declare global { interface Window { ethereum?: Eip1193 } }

export interface Wallet { address: string; chainId: number; signer: JsonRpcSigner }

export async function connectWallet(): Promise<Wallet> {
  if (!window.ethereum) throw new Error("Гаманець не знайдено. Встановіть розширення MetaMask і оновіть сторінку.");
  const provider = new BrowserProvider(window.ethereum as never);
  await provider.send("eth_requestAccounts", []);
  const signer = await provider.getSigner();
  return { address: await signer.getAddress(), chainId: Number((await provider.getNetwork()).chainId), signer };
}

export async function switchNetwork(chainId: number): Promise<void> {
  const id = "0x" + chainId.toString(16);
  try {
    await window.ethereum!.request({ method: "wallet_switchEthereumChain", params: [{ chainId: id }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902) throw e; // 4902 – гаманець ще не знає цієї мережі
    await window.ethereum!.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: id, chainName: NETWORK_NAMES[chainId], rpcUrls: [RPC[chainId]], nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 } }],
    });
  }
}

const date = (v: unknown): string => new Date(Number(v) * 1000).toLocaleString("uk-UA");
/** Власні помилки контрактів людською мовою. */
const MESSAGES: Record<string, (args: readonly unknown[]) => string> = {
  SelfDeal: () => "Не можна укласти угоду із самим собою.",
  CannotTrade: (a) => `Адреса ${String(a[0]).slice(0, 8)}… не зареєстрована або заблокована.`,
  BadAmount: () => "Сума має бути більшою за нуль.",
  BadPeriod: () => "Термін має бути від однієї хвилини до року.",
  BadText: () => "Текст не може бути порожнім або довшим за 280 байтів.",
  BadShare: () => "Частка має бути від 0 до 100 %.",
  WrongState: () => "Стан угоди вже змінився, ця дія більше недоступна.",
  UnknownDeal: () => "Такої угоди немає.",
  NotCustomer: () => "Це може зробити лише замовник цієї угоди.",
  NotContractor: () => "Це може зробити лише виконавець цієї угоди.",
  DeadlinePassed: (a) => `Термін минув: ${date(a[0])}.`,
  DeadlineNotReached: (a) => `Термін ще не минув, спробуйте після ${date(a[0])}.`,
  ArbiterIsParty: () => "Арбітр не може вирішувати спір, у якому сам бере участь.",
  NothingToWithdraw: () => "Немає грошей до виплати.",
  AlreadyRegistered: () => "Ви вже зареєстровані.",
  BadName: () => "Ім'я має бути від 1 до 32 байтів (кирилична літера займає два).",
  ClaimTooEarly: (a) => `Тестові токени можна брати раз на добу, наступний раз – ${date(a[0])}.`,
  EnforcedPause: () => "Адміністратор тимчасово зупинив нові угоди та рішення спорів.",
  AccessControlUnauthorizedAccount: () => "У вашого акаунта немає потрібної ролі.",
  ERC20InsufficientBalance: () => "Недостатньо токенів SPAY.",
  ERC20InsufficientAllowance: () => "Контракт не має дозволу списати цю суму.",
};

function errorData(e: unknown): string | null {
  for (let x = e as Record<string, unknown> | undefined, i = 0; x && i < 6; i++) {
    if (typeof x.data === "string" && x.data.length >= 10) return x.data;
    const inner = x.data as Record<string, unknown> | undefined;
    if (inner && typeof inner.data === "string") return inner.data;
    x = (x.error ?? (x.info as Record<string, unknown> | undefined)?.error ?? x.cause) as Record<string, unknown> | undefined;
  }
  return null;
}

export function explain(e: unknown): string {
  const err = e as { code?: unknown; shortMessage?: string; message?: string };
  if (err.code === "ACTION_REJECTED" || err.code === 4001) return "Ви скасували дію в гаманці.";
  if (err.code === "INSUFFICIENT_FUNDS") return "Недостатньо ETH, щоб заплатити за газ.";
  const data = errorData(e);
  if (data) for (const i of interfaces) {
    const parsed = i.parseError(data);
    if (parsed) return MESSAGES[parsed.name]?.(parsed.args) ?? `Контракт відхилив дію: ${parsed.name}.`;
  }
  return err.shortMessage ?? err.message ?? "Невідома помилка";
}
