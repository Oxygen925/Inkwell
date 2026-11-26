// 문체 실험이 쓰는 원작 발췌 (2026-11-26 사용자 결정: 저작권이 끝난 실제 작품을 고정 장면의 재료와 숨은 기준으로 쓴다).
// lab-sources/ 아래의 글은 위키문헌의 전사본에서 줄 범위로 잘라 온 그대로다. 손으로 고치지 않는다.
// 화면과 지시문에 쓸 때는 아래의 겉모양 다듬기만 거친다. 낱말과 문장은 바꾸지 않는다.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const HANJA = "\\u3400-\\u4dbf\\u4e00-\\u9fff";

/** 따옴표를 곧은 따옴표로 맞춘다. 모델이 쓴 글과 원작에 똑같이 적용한다 (따옴표 모양으로 원작이 드러나지 않게) */
export function straightQuotes(text: string): string {
  return text.replace(/[“”『』]/g, '"').replace(/[‘’「」]/g, "'");
}

/**
 * 원작 발췌의 겉모양을 다듬는다. 앞 글, 문체 예문, 숨은 기준에 똑같이 적용한다.
 * - 머리 줄(== 제목 ==)을 뺀다
 * - 문단 안의 줄바꿈을 잇는다 (전사본이 줄 길이에 맞춰 끊어 놓은 것)
 * - 따옴표를 곧은 따옴표로 바꾼다
 * - 한자 병기를 뺀다: 낱말(漢字) → 낱말, 漢字[한글] → 한글
 * - 옛 맞춤법 '-읍니다', '-읍니까'를 '-습니다', '-습니까'로 바꾼다
 * 전사하다 빠진 낱말은 채우지 않는다. 그런 문장이 든 구간은 처음부터 고르지 않는다.
 */
export function normalizeSource(raw: string): string {
  const paragraphs = raw
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").map((l) => l.trim()).filter((l) => l && !/^=+.*=+$/.test(l)).join(" "))
    .filter(Boolean);
  return paragraphs
    .map((p) =>
      straightQuotes(p)
        .replace(new RegExp(`\\([${HANJA}]+\\[[^\\]]+\\]\\)`, "g"), "")
        .replace(new RegExp(`[${HANJA}]+\\[([^\\]]+)\\]`, "g"), "$1")
        .replace(new RegExp(`\\([${HANJA}]+\\)`, "g"), "")
        .replace(/읍니(다|까)/g, "습니$1")
        .replace(/ {2,}/g, " ")
        .trim(),
    )
    .join("\n\n");
}

/** lab-sources/<name>.txt를 읽어 다듬은 글 */
export function readSource(name: string): string {
  return normalizeSource(readFileSync(join(import.meta.dir, "lab-sources", `${name}.txt`), "utf8"));
}

/** 두 글에 함께 나오는 가장 긴 구절의 길이(글자). 공백은 하나로 본다. 모델이 원작을 외워 쓴 것을 가려내는 데 쓴다 */
export function longestShared(a: string, b: string): number {
  const x = a.replace(/\s+/g, " ");
  const y = b.replace(/\s+/g, " ");
  let best = 0;
  let prev = new Uint16Array(y.length + 1);
  for (let i = 1; i <= x.length; i++) {
    const cur = new Uint16Array(y.length + 1);
    for (let j = 1; j <= y.length; j++) {
      if (x.charCodeAt(i - 1) === y.charCodeAt(j - 1)) {
        const n = prev[j - 1]! + 1;
        cur[j] = n;
        if (n > best) best = n;
      }
    }
    prev = cur;
  }
  return best;
}
