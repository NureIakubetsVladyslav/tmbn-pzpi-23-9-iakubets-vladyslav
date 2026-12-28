import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export interface KeyPair {
  privateKey: string; // PKCS#8 DER у hex
  publicKey: string; // 32 байти Ed25519 у hex
}

/** Незмінний початок DER-запису публічного ключа Ed25519, після нього йдуть 32 байти самого ключа. */
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export const sha256 = (data: string | Uint8Array): string => createHash("sha256").update(data).digest("hex");

export function generateKeys(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "der", type: "pkcs8" }).toString("hex"),
    publicKey: publicKey.export({ format: "der", type: "spki" }).subarray(SPKI_PREFIX.length).toString("hex"),
  };
}

/** Адреса – перші 20 байтів хешу публічного ключа з префіксом мережі. */
export const addressOf = (publicKey: string): string => "nc" + sha256(Buffer.from(publicKey, "hex")).slice(0, 40);

export const isAddress = (value: unknown): value is string => typeof value === "string" && /^nc[0-9a-f]{40}$/.test(value);

export function signText(text: string, privateKey: string): string {
  const key = createPrivateKey({ key: Buffer.from(privateKey, "hex"), format: "der", type: "pkcs8" });
  return sign(null, Buffer.from(text), key).toString("hex");
}

export function verifyText(text: string, signature: string, publicKey: string): boolean {
  if (!/^[0-9a-f]{64}$/.test(publicKey) || !/^[0-9a-f]{128}$/.test(signature)) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_PREFIX, Buffer.from(publicKey, "hex")]), format: "der", type: "spki" });
    return verify(null, Buffer.from(text), key, Buffer.from(signature, "hex"));
  } catch {
    return false; // 32 байти не є точкою кривої
  }
}

/**
 * Детермінована серіалізація: ключі відсортовано, пробілів немає.
 * Без цього той самий об'єкт на двох вузлах дав би різні байти, і підпис не зійшовся б.
 */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  if (value !== null && typeof value === "object") {
    const o = value as Record<string, unknown>;
    return "{" + Object.keys(o).sort().map((k) => JSON.stringify(k) + ":" + canonical(o[k])).join(",") + "}";
  }
  return JSON.stringify(value);
}
