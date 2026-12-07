/**
 * Blueprint drawings tinted into plain images. The drawings carry their lines in the alpha channel; `tinted` paints
 * them one colour on a canvas (and fades the edges with a radial gradient), then hands back an object URL. Callers
 * show the result as an ordinary `<img>`, so nothing animates under a CSS mask: Safari repaints masked layers every
 * frame of a fade (the whole screen flickers), Chrome shows the bare layer until a mask image decodes, and Safari
 * has no luminance masks at all. Results are cached per drawing, colour and fade.
 */
const cache = new Map<string, Promise<string>>();

export interface TintOptions {
  /** Any canvas colour; its alpha multiplies the lines' alpha. */
  color: string;
  /** Fade the edges: an elliptical gradient, opaque inside `inner`, gone by `outer` (fractions of the half-size). */
  fade?: { cx: number; cy: number; inner: number; outer: number };
}

export function tinted(src: string, opts: TintOptions): Promise<string> {
  const key = `${src}|${opts.color}|${opts.fade ? Object.values(opts.fade).join(",") : ""}`;
  let job = cache.get(key);
  if (!job) {
    job = paint(src, opts);
    job.catch(() => cache.delete(key)); // a failed load may succeed next time
    cache.set(key, job);
  }
  return job;
}

async function paint(src: string, { color, fade }: TintOptions): Promise<string> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no 2D canvas");
  ctx.drawImage(img, 0, 0);
  // Keep the lines' shape, take the colour.
  ctx.globalCompositeOperation = "source-in";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, w, h);
  if (fade) {
    // An ellipse: scale a circular gradient to the drawing's aspect.
    ctx.globalCompositeOperation = "destination-in";
    ctx.save();
    ctx.translate(w * fade.cx, h * fade.cy);
    ctx.scale(w / 2, h / 2);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, "#000");
    g.addColorStop(fade.inner, "#000");
    g.addColorStop(fade.outer, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.fillRect(-2, -2, 4, 4);
    ctx.restore();
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new Error("canvas export failed");
  return URL.createObjectURL(blob);
}
