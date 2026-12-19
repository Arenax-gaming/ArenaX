/**
 * Dependency-free QR code decoder (#1670 – Stellar address QR scanning).
 *
 * Decoding strategy:
 *  1. Preferred path (see `lib/qr/scanner.ts`): the browser-native
 *     `BarcodeDetector` API, which performs full error correction.
 *  2. Fallback path (this module): a lightweight pure-TypeScript pipeline that
 *     detects the three finder patterns, samples the symbol through a
 *     perspective transform, reads/unmasks the codewords and parses the data
 *     segments without applying Reed–Solomon correction. This reliably decodes
 *     clean captures (QR shown on another screen — the dominant wallet-address
 *     use case) and deliberately returns `null` for anything it cannot parse
 *     confidently, so the caller can keep scanning or fall back to manual entry.
 *
 * The module is intentionally side-effect free and framework agnostic so it can
 * be unit-tested with synthetic matrices and reused by any scanner surface.
 */

export interface QrImageInput {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface FinderCandidate {
  cx: number;
  cy: number;
  module: number;
}

interface FinderCluster {
  x: number;
  y: number;
  module: number;
  votes: number;
}

interface Orientation {
  tl: Point;
  tr: Point;
  bl: Point;
  module: number;
}

interface PerspectiveTransform {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  g: number;
  h: number;
}

interface FormatInfo {
  mask: number;
  ecLevel: "L" | "M" | "Q" | "H";
}

const MAX_VERSION = 40;

// ─── Public entry point ───────────────────────────────────────────────────────

/** Attempts to decode the text payload of a QR symbol in an RGBA image. */
export function decodeQrImage(image: QrImageInput): string | null {
  const { width: w, height: h, data } = image;
  if (!w || !h || data.length < w * h * 4) return null;

  const gray = toGrayscale(data, w, h);
  const bits = binarize(gray, w, h);

  const candidates = [
    ...collectPatternCandidates(bits, w, h, "row"),
    ...collectPatternCandidates(bits, w, h, "col"),
  ];
  const clusters = clusterCandidates(candidates);
  const orientation = pickOrientation(clusters);
  if (!orientation) return null;

  // Camera frames are never mirrored by drawImage, but sampling attempts are
  // cheap: retry with the two remaining axes swapped if the primary reading
  // fails to parse.
  const mirrored: Orientation = {
    tl: orientation.tl,
    tr: orientation.bl,
    bl: orientation.tr,
    module: orientation.module,
  };

  return (
    attemptDecode(bits, w, h, orientation) ?? attemptDecode(bits, w, h, mirrored)
  );
}

// ─── Grayscale + adaptive binarization ───────────────────────────────────────

function toGrayscale(
  data: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
): Uint8Array {
  const gray = new Uint8Array(w * h);
  for (let p = 0, o = 0; p < w * h; p++, o += 4) {
    // ITU-R BT.601 luma, sufficient for black/white QR symbols.
    gray[p] = (data[o] * 299 + data[o + 1] * 587 + data[o + 2] * 114) / 1000;
  }
  return gray;
}

/**
 * Bradley-style adaptive threshold using an integral image, so partial
 * lighting gradients in camera previews do not wipe out the symbol.
 */
function binarize(gray: Uint8Array, w: number, h: number): Uint8Array {
  const sums = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    for (let x = 0; x < w; x++) {
      rowSum += gray[y * w + x];
      sums[(y + 1) * (w + 1) + (x + 1)] =
        sums[y * (w + 1) + (x + 1)] + rowSum;
    }
  }

  const bits = new Uint8Array(w * h);
  const window = Math.min(
    63,
    Math.max(3, Math.floor(Math.min(w, h) / 12) | 1),
  );
  const half = window >> 1;

  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - half);
    const y1 = Math.min(h - 1, y + half);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - half);
      const x1 = Math.min(w - 1, x + half);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum =
        sums[(y1 + 1) * (w + 1) + (x1 + 1)] -
        sums[y0 * (w + 1) + (x1 + 1)] -
        sums[(y1 + 1) * (w + 1) + x0] +
        sums[y0 * (w + 1) + x0];
      const mean = sum / area;
      bits[y * w + x] = gray[y * w + x] < mean * 0.85 ? 1 : 0;
    }
  }
  return bits;
}

// ─── Finder pattern detection ─────────────────────────────────────────────────

