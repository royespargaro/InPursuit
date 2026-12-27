import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleVisionSearchHttp } from './_lib/visionMedia';

export default async function handler(request: VercelRequest, response: VercelResponse): Promise<void> {
  const appCheckRaw = request.headers['x-firebase-appcheck'];
  const result = await handleVisionSearchHttp({
    method: request.method,
    authorizationHeader: request.headers.authorization,
    appCheckHeader: Array.isArray(appCheckRaw) ? appCheckRaw[0] : appCheckRaw,
    query: request.query,
  });

  for (const [key, value] of Object.entries(result.headers)) {
    response.setHeader(key, value);
  }
  response.status(result.status).json(result.body);
}
