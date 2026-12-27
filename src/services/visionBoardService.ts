import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  query,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import type { VisionBoardItem, VisionBoardSourceType } from '../types';
import { auth, db, getAppCheckHeaders } from './firebase';

export const MAX_VISION_BOARD_ITEMS = 40;
export const MAX_IMAGE_URL_CHARS = 220_000;
export const MAX_SOURCE_URL_CHARS = 2000;
export const MAX_CAPTION_CHARS = 160;
export const MAX_ATTRIBUTION_CHARS = 160;
export const MAX_PILLAR_CHARS = 60;
const LOCAL_KEY_PREFIX = 'inpursuit_vision_board_v1:';
const ALLOWED_SOURCES: ReadonlySet<VisionBoardSourceType> = new Set([
  'upload',
  'pinterest',
  'url',
  'unsplash',
  'pexels',
]);
const SAFE_IMAGE_URL_RE = /^(https:\/\/|data:image\/(jpeg|jpg|png|webp);base64,)/i;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo: Array<{ providerId?: string | null; email?: string | null }>;
  };
}

function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map(provider => ({
          providerId: provider.providerId,
          email: provider.email,
        })) ?? [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export function isSafeVisionImageUrl(raw: string): boolean {
  const value = raw.trim();
  return value.length >= 1 && value.length <= MAX_IMAGE_URL_CHARS && SAFE_IMAGE_URL_RE.test(value);
}

export function isSafeHttpsUrl(raw: string): boolean {
  if (!raw.trim()) return true;
  if (raw.length > MAX_SOURCE_URL_CHARS) return false;
  try {
    return new URL(raw).protocol === 'https:';
  } catch {
    return false;
  }
}

export function sanitizeVisionBoardItem(raw: Partial<VisionBoardItem>): VisionBoardItem | null {
  if (typeof raw.id !== 'string' || !SAFE_ID_RE.test(raw.id)) return null;
  if (typeof raw.imageUrl !== 'string' || !isSafeVisionImageUrl(raw.imageUrl)) return null;
  const sourceType: VisionBoardSourceType = ALLOWED_SOURCES.has(raw.sourceType as VisionBoardSourceType)
    ? (raw.sourceType as VisionBoardSourceType)
    : 'url';
  const order = typeof raw.order === 'number' && Number.isFinite(raw.order)
    ? Math.max(0, Math.min(10000, Math.round(raw.order)))
    : 0;
  const createdAt =
    typeof raw.createdAt === 'string' && raw.createdAt.length > 0 && raw.createdAt.length <= 40
      ? raw.createdAt
      : new Date().toISOString();

  const item: VisionBoardItem = {
    id: raw.id,
    imageUrl: raw.imageUrl.trim(),
    sourceType,
    order,
    createdAt,
  };

  if (typeof raw.caption === 'string' && raw.caption.trim()) {
    item.caption = raw.caption.trim().slice(0, MAX_CAPTION_CHARS);
  }
  if (typeof raw.attribution === 'string' && raw.attribution.trim()) {
    item.attribution = raw.attribution.trim().slice(0, MAX_ATTRIBUTION_CHARS);
  }
  if (typeof raw.sourceUrl === 'string' && raw.sourceUrl.trim() && isSafeHttpsUrl(raw.sourceUrl.trim())) {
    item.sourceUrl = raw.sourceUrl.trim().slice(0, MAX_SOURCE_URL_CHARS);
  }
  if (raw.goalId === null) {
    item.goalId = null;
  } else if (typeof raw.goalId === 'string' && SAFE_ID_RE.test(raw.goalId)) {
    item.goalId = raw.goalId;
  }
  if (typeof raw.pillar === 'string' && raw.pillar.trim()) {
    item.pillar = raw.pillar.trim().slice(0, MAX_PILLAR_CHARS);
  }
  if (typeof raw.updatedAt === 'string' && raw.updatedAt.length > 0 && raw.updatedAt.length <= 40) {
    item.updatedAt = raw.updatedAt;
  }

  return item;
}

function sortItems(items: VisionBoardItem[]): VisionBoardItem[] {
  return [...items].sort((a, b) => (a.order - b.order) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function readLocalVisionBoard(scope: string): VisionBoardItem[] {
  try {
    const raw = localStorage.getItem(`${LOCAL_KEY_PREFIX}${scope}`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const clean = parsed
      .map(entry => sanitizeVisionBoardItem(entry as Partial<VisionBoardItem>))
      .filter((entry): entry is VisionBoardItem => entry !== null);
    return sortItems(clean).slice(0, MAX_VISION_BOARD_ITEMS);
  } catch {
    return [];
  }
}

export function writeLocalVisionBoard(scope: string, items: VisionBoardItem[]): boolean {
  try {
    localStorage.setItem(`${LOCAL_KEY_PREFIX}${scope}`, JSON.stringify(items.slice(0, MAX_VISION_BOARD_ITEMS)));
    return true;
  } catch {
    return false;
  }
}

export async function loadVisionBoardFromCloud(uid: string): Promise<VisionBoardItem[]> {
  const path = `users/${uid}/visionBoard`;
  try {
    const q = query(collection(db, path), limit(MAX_VISION_BOARD_ITEMS));
    const snap = await getDocs(q);
    const items: VisionBoardItem[] = [];
    snap.forEach(docSnap => {
      const clean = sanitizeVisionBoardItem({ id: docSnap.id, ...(docSnap.data() as Partial<VisionBoardItem>) });
      if (clean) items.push(clean);
    });
    return sortItems(items);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

function stripUndefinedFields<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) clean[key] = value;
  }
  return clean as Partial<T>;
}

export async function saveVisionBoardItemToCloud(uid: string, item: VisionBoardItem): Promise<void> {
  const path = `users/${uid}/visionBoard/${item.id}`;
  const clean = sanitizeVisionBoardItem(item);
  if (!clean) {
    throw new Error('Invalid vision board item payload.');
  }
  try {
    await setDoc(doc(db, path), stripUndefinedFields(clean as unknown as Record<string, unknown>));
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateVisionBoardItemInCloud(
  uid: string,
  itemId: string,
  patch: Partial<Pick<VisionBoardItem, 'caption' | 'goalId' | 'pillar' | 'order' | 'updatedAt'>>,
): Promise<void> {
  const path = `users/${uid}/visionBoard/${itemId}`;
  const safePatch: Record<string, unknown> = {
    updatedAt: (patch.updatedAt ?? new Date().toISOString()).slice(0, 40),
  };
  if (patch.caption !== undefined) {
    safePatch.caption = patch.caption.trim().slice(0, MAX_CAPTION_CHARS);
  }
  if (patch.goalId !== undefined) {
    safePatch.goalId = patch.goalId && SAFE_ID_RE.test(patch.goalId) ? patch.goalId : null;
  }
  if (patch.pillar !== undefined) {
    safePatch.pillar = patch.pillar.trim().slice(0, MAX_PILLAR_CHARS);
  }
  if (patch.order !== undefined && Number.isFinite(patch.order)) {
    safePatch.order = Math.max(0, Math.min(10000, Math.round(patch.order)));
  }
  try {
    await updateDoc(doc(db, path), safePatch);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteVisionBoardItemFromCloud(uid: string, itemId: string): Promise<void> {
  const path = `users/${uid}/visionBoard/${itemId}`;
  try {
    await deleteDoc(doc(db, path));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Compresses a user-uploaded image file on canvas to a lightweight JPEG data URL
 * strictly bounded below MAX_IMAGE_URL_CHARS for fast rendering and safe Firestore storage.
 */
export function compressImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
      reject(new Error('Please choose a JPEG, PNG, or WebP image file.'));
      return;
    }
    if (file.size > 12 * 1024 * 1024) {
      reject(new Error('Image is too large. Please pick a file under 12 MB.'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read that image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Could not decode that image. Try another file.'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Your browser could not process this image.'));
          return;
        }

        const attempts: Array<{ maxDim: number; quality: number }> = [
          { maxDim: 820, quality: 0.78 },
          { maxDim: 680, quality: 0.7 },
          { maxDim: 560, quality: 0.62 },
          { maxDim: 440, quality: 0.56 },
        ];

        for (const attempt of attempts) {
          const scale = Math.min(1, attempt.maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
          const w = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
          const h = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
          canvas.width = w;
          canvas.height = h;
          ctx.fillStyle = '#0a0b0e';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
          if (dataUrl.length <= 185_000) {
            resolve(dataUrl);
            return;
          }
        }
        reject(new Error('Could not compress that image small enough. Try cropping it or pasting a link.'));
      };
      img.src = typeof reader.result === 'string' ? reader.result : '';
    };
    reader.readAsDataURL(file);
  });
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Sign in to fetch Pinterest link previews or search stock photos.');
  }
  const [token, appCheckHeaders] = await Promise.all([
    user.getIdToken(),
    getAppCheckHeaders(),
  ]);
  return {
    Authorization: `Bearer ${token}`,
    ...appCheckHeaders,
  };
}

export interface PreviewLinkResponse {
  imageUrl: string;
  sourceUrl: string;
  sourceType: 'pinterest' | 'url';
  title?: string;
}

export async function fetchVisionLinkPreview(url: string): Promise<PreviewLinkResponse> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch('/api/vision-preview', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...authHeaders,
    },
    body: JSON.stringify({ url: url.trim() }),
  });
  const payload = (await res.json().catch(() => ({}))) as Partial<PreviewLinkResponse> & { error?: string };
  if (!res.ok || !payload.imageUrl) {
    throw new Error(payload.error || 'Could not load a preview image from that link.');
  }
  return {
    imageUrl: payload.imageUrl,
    sourceUrl: payload.sourceUrl ?? url.trim(),
    sourceType: payload.sourceType === 'pinterest' ? 'pinterest' : 'url',
    ...(payload.title ? { title: payload.title } : {}),
  };
}