/** Scans rows (or columns) for 1:1:3:1:1 finder-pattern run sequences. */
function collectPatternCandidates(
  bits: Uint8Array,
  w: number,
  h: number,
  axis: "row" | "col",
): FinderCandidate[] {
  const out: FinderCandidate[] = [];
  const lineCount = axis === "row" ? h : w;
  const lineLength = axis === "row" ? w : h;
  const isDark = (line: number, idx: number) =>
    axis === "row"
      ? bits[line * w + idx] === 1
      : bits[idx * w + line] === 1;

  for (let line = 0; line < lineCount; line++) {
    // Build alternating runs for this scan line.
    const runs: Array<{ dark: boolean; start: number; end: number }> = [];
    let idx = 0;
    while (idx < lineLength) {
      const dark = isDark(line, idx);
      let end = idx;
      while (end < lineLength && isDark(line, end) === dark) end++;
      runs.push({ dark, start: idx, end });
      idx = end;
    }

    for (let j = 0; j + 4 < runs.length; j++) {
      const [r0, r1, r2, r3, r4] = [
        runs[j],
        runs[j + 1],
        runs[j + 2],
        runs[j + 3],
        runs[j + 4],
      ];
      if (!r0.dark || r1.dark || !r2.dark || r3.dark || !r4.dark) continue;

      const w0 = r0.end - r0.start;
      const w1 = r1.end - r1.start;
      const w2 = r2.end - r2.start;
      const w3 = r3.end - r3.start;
      const w4 = r4.end - r4.start;
      const m = w2 / 3;
      if (m <= 0) continue;

      const tol = Math.max(0.9, m * 0.8);
      if (
        Math.abs(w0 - m) > tol ||
        Math.abs(w1 - m) > tol ||
        Math.abs(w3 - m) > tol ||
        Math.abs(w4 - m) > tol ||
        Math.abs(w2 - 3 * m) > tol * 2
      ) {
        continue;
      }

      const center = (r2.start + r2.end) / 2;
      out.push(
        axis === "row"
          ? { cx: center, cy: line, module: m }
          : { cx: line, cy: center, module: m },
      );
    }
  }
  return out;
}

/** Merges row/column candidates into confirmed finder-pattern clusters. */
function clusterCandidates(candidates: FinderCandidate[]): FinderCluster[] {
  interface MutableCluster extends FinderCluster {
    sx: number;
    sy: number;
    sm: number;
  }
  const clusters: MutableCluster[] = [];

  for (const cand of candidates) {
    const radius = Math.max(3, cand.module * 1.75);
    let target: MutableCluster | undefined;
    for (const cl of clusters) {
      if (Math.hypot(cl.x - cand.cx, cl.y - cand.cy) <= radius) {
        target = cl;
        break;
      }
    }
    if (target) {
      target.sx += cand.cx;
      target.sy += cand.cy;
      target.sm += cand.module;
      target.votes += 1;
      target.x = target.sx / target.votes;
      target.y = target.sy / target.votes;
      target.module = target.sm / target.votes;
    } else {
      clusters.push({
        sx: cand.cx,
        sy: cand.cy,
        sm: cand.module,
        votes: 1,
        x: cand.cx,
        y: cand.cy,
        module: cand.module,
      });
    }
  }

  return clusters
    .filter((cl) => cl.votes >= 3)
    .sort((a, b) => b.votes - a.votes)
    .slice(0, 6);
}

/**
 * Chooses the finder-pattern triple and labels it top-left / top-right /
 * bottom-left. The top-left finder is the vertex opposite the longest side of
 * the finder triangle; the remaining two are classified by which direction
 * from the top-left point they dominate.
 */
