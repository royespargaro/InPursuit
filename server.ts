import express from 'express';
import { createServer as createHttpServer } from 'node:http';
import { resolve } from 'node:path';
import { createServer as createViteServer } from 'vite';
import { handleImportPlanHttp, MAX_IMPORT_REQUEST_BYTES } from './api/_lib/importAuth';
import { handleExtractMindHttp } from './api/_lib/mindExtract';
import {
  handleAdminApprovePaymentHttp,
  handleAdminGetPaymentHttp,
  handleAdminListPaymentsHttp,
  handleAdminRejectPaymentHttp,
  handleCancelMyPaymentRequestHttp,
  handleCreatePaymentRequestHttp,
  handleGetMyPaymentRequestHttp,
  handleListMyPaymentRequestsHttp,
  MAX_PAYMENT_REQUEST_BYTES,
} from './api/_lib/paymentHttp';
import {
  handleVisionPreviewHttp,
  handleVisionSearchHttp,
  MAX_VISION_PREVIEW_REQUEST_BYTES,
} from './api/_lib/visionMedia';
import { handleCalendarHttp, MAX_CALENDAR_REQUEST_BYTES } from './api/_lib/calendarHttp';
import type { HttpResponseResult } from './api/_lib/importAuth';

const app = express();
app.disable('x-powered-by');

const SECURITY_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://apis.google.com https://www.gstatic.com https://www.google.com https://www.recaptcha.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob: https:",
  "media-src 'self' https://d2ol7oe51mr4n9.cloudfront.net",
  "connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://content-firebaseappcheck.googleapis.com https://firebaseappcheck.googleapis.com https://www.google.com https://www.recaptcha.net wss://*.firebaseio.com",
  "frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://www.google.com https://www.recaptcha.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ');

app.use((_request, response, next) => {
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (process.env.NODE_ENV === 'production') {
    response.setHeader('Content-Security-Policy', SECURITY_CSP);
  }
  next();
});

app.get('/api/health', (_request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.json({ ok: true });
});

const parseAiJsonBody: express.RequestHandler = (request, response, next) => {
  if (request.method !== 'POST') {
    next();
    return;
  }
  express.json({ limit: MAX_IMPORT_REQUEST_BYTES })(request, response, err => {
    if (err) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      const status = (err as { status?: number; type?: string }).type === 'entity.too.large' ? 413 : 400;
      response.status(status).json({
        error:
          status === 413
            ? `Request payload too large. Maximum size is ${Math.round(MAX_IMPORT_REQUEST_BYTES / 1024)}KB.`
            : 'Malformed JSON request body.',
      });
      return;
    }
    next();
  });
};

app.all('/api/import-plan', parseAiJsonBody, async (request, response) => {
  const rawBytesHeader = Number(request.headers['content-length'] ?? 0);
  const appCheckRaw = request.headers['x-firebase-appcheck'];
  const result = await handleImportPlanHttp({
    method: request.method,
    authorizationHeader: request.headers.authorization,
    appCheckHeader: Array.isArray(appCheckRaw) ? appCheckRaw[0] : appCheckRaw,
    body: request.body,
    rawBodyBytes: Number.isFinite(rawBytesHeader) && rawBytesHeader > 0 ? rawBytesHeader : undefined,
  });

  for (const [key, value] of Object.entries(result.headers)) {
    response.setHeader(key, value);
  }
  response.status(result.status).json(result.body);
});

app.all('/api/extract-mind', parseAiJsonBody, async (request, response) => {
  const rawBytesHeader = Number(request.headers['content-length'] ?? 0);
  const appCheckRaw = request.headers['x-firebase-appcheck'];
  const result = await handleExtractMindHttp({
    method: request.method,
    authorizationHeader: request.headers.authorization,
    appCheckHeader: Array.isArray(appCheckRaw) ? appCheckRaw[0] : appCheckRaw,
    body: request.body,
    rawBodyBytes: Number.isFinite(rawBytesHeader) && rawBytesHeader > 0 ? rawBytesHeader : undefined,
  });

  for (const [key, value] of Object.entries(result.headers)) {
    response.setHeader(key, value);
  }
  response.status(result.status).json(result.body);
});

const parsePaymentJsonBody: express.RequestHandler = (request, response, next) => {
  if (request.method !== 'POST') {
    next();
    return;
  }
  express.json({ limit: MAX_PAYMENT_REQUEST_BYTES })(request, response, err => {
    if (err) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      const status = (err as { type?: string }).type === 'entity.too.large' ? 413 : 400;
      response.status(status).json({
        error:
          status === 413
            ? `Payment request payload too large. Maximum size is ${Math.round(MAX_PAYMENT_REQUEST_BYTES / 1024)}KB.`
            : 'Malformed JSON request body.',
        code: status === 413 ? 'PAYLOAD_TOO_LARGE' : 'INVALID_JSON',
        retryable: false,
      });
      return;
    }
    next();
  });
};

function sendHttpResult(response: express.Response, result: HttpResponseResult): void {
  for (const [key, value] of Object.entries(result.headers)) {
    response.setHeader(key, value);
  }
  response.status(result.status).json(result.body);
}

