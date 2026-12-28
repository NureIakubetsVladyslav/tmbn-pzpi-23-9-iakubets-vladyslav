import { sha256 } from "./crypto.ts";

const pair = (left: string, right: string): string => sha256(Buffer.from(left + right, "hex"));

/** Наступний рівень дерева. Якщо хешів непарна кількість, останній дублюється. */
function nextLevel(level: string[]): string[] {
  const up: string[] = [];
  for (let i = 0; i < level.length; i += 2) up.push(pair(level[i], level[i + 1] ?? level[i]));
  return up;
}

export function merkleRoot(ids: string[]): string {
  if (ids.length === 0) return sha256("");
  let level = ids;
  while (level.length > 1) level = nextLevel(level);
  return level[0];
}

export interface ProofStep {
  hash: string;
  side: "left" | "right"; // з якого боку стоїть сусідній хеш
}

/** Доказ включення: сусідні хеші на шляху від транзакції до кореня. */
export function merkleProof(ids: string[], index: number): ProofStep[] {
  const proof: ProofStep[] = [];
  let level = ids;
  while (level.length > 1) {
    const isRight = index % 2 === 1;
    const sibling = isRight ? level[index - 1] : level[index + 1] ?? level[index];
    proof.push({ hash: sibling, side: isRight ? "left" : "right" });
    level = nextLevel(level);
    index = Math.floor(index / 2);
  }
  return proof;
}

export const verifyProof = (id: string, proof: ProofStep[], root: string): boolean =>
  proof.reduce((h, s) => (s.side === "left" ? pair(s.hash, h) : pair(h, s.hash)), id) === root;