function pickOrientation(clusters: FinderCluster[]): Orientation | null {
  if (clusters.length < 3) return null;

  let best: { o: Orientation; score: number } | null = null;

  for (let i = 0; i < clusters.length && i < 5; i++) {
    for (let j = i + 1; j < clusters.length && j < 5; j++) {
      for (let k = j + 1; k < clusters.length && k < 5; k++) {
        const pts = [clusters[i], clusters[j], clusters[k]];
        const dists = [
          { pair: [0, 1], d: distance(pts[0], pts[1]) },
          { pair: [0, 2], d: distance(pts[0], pts[2]) },
          { pair: [1, 2], d: distance(pts[1], pts[2]) },
        ].sort((a, b) => a.d - b.d);
        const diagonal = dists[2];
        const tlIndex = ([0, 1, 2] as const).find(
          (idx) => !diagonal.pair.includes(idx),
        );
        if (tlIndex === undefined) continue;

        const tl = pts[tlIndex];
        const others = ([0, 1, 2] as const).filter((idx) => idx !== tlIndex);
        const sideA = distance(pts[tlIndex], pts[others[0]]);
        const sideB = distance(pts[tlIndex], pts[others[1]]);
        if (sideA <= 0 || sideB <= 0) continue;

        // The two legs must be roughly equal and the diagonal roughly √2 legs.
        const legRatio = Math.abs(sideA - sideB) / (sideA + sideB);
        const legMean = (sideA + sideB) / 2;
        const diagRatio = diagonal.d / legMean;
        if (legRatio > 0.2 || diagRatio < 0.9 || diagRatio > 2.2) continue;

        const module = (pts[0].module + pts[1].module + pts[2].module) / 3;
        if (!(module > 0)) continue;

        // Horizontal-dominant neighbour from the top-left point is the
        // top-right finder; the vertical-dominant one is bottom-left.
        const dominance = (p: FinderCluster) =>
          Math.abs(p.x - tl.x) / (Math.abs(p.x - tl.x) + Math.abs(p.y - tl.y) + 1);
        const [first, second] = [pts[others[0]], pts[others[1]]];
        const horizontalFirst = dominance(first) >= dominance(second);

        const score =
          legRatio +
          Math.abs(diagRatio - Math.SQRT2) +
          30 / (pts[0].votes + pts[1].votes + pts[2].votes);
        if (!best || score < best.score) {
          best = {
            score,
            o: {
              tl: { x: tl.x, y: tl.y },
              tr: horizontalFirst ? first : second,
              bl: horizontalFirst ? second : first,
              module,
            },
          };
        }
      }
    }
  }
  return best ? best.o : null;
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

// ─── Perspective sampling ──────────────────────────────────────────────────────

/**
 * Solves the 8-parameter homography mapping module coordinates (finder
 * centers at (3.5, 3.5), (N-3.5, 3.5), (3.5, N-3.5), (N-3.5, N-3.5)) onto the
 * detected pixel positions. The bottom-right pixel position is approximated by
 * the parallelogram completion of the three finder centers, which is accurate
 * for the small versions used by wallet-address symbols.
 */
function buildTransform(o: Orientation, modules: number): PerspectiveTransform | null {
  const modulePoints: Point[] = [
    { x: 3.5, y: 3.5 },
    { x: modules - 3.5, y: 3.5 },
    { x: 3.5, y: modules - 3.5 },
    { x: modules - 3.5, y: modules - 3.5 },
  ];
  const pixelPoints: Point[] = [
    o.tl,
    o.tr,
    o.bl,
    {
      x: o.tr.x + o.bl.x - o.tl.x,
      y: o.tr.y + o.bl.y - o.tl.y,
    },
  ];

  const rows: number[][] = [];
  const rhs: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = modulePoints[i];
    const px = pixelPoints[i].x;
    const py = pixelPoints[i].y;
    rows.push([x, y, 1, 0, 0, 0, -px * x, -px * y]);
    rhs.push(px);
    rows.push([0, 0, 0, x, y, 1, -py * x, -py * y]);
    rhs.push(py);
  }

  const coeffs = solveLinearSystem(rows, rhs);
  if (!coeffs) return null;
  return {
    a: coeffs[0],
    b: coeffs[1],
    c: coeffs[2],
    d: coeffs[3],
    e: coeffs[4],
    f: coeffs[5],
    g: coeffs[6],
    h: coeffs[7],
  };
}

function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length;
  const a = matrix.map((row, r) => [...row, rhs[r]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    }
    if (Math.abs(a[pivot][col]) < 1e-9) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];

    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = a[r][col] / a[col][col];
      for (let c = col; c <= n; c++) a[r][c] -= factor * a[col][c];
    }
  }

  const out = new Array<number>(n);
  for (let r = 0; r < n; r++) out[r] = a[r][n] / a[r][r];
  return out;
}

function transformPoint(t: PerspectiveTransform, mx: number, my: number): Point {
  const denom = t.g * mx + t.h * my + 1;
  return {
    x: (t.a * mx + t.b * my + t.c) / denom,
    y: (t.d * mx + t.e * my + t.f) / denom,
  };
}

