import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleExtractMindHttp } from './_lib/mindExtract';

export default async function handler(request: VercelRequest, response: VercelResponse): Promise<void> {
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
}
