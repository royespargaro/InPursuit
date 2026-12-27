import { auth } from './firebase';
import type { PaymentRequestV2, PurchasablePlanId } from '../types';

export interface PaymentApiErrorPayload {
  error?: string;
  code?: string;
  retryable?: boolean;
}

export class PaymentClientError extends Error {
  status: number;
  code: string;
  retryable: boolean;

  constructor(status: number, code: string, message: string, retryable = false) {
    super(message);
    this.name = 'PaymentClientError';
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }
}

export interface PaymentRequestListResponse {
  requests: PaymentRequestV2[];
  paymentInstructionsConfigured: boolean;
  paymentInstructions: string | null;
}

export interface CreatePaymentRequestResponse {
  request: PaymentRequestV2;
  idempotentReplay: boolean;
  paymentInstructionsConfigured: boolean;
  paymentInstructions: string | null;
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    throw new PaymentClientError(401, 'UNAUTHORIZED', 'Please sign in first.');
  }
  const token = await currentUser.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
}

async function parseResponse<T>(res: Response): Promise<T> {
  let payload: unknown = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok) {
    const err = (payload ?? {}) as PaymentApiErrorPayload;
    throw new PaymentClientError(
      res.status,
      typeof err.code === 'string' ? err.code : 'REQUEST_FAILED',
      typeof err.error === 'string' ? err.error : 'Unable to complete payment request right now.',
      Boolean(err.retryable),
    );
  }
  return payload as T;
}

export function generateIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `pr_${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `pr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

export async function listMyPaymentRequests(): Promise<PaymentRequestListResponse> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/payments/requests', {
    method: 'GET',
    headers,
    cache: 'no-store',
  });
  return parseResponse<PaymentRequestListResponse>(res);
}

export async function createServerPaymentRequest(input: {
  planId: PurchasablePlanId;
  idempotencyKey: string;
  referenceCode?: string;
  note?: string;
}): Promise<CreatePaymentRequestResponse> {
  const headers = await getAuthHeaders();
  const body: Record<string, string> = {
    planId: input.planId,
    idempotencyKey: input.idempotencyKey,
  };
  const trimmedRef = input.referenceCode?.trim();
  if (trimmedRef) body.referenceCode = trimmedRef;
  const trimmedNote = input.note?.trim();
  if (trimmedNote) body.note = trimmedNote;

  const res = await fetch('/api/payments/requests', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return parseResponse<CreatePaymentRequestResponse>(res);
}

export async function cancelServerPaymentRequest(
  requestId: string,
  reason?: string,
): Promise<{ request: PaymentRequestV2 }> {
  const headers = await getAuthHeaders();
  const body = reason?.trim() ? { reason: reason.trim() } : {};
  const res = await fetch(`/api/payments/requests/${encodeURIComponent(requestId)}/cancel`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    cache: 'no-store',
  });
  return parseResponse<{ request: PaymentRequestV2 }>(res);
}
