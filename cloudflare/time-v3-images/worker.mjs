import { clockImageCacheControl, clockImageKeyPattern, clockImagePresets } from "./media.mjs";

function errorResponse(message, status, headers = {}) {
  return new Response(message, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

async function serveMaster(bucket, key, method) {
  const object = await (method === "HEAD" ? bucket.head(key) : bucket.get(key));
  if (!object) return errorResponse("Image not found", 404);
  return new Response(method === "HEAD" ? null : object.body, {
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(object.size),
      "Cache-Control": clockImageCacheControl,
      "X-Content-Type-Options": "nosniff",
      ETag: object.httpEtag,
    },
  });
}

export default {
  async fetch(request, env) {
    const { method } = request;
    if (method !== "GET" && method !== "HEAD") {
      return errorResponse("Method not allowed", 405, { Allow: "GET, HEAD" });
    }
    const url = new URL(request.url);
    const [, route, variant, ...parts] = url.pathname.split("/");
    const key = parts.join("/");

    // The bucket is dedicated to published clock PNGs. Keep private uploads
    // and attachments in a separate bucket.
    if (route !== "images" || !clockImageKeyPattern.test(key)) {
      return errorResponse("Image not found", 404);
    }
    if (variant === "original") return serveMaster(env.CLOCK_BUCKET, key, method);
    if (!Object.hasOwn(clockImagePresets, variant)) return errorResponse("Unknown image size", 404);
    const box = clockImagePresets[variant];

    // For the intended 3240 × 2160 export, the UHD view can serve the master.
    if (variant === "uhd") {
      const master = await env.CLOCK_BUCKET.head(key);
      if (!master) return errorResponse("Image not found", 404);
      const width = Number(master.customMetadata?.width);
      const height = Number(master.customMetadata?.height);
      // A source already inside this box needs no resize or re-encode.
      if (width > 0 && height > 0 && width <= box.width && height <= box.height) return serveMaster(env.CLOCK_BUCKET, key, method);
    }

    const source = new URL(`/images/original/${key}`, url);
    const transformed = await fetch(source, {
      headers: { Accept: "image/png" },
      cf: { image: { ...box, fit: "scale-down", format: "png-force", background: "rgba(0,0,0,0)" } },
    });
    const resizeStatus = transformed.headers.get("Cf-Resized");
    const contentType = transformed.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase();
    if (!transformed.ok || !resizeStatus || /\berr=/u.test(resizeStatus) || contentType !== "image/png") {
      await transformed.body?.cancel();
      return errorResponse("Clock PNG transformation unavailable", transformed.status === 404 ? 404 : 502);
    }

    const headers = new Headers(transformed.headers);
    headers.set("Cache-Control", clockImageCacheControl);
    headers.set("X-Content-Type-Options", "nosniff");
    if (method === "HEAD") await transformed.body?.cancel();
    return new Response(method === "HEAD" ? null : transformed.body, { headers });
  },
};
