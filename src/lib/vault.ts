/* 🔐 The S3 keys, encrypted with the user's password: PBKDF2-SHA-256 (600,000 rounds) → AES-256-GCM, stored in
   IndexedDB. The plain keys only ever live in memory, after 🔓 Unlock, and are dropped after 15 minutes idle. */
import { useSyncExternalStore } from "react";
import { kvDelete, kvGet, kvSet } from "./db";

export interface S3Keys {
  accessKeyId: string;
  secretAccessKey: string;
}

interface Sealed {
  v: 1;
  kdf: "PBKDF2-SHA256";
  iterations: number;
  salt: string;
  iv: string;
  data: string;
  keyIdHint: string;
}

const KEY = "vault";
const ITERATIONS = 600_000;
export const IDLE_LOCK_MS = 15 * 60_000;

const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: salt as BufferSource, iterations }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

let keys: S3Keys | null = null;
let state: { hasVault: boolean; unlocked: boolean; keyIdHint: string } = { hasVault: false, unlocked: false, keyIdHint: "" };
const listeners = new Set<() => void>();
const set = (s: Partial<typeof state>) => { state = { ...state, ...s }; listeners.forEach((f) => f()); };
export const useVault = () => useSyncExternalStore((f) => { listeners.add(f); return () => listeners.delete(f); }, () => state);

export async function initVault() {
  const v = await kvGet<Sealed>(KEY);
  set({ hasVault: !!v, unlocked: false, keyIdHint: v?.keyIdHint || "" });
}

export async function saveKeys(k: S3Keys, password: string): Promise<void> {
  if (password.length < 8) throw new Error("Use a password with at least 8 characters.");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt, ITERATIONS);
  const clean = { accessKeyId: k.accessKeyId.trim(), secretAccessKey: k.secretAccessKey.trim() };
  if (!clean.accessKeyId || !clean.secretAccessKey) throw new Error("Access key ID and secret key are both needed.");
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(clean))));
  const keyIdHint = "…" + clean.accessKeyId.slice(-4);
  await kvSet(KEY, { v: 1, kdf: "PBKDF2-SHA256", iterations: ITERATIONS, salt: b64(salt), iv: b64(iv), data: b64(data), keyIdHint } satisfies Sealed);
  keys = clean;
  touch();
  set({ hasVault: true, unlocked: true, keyIdHint });
}

export async function unlock(password: string): Promise<void> {
  const v = await kvGet<Sealed>(KEY);
  if (!v) throw new Error("No keys saved yet.");
  const key = await deriveKey(password, unb64(v.salt), v.iterations);
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(v.iv) as BufferSource }, key, unb64(v.data) as BufferSource);
    keys = JSON.parse(new TextDecoder().decode(plain));
  } catch {
    throw new Error("Wrong password.");
  }
  touch();
  set({ unlocked: true });
}

export function lock() {
  keys = null;
  set({ unlocked: false });
}

export async function forgetKeys() {
  keys = null;
  await kvDelete(KEY);
  set({ hasVault: false, unlocked: false, keyIdHint: "" });
}

export const currentKeys = () => keys;

/* ---------- 15-minute idle lock */
let lastActive = Date.now();
export function touch() { lastActive = Date.now(); }
export function startIdleLock() {
  for (const ev of ["pointerdown", "keydown", "scroll", "touchstart"]) addEventListener(ev, touch, { passive: true });
  setInterval(() => { if (keys && Date.now() - lastActive > IDLE_LOCK_MS) lock(); }, 15_000);
  // A tab that slept in the background for longer than the limit locks as soon as it comes back.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && keys && Date.now() - lastActive > IDLE_LOCK_MS) lock();
  });
}
