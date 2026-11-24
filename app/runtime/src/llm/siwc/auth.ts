// Sign in with ChatGPT (오픈소스·로컬 앱용 ChatGPT 플랜 사용) OAuth 흐름.
// 문서: https://developers.openai.com/siwc/token-sharing-open-source
//
// - 첫 등록은 client_id=dynamic_agent_client, 이후에는 발급된 client_id를 재사용
// - PKCE + state + nonce, 127.0.0.1 loopback 콜백
// - ID 토큰은 OpenAI JWKS로 서명 검증, chatgpt.tokens.use.direct scope 확인
// - access token 1시간, refresh token 30일(회전). refresh는 파일 잠금으로 직렬화

import { closeSync, existsSync, openSync, statSync, unlinkSync } from "node:fs";
import { createRemoteJWKSet, jwtVerify } from "jose";
import {
  APP_NAME,
  ensureHostId,
  loadAccounts,
  lockPath,
  saveAccounts,
  type AccountRecord,
} from "./store.ts";

export const ISSUER = "https://auth.openai.com";
export const AUTHORIZE_URL = "https://auth.openai.com/api/accounts/authorize";
export const TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
export const RESOURCE = "https://api.openai.com/v1";
export const DYNAMIC_CLIENT = "dynamic_agent_client";
export const PLAN_SCOPE = "chatgpt.tokens.use.direct";
export const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const DEFAULT_PORT = 1455;
const CALLBACK_PATH = "/auth/callback";

export class SiwcAuthError extends Error {
  constructor(
    message: string,
    /** relogin: 다시 로그인해야 함 / config: 설정 문제 / transient: 잠시 후 재시도 */
    readonly kind: "relogin" | "config" | "transient" | "denied",
  ) {
    super(message);
    this.name = "SiwcAuthError";
  }
}

// ---- 유틸 -------------------------------------------------------------------

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function randomToken(bytes = 32): string {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

interface Discovery {
  issuer: string;
  jwks_uri: string;
  revocation_endpoint?: string;
}

let discoveryCache: Discovery | undefined;
async function discovery(): Promise<Discovery> {
  if (discoveryCache) return discoveryCache;
  const res = await fetch(`${ISSUER}/.well-known/openid-configuration`);
  if (!res.ok) throw new SiwcAuthError(`OIDC discovery 실패: HTTP ${res.status}`, "transient");
  discoveryCache = (await res.json()) as Discovery;
  return discoveryCache;
}

function openBrowser(url: string): void {
  // cmd start는 &를 해석하므로 쓰지 않는다
  const cmd =
    process.platform === "win32"
      ? ["rundll32", "url.dll,FileProtocolHandler", url]
      : process.platform === "darwin"
        ? ["open", url]
        : ["xdg-open", url];
  Bun.spawn(cmd, { stdout: "ignore", stderr: "ignore" });
}

function parseScopes(scope: unknown): string[] {
  return typeof scope === "string" ? scope.split(/\s+/).filter(Boolean) : [];
}

function toEpochMs(v: number | string | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
  const n = Number(v);
  if (!Number.isNaN(n)) return n < 1e12 ? n * 1000 : n;
  const d = Date.parse(v);
  return Number.isNaN(d) ? undefined : d;
}

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  earliest_refresh_at?: number | string;
}

async function postForm(url: string, form: Record<string, string>): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });
}

async function readOAuthError(res: Response): Promise<{ code?: string; description?: string }> {
  const text = await res.text().catch(() => "");
  try {
    const j = JSON.parse(text);
    return { code: j.error ?? j.code, description: j.error_description ?? j.detail ?? j.message };
  } catch {
    return { description: text.slice(0, 300) };
  }
}

async function verifyIdToken(idToken: string, clientId: string, nonce: string | undefined) {
  const d = await discovery();
  const jwks = createRemoteJWKSet(new URL(d.jwks_uri));
  const { payload } = await jwtVerify(idToken, jwks, { issuer: ISSUER, audience: clientId });
  if (nonce !== undefined && payload.nonce !== nonce) {
    throw new SiwcAuthError("ID 토큰 nonce 불일치", "config");
  }
  if (typeof payload.sub !== "string") throw new SiwcAuthError("ID 토큰에 sub 없음", "config");
  return { sub: payload.sub, email: typeof payload.email === "string" ? payload.email : undefined };
}

