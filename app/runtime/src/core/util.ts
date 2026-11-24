// 파일 쓰기와 id. 6부 2절의 규칙을 줄여 옮겼다.

import { createHash, randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

let seq = 0;
/** 만든 순서대로 정렬되는 id (6부 2.5절) */
export function newId(prefix: string): string {
  seq = (seq + 1) % 1296;
  return `${prefix}_${Date.now().toString(36)}${seq.toString(36).padStart(2, "0")}${randomBytes(2).toString("hex")}`;
}

export const nowIso = () => new Date().toISOString();

export const hash = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);

/** NFC, LF, BOM 제거 (6부 2.4절) */
export function normText(s: string): string {
  return s.replace(/^﻿/, "").replace(/\r\n?/g, "\n").normalize("NFC");
}

export function appendJsonl(path: string, rec: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(rec)}\n`, "utf8");
}

/** 마지막 줄이 깨졌으면 버리고 경고한다. 중간 줄이 깨졌으면 멈춘다 (6부 2.2절) */
export function readJsonl<T>(path: string, warn?: (m: string) => void): T[] {
  if (!existsSync(path)) return [];
  const lines = readFileSync(path, "utf8").split("\n");
  const out: T[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      const rest = lines.slice(i + 1).some((l) => l.trim());
      if (rest) throw new Error(`${path}:${i + 1} 줄을 읽지 못했습니다`);
      warn?.(`${path}의 마지막 줄이 잘려 있어 버렸습니다`);
    }
  }
  return out;
}

export function writeJsonAtomic(path: string, obj: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
  renameSync(tmp, path);
}

export function writeTextAtomic(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${randomBytes(3).toString("hex")}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, path);
}

export function readText(path: string): string {
  return existsSync(path) ? normText(readFileSync(path, "utf8")) : "";
}

/** 모델 응답에서 JSON 객체를 꺼낸다. 코드 펜스와 앞뒤 말을 허용한다 */
export function parseJsonObject<T>(text: string): T | undefined {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const src = fenced ? fenced[1]! : text;
  const a = src.indexOf("{");
  const b = src.lastIndexOf("}");
  if (a < 0 || b <= a) return undefined;
  try {
    return JSON.parse(src.slice(a, b + 1)) as T;
  } catch {
    return undefined;
  }
}

// 인용 검증 (실험 1의 규칙과 같다)
const STRIP = /[\s"'`‘’“”「」『』《》〈〉()\[\]{}.,!?…·~\-—–:;*_]/gu;
export const normalizeQuote = (s: string) => s.normalize("NFC").replace(STRIP, "");
export function quoteInText(quote: string | undefined, text: string): boolean {
  if (!quote) return false;
  const q = normalizeQuote(quote);
  return q.length >= 4 && normalizeQuote(text).includes(q);
}
