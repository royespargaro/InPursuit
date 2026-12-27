import type { Firestore } from 'firebase-admin/firestore';
import { getAdminFirestore } from './firebaseAdmin';
import {
  checkSharedUserRateLimit,
  ImportHttpError,
  verifyImportRequestAuth,
  verifyOptionalAppCheck,
  type AppCheckVerifier,
  type AuthenticatedImportUser,
  type HttpResponseResult,
  type RateLimitDecision,
  type TokenVerifier,
} from './importAuth';
import {
  approvePaymentRequest,
  ApprovePaymentRequestSchema,
  cancelPaymentRequest,
  CancelPaymentRequestSchema,
  createPaymentRequest,
  CreatePaymentRequestSchema,
  getAdminPaymentRequestDetail,
  getPaymentRequestForUser,
  isVerifiedAdminUid,
  listAdminPaymentRequests,
  listUserPaymentRequests,
  PaymentServiceError,
  PaymentStatusFilterSchema,
  rejectPaymentRequest,
  RejectPaymentRequestSchema,
} from './paymentService';

export const MAX_PAYMENT_REQUEST_BYTES = 16 * 1024;

const BASE_HEADERS: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

const USER_WRITE_RATE_LIMIT = { maxRequests: 20, windowMs: 10 * 60 * 1000, scope: 'payments-write' };
const USER_READ_RATE_LIMIT = { maxRequests: 60, windowMs: 10 * 60 * 1000, scope: 'payments-read' };
const ADMIN_RATE_LIMIT = { maxRequests: 120, windowMs: 10 * 60 * 1000, scope: 'admin-payments' };

export interface PaymentHttpDeps {
  db?: Firestore;
  verifyToken?: TokenVerifier;
  verifyAppCheck?: AppCheckVerifier;
  rateLimiter?: (uid: string, nowMs: number, scope: 'write' | 'read' | 'admin') => RateLimitDecision | Promise<RateLimitDecision>;
  nowMs?: () => number;
  idGenerator?: () => string;
  paymentInstructions?: string | null;
}

export interface PaymentHttpRequest {
  method?: string;
  authorizationHeader?: string;
  appCheckHeader?: string;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  params?: Record<string, string | undefined>;
}

function getConfiguredPaymentInstructions(override?: string | null): string | null {
  if (override !== undefined) return override;
  const raw = process.env.PAYMENT_INSTRUCTIONS_TEXT?.trim() ?? '';
  return raw ? raw.slice(0, 1000) : null;
}

function resolveDb(deps: PaymentHttpDeps): Firestore {
  if (deps.db) return deps.db;
  try {
    return getAdminFirestore();
  } catch {
    throw new PaymentServiceError(
      503,
      'PAYMENTS_UNCONFIGURED',
      'Server-side payment administration is not configured yet.',
      false,
    );
  }
}

function errorResponse(status: number, code: string, error: string, retryable = false, extraHeaders?: Record<string, string>): HttpResponseResult {
  return {
    status,
    headers: { ...BASE_HEADERS, ...extraHeaders },
    body: { error, code, retryable },
  };
}

function mapCaughtError(err: unknown, context: string): HttpResponseResult {
  if (err instanceof PaymentServiceError) {
    return errorResponse(err.status, err.code, err.message, err.retryable);
  }
  if (err instanceof ImportHttpError) {
    return errorResponse(err.status, err.status === 401 ? 'UNAUTHORIZED' : 'REQUEST_ERROR', err.message, false, err.headers);
  }
  console.warn(`[payments] ${context} failed:`, err instanceof Error ? err.name : 'unknown');
  return errorResponse(503, 'PAYMENT_SERVICE_UNAVAILABLE', 'Payment service is temporarily unavailable. Please try again.', true);
}

