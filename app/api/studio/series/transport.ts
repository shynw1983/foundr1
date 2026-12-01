import { createHash, timingSafeEqual } from 'node:crypto';
import sharp from 'sharp';

const MAX_REQUEST_BYTES = 3_900_000;
const MAX_OUTPUT_BYTES = 7_800_000;
export const STUDIO_MAX_IMAGE_BYTES = 2_800_000;
export type StudioEnv = Record<string, string | undefined>;

export function readStudioBase64(value: unknown, maxBytes: number) {
  if (typeof value !== 'string' || !value.length || value.length > Math.ceil(maxBytes / 3) * 4
    || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw new Error('invalid_image');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== value) throw new Error('invalid_image');
  return bytes;
}

export function studioReply(error: string, status: number) {
  return Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });
}

/** Use the existing Studio connection code before reading an uploaded image. */
export function authenticateStudioAi(request: Request, env: StudioEnv): Response | null {
  const token = env.STUDIO_AI_ACCESS_TOKEN;
  if (!token || token.length < 32) return studioReply('ai_not_configured', 503);
  const supplied = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? '';
  const digest = (value: string) => createHash('sha256').update(value).digest();
  if (supplied.length > 256 || !timingSafeEqual(digest(supplied), digest(token))) {
    return studioReply('ai_unauthorized', 401);
  }
  return null;
}

export async function readStudioBytes(response: Pick<Response, 'headers' | 'body'>, maximum: number): Promise<Buffer> {
  if (Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel();
    throw new Error('too_large');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('empty_body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maximum) {
        await reader.cancel();
        throw new Error('too_large');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}

export async function readStudioJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') return studioReply('ai_invalid_input', 415);
  try {
    return JSON.parse((await readStudioBytes(request, MAX_REQUEST_BYTES)).toString('utf8'));
  } catch (error) {
    if (error instanceof Error && error.message === 'too_large') return studioReply('ai_input_large', 413);
    return studioReply('ai_invalid_input', 400);
  }
}

/** Preserve the result pixels and stream the binary body to the Android client. */
export async function studioImageResponse(image: Buffer, headers: Record<string, string>, maxPixels: number): Promise<Response> {
  try {
    const rendered = sharp(image, { limitInputPixels: maxPixels });
    const meta = await rendered.metadata();
    if (meta.format !== 'png' || !meta.width || !meta.height || (meta.pages ?? 1) !== 1) {
      return studioReply('ai_failed', 502);
    }
    await rendered.stats();
    let bytes = image;
    let mime = 'image/png';
    if (bytes.length > MAX_OUTPUT_BYTES) {
      bytes = await rendered.webp({ lossless: true, effort: 4 }).toBuffer();
      mime = 'image/webp';
    }
    if (bytes.length > MAX_OUTPUT_BYTES) return studioReply('ai_output_large', 502);

    let offset = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (offset >= bytes.length) {
          controller.close();
          return;
        }
        const end = Math.min(offset + 65_536, bytes.length);
        controller.enqueue(new Uint8Array(bytes.subarray(offset, end)));
        offset = end;
      },
    });
    return new Response(body, { headers: {
      'Content-Type': mime,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Studio-Image-Width': String(meta.width),
      'X-Studio-Image-Height': String(meta.height),
      ...headers,
    } });
  } catch {
    return studioReply('ai_failed', 502);
  }
}