// ---- 로그인 -----------------------------------------------------------------

export interface LoginOptions {
  /** 재로그인할 기존 계정의 client_id. 없으면 새 등록 */
  clientId?: string;
  log?: (msg: string) => void;
  timeoutMs?: number;
}

export interface LoginResult {
  account: AccountRecord;
  planUsageEnabled: boolean;
  isNewRegistration: boolean;
}

export async function login(opts: LoginOptions = {}): Promise<LoginResult> {
  const log = opts.log ?? console.log;
  const hostId = ensureHostId();
  const store = loadAccounts();
  const existing = opts.clientId ? store.accounts[opts.clientId] : undefined;
  if (opts.clientId && !existing) throw new SiwcAuthError(`저장된 계정 없음: ${opts.clientId}`, "config");
  const isNew = !existing;

  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken(48);
  const challenge = await pkceChallenge(verifier);

  let resolveCb!: (v: URLSearchParams) => void;
  let rejectCb!: (e: Error) => void;
  const callback = new Promise<URLSearchParams>((res, rej) => {
    resolveCb = res;
    rejectCb = rej;
  });

  const handler = (req: Request) => {
    const url = new URL(req.url);
    if (url.pathname !== CALLBACK_PATH) return new Response("not found", { status: 404 });
    if (url.searchParams.get("state") !== state) {
      return new Response("state mismatch", { status: 400 });
    }
    resolveCb(url.searchParams);
    const ok = !url.searchParams.get("error");
    return new Response(
      `<!doctype html><meta charset="utf-8"><title>${APP_NAME}</title><p>${
        ok ? "로그인 처리 중입니다. 이 창은 닫아도 됩니다." : "로그인이 취소되었거나 실패했습니다. 터미널을 확인하세요."
      }</p>`,
      { headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  };

  // 등록 이후 재로그인은 포트만 바뀔 수 있다. 첫 등록은 기본 포트를 우선 사용
  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({ hostname: "127.0.0.1", port: DEFAULT_PORT, fetch: handler });
  } catch {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: handler });
  }
  const redirectUri = `http://127.0.0.1:${server.port}${CALLBACK_PATH}`;

  const clientIdForRequest = existing?.client_id ?? DYNAMIC_CLIENT;
  const params = new URLSearchParams({
    client_id: clientIdForRequest,
    ext_agent_host_id: hostId,
    response_type: "code",
    redirect_uri: redirectUri,
    scope: SCOPES,
    resource: RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: challenge,
  });
  if (isNew) params.set("agent_name_hint", APP_NAME);
  if (existing?.id_token) params.set("id_token_hint", existing.id_token);
  if (existing?.email) params.set("login_hint", existing.email);
  const authUrl = `${AUTHORIZE_URL}?${params.toString()}`;

  log(isNew ? "새 등록: 브라우저에서 ChatGPT 로그인과 권한 승인을 진행하세요." : "재로그인: 브라우저에서 계정을 확인하세요.");
  openBrowser(authUrl);
  // id_token_hint가 들어간 URL은 출력하지 않는다
  if (!params.has("id_token_hint")) log(`브라우저가 열리지 않으면 이 주소를 여세요:\n${authUrl}`);

  const timer = setTimeout(
    () => rejectCb(new SiwcAuthError("로그인 대기 시간 초과", "transient")),
    opts.timeoutMs ?? 5 * 60_000,
  );

  let cb: URLSearchParams;
  try {
    cb = await callback;
  } finally {
    clearTimeout(timer);
    // 응답이 브라우저에 전달될 시간을 둔다
    setTimeout(() => server.stop(true), 500);
  }

  const error = cb.get("error");
  if (error) {
    throw new SiwcAuthError(
      `인가 거부/실패: ${error}${cb.get("error_description") ? ` (${cb.get("error_description")})` : ""}`,
      error === "access_denied" ? "denied" : "config",
    );
  }
  const code = cb.get("code");
  if (!code) throw new SiwcAuthError("콜백에 code 없음", "config");

  const cbClientId = cb.get("client_id");
  let clientId: string;
  if (isNew) {
    if (!cbClientId || cbClientId === DYNAMIC_CLIENT) {
      throw new SiwcAuthError("새 등록 콜백에 발급된 client_id가 없어 등록이 완료되지 않았습니다", "config");
    }
    clientId = cbClientId;
  } else {
    clientId = existing!.client_id;
    if (cbClientId && cbClientId !== clientId) {
      throw new SiwcAuthError("콜백의 client_id가 저장된 계정과 다릅니다. 결과를 버립니다", "config");
    }
  }

  const res = await postForm(TOKEN_URL, {
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    resource: RESOURCE,
  });
  if (!res.ok) {
    const e = await readOAuthError(res);
    throw new SiwcAuthError(
      `토큰 교환 실패: HTTP ${res.status} ${e.code ?? ""} ${e.description ?? ""}`.trim(),
      e.code === "invalid_grant" ? "transient" : "config",
    );
  }
  const tok = (await res.json()) as TokenResponse;
  if (!tok.id_token) throw new SiwcAuthError("토큰 응답에 id_token 없음", "config");

  const identity = await verifyIdToken(tok.id_token, clientId, nonce);
  if (existing && identity.sub !== existing.subject) {
    throw new SiwcAuthError("다른 ChatGPT 계정으로 로그인되었습니다. 저장된 자격 증명을 바꾸지 않습니다", "config");
  }

  const scopes = parseScopes(tok.scope);
  const now = Date.now();
  const account: AccountRecord = {
    client_id: clientId,
    issuer: ISSUER,
    subject: identity.sub,
    email: identity.email,
    ext_agent_host_id: hostId,
    id_token: tok.id_token,
    access_token: tok.access_token,
    refresh_token: tok.refresh_token,
    token_type: tok.token_type ?? "Bearer",
    expires_in: tok.expires_in,
    expires_at: now + (tok.expires_in ?? 3600) * 1000,
    earliest_refresh_at: tok.earliest_refresh_at,
    scopes,
    saved_at: new Date(now).toISOString(),
  };

  const latest = loadAccounts();
  latest.accounts[clientId] = account;
  latest.active = clientId;
  saveAccounts(latest);

  return { account, planUsageEnabled: scopes.includes(PLAN_SCOPE), isNewRegistration: isNew };
}

