// SIWC 자격 증명과 host ID의 로컬 저장.
// 위치: ~/.config/inkwell (Windows는 %USERPROFILE%\.config\inkwell). INKWELL_HOME으로 바꿀 수 있다.
// 기존 ~/.config/risu-harness(또는 RISU_HARNESS_HOME)가 남아 있으면 새 폴더가 없을 때 그대로 이어 쓴다.
// %APPDATA%를 쓰지 않는 이유: MSIX 패키지 앱(예: Claude 데스크톱)에서 실행된 프로세스는
// AppData 쓰기가 패키지 전용 위치로 리디렉션되어, 일반 터미널·Tauri 앱과 서로 다른 파일을 보게 된다.
// 토큰은 이 파일들에만 둔다. 로그·저장소·URL에 넣지 않는다.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const APP_NAME = "Inkwell";

export function homeDir(): string {
  if (process.env.INKWELL_HOME) return process.env.INKWELL_HOME;
  if (process.env.RISU_HARNESS_HOME) return process.env.RISU_HARNESS_HOME;
  const current = join(homedir(), ".config", "inkwell");
  const legacy = join(homedir(), ".config", "risu-harness");
  if (!existsSync(current) && existsSync(legacy)) return legacy;
  return current;
}

function ensureDir(): string {
  const dir = homeDir();
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** 임시 파일에 쓴 뒤 rename. 소유자 전용 권한(Unix). */
export function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  if (process.platform !== "win32") chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

// ---- host ID ----------------------------------------------------------------

/** 이 PC(host)의 안정적인 ext_agent_host_id. 첫 로그인 전에 만들고 계속 재사용한다. */
export function ensureHostId(): string {
  const path = join(ensureDir(), "host.json");
  const existing = readJson<{ ext_agent_host_id: string }>(path);
  if (existing?.ext_agent_host_id) return existing.ext_agent_host_id;
  const id = `urn:uuid:${crypto.randomUUID()}`;
  writeJsonAtomic(path, { ext_agent_host_id: id, created_at: new Date().toISOString() });
  return id;
}

// ---- 계정 레코드 ------------------------------------------------------------

export interface AccountRecord {
  /** 발급된 client_id (oaiapp_...). 레코드의 키이기도 하다. */
  client_id: string;
  issuer: string;
  subject: string;
  email?: string;
  ext_agent_host_id: string;
  id_token?: string;
  access_token?: string;
  refresh_token?: string;
  token_type?: string;
  expires_in?: number;
  /** epoch ms */
  expires_at?: number;
  /** 토큰 응답의 earliest_refresh_at 원문 */
  earliest_refresh_at?: number | string;
  scopes: string[];
  saved_at: string;
}

export interface AccountsFile {
  active?: string;
  accounts: Record<string, AccountRecord>;
}

function accountsPath(): string {
  return join(ensureDir(), "siwc-accounts.json");
}

export function loadAccounts(): AccountsFile {
  return readJson<AccountsFile>(accountsPath()) ?? { accounts: {} };
}

export function saveAccounts(file: AccountsFile): void {
  writeJsonAtomic(accountsPath(), file);
}

export function lockPath(): string {
  return join(ensureDir(), "siwc-refresh.lock");
}