function sampleMatrix(
  bits: Uint8Array,
  w: number,
  h: number,
  t: PerspectiveTransform,
  modules: number,
): Uint8Array {
  const matrix = new Uint8Array(modules * modules);
  for (let y = 0; y < modules; y++) {
    for (let x = 0; x < modules; x++) {
      const p = transformPoint(t, x + 0.5, y + 0.5);
      const px = Math.round(p.x);
      const py = Math.round(p.y);
      matrix[y * modules + x] =
        px >= 0 && px < w && py >= 0 && py < h && bits[py * w + px] === 1
          ? 1
          : 0;
    }
  }
  return matrix;
}

// ─── Format information ────────────────────────────────────────────────────────

const FORMAT_XOR_MASK = 0x5412;
const FORMAT_BCH_POLY = 0x537;
// Error-correction level indicator bits encoded in the format information.
const EC_LEVEL_BITS: Record<"L" | "M" | "Q" | "H", number> = {
  L: 1,
  M: 0,
  Q: 3,
  H: 2,
};

function expectedFormatBits(level: "L" | "M" | "Q" | "H", mask: number): number {
  const data = (EC_LEVEL_BITS[level] << 3) | mask;
  let v = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (((v >>> (i + 10)) & 1) !== 0) v ^= FORMAT_BCH_POLY << i;
  }
  return (((data << 10) | (v & 0x3ff)) ^ FORMAT_XOR_MASK) & 0x7fff;
}

function reverseBits15(value: number): number {
  let out = 0;
  for (let i = 0; i < 15; i++) {
    out = (out << 1) | ((value >> i) & 1);
  }
  return out;
}

function popCount15(value: number): number {
  let count = 0;
  let v = value & 0x7fff;
  while (v) {
    v &= v - 1;
    count++;
  }
  return count;
}

/**
 * Reads both format-information copies and matches them against every legal
 * (level, mask) pair. Bit-order mistakes in the copy placements are tolerated
 * by also testing the reversed observation, so a wrong assumption degrades to
 * a rejected decode instead of a silently wrong mask.
 */
function readFormatInfo(matrix: Uint8Array, modules: number): FormatInfo | null {
  const seq1: Array<[number, number]> = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  const n = modules;
  const seq2: Array<[number, number]> = [
    [8, n - 1], [8, n - 2], [8, n - 3], [8, n - 4], [8, n - 5], [8, n - 6], [8, n - 7],
    [n - 8, 8], [n - 7, 8], [n - 6, 8], [n - 5, 8], [n - 4, 8], [n - 3, 8], [n - 2, 8], [n - 1, 8],
  ];

  const readSeq = (seq: Array<[number, number]>): number => {
    let value = 0;
    for (const [x, y] of seq) {
      value = (value << 1) | (matrix[y * modules + x] ? 1 : 0);
    }
    return value & 0x7fff;
  };

  const obs1 = readSeq(seq1);
  const obs2 = readSeq(seq2);
  const observations = [
    obs1,
    reverseBits15(obs1),
    obs2,
    reverseBits15(obs2),
  ];

  let best: { info: FormatInfo; distance: number } | null = null;
  const levels: Array<"L" | "M" | "Q" | "H"> = ["L", "M", "Q", "H"];
  for (const level of levels) {
    for (let mask = 0; mask < 8; mask++) {
      const expected = expectedFormatBits(level, mask);
      let distance = 15;
      for (const obs of observations) {
        distance = Math.min(distance, popCount15(obs ^ expected));
      }
      if (distance === 0) return { mask, ecLevel: level };
      if (!best || distance < best.distance) {
        best = { info: { mask, ecLevel: level }, distance };
      }
    }
  }
  return best && best.distance <= 3 ? best.info : null;
}

// ─── Function patterns + codeword bit stream ──────────────────────────────────

/**
 * Alignment-pattern centre coordinates per version (ISO/IEC 18004 Annex E).
 * Index 0 corresponds to version 1.
 */
