"use client";

import NextImage, { type ImageProps, type StaticImageData } from "next/image";

/**
 * OptimisedImage — issue #1714.
 *
 * Thin wrapper around `next/image` that always lazy-loads with a blurred
 * placeholder and requires explicit `width`/`height` (or `fill` inside a
 * fixed-size parent) so the browser reserves the box before the image arrives
 * (no layout shift).
 *
 *  - Static imports (`import banner from "./banner.jpg"`): Next.js generates a
 *    low-quality `blurDataURL` at build time; it is used automatically.
 *  - Dynamic images (`variant="avatar"`): an ArenaX silhouette placeholder is
 *    shown until the real avatar has loaded.
 *  - Other dynamic images: a neutral blurred tile is shown until loaded, or
 *    pass your own `blurDataURL`.
 */

export type OptimisedImageVariant = "default" | "avatar";

type BaseProps = Omit<ImageProps, "width" | "height" | "placeholder" | "fill"> & {
  variant?: OptimisedImageVariant;
};

/**
 * Either explicit intrinsic `width`/`height` (preferred — reserves the aspect
 * ratio), or `fill` inside a parent that already has a fixed size.
 */
export type OptimisedImageProps = BaseProps &
  (
    | { width: number; height: number; fill?: never }
    | { fill: true; width?: never; height?: never }
  );

const svgDataUrl = (svg: string) =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

/** Branded ArenaX silhouette shown while dynamic avatars load. */
export const AVATAR_SILHOUETTE_DATA_URL = svgDataUrl(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#3b82f6"/><stop offset="1" stop-color="#7c3aed"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="32" cy="25" r="11" fill="#ffffff" fill-opacity="0.55"/><path d="M12 60c2-12 10-19 20-19s18 7 20 19z" fill="#ffffff" fill-opacity="0.55"/></svg>`,
);

/** Neutral low-quality tile used for dynamic non-avatar images. */
export const DEFAULT_BLUR_DATA_URL = svgDataUrl(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 5"><filter id="b"><feGaussianBlur stdDeviation="1"/></filter><rect width="8" height="5" fill="#1f2937"/><rect x="1" y="1" width="6" height="3" fill="#374151" filter="url(#b)"/></svg>`,
);

function isStatic(src: ImageProps["src"]): src is StaticImageData {
  return typeof src === "object" && src !== null && "src" in src;
}

/** blob:/data:/relative sources cannot go through the custom CDN loader. */
function needsUnoptimized(src: ImageProps["src"]): boolean {
  return typeof src === "string" && !/^https?:\/\//i.test(src) && !src.startsWith("/");
}

export function OptimisedImage({
  src,
  width,
  height,
  fill,
  variant = "default",
  blurDataURL,
  priority,
  loading,
  unoptimized,
  style,
  ...rest
}: OptimisedImageProps) {
  const staticBlur = isStatic(src) ? src.blurDataURL : undefined;
  const placeholderUrl =
    blurDataURL ??
    staticBlur ??
    (variant === "avatar" ? AVATAR_SILHOUETTE_DATA_URL : DEFAULT_BLUR_DATA_URL);

  return (
    <NextImage
      {...rest}
      src={src}
      width={width}
      height={height}
      fill={fill}
      priority={priority}
      loading={priority ? undefined : (loading ?? "lazy")}
      placeholder="blur"
      blurDataURL={placeholderUrl}
      unoptimized={unoptimized ?? needsUnoptimized(src)}
      style={{ backgroundSize: "cover", ...style }}
    />
  );
}

export default OptimisedImage;
