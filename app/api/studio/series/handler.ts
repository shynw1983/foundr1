import sharp from 'sharp';
import { placeSeriesForeground } from './foreground-placement.ts';
import { composeSeriesReference, hasBlackSeriesPatch } from './reference-composite.ts';
import { openSeriesFoodReference } from './reference-input.ts';
import { checkNaturalSeriesPlacement } from './natural-placement-check.ts';
import { createNaturalSeriesMarkup, showsNaturalSeriesMarkup } from './natural-placement-markup.ts';
import {
  STUDIO_SERIES_MAX_COMBINED_IMAGE_BYTES,
  STUDIO_SERIES_MAX_REFERENCE_BYTES,
  STUDIO_SERIES_MODELS,
  STUDIO_SERIES_REFERENCE_REVISION,
  STUDIO_SERIES_REVISION,
  STUDIO_SERIES_SIZES,
  studioSeriesPixelRegion,
  validStudioSeriesOptions,
  type StudioSeriesOptions,
} from '../../../../lib/studio-series-policy.ts';
import {
  STUDIO_MAX_IMAGE_BYTES,
  authenticateStudioAi,
  readStudioBase64,
  readStudioBytes,
  readStudioJson,
  studioImageResponse,
  studioReply,
  type StudioEnv,
} from './transport.ts';

type Canvas = { width: number; height: number };
type PixelRegion = NonNullable<ReturnType<typeof studioSeriesPixelRegion>>;

