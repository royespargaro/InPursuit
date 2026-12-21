import type { Extraction } from '../../src/types';
import { ImportPlanRequestSchema, MAX_PLAN_TEXT_CHARS } from '../../src/utils/planImportSchema';
import { getTokenVerificationAuth } from './firebaseAdmin';
import {
  extractPlanWithGemini,
  PlanImportError,
  refinePlanWithGemini,
  type ImportPlanResult,
  type PlanImportServiceOptions,
} from './planImport';

export const MAX_IMPORT_REQUEST_BYTES = 128 * 1024;
export const DEFAULT_IMPORT_RATE_LIMIT = {
  maxRequests: 10,
  windowMs: 10 * 60 * 1000,
};
export const DEFAULT_DAILY_AI_LIMIT_PER_USER = 60;
const DAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const MAX_TRACKED_USERS = 5000;

export interface AuthenticatedImportUser {
  uid: string;
  email?: string;
  emailVerified?: boolean;
}

export interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
  scope?: string;
  dailyMaxRequests?: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  reason?: 'window' | 'daily';
}

export type AppCheckVerifier = (token: string) => Promise<void>;

export class ImportHttpError extends Error {
  status: number;
  headers?: Record<string, string>;

  constructor(status: number, message: string, headers?: Record<string, string>) {
    super(message);
    this.name = 'ImportHttpError';
    this.status = status;
    this.headers = headers;
  }
}

const rateLimitStore = new Map<string, number[]>();
const dailyLimitStore = new Map<string, number[]>();

export function resetRateLimitStore(): void {
  rateLimitStore.clear();
  dailyLimitStore.clear();
}

export function resolveDailyAiLimit(): number {
  const parsed = Number(process.env.AI_DAILY_LIMIT_PER_USER);
  if (Number.isInteger(parsed) && parsed > 0 && parsed <= 1000) {
    return parsed;
  }
  return DEFAULT_DAILY_AI_LIMIT_PER_USER;
}

function pruneMap(store: Map<string, number[]>, windowStart: number): void {
  if (store.size <= MAX_TRACKED_USERS) return;
  for (const [key, timestamps] of store.entries()) {
    const valid = timestamps.filter(ts => ts > windowStart);
    if (valid.length === 0) {
      store.delete(key);
    } else {
      store.set(key, valid);
    }
    if (store.size <= MAX_TRACKED_USERS) break;
  }
}

export function checkUserRateLimit(
  uid: string,
  nowMs = Date.now(),
  config: RateLimitConfig = DEFAULT_IMPORT_RATE_LIMIT,
): RateLimitDecision {
  const bucketKey = config.scope ? `${config.scope}:${uid}` : uid;
  const windowStart = nowMs - config.windowMs;
  const existing = rateLimitStore.get(bucketKey) ?? [];
  const active = existing.filter(ts => ts > windowStart);

  if (active.length >= config.maxRequests) {
    const oldest = active[0] ?? nowMs;
    const retryAfterMs = Math.max(1000, oldest + config.windowMs - nowMs);
    rateLimitStore.set(bucketKey, active);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      reason: 'window',
    };
  }

  // Optional daily spend-guard across AI endpoints when dailyMaxRequests is configured
  const dailyCap = config.dailyMaxRequests;
  if (typeof dailyCap === 'number' && dailyCap > 0) {
    const dailyStart = nowMs - DAY_WINDOW_MS;
    const dailyActive = (dailyLimitStore.get(uid) ?? []).filter(ts => ts > dailyStart);
    if (dailyActive.length >= dailyCap) {
      const oldestDaily = dailyActive[0] ?? nowMs;
      const retryAfterMs = Math.max(1000, oldestDaily + DAY_WINDOW_MS - nowMs);
      dailyLimitStore.set(uid, dailyActive);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
        reason: 'daily',
      };
    }
    dailyActive.push(nowMs);
    dailyLimitStore.set(uid, dailyActive);
    pruneMap(dailyLimitStore, dailyStart);
  }

  active.push(nowMs);
  rateLimitStore.set(bucketKey, active);
  pruneMap(rateLimitStore, windowStart);

  return {
    allowed: true,
    remaining: Math.max(0, config.maxRequests - active.length),
    retryAfterSeconds: 0,
  };
}