// ---- 토큰 획득·갱신 -----------------------------------------------------------

const REFRESH_MARGIN_MS = 2 * 60_000;
const UNUSABLE_REFRESH = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);

async function withRefreshLock<T>(fn: () => Promise<T>): Promise<T> {
  const path = lockPath();
  const deadline = Date.now() + 15_000;
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = openSync(path, "wx");
    } catch {
      // 오래된 잠금은 제거
      try {
        if (existsSync(path) && Date.now() - statSync(path).mtimeMs > 60_000) unlinkSync(path);
      } catch {}
      if (Date.now() > deadline) throw new SiwcAuthError("토큰 갱신 잠금 대기 시간 초과", "transient");
      await Bun.sleep(200);
    }
  }
  try {
    return await fn();
  } finally {
    closeSync(fd);
    try {
      unlinkSync(path);
    } catch {}
  }
}

export function activeAccount(): AccountRecord | undefined {
  const store = loadAccounts();
  return store.active ? store.accounts[store.active] : undefined;
}

/** 유효한 access token을 돌려준다. 만료가 가까우면 갱신한다. */
export async function getAccessToken(clientId?: string): Promise<{ token: string; account: AccountRecord }> {
  const pick = () => {
    const store = loadAccounts();
    const id = clientId ?? store.active;
    const acc = id ? store.accounts[id] : undefined;
    if (!acc) throw new SiwcAuthError("SIWC 계정이 없습니다. `bun run siwc login`으로 로그인하세요", "relogin");
    return acc;
  };

  let acc = pick();
  if (!acc.access_token) throw new SiwcAuthError("로그아웃된 계정입니다. 다시 로그인하세요", "relogin");
  if (!acc.scopes.includes(PLAN_SCOPE)) {
    throw new SiwcAuthError("ChatGPT 플랜 사용 권한(chatgpt.tokens.use.direct)이 없습니다. 다시 로그인해 승인하세요", "relogin");
  }
  if ((acc.expires_at ?? 0) - Date.now() > REFRESH_MARGIN_MS) return { token: acc.access_token, account: acc };

  return withRefreshLock(async () => {
    // 다른 프로세스가 먼저 갱신했을 수 있다
    acc = pick();
    if ((acc.expires_at ?? 0) - Date.now() > REFRESH_MARGIN_MS && acc.access_token) {
      return { token: acc.access_token, account: acc };
    }
    const earliest = toEpochMs(acc.earliest_refresh_at);
    const stillValid = (acc.expires_at ?? 0) > Date.now();
    if (earliest && Date.now() < earliest && stillValid && acc.access_token) {
      return { token: acc.access_token, account: acc };
    }
    if (!acc.refresh_token) throw new SiwcAuthError("refresh token이 없습니다. 다시 로그인하세요", "relogin");

    const res = await postForm(TOKEN_URL, {
      grant_type: "refresh_token",
      client_id: acc.client_id,
      refresh_token: acc.refresh_token,
      resource: RESOURCE,
    });
    if (!res.ok) {
      const e = await readOAuthError(res);
      if (e.code && UNUSABLE_REFRESH.has(e.code)) {
        const store = loadAccounts();
        const rec = store.accounts[acc.client_id];
        if (rec) {
          delete rec.access_token;
          delete rec.refresh_token;
          saveAccounts(store);
        }
        throw new SiwcAuthError(`refresh token을 쓸 수 없습니다 (${e.code}). 다시 로그인하세요`, "relogin");
      }
      if (e.code === "invalid_client") throw new SiwcAuthError("invalid_client: client 설정 확인 필요", "config");
      throw new SiwcAuthError(`토큰 갱신 실패: HTTP ${res.status} ${e.code ?? ""}`.trim(), "transient");
    }
    const tok = (await res.json()) as TokenResponse;
    const store = loadAccounts();
    const rec = store.accounts[acc.client_id];
    if (!rec) throw new SiwcAuthError("계정 레코드가 사라졌습니다", "config");
    const now = Date.now();
    // access token, 만료, scope, 회전된 refresh token을 함께 교체
    rec.access_token = tok.access_token;
    if (tok.refresh_token) rec.refresh_token = tok.refresh_token;
    if (tok.id_token) rec.id_token = tok.id_token;
    rec.expires_in = tok.expires_in;
    rec.expires_at = now + (tok.expires_in ?? 3600) * 1000;
    rec.earliest_refresh_at = tok.earliest_refresh_at;
    if (tok.scope) rec.scopes = parseScopes(tok.scope);
    rec.saved_at = new Date(now).toISOString();
    saveAccounts(store);
    return { token: rec.access_token, account: rec };
  });
}

