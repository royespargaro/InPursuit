/**
 * Lightweight synchronous probe for WebGL support so non-WebGL environments
 * fall back straight to the 2D canvas without downloading the Three.js chunk.
 */
let cachedWebGLSupport: boolean | null = null;

export function detectWebGLSupport(): boolean {
  if (typeof document === 'undefined') return false;
  if (cachedWebGLSupport !== null) return cachedWebGLSupport;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      (canvas.getContext('webgl2') as WebGL2RenderingContext | null) ||
      (canvas.getContext('webgl') as WebGLRenderingContext | null);
    if (!gl) {
      cachedWebGLSupport = false;
      return false;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    cachedWebGLSupport = true;
    return true;
  } catch {
    cachedWebGLSupport = false;
    return false;
  }
}