function extractPaymentReq(request: express.Request) {
  const appCheckRaw = request.headers['x-firebase-appcheck'];
  const query: Record<string, string | string[] | undefined> = {};
  for (const [key, value] of Object.entries(request.query)) {
    if (typeof value === 'string') {
      query[key] = value;
    } else if (Array.isArray(value)) {
      query[key] = value.filter((item): item is string => typeof item === 'string');
    }
  }
  return {
    method: request.method,
    authorizationHeader: request.headers.authorization,
    appCheckHeader: Array.isArray(appCheckRaw) ? appCheckRaw[0] : appCheckRaw,
    body: request.body,
    query,
    params: request.params,
  };
}

app.all('/api/payments/requests', parsePaymentJsonBody, async (request, response) => {
  const req = extractPaymentReq(request);
  const result =
    request.method === 'GET'
      ? await handleListMyPaymentRequestsHttp(req)
      : await handleCreatePaymentRequestHttp(req);
  sendHttpResult(response, result);
});

app.all('/api/payments/requests/:id/cancel', parsePaymentJsonBody, async (request, response) => {
  sendHttpResult(response, await handleCancelMyPaymentRequestHttp(extractPaymentReq(request)));
});

app.all('/api/payments/requests/:id', async (request, response) => {
  sendHttpResult(response, await handleGetMyPaymentRequestHttp(extractPaymentReq(request)));
});

app.all('/api/admin/payments', async (request, response) => {
  sendHttpResult(response, await handleAdminListPaymentsHttp(extractPaymentReq(request)));
});

app.all('/api/admin/payments/:id/approve', parsePaymentJsonBody, async (request, response) => {
  sendHttpResult(response, await handleAdminApprovePaymentHttp(extractPaymentReq(request)));
});

app.all('/api/admin/payments/:id/reject', parsePaymentJsonBody, async (request, response) => {
  sendHttpResult(response, await handleAdminRejectPaymentHttp(extractPaymentReq(request)));
});

app.all('/api/admin/payments/:id', async (request, response) => {
  sendHttpResult(response, await handleAdminGetPaymentHttp(extractPaymentReq(request)));
});

const parseVisionJsonBody: express.RequestHandler = (request, response, next) => {
  if (request.method !== 'POST') {
    next();
    return;
  }
  express.json({ limit: MAX_VISION_PREVIEW_REQUEST_BYTES })(request, response, err => {
    if (err) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.status(400).json({ error: 'Invalid link preview request payload.' });
      return;
    }
    next();
  });
};

app.all('/api/vision-preview', parseVisionJsonBody, async (request, response) => {
  const req = extractPaymentReq(request);
  sendHttpResult(response, await handleVisionPreviewHttp(req));
});

app.all('/api/vision-search', async (request, response) => {
  const req = extractPaymentReq(request);
  sendHttpResult(response, await handleVisionSearchHttp(req));
});

const parseCalendarJsonBody: express.RequestHandler = (request, response, next) => {
  if (request.method === 'GET' || request.method === 'HEAD' || request.method === 'DELETE') {
    next();
    return;
  }
  express.json({ limit: MAX_CALENDAR_REQUEST_BYTES })(request, response, err => {
    if (err) {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.status(400).json({ error: 'Invalid calendar request payload.' });
      return;
    }
    next();
  });
};

app.all('/api/calendar/*', parseCalendarJsonBody, async (request, response) => {
  const subPath = request.path.replace(/^\/api\/calendar\/?/, '');
  const result = await handleCalendarHttp({
    method: request.method,
    path: subPath,
    query: request.query as Record<string, string | string[] | undefined>,
    headers: request.headers as Record<string, string | string[] | undefined>,
    body: request.body,
  });
  for (const [key, value] of Object.entries(result.headers)) {
    response.setHeader(key, value);
  }
  if (result.status === 302) {
    response.status(302).end();
    return;
  }
  response.status(result.status).json(result.body);
});

app.all('/api/*', (_request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.status(404).json({ error: 'API endpoint not found.' });
});

const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

if (process.env.NODE_ENV === 'production') {
  const dist = resolve(process.cwd(), 'dist');
  const assets = resolve(dist, 'assets');

  app.use(
    '/assets',
    express.static(assets, {
      immutable: true,
      maxAge: '365d',
      fallthrough: false,
    }),
  );

  app.use(
    express.static(dist, {
      index: false,
      setHeaders: res => {
        res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );

  app.get('*', (_request, response) => {
    response.setHeader('Cache-Control', 'no-cache');
    response.sendFile(resolve(dist, 'index.html'));
  });

  const server = app.listen(port, host, () => console.log(`InPursuit listening on http://${host}:${port}`));
  const shutdown = () => server.close(() => process.exit(0));
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
} else {
  const httpServer = createHttpServer(app);
  const vite = await createViteServer({
    server: {
      middlewareMode: true,
      ws: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
    },
    appType: 'spa',
  });
  app.use(vite.middlewares);
  httpServer.listen(port, host, () => console.log(`InPursuit dev server listening on http://${host}:${port}`));
}