const ALIGNMENT_COORDINATES: number[][] = [
  [6],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

/** Marks every module that is part of a function pattern (non-data). */
function buildFunctionMask(modules: number, version: number): Uint8Array {
  const n = modules;
  const mask = new Uint8Array(n * n);
  const mark = (x: number, y: number) => {
    if (x >= 0 && x < n && y >= 0 && y < n) mask[y * n + x] = 1;
  };

  // Finder patterns + separators + surrounding format-information areas (9×9
  // regions anchored at each of the three corners).
  for (let x = 0; x <= 8; x++) {
    for (let y = 0; y <= 8; y++) mark(x, y);
  }
  for (let x = n - 8; x < n; x++) {
    for (let y = 0; y <= 8; y++) mark(x, y);
  }
  for (let x = 0; x <= 8; x++) {
    for (let y = n - 8; y < n; y++) mark(x, y);
  }

  // Timing patterns.
  for (let x = 8; x < n - 8; x++) mark(x, 6);
  for (let y = 8; y < n - 8; y++) mark(6, y);

  // Alignment patterns (5×5 around each centre). Centres that overlap finder
  // regions are re-marked harmlessly.
  if (version >= 2) {
    const coords = ALIGNMENT_COORDINATES[version - 1] ?? [6];
    for (const cy of coords) {
      for (const cx of coords) {
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) mark(cx + dx, cy + dy);
        }
      }
    }
  }

  // Dark module.
  mark(8, 4 * version + 9);

  // Version information blocks (version ≥ 7 only).
  if (version >= 7) {
    for (let y = 0; y <= 5; y++) {
      for (let x = n - 11; x <= n - 9; x++) mark(x, y);
      for (let x2 = 0; x2 <= 5; x2++) mark(x2, n - 11 + y);
    }
  }

  return mask;
}

function isMaskedBit(x: number, y: number, maskId: number): boolean {
  // Formulas follow ISO/IEC 18004 §8.8.1 with i = row (y) and j = column (x).
  switch (maskId) {
    case 0:
      return (y + x) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (y + x) % 3 === 0;
    case 4:
      return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5:
      return ((y * x) % 2) + ((y * x) % 3) === 0;
    case 6:
      return (((y * x) % 2) + ((y * x) % 3)) % 2 === 0;
    default:
      return (((y + x) % 2) + ((y * x) % 3)) % 2 === 0;
  }
}

/** Reads the codeword bit stream (zigzag order), unmasking data modules. */
function readCodewords(
  matrix: Uint8Array,
  modules: number,
  maskId: number,
  functionMask: Uint8Array,
): Uint8Array {
  const n = modules;
  const total = (n * n) >> 3;
  const bytes = new Uint8Array(total);
  let byteOffset = 0;
  let bitOffset = 7;
  let readingUp = true;

  for (let right = n - 1; right > 0; right -= 2) {
    let col = right;
    if (col === 6) col = 5; // Skip the vertical timing column.
    for (let vert = 0; vert < n; vert++) {
      const y = readingUp ? n - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const x = col - j;
        if (functionMask[y * n + x]) continue;
        let bit = matrix[y * n + x];
        if (isMaskedBit(x, y, maskId)) bit ^= 1;
        if (bit) bytes[byteOffset] |= 1 << bitOffset;
        if (--bitOffset < 0) {
          bitOffset = 7;
          byteOffset++;
          if (byteOffset >= total) return bytes;
        }
      }
    }
    readingUp = !readingUp;
  }
  return bytes;
}

// ─── Segment parsing ───────────────────────────────────────────────────────────

const ALPHANUMERIC_CHARSET =
  "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:";

class BitReader {
  private bitPos = 0;

  constructor(private readonly bytes: Uint8Array) {}

  read(count: number): number | null {
    let value = 0;
    for (let i = 0; i < count; i++) {
      const byteIndex = this.bitPos >> 3;
      if (byteIndex >= this.bytes.length) return null;
      const bit = (this.bytes[byteIndex] >> (7 - (this.bitPos & 7))) & 1;
      value = (value << 1) | bit;
      this.bitPos++;
    }
    return value;
  }
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== "undefined") {
    return new TextDecoder("utf-8").decode(bytes);
  }
  // Minimal UTF-8 fallback for environments without TextDecoder.
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b < 0x80) {
      out += String.fromCharCode(b);
      i += 1;
    } else if (b < 0xe0) {
      out += String.fromCharCode(((b & 0x1f) << 6) | ((bytes[i + 1] ?? 0) & 0x3f));
      i += 2;
    } else if (b < 0xf0) {
      out += String.fromCharCode(
        ((b & 0x0f) << 12) | (((bytes[i + 1] ?? 0) & 0x3f) << 6) | ((bytes[i + 2] ?? 0) & 0x3f),
      );
      i += 3;
    } else {
      const cp =
        ((b & 0x07) << 18) |
        (((bytes[i + 1] ?? 0) & 0x3f) << 12) |
        (((bytes[i + 2] ?? 0) & 0x3f) << 6) |
        ((bytes[i + 3] ?? 0) & 0x3f);
      out += String.fromCodePoint(cp);
      i += 4;
    }
  }
  return out;
}