async function authenticateVerifiedUser(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps,
  scope: 'write' | 'read' | 'admin',
): Promise<AuthenticatedImportUser> {
  await verifyOptionalAppCheck(req.appCheckHeader, deps.verifyAppCheck);
  const authUser = await verifyImportRequestAuth(req.authorizationHeader, deps.verifyToken);
  if (authUser.emailVerified !== true) {
    console.warn(`[payments] blocked unverified user attempt on ${scope}`);
    throw new PaymentServiceError(
      403,
      'EMAIL_UNVERIFIED',
      'Please verify your email address before accessing payment requests.',
    );
  }
  const nowMs = (deps.nowMs ?? Date.now)();
  const limitConfig =
    scope === 'admin' ? ADMIN_RATE_LIMIT : scope === 'write' ? USER_WRITE_RATE_LIMIT : USER_READ_RATE_LIMIT;
  const decision = await (deps.rateLimiter
    ? deps.rateLimiter(authUser.uid, nowMs, scope)
    : checkSharedUserRateLimit(authUser.uid, nowMs, limitConfig));
  if (!decision.allowed) {
    if (decision.reason === 'unavailable') {
      throw new PaymentServiceError(
        503,
        'RATE_LIMIT_UNAVAILABLE',
        'Rate limiting service is temporarily unavailable. Please try again shortly.',
        true,
      );
    }
    throw new ImportHttpError(
      429,
      `Too many payment requests. Please wait ${decision.retryAfterSeconds} seconds before trying again.`,
      { 'Retry-After': String(decision.retryAfterSeconds) },
    );
  }
  return authUser;
}

async function requireVerifiedAdmin(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps,
): Promise<{ admin: AuthenticatedImportUser; db: Firestore }> {
  const admin = await authenticateVerifiedUser(req, deps, 'admin');
  const db = resolveDb(deps);
  const isAdmin = await isVerifiedAdminUid(db, admin.uid);
  if (!isAdmin) {
    console.warn('[payments] unauthorized admin access denied');
    throw new PaymentServiceError(403, 'FORBIDDEN', 'Verified administrator access is required.');
  }
  return { admin, db };
}

function queryParamString(query: PaymentHttpRequest['query'], key: string): string | undefined {
  const raw = query?.[key];
  if (Array.isArray(raw)) return raw[0];
  return typeof raw === 'string' ? raw : undefined;
}

export async function handleCreatePaymentRequestHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'POST') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'POST' });
  }
  try {
    const authUser = await authenticateVerifiedUser(req, deps, 'write');
    const parsed = CreatePaymentRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return errorResponse(
        400,
        'INVALID_REQUEST',
        parsed.error.issues[0]?.message ?? 'Invalid payment request payload.',
      );
    }
    const db = resolveDb(deps);
    const result = await createPaymentRequest(
      { db, nowMs: deps.nowMs, idGenerator: deps.idGenerator },
      { userId: authUser.uid, ...parsed.data },
    );
    const instructions = getConfiguredPaymentInstructions(deps.paymentInstructions);
    return {
      status: result.idempotentReplay ? 200 : 201,
      headers: BASE_HEADERS,
      body: {
        request: result.request,
        idempotentReplay: result.idempotentReplay,
        paymentInstructionsConfigured: Boolean(instructions),
        paymentInstructions: instructions,
      },
    };
  } catch (err) {
    return mapCaughtError(err, 'createPaymentRequest');
  }
}

export async function handleListMyPaymentRequestsHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'GET') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'GET' });
  }
  try {
    const authUser = await authenticateVerifiedUser(req, deps, 'read');
    const db = resolveDb(deps);
    const rawLimit = Number(queryParamString(req.query, 'limit'));
    const limitCount = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 25;
    const requests = await listUserPaymentRequests({ db, nowMs: deps.nowMs }, authUser.uid, limitCount);
    const instructions = getConfiguredPaymentInstructions(deps.paymentInstructions);
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: {
        requests,
        paymentInstructionsConfigured: Boolean(instructions),
        paymentInstructions: instructions,
      },
    };
  } catch (err) {
    return mapCaughtError(err, 'listMyPaymentRequests');
  }
}

export async function handleGetMyPaymentRequestHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'GET') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'GET' });
  }
  try {
    const authUser = await authenticateVerifiedUser(req, deps, 'read');
    const requestId = req.params?.id?.trim() ?? '';
    const db = resolveDb(deps);
    const request = await getPaymentRequestForUser({ db, nowMs: deps.nowMs }, authUser.uid, requestId);
    const instructions = getConfiguredPaymentInstructions(deps.paymentInstructions);
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: {
        request,
        paymentInstructionsConfigured: Boolean(instructions),
        paymentInstructions: instructions,
      },
    };
  } catch (err) {
    return mapCaughtError(err, 'getMyPaymentRequest');
  }
}

export async function handleCancelMyPaymentRequestHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'POST') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'POST' });
  }
  try {
    const authUser = await authenticateVerifiedUser(req, deps, 'write');
    const requestId = req.params?.id?.trim() ?? '';
    const parsed = CancelPaymentRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return errorResponse(400, 'INVALID_REQUEST', parsed.error.issues[0]?.message ?? 'Invalid cancel payload.');
    }
    const db = resolveDb(deps);
    const request = await cancelPaymentRequest(
      { db, nowMs: deps.nowMs, idGenerator: deps.idGenerator },
      { userId: authUser.uid, requestId, reason: parsed.data.reason },
    );
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: { request },
    };
  } catch (err) {
    return mapCaughtError(err, 'cancelMyPaymentRequest');
  }
}

export async function handleAdminListPaymentsHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'GET') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'GET' });
  }
  try {
    const { db } = await requireVerifiedAdmin(req, deps);
    const rawStatus = queryParamString(req.query, 'status');
    let statusFilter: 'pending' | 'approved' | 'rejected' | 'cancelled' | 'expired' = 'pending';
    if (rawStatus !== undefined && rawStatus !== '') {
      const parsedStatus = PaymentStatusFilterSchema.safeParse(rawStatus);
      if (!parsedStatus.success) {
        return errorResponse(400, 'INVALID_STATUS_FILTER', 'Invalid status filter.');
      }
      statusFilter = parsedStatus.data;
    }
    const rawLimit = Number(queryParamString(req.query, 'limit'));
    const limitCount = Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 50;
    const result = await listAdminPaymentRequests({ db, nowMs: deps.nowMs }, { status: statusFilter, limitCount });
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: result,
    };
  } catch (err) {
    return mapCaughtError(err, 'adminListPayments');
  }
}

export async function handleAdminGetPaymentHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'GET') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'GET' });
  }
  try {
    const { db } = await requireVerifiedAdmin(req, deps);
    const requestId = req.params?.id?.trim() ?? '';
    const detail = await getAdminPaymentRequestDetail({ db, nowMs: deps.nowMs }, requestId);
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: detail,
    };
  } catch (err) {
    return mapCaughtError(err, 'adminGetPayment');
  }
}

export async function handleAdminApprovePaymentHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'POST') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'POST' });
  }
  try {
    const { admin, db } = await requireVerifiedAdmin(req, deps);
    const requestId = req.params?.id?.trim() ?? '';
    const parsed = ApprovePaymentRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return errorResponse(400, 'INVALID_REQUEST', parsed.error.issues[0]?.message ?? 'Invalid approval payload.');
    }
    const outcome = await approvePaymentRequest(
      { db, nowMs: deps.nowMs, idGenerator: deps.idGenerator },
      { adminUid: admin.uid, requestId, adminNote: parsed.data.adminNote },
    );
    if (outcome.kind === 'expired') {
      return {
        status: 409,
        headers: BASE_HEADERS,
        body: {
          error: 'Payment request expired before approval.',
          code: 'REQUEST_EXPIRED',
          retryable: false,
          request: outcome.request,
          auditEvent: outcome.auditEvent,
        },
      };
    }
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: {
        request: outcome.request,
        auditEvent: outcome.auditEvent,
        founderCap: outcome.founderCap,
      },
    };
  } catch (err) {
    return mapCaughtError(err, 'adminApprovePayment');
  }
}

export async function handleAdminRejectPaymentHttp(
  req: PaymentHttpRequest,
  deps: PaymentHttpDeps = {},
): Promise<HttpResponseResult> {
  if (req.method !== 'POST') {
    return errorResponse(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', false, { Allow: 'POST' });
  }
  try {
    const { admin, db } = await requireVerifiedAdmin(req, deps);
    const requestId = req.params?.id?.trim() ?? '';
    const parsed = RejectPaymentRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return errorResponse(400, 'INVALID_REQUEST', parsed.error.issues[0]?.message ?? 'A valid rejection reason is required.');
    }
    const result = await rejectPaymentRequest(
      { db, nowMs: deps.nowMs, idGenerator: deps.idGenerator },
      { adminUid: admin.uid, requestId, reason: parsed.data.reason, adminNote: parsed.data.adminNote },
    );
    return {
      status: 200,
      headers: BASE_HEADERS,
      body: result,
    };
  } catch (err) {
    return mapCaughtError(err, 'adminRejectPayment');
  }
}