export type TokenVerifier = (idToken: string) => Promise<AuthenticatedImportUser>;

async function defaultVerifyToken(idToken: string): Promise<AuthenticatedImportUser> {
  const decoded = await getTokenVerificationAuth().verifyIdToken(idToken);
  if (!decoded.uid) {
    throw new ImportHttpError(401, 'Authenticated user ID missing from token.');
  }
  return {
    uid: decoded.uid,
    email: decoded.email,
    emailVerified: decoded.email_verified,
  };
}

async function defaultVerifyAppCheckToken(token: string): Promise<void> {
  const { getAppCheck } = await import('firebase-admin/app-check');
  const { getFirebaseAdmin } = await import('./firebaseAdmin');
  await getAppCheck(getFirebaseAdmin().app).verifyToken(token);
}

export async function verifyOptionalAppCheck(
  appCheckHeader?: string,
  verifier: AppCheckVerifier = defaultVerifyAppCheckToken,
): Promise<void> {
  const enforce = process.env.FIREBASE_APP_CHECK_ENFORCE === 'true';
  const token = appCheckHeader?.trim() ?? '';
  if (!token) {
    if (enforce) {
      throw new ImportHttpError(401, 'App verification token is required.');
    }
    return;
  }
  // When no service account is configured and enforcement is off, skip remote App Check check gracefully.
  if (!enforce && !process.env.FIREBASE_SERVICE_ACCOUNT?.trim() && verifier === defaultVerifyAppCheckToken) {
    return;
  }
  try {
    await verifier(token);
  } catch (err) {
    if (err instanceof ImportHttpError) throw err;
    throw new ImportHttpError(401, 'Invalid or expired app verification token.');
  }
}

export async function verifyImportRequestAuth(
  authorizationHeader?: string,
  verifyToken: TokenVerifier = defaultVerifyToken,
): Promise<AuthenticatedImportUser> {
  const header = authorizationHeader?.trim() ?? '';
  if (!header) {
    throw new ImportHttpError(401, 'Sign in required. Missing Authorization Bearer token.');
  }
  const match = header.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim() ?? '';
  if (!token) {
    throw new ImportHttpError(401, 'Invalid Authorization header. Expected Bearer token.');
  }

  try {
    return await verifyToken(token);
  } catch (err) {
    if (err instanceof ImportHttpError) throw err;
    throw new ImportHttpError(401, 'Invalid or expired authentication token. Please sign in again.');
  }
}

export interface HandleImportPlanParams {
  method?: string;
  authorizationHeader?: string;
  appCheckHeader?: string;
  body: unknown;
  rawBodyBytes?: number;
  nowMs?: number;
  verifyToken?: TokenVerifier;
  verifyAppCheck?: AppCheckVerifier;
  rateLimiter?: (uid: string, nowMs: number) => RateLimitDecision;
  extractPlan?: (
    planText: string,
    options?: Pick<PlanImportServiceOptions, 'deepCheck' | 'currentDraft'>,
  ) => Promise<ImportPlanResult>;
  refinePlan?: (params: {
    planText: string;
    currentDraft: Extraction;
    instruction?: string;
    answers?: Parameters<typeof refinePlanWithGemini>[0]['answers'];
  }) => Promise<ImportPlanResult>;
}

export interface HttpResponseResult {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

export async function handleImportPlanHttp(params: HandleImportPlanParams): Promise<HttpResponseResult> {
  const headers: Record<string, string> = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  };

  if (params.method !== 'POST') {
    return {
      status: 405,
      headers: { ...headers, Allow: 'POST' },
      body: { error: 'Method not allowed.', code: 'METHOD_NOT_ALLOWED', retryable: false },
    };
  }

  try {
    await verifyOptionalAppCheck(params.appCheckHeader, params.verifyAppCheck);
  } catch (err) {
    const status = err instanceof ImportHttpError ? err.status : 401;
    const message = err instanceof Error ? err.message : 'App verification failed.';
    return {
      status,
      headers,
      body: { error: message, code: 'UNAUTHORIZED', retryable: false },
    };
  }

