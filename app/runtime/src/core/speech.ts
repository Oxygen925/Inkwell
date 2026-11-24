// 화자 표식 (7부 4절). 집필은 `[[화자>청자]] "대사"`로 쓰고, 검사와 저장 전에 떼어 낸다.

import type { Id, SpeechSpan } from "./types.ts";

const TAG = /\[\[([^\[\]>\n]{1,40})>([^\[\]\n]{1,80})\]\][ \t]?/g;
const OPEN_Q = /["“]/;
const CLOSE_Q: Record<string, RegExp> = { '"': /"/, "“": /[”"]/ };

export interface Stripped {
  text: string;
  speech: SpeechSpan[];
  /** 떼고도 남은 표식 조각 */
  leaks: string[];
}

/** 표식을 떼고 대사 위치를 기록한다. 이름 풀기는 resolve로 한다 */
export function stripTags(work: string, resolve?: (name: string) => Id | undefined): Stripped {
  let text = "";
  const pending: { raw: string; at: number }[] = [];
  let last = 0;
  for (const m of work.matchAll(TAG)) {
    text += work.slice(last, m.index);
    pending.push({ raw: `${m[1]!.trim()}>${m[2]!.trim()}`, at: text.length });
    last = m.index! + m[0].length;
  }
  text += work.slice(last);

  const speech: SpeechSpan[] = [];
  for (const p of pending) {
    // 표식 바로 뒤(공백 허용)의 여는 따옴표부터 닫는 따옴표까지
    let i = p.at;
    while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
    const open = text[i];
    if (!open || !OPEN_Q.test(open)) continue;
    const rest = text.slice(i + 1);
    const close = rest.search(CLOSE_Q[open] ?? /"/);
    if (close < 0) continue;
    const [sp, ls] = p.raw.split(">") as [string, string];
    const listenerNames = ls.split(",").map((s) => s.trim()).filter(Boolean);
    const aside = listenerNames.length === 1 && listenerNames[0] === "혼잣말";
    const span: SpeechSpan = { start: i, end: i + 1 + close + 1, raw: p.raw, aside: aside || undefined };
    if (resolve) {
      span.speaker = resolve(sp.trim());
      if (!aside && listenerNames[0] !== "모두") {
        const ids = listenerNames.map(resolve);
        if (ids.every((x): x is Id => !!x)) span.listeners = ids;
      }
    }
    speech.push(span);
  }
  const leaks = [...text.matchAll(/\[\[[^\n]{0,40}?\]\]|\[\[|\]\]/g)].map((m) => m[0]);
  return { text, speech, leaks };
}

/** 저장된 본문에 표식을 다시 붙인다 (원문 창 렌더링, 7부 4.3절) */
export function reAddTags(body: string, speech: SpeechSpan[] | undefined): string {
  if (!speech?.length) return body;
  let out = body;
  for (const s of [...speech].sort((a, b) => b.start - a.start)) out = `${out.slice(0, s.start)}[[${s.raw}]] ${out.slice(s.start)}`;
  return out;
}

/** UI로 내보낼 글자에서 표식을 뗀다. 표식이 열리면 닫힐 때까지 모은다 */
export function createStreamStripper(write: (s: string) => void) {
  let buf = "";
  return {
    push(delta: string) {
      buf += delta;
      for (;;) {
        const open = buf.indexOf("[[");
        if (open < 0) {
          // 끝의 '[' 하나는 다음 조각과 이어질 수 있다
          const keep = buf.endsWith("[") ? 1 : 0;
          write(buf.slice(0, buf.length - keep));
          buf = buf.slice(buf.length - keep);
          return;
        }
        write(buf.slice(0, open));
        const close = buf.indexOf("]]", open);
        if (close < 0) {
          buf = buf.slice(open);
          if (buf.length > 120) {
            write(buf);
            buf = "";
          }
          return;
        }
        buf = buf.slice(close + 2).replace(/^[ \t]/, "");
      }
    },
    end() {
      if (buf) write(buf);
      buf = "";
    },
  };
}