function charCountBits(mode: number, version: number): number {
  if (version < 10) {
    return mode === 1 ? 10 : mode === 2 ? 9 : 8;
  }
  return mode === 1 ? 12 : mode === 2 ? 11 : 16;
}

/**
 * Parses the decoded bit stream into text. Only the segments that can appear
 * in a wallet-address payload are supported (numeric, alphanumeric, byte and
 * ECI); unsupported segment types abort the decode.
 */
function parseDecodedText(codewords: Uint8Array, version: number): string | null {
  const reader = new BitReader(codewords);
  let text = "";

  for (let segment = 0; segment < 32; segment++) {
    const mode = reader.read(4);
    if (mode === null) break; // Capacity exhausted without a terminator.
    if (mode === 0) break; // Terminator.
    if (mode === 7) {
      // ECI assignment — carries no payload for our use case.
      if (reader.read(8) === null) return null;
      continue;
    }
    if (mode !== 1 && mode !== 2 && mode !== 4) return null;

    const countBits = charCountBits(mode, version);
    const count = reader.read(countBits);
    if (count === null || count === 0) return null;

    if (mode === 4) {
      const payload = new Uint8Array(count);
      for (let i = 0; i < count; i++) {
        const byte = reader.read(8);
        if (byte === null) return null;
        payload[i] = byte;
      }
      text += decodeUtf8(payload);
      continue;
    }

    if (mode === 2) {
      let remaining = count;
      while (remaining >= 2) {
        const pair = reader.read(11);
        if (pair === null) return null;
        const hi = Math.floor(pair / 45);
        const lo = pair % 45;
        text += ALPHANUMERIC_CHARSET[hi] + ALPHANUMERIC_CHARSET[lo];
        remaining -= 2;
      }
      if (remaining === 1) {
        const single = reader.read(6);
        if (single === null) return null;
        text += ALPHANUMERIC_CHARSET[single];
      }
      continue;
    }

    // Numeric mode.
    let remaining = count;
    while (remaining >= 3) {
      const group = reader.read(10);
      if (group === null) return null;
      text += String(group).padStart(3, "0");
      remaining -= 3;
    }
    if (remaining === 2) {
      const group = reader.read(7);
      if (group === null) return null;
      text += String(group).padStart(2, "0");
    } else if (remaining === 1) {
      const group = reader.read(4);
      if (group === null) return null;
      text += String(group);
    }
  }

  return text.length > 0 ? text : null;
}

// ─── Decode orchestration ──────────────────────────────────────────────────────

function attemptDecode(
  bits: Uint8Array,
  w: number,
  h: number,
  orientation: Orientation,
): string | null {
  const module = orientation.module;
  const spanTr =
    Math.hypot(orientation.tr.x - orientation.tl.x, orientation.tr.y - orientation.tl.y) / module + 7;
  const spanBl =
    Math.hypot(orientation.bl.x - orientation.tl.x, orientation.bl.y - orientation.tl.y) / module + 7;
  const estimatedModules = (spanTr + spanBl) / 2;
  const estimatedVersion = Math.round((estimatedModules - 17) / 4);

  const versions: number[] = [];
  for (const delta of [0, -1, 1, -2, 2]) {
    const v = estimatedVersion + delta;
    if (v >= 1 && v <= MAX_VERSION && !versions.includes(v)) versions.push(v);
  }

  for (const version of versions) {
    const modules = 17 + 4 * version;
    const transform = buildTransform(orientation, modules);
    if (!transform) continue;

    const matrix = sampleMatrix(bits, w, h, transform, modules);
    const format = readFormatInfo(matrix, modules);
    if (!format) continue;

    const functionMask = buildFunctionMask(modules, version);
    const codewords = readCodewords(matrix, modules, format.mask, functionMask);
    const text = parseDecodedText(codewords, version);
    if (text) return text;
  }
  return null;
}
