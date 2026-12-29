import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleCalendarHttp } from './_lib/calendarHttp';

export default async function handler(request: VercelRequest, response: VercelResponse): Promise<void> {
  const rawPath = request.query?.__path;
  const subPath = Array.isArray(rawPath)
    ? rawPath.join('/')
    : typeof rawPath === 'string'
      ? rawPath
      : '';

  const fallbackPath = typeof request.url === 'string'
    ? request.url.split('?')[0].replace(/^\/api\/calendar\/?/, '')
    : '';

  const result = await handleCalendarHttp({
    method: request.method,
    path: subPath || fallbackPath,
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
}
