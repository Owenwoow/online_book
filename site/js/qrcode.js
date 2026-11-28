// Pure-JS ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level L, Versions 1..14)
// Generates crisp standalone SVG completely offline with zero third-party requests.

// GF(256) tables with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecCount) {
  let poly = [1];
  for (let i = 0; i < ecCount; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return res;
}

// Version table for EC Level L (versions 1..14)
// [totalCodewords, ecPerBlock, [[numBlocks, dataCodewordsPerBlock], ...], alignmentPositions]
const VERSION_L = [
  null,
  [26, 7, [[1, 19]], []],
  [44, 10, [[1, 34]], [6, 18]],
  [70, 15, [[1, 55]], [6, 22]],
  [100, 20, [[1, 80]], [6, 26]],
  [134, 26, [[1, 108]], [6, 30]],
  [172, 18, [[2, 68]], [6, 34]],
  [196, 20, [[2, 78]], [6, 22, 38]],
  [242, 24, [[2, 97]], [6, 24, 42]],
  [292, 30, [[2, 116]], [6, 26, 46]],
  [346, 18, [[2, 68], [2, 69]], [6, 28, 50]],
  [404, 20, [[4, 81]], [6, 30, 54]],
  [466, 24, [[2, 92], [2, 93]], [6, 32, 58]],
  [532, 26, [[4, 107]], [6, 34, 62]],
  [581, 30, [[3, 115], [1, 116]], [6, 26, 46, 66]],
];

function getVersionForBytes(byteLen) {
  for (let v = 1; v < VERSION_L.length; v++) {
    const [, , blocks] = VERSION_L[v];
    const totalData = blocks.reduce((acc, [n, d]) => acc + n * d, 0);
    const charCountBits = v <= 9 ? 8 : 16;
    const overheadBits = 4 + charCountBits;
    const capacityBytes = Math.floor((totalData * 8 - overheadBits) / 8);
    if (byteLen <= capacityBytes) return v;
  }
  return -1;
}

function buildCodewords(bytes, version) {
  const [, ecPerBlock, blockSpecs] = VERSION_L[version];
  const totalData = blockSpecs.reduce((acc, [n, d]) => acc + n * d, 0);

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Byte mode indicator (0100)
  pushBits(0b0100, 4);
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);

  // Terminator
  const maxBits = totalData * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = new Uint8Array(totalData);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    data[byteIdx++] = val;
  }
  const pads = [0xec, 0x11];
  let p = 0;
  while (byteIdx < totalData) {
    data[byteIdx++] = pads[p++ & 1];
  }

  // Split into blocks & compute RS EC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [numBlocks, dLen] of blockSpecs) {
    for (let b = 0; b < numBlocks; b++) {
      const slice = data.subarray(offset, offset + dLen);
      offset += dLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, ecPerBlock));
    }
  }

  // Interleave data then EC
  const out = [];
  const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) out.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      out.push(blk[i]);
    }
  }
  return out;
}

function makeMatrix(version, codewords) {
  const size = version * 4 + 17;
  // 0 = light, 1 = dark, -1 = unset
  const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    mat[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (tr, tc) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = tc + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark =
          inOuter &&
          (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFunc(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const alignPos = VERSION_L[version][3];
  for (const r of alignPos) {
    for (const c of alignPos) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // Version info for version >= 7
  if (version >= 7) {
    let rem = version;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const vBits = (version << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >>> i) & 1);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place data bits in zigzag
  let bitIndex = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let dark = 0;
        if (bitIndex < totalBits) {
          dark = (codewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
        mat[r][c] = dark;
      }
    }
  }

  // Choose best mask (0..7)
  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestMat = null;

  for (let mask = 0; mask < 8; mask++) {
    const candidate = mat.map((row) => Int8Array.from(row));
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (isFunc[r][c]) continue;
        if (maskCondition(mask, r, c)) candidate[r][c] ^= 1;
      }
    }
    applyFormatBits(candidate, mask);
    const penalty = evaluatePenalty(candidate);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestMat = candidate;
    }
  }

  return { size, matrix: bestMat, mask: bestMask, version };
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyFormatBits(mat, mask) {
  const size = mat.length;
  // EC Level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) mat[8][i] = (bits >>> i) & 1;
  mat[8][7] = (bits >>> 6) & 1;
  mat[8][8] = (bits >>> 7) & 1;
  mat[7][8] = (bits >>> 8) & 1;
  for (let i = 9; i < 15; i++) mat[14 - i][8] = (bits >>> i) & 1;

  for (let i = 0; i < 8; i++) mat[size - 1 - i][8] = (bits >>> i) & 1;
  for (let i = 8; i < 15; i++) mat[8][size - 15 + i] = (bits >>> i) & 1;
}

function evaluatePenalty(mat) {
  const n = mat.length;
  let penalty = 0;
  // Rule 1: adjacent modules in row/col
  for (let r = 0; r < n; r++) {
    let runColor = mat[r][0];
    let runLen = 1;
    for (let c = 1; c < n; c++) {
      if (mat[r][c] === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = mat[r][c];
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    let runColor = mat[0][c];
    let runLen = 1;
    for (let r = 1; r < n; r++) {
      if (mat[r][c] === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = mat[r][c];
        runLen = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  return penalty;
}

export function renderQrSvg(text, { margin = 3, fg = '#111111', bg = '#ffffff' } = {}) {
  const bytes = new TextEncoder().encode(text);
  const version = getVersionForBytes(bytes.length);
  if (version < 0) {
    return null;
  }
  const codewords = buildCodewords(bytes, version);
  const { size, matrix } = makeMatrix(version, codewords);
  const viewSize = size + margin * 2;

  const paths = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c] === 1) {
        paths.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" shape-rendering="crispEdges"><rect width="${viewSize}" height="${viewSize}" fill="${bg}"/><path d="${paths.join('')}" fill="${fg}"/></svg>`;
}