// ---- 로그아웃 ---------------------------------------------------------------

/** refresh token을 원격 폐기하고 로컬 토큰을 지운다. client_id와 host ID는 남긴다. */
export async function logout(clientId?: string): Promise<{ remoteRevoked: boolean }> {
  const store = loadAccounts();
  const id = clientId ?? store.active;
  const acc = id ? store.accounts[id] : undefined;
  if (!acc) throw new SiwcAuthError("로그아웃할 계정이 없습니다", "config");

  let remoteRevoked = false;
  if (acc.refresh_token) {
    const d = await discovery().catch(() => undefined);
    if (d?.revocation_endpoint) {
      for (let attempt = 0; attempt < 3 && !remoteRevoked; attempt++) {
        try {
          const res = await postForm(d.revocation_endpoint, {
            token: acc.refresh_token,
            token_type_hint: "refresh_token",
            client_id: acc.client_id,
          });
          if (res.ok) remoteRevoked = true;
          else if (res.status < 500) break;
        } catch {}
        if (!remoteRevoked) await Bun.sleep(500 * 2 ** attempt);
      }
    }
  } else {
    remoteRevoked = true;
  }

  const latest = loadAccounts();
  const rec = latest.accounts[acc.client_id];
  if (rec) {
    delete rec.access_token;
    delete rec.refresh_token;
    delete rec.id_token;
    delete rec.expires_at;
    delete rec.expires_in;
    rec.saved_at = new Date().toISOString();
  }
  saveAccounts(latest);
  return { remoteRevoked };
}