const MAX_PIXELS = 1536 * 1024;
const MAX_PROVIDER_BODY = 9_000_000;
const INPUT_FORMATS = { 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpeg' } as const;
const SEEDREAM_URLS = {
  volcengine: 'https://ark.cn-beijing.volces.com/api/v3/images/generations',
  byteplus: 'https://ark.ap-southeast.bytepluses.com/api/v3/images/generations',
};

function seedreamConfiguration(env: StudioEnv) {
  const region = env.STUDIO_SEEDREAM_55_REGION?.trim();
  const key = env.STUDIO_SEEDREAM_55_API_KEY?.trim();
  const endpoint = env.STUDIO_SEEDREAM_55_ENDPOINT_ID?.trim();
  if ((region !== 'volcengine' && region !== 'byteplus') || !key || !endpoint
    || !/^ep-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(endpoint)) return null;
  return { url: SEEDREAM_URLS[region], key, endpoint };
}

async function readCanvas(bytes: Buffer, formats: readonly string[], { width, height }: Canvas) {
  const image = sharp(bytes, { limitInputPixels: MAX_PIXELS, failOn: 'warning' });
  const meta = await image.metadata();
  if (!meta.format || !formats.includes(meta.format) || meta.width !== width || meta.height !== height
    || (meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1) throw new Error('invalid_image');
  return image.toColourspace('srgb').ensureAlpha().raw().toBuffer();
}

function encodeCanvas(pixels: Uint8Array, canvas: Canvas) {
  return sharp(pixels, { raw: { ...canvas, channels: 4 } }).png().toBuffer();
}

async function createProviderMask(canvas: Canvas, region: PixelRegion) {
  // Transparent pixels are editable on the OpenAI Image API.
  const pixels = Buffer.alloc(canvas.width * canvas.height * 4, 255);
  for (let y = region.top; y < region.bottom; y++) {
    for (let x = region.left; x < region.right; x++) {
      pixels[(y * canvas.width + x) * 4 + 3] = 0;
    }
  }
  return encodeCanvas(pixels, canvas);
}

function blendIngredient(source: Buffer, generated: Buffer, canvas: Canvas, region: PixelRegion) {
  // Feather inward so the locked pixels never participate in the blend.
  const feather = Math.min(8, Math.floor(Math.min(region.right - region.left, region.bottom - region.top) / 4));
  for (let y = region.top; y < region.bottom; y++) {
    for (let x = region.left; x < region.right; x++) {
      const distance = Math.min(x - region.left, region.right - 1 - x, y - region.top, region.bottom - 1 - y);
      const amount = Math.min(1, (distance + 1) / (feather + 1));
      const i = (y * canvas.width + x) * 4;
      const originalAlpha = (1 - amount) * source[i + 3];
      const generatedAlpha = amount * generated[i + 3];
      const alpha = originalAlpha + generatedAlpha;
      if (alpha > 0) {
        for (let channel = i; channel < i + 3; channel++) {
          source[channel] = Math.round((source[channel] * originalAlpha + generated[channel] * generatedAlpha) / alpha);
        }
      }
      source[i + 3] = Math.round(alpha);
    }
  }
  return encodeCanvas(source, canvas);
}

function seriesPrompt(options: StudioSeriesOptions, coordinateRegion: PixelRegion | undefined, hasFoodReference: boolean, hasMarkup: boolean) {
  const description = JSON.stringify(options.description.trim());
  if (options.operation === 'master') return [
    'Create a single realistic food product photograph as the master composition for a series of ingredient variations.',
    'Use the requested framing, container, camera angle, lighting and background. Make the editable food area distinct from the fixed container rim, background and contact shadow.',
    'Follow the specified ingredient, portion and preparation. Avoid introducing extra ingredients, props, labels, text, logos or watermarks.',
    `Master photograph description: ${description}`,
  ].join('\n');
  const vessel = options.naturalPlacement?.vessel;
  const canvas = STUDIO_SERIES_SIZES[options.size];
  return [
    'Make a local ingredient edit to this approved master photograph. Keep the exact original canvas, camera angle, scale, container position, visible rim, background, lighting, and the container’s shadow.',
    ...(hasFoodReference ? [
      'Image 1 is the approved master and the only image to edit. It defines the canvas, camera, lighting, serving vessel, and background.',
      'Image 2 is a real food reference only for the ingredient’s identity and each piece’s actual visible shape, proportions, width, thickness, natural color, and fine material detail. Ignore how the reference is held, grouped, arranged, or lit. Leave out its vessel, background, props, and framing.',
      'Follow the brief for the food’s condition, measured size, arrangement, and plated count or serving amount. Counts per kilogram and weights per piece describe the size or grade, not the plated count. If the brief specifies a piece count, show exactly that many complete pieces even if Image 2 shows a different number.',
      'Place the food directly on the serving surface in Image 1. Match the master’s perspective, foreshortening, and light direction and softness. Render believable support and natural occlusion, with tight contact shadows and softly fading nearby shadows where the food meets or overhangs the surface. Keep the food’s crisp edges and fine surface detail without smoothing its texture or inserting a pasted photo patch.',
      'Keep the entire food silhouette and its shadows inside the allowed area, with a margin of unchanged master surface around the food.',
      'The edit area includes spare space. Do not fill it or change the requested food size to match it. If the brief calls for food over the rim, the food may naturally cover the rim where they overlap; preserve the rest of the rim.',
    ] : []),
    ...(vessel ? [
      `The original vessel occupies x=${Math.round(vessel.bounds.x * canvas.width)} to ${Math.round((vessel.bounds.x + vessel.bounds.width) * canvas.width)}, y=${Math.round(vessel.bounds.y * canvas.height)} to ${Math.round((vessel.bounds.y + vessel.bounds.height) * canvas.height)} in image pixels. Preserve its exact silhouette, camera elevation and rim position wherever the food does not cover it.`,
    ] : []),
    ...(hasMarkup ? [
      'The neon magenta line on the first image is an editing guide. Keep the center of the food on the middle of the guide and align its long axis with the line. If there is an arrow, point the head or tip at the arrowhead. Remove the entire colored guide from the finished photograph.',
    ] : []),
    coordinateRegion && hasMarkup
      ? `Keep the entire food and its new shadow inside x=${coordinateRegion.left} to ${coordinateRegion.right}, y=${coordinateRegion.top} to ${coordinateRegion.bottom} (pixel coordinates from the top-left, right and bottom excluded). Keep the rest of the original photograph, including its background, intact. This rectangle is a limit; do not draw it or fill it with a matte.`
      : coordinateRegion
        ? `Edit only the ingredient rectangle from x=${coordinateRegion.left}, y=${coordinateRegion.top} to x=${coordinateRegion.right}, y=${coordinateRegion.bottom} (right and bottom excluded, coordinates in pixels from the top-left). Keep all pixels outside the rectangle and the full canvas geometry intact. Match the boundary pixels, texture scale, lighting direction and perspective of the master. Keep unchanged food and container details inside the rectangle intact.`
        : 'Use the transparent mask only for the requested ingredient change. Match the boundary pixels, texture scale, lighting direction and perspective of the master. Keep unchanged food and container details within the mask intact.',
    'Show only the specified change. Avoid adding other ingredients, props, logos, text or decoration.',
    `Ingredient replacement description: ${description}`,
  ].join('\n');
}

function seriesForegroundPrompt(options: StudioSeriesOptions) {
  return [
    'Render only the requested food as a realistic, isolated foreground layer on a truly transparent canvas.',
    'Image 1 is the real food reference for the visual appearance of each individual piece: its shape, natural color, surface texture, and visible preparation. Ignore how the pieces are held, grouped, spaced, or overlapped in the reference. Use the serving amount in the brief. The number of pieces in the reference, product grades, and counts per kilogram do not specify a serving count.',
    'If the brief explicitly gives a serving count, render exactly that many whole pieces. Keep each piece distinguishable, with separate contours or staggered visible ends. Avoid merged or extra pieces.',
    'For loose long strips, default to a natural, mostly parallel plated arrangement with a slight stagger, small gaps, and distinct ends on both sides. Keep each strip’s natural curves and irregular edges. Avoid bunching one end and fanning out the other unless the brief expressly requests that arrangement.',
    'Image 2 is a separate reference for camera elevation, perspective, and light direction. Match the master’s viewpoint and any oblique foreshortening, and reproduce the direction and softness of its diffuse light on the food. Show natural surface relief, subtle shading on visible sides and undersides, and soft self-shadow where food pieces overlap. Leave out its vessel, food, surfaces, background, and every other object.',
    'Center the complete silhouette with clear padding. Arrange elongated food roughly left to right for placement by Studio. Preserve the shape, all ends, and visible gaps between food pieces. Studio handles the final placement and size.',
    'The recipe may describe measurements, position, orientation, vessel, or background for the final assembled photograph. Studio applies those directions after rendering; follow only the food identity, serving amount, and preparation here, with camera and lighting from image 2.',
    'Include no dish, packaging, props, tabletop, text, outlines, matte, or checkerboard. Keep intrinsic shading on the food itself. Studio adds the food-to-surface shadow separately; do not render cast, contact, or drop shadows outside the food silhouette. All pixels around the food and in visible gaps must be transparent.',
    `Use this recipe for food identity, quantity, and preparation: ${JSON.stringify(options.description.trim())}`,
  ].join('\n');
}

async function providerError(response: Response) {
  let code: unknown;
  try {
    const detail = JSON.parse((await readStudioBytes(response, 8192)).toString('utf8'));
    code = detail?.error?.code;
  } catch { /* Do not disclose upstream error text. */ }
  if (response.status === 429) return studioReply(code === 'insufficient_quota' ? 'ai_quota' : 'ai_rate_limit', 502);
  if (response.status === 401) return studioReply('ai_provider_key', 502);
  if (response.status === 403 || response.status === 404 || code === 'model_not_found') return studioReply('ai_model_unavailable', 502);
  return studioReply('ai_failed', 502);
}

export async function handleStudioSeries(request: Request, env: StudioEnv = process.env, send: typeof fetch = fetch) {
  const denied = authenticateStudioAi(request, env);
  if (denied) return denied;
  const parsed = await readStudioJson(request);
  if (parsed instanceof Response) return parsed;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return studioReply('ai_invalid_input', 400);
  const { image, mime, referenceImage, referenceMime, reviewDraft, ...options } = parsed as Record<string, unknown>;
  const hasFoodReference = referenceImage !== undefined || referenceMime !== undefined;
  if (!validStudioSeriesOptions(options) || (options.operation === 'master' && (image !== undefined || mime !== undefined || hasFoodReference))
    || (hasFoodReference && (typeof referenceImage !== 'string' || referenceMime !== 'image/jpeg'))
    || (options.operation === 'variant' && options.foregroundPlacement !== undefined && !hasFoodReference)
    || (options.operation === 'variant' && options.naturalPlacement !== undefined && (!hasFoodReference || reviewDraft !== true))
    || (reviewDraft !== undefined && (reviewDraft !== true || options.operation !== 'variant' || !hasFoodReference))) {
    return studioReply('ai_invalid_input', 400);
  }
  const useSeedream = options.model === STUDIO_SERIES_MODELS.seedream;
  const seedream = useSeedream ? seedreamConfiguration(env) : null;
  const key = useSeedream ? seedream?.key : env.OPENAI_API_KEY;
  if (!key) return studioReply(useSeedream ? 'ai_seedream_not_configured' : 'ai_not_configured', 503);

  const canvas = STUDIO_SERIES_SIZES[options.size];
  const foregroundPlacement = options.operation === 'variant' ? options.foregroundPlacement : undefined;
  const naturalPlacement = options.operation === 'variant' ? options.naturalPlacement : undefined;
  const markupPlacement = !useSeedream && naturalPlacement?.direction ? naturalPlacement : undefined;
  let masterPixels: Buffer | undefined;
  let region: PixelRegion | null = null;
  let masterDataUrl: string | undefined;
  let foodReference: Buffer | undefined;

  if (options.operation === 'variant') {
    region = studioSeriesPixelRegion(options.region, options.size);
    if (!region || typeof mime !== 'string' || !Object.hasOwn(INPUT_FORMATS, mime)) return studioReply('ai_invalid_input', 400);
    try {
      const bytes = readStudioBase64(image, STUDIO_MAX_IMAGE_BYTES);
      if (hasFoodReference) {
        foodReference = readStudioBase64(referenceImage, STUDIO_SERIES_MAX_REFERENCE_BYTES);
        if (bytes.length + foodReference.length > STUDIO_SERIES_MAX_COMBINED_IMAGE_BYTES) throw new Error('invalid_image');
        // Decode the pixels as well as the header to reject truncated references.
        await (await openSeriesFoodReference(foodReference)).stats();
      }
      masterPixels = await readCanvas(bytes, [INPUT_FORMATS[mime as keyof typeof INPUT_FORMATS]], canvas);
      if (seedream) masterDataUrl = `data:${mime};base64,${image}`;
    } catch {
      return studioReply('ai_invalid_input', 400);
    }
  }

  const headers = new Headers({ Authorization: `Bearer ${key}` });
  const prompt = foregroundPlacement
    ? seriesForegroundPrompt(options)
    : seriesPrompt(options, seedream || markupPlacement ? region ?? undefined : undefined, hasFoodReference, Boolean(markupPlacement));
  let url: string;
  let body: BodyInit;
  if (seedream) {
    url = seedream.url;
    headers.set('Content-Type', 'application/json');
    const images = masterDataUrl ? [masterDataUrl] : [];
    if (foodReference) images.push(`data:image/jpeg;base64,${referenceImage}`);
    body = JSON.stringify({
      model: seedream.endpoint,
      size: options.size,
      prompt,
      response_format: 'b64_json',
      ...(images.length ? { image: images } : {}),
    });
  } else {
    const params = {
      model: options.model,
      size: options.size,
      quality: options.quality,
      complexity: options.operation === 'variant' ? 'low' : 'medium',
      n: 1,
      output_format: 'png',
      background: foregroundPlacement ? 'transparent' : 'opaque',
      prompt,
    };
    if (masterPixels && region) {
      url = 'https://api.openai.com/v1/images/edits';
      try {
        const [master, guidance] = await Promise.all([
          encodeCanvas(masterPixels, canvas),
          foregroundPlacement ? null : markupPlacement
            ? createNaturalSeriesMarkup(canvas, region, markupPlacement) : createProviderMask(canvas, region),
        ]);
        const form = new FormData();
        for (const [key, value] of Object.entries(params)) form.set(key, String(value));
        const reference = foodReference && new Blob([new Uint8Array(foodReference)], { type: 'image/jpeg' });
        if (foregroundPlacement && reference) form.append('image[]', reference, 'food-reference.jpg');
        form.append(foodReference ? 'image[]' : 'image', new Blob([new Uint8Array(master)], { type: 'image/png' }), 'master.png');
        if (!foregroundPlacement && reference) form.append('image[]', reference, 'food-reference.jpg');
        if (guidance) form.set(markupPlacement ? 'markup' : 'mask',
          new Blob([new Uint8Array(guidance)], { type: 'image/png' }),
          markupPlacement ? 'placement-guide.png' : 'ingredient-mask.png');
        body = form;
      } catch {
        return studioReply('ai_failed', 500);
      }
    } else {
      url = 'https://api.openai.com/v1/images/generations';
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(params);
    }
  }

  try {
    const response = await send(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'error',
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(170_000)]),
    });
    if (!response.ok) return await providerError(response);
    const result = JSON.parse((await readStudioBytes(response, MAX_PROVIDER_BODY)).toString('utf8'));
    if (seedream && (!Array.isArray(result?.data) || result.data.length !== 1 || result.data[0]?.error)) {
      return studioReply('ai_failed', 502);
    }
    const output = readStudioBase64(result?.data?.[0]?.b64_json, MAX_PROVIDER_BODY);
    const pixels = await readCanvas(output, seedream ? Object.values(INPUT_FORMATS) : ['png'], canvas);
    let rendered: Buffer = output;
    let draftReason: string | undefined;
    if (masterPixels && region) {
      if (foodReference) {
        if (!foregroundPlacement && hasBlackSeriesPatch(masterPixels, pixels, canvas, region)) {
          console.warn('[studio-series] reference composite rejected', { reason: 'black_patch', size: options.size, model: options.model });
          return studioReply(naturalPlacement ? 'ai_series_black_patch' : 'ai_series_reference_composite', 422);
        }
        const composite = foregroundPlacement
          ? placeSeriesForeground(masterPixels, canvas, { pixels, ...canvas }, foregroundPlacement, foregroundPlacement.surface)
          : composeSeriesReference(masterPixels, pixels, canvas, region);
        const rejection = 'rejection' in composite ? composite.rejection
          : markupPlacement && showsNaturalSeriesMarkup(masterPixels, pixels, canvas, region, markupPlacement) ? 'guide_visible'
            : naturalPlacement ? checkNaturalSeriesPlacement(masterPixels, Buffer.from(composite.image), canvas, region, naturalPlacement)
              : null;
        if (rejection) {
          console.warn('[studio-series] reference composite rejected', {
            reason: rejection, size: options.size, model: options.model,
            regionWidth: region.right - region.left, regionHeight: region.bottom - region.top,
          });
          if (reviewDraft !== true || rejection === 'invalid_frame' || rejection === 'invalid_input') {
            return studioReply('ai_series_reference_composite', 422);
          }
          if (rejection === 'unreliable_axis') draftReason = 'no_subject';
          else if (rejection === 'source_clip' || rejection === 'canvas_clip') draftReason = 'edit_boundary';
          else draftReason = rejection;
          if (seedream) rendered = await encodeCanvas(pixels, canvas);
        } else if ('image' in composite) rendered = await encodeCanvas(composite.image, canvas);
      } else rendered = await blendIngredient(masterPixels, pixels, canvas, region);
    } else if (seedream) rendered = await encodeCanvas(pixels, canvas);
    return studioImageResponse(rendered, {
      'X-Studio-Series-Revision': foodReference ? STUDIO_SERIES_REFERENCE_REVISION : STUDIO_SERIES_REVISION,
      'X-Studio-AI-Provider': seedream ? 'seedream' : 'openai',
      'X-Studio-AI-Model': options.model,
      'X-Studio-AI-Quality': options.quality,
      'X-Studio-AI-Operation': options.operation,
      ...(draftReason && { 'X-Studio-Series-Draft': draftReason }),
    }, MAX_PIXELS);
  } catch (error) {
    if (error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)) return studioReply('ai_timeout', 504);
    return studioReply(error instanceof Error && error.message === 'too_large' ? 'ai_output_large' : 'ai_failed', 502);
  }
}