export interface StockPhotoResult {
  id: string;
  imageUrl: string;
  thumbUrl: string;
  alt: string;
  attribution: string;
  sourceUrl: string;
  sourceType: 'unsplash' | 'pexels';
}

export interface StockSearchResponse {
  configured: boolean;
  providerUsed: 'unsplash' | 'pexels' | null;
  providers: { unsplash: boolean; pexels: boolean };
  results: StockPhotoResult[];
}

export async function searchVisionStockPhotos(
  queryText: string,
  provider: 'auto' | 'unsplash' | 'pexels' = 'auto',
): Promise<StockSearchResponse> {
  const authHeaders = await getAuthHeaders();
  const params = new URLSearchParams({ q: queryText.trim(), provider });
  const res = await fetch(`/api/vision-search?${params.toString()}`, {
    method: 'GET',
    headers: authHeaders,
  });
  const payload = (await res.json().catch(() => ({}))) as Partial<StockSearchResponse> & { error?: string };
  if (!res.ok) {
    throw new Error(payload.error || 'Could not search stock photos right now.');
  }
  return {
    configured: Boolean(payload.configured),
    providerUsed: payload.providerUsed ?? null,
    providers: payload.providers ?? { unsplash: false, pexels: false },
    results: Array.isArray(payload.results) ? payload.results : [],
  };
}