  let authUser: AuthenticatedImportUser;
  try {
    authUser = await verifyImportRequestAuth(params.authorizationHeader, params.verifyToken);
  } catch (err) {
    const status = err instanceof ImportHttpError ? err.status : 401;
    const message = err instanceof Error ? err.message : 'Unauthorized.';
    return {
      status,
      headers,
      body: { error: message, code: 'UNAUTHORIZED', retryable: false },
    };
  }

  const nowMs = params.nowMs ?? Date.now();
  const limitDecision = (
    params.rateLimiter ??
    ((uid, ts) =>
      checkUserRateLimit(uid, ts, {
        ...DEFAULT_IMPORT_RATE_LIMIT,
        scope: 'import-plan',
        dailyMaxRequests: resolveDailyAiLimit(),
      }))
  )(authUser.uid, nowMs);
  if (!limitDecision.allowed) {
    const message =
      limitDecision.reason === 'daily'
        ? 'Daily AI quota reached for this account. Try again tomorrow.'
        : `Too many plan imports. Please wait ${limitDecision.retryAfterSeconds} seconds before trying again.`;
    return {
      status: 429,
      headers: {
        ...headers,
        'Retry-After': String(limitDecision.retryAfterSeconds),
      },
      body: {
        error: message,
        code: 'AI_RATE_LIMITED',
        retryable: true,
      },
    };
  }

  const headerBytes =
    typeof params.rawBodyBytes === 'number' && Number.isFinite(params.rawBodyBytes) && params.rawBodyBytes > 0
      ? params.rawBodyBytes
      : 0;
  const computedBytes =
    params.body !== undefined
      ? Buffer.byteLength(typeof params.body === 'string' ? params.body : JSON.stringify(params.body), 'utf8')
      : 0;
  const bodyBytes = Math.max(headerBytes, computedBytes);

  if (bodyBytes > MAX_IMPORT_REQUEST_BYTES) {
    return {
      status: 413,
      headers,
      body: {
        error: `Request payload too large. Maximum size is ${Math.round(MAX_IMPORT_REQUEST_BYTES / 1024)}KB.`,
        code: 'PAYLOAD_TOO_LARGE',
        retryable: false,
      },
    };
  }

  // Enforce explicit planText cap cleanly with user-friendly message
  if (
    params.body &&
    typeof params.body === 'object' &&
    !Array.isArray(params.body) &&
    typeof (params.body as Record<string, unknown>).planText === 'string' &&
    ((params.body as Record<string, unknown>).planText as string).trim().length > MAX_PLAN_TEXT_CHARS
  ) {
    return {
      status: 400,
      headers,
      body: {
        error: `Plan text is too long. Limit is ${MAX_PLAN_TEXT_CHARS.toLocaleString()} characters.`,
        code: 'PLAN_TOO_LONG',
        retryable: false,
      },
    };
  }

  const parsed = ImportPlanRequestSchema.safeParse(params.body);
  if (!parsed.success) {
    return {
      status: 400,
      headers,
      body: {
        error: parsed.error.issues[0]?.message ?? 'Invalid import plan request payload.',
        code: 'INVALID_REQUEST',
        retryable: false,
      },
    };
  }

  try {
    const payload = parsed.data;
    const result =
      payload.mode === 'refine'
        ? await (params.refinePlan ?? refinePlanWithGemini)({
            planText: payload.planText,
            currentDraft: payload.currentDraft,
            instruction: payload.instruction,
            answers: payload.answers,
          })
        : await (params.extractPlan ?? extractPlanWithGemini)(payload.planText, {
            deepCheck: payload.deepCheck,
            currentDraft: payload.currentDraft,
          });

    return {
      status: 200,
      headers,
      body: result,
    };
  } catch (error) {
    if (error instanceof PlanImportError) {
      return {
        status: error.status,
        headers,
        body: {
          error: error.userMessage,
          code: error.code,
          retryable: error.retryable,
        },
      };
    }
    const rawMessage = error instanceof Error ? error.message : '';
    if (rawMessage.includes('GEMINI_API_KEY')) {
      return {
        status: 503,
        headers,
        body: {
          error: 'Plan import is not configured on the server yet.',
          code: 'AI_UNCONFIGURED',
          retryable: false,
        },
      };
    }
    return {
      status: 503,
      headers,
      body: {
        error: 'The AI planner is temporarily busy. Please try again in a moment.',
        code: 'AI_BUSY',
        retryable: true,
      },
    };
  }
}
