import type {
  LayoutFn,
  LayoutResult,
  MemoryCategory,
  Vec3,
  VirtualAnchor,
} from "@/types/contracts";

/** Single-pass 32-bit FNV-1a seed hash for a node ID. */
function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Fast SplitMix32-style finalizer returning uniform [0, 1). */
function mix01(state: number): number {
  let z = state >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return ((z ^ (z >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = (x - edge0) / (edge1 - edge0);
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

interface CategoryPull {
  /** Probability of routing a cerebrum node into the left hemisphere (-X). */
  leftProb: number;
  /** Soft directional pull on the unit sphere (0 = uniform across all lobes). */
  xBias: number;
  yBias: number;
  zBias: number;
}

const CATEGORY_PULL: Record<MemoryCategory, CategoryPull> = {
  // Large categories populate BOTH hemispheres and EVERY lobe with only a gentle bias
  code: { leftProb: 0.6, xBias: 0.0, yBias: 0.04, zBias: 0.08 },
  doc: { leftProb: 0.4, xBias: 0.0, yBias: -0.02, zBias: -0.06 },
  // Small categories keep a stronger anatomical pull toward their cortical lobe
  decision: { leftProb: 0.5, xBias: 0.0, yBias: 0.16, zBias: 1.35 },
  preference: { leftProb: 0.5, xBias: 0.0, yBias: -0.18, zBias: 1.25 },
  note: { leftProb: 0.5, xBias: 0.0, yBias: 0.04, zBias: -1.3 },
  ocr: { leftProb: 0.5, xBias: 0.72, yBias: -0.82, zBias: -0.04 },
};

const TWO_PI = Math.PI * 2;
const INV_042 = 1 / 0.42;
const INV_058 = 1 / 0.58;
const INV_035 = 1 / 0.35;
const INV_065 = 1 / 0.65;

/**
 * Pure deterministic `brain` layout (`LayoutFn`).
 * Maps nodes into a filled anatomical 3D human brain volume — paired cerebral
 * hemispheres joined through a continuous corpus callosum bridge, narrow dorsal
 * longitudinal fissure, frontal/parietal/occipital/temporal silhouette, organic
 * gyri/sulci cortical folds, plus separate cerebellum and brainstem masses.
 */
export const brainLayout: LayoutFn = ({ nodes, params }) => {
  const nodePositions: Record<string, Vec3> = {};
  const scale = Math.max(24, params.radial_spread * 1.45);

  // Cerebrum base semi-axes (anatomical AP length : LR width : SI height ≈ 1.0 : 0.82 : 0.58)
  const rx = scale * 0.8;
  const ry = scale * 0.54;
  const rz = scale * 0.96;
  const yCenter = scale * 0.15;

  // Cerebellum nestled snugly beneath the occipital tentorial recess
  const cbRx = scale * 0.46;
  const cbRy = scale * 0.21;
  const cbRz = scale * 0.28;
  const cbCenterY = -scale * 0.27;
  const cbCenterZ = -scale * 0.5;

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!node) continue;

    // Single-pass ID hash + independent SplitMix32 variates
    let s = hashSeed(node.id);
    s = (s + 0x9e3779b9) >>> 0;
    const u0 = mix01(s);
    s = (s + 0x9e3779b9) >>> 0;
    const u1 = mix01(s);
    s = (s + 0x9e3779b9) >>> 0;
    const u2 = mix01(s);
    s = (s + 0x9e3779b9) >>> 0;
    const u3 = mix01(s);
    s = (s + 0x9e3779b9) >>> 0;
    const u4 = mix01(s);
    s = (s + 0x9e3779b9) >>> 0;
    const u5 = mix01(s);

    // 1. Core pins (Nuclear Laws) & a structural white-matter share form the corpus callosum bridge
    if (node.is_core_pin || (u0 >= 0.132 && u0 < 0.184)) {
      const isPin = node.is_core_pin;
      const archT = u1 * 2 - 1; // -1 (splenium/back) .. +1 (genu/front)
      const archT2 = archT * archT;
      const angle = u2 * TWO_PI;
      const rad = Math.sqrt(u3);
      const halfSpanX = scale * (isPin ? 0.24 : 0.36);
      const cx = (u4 * 2 - 1) * halfSpanX;
      const endThicken = 1 + 0.26 * archT2;
      const tubeY = scale * 0.095 * endThicken;
      const tubeZ = scale * 0.08 * endThicken;
      const archY = scale * (0.21 - 0.14 * archT2);
      const archZ = archT * scale * 0.48;
      const cy = archY + Math.sin(angle) * rad * tubeY;
      const cz = archZ + Math.cos(angle) * rad * tubeZ;
      nodePositions[node.id] = [cx, cy, cz];
      continue;
    }

    // 2. Brainstem (~3.2 % hash share): midbrain -> bulging pons -> tapering medulla
    if (u0 < 0.032) {
      const t = u1; // 0 = midbrain junction, 1 = medulla base
      const angle = u2 * TWO_PI;
      const rad = Math.sqrt(u3);
      const ponsArg = (t - 0.36) * 5.2631579;
      const pons = Math.exp(-(ponsArg * ponsArg));
      const stemRx = scale * (0.15 - 0.058 * t + 0.044 * pons);
      const stemRz = scale * (0.14 - 0.052 * t + 0.048 * pons);
      const cx = Math.cos(angle) * rad * stemRx;
      const cy = scale * (-0.06 - 0.68 * t);
      const cz = scale * (-0.07 - 0.18 * t + 0.068 * pons) + Math.sin(angle) * rad * stemRz;
      nodePositions[node.id] = [cx, cy, cz];
      continue;
    }

    // 3. Cerebellum (~10 % hash share): bilobed foliated mass under the occipital lobe
    if (u0 < 0.132) {
      const hemiSign = u4 < 0.5 ? -1 : 1;
      const nx = u1; // uniform on half-sphere [0, 1]
      const ring = Math.sqrt(Math.max(0, 1 - nx * nx));
      const angle = u2 * TWO_PI;
      const ny = Math.sin(angle) * ring;
      const nz = Math.cos(angle) * ring;

      // Filled dense volume, denser near the foliated surface
      const r =
        u3 < 0.35 ? 0.74 * Math.cbrt(u3 * INV_035) : 0.74 + 0.26 * Math.sqrt((u3 - 0.35) * INV_065);

      const vArg = nx * 5;
      const vermisNotch = 1 - 0.12 * Math.exp(-(vArg * vArg));
      const ny2 = ny * ny;
      const topFlatten = ny > 0 ? 1 - 0.18 * ny2 : 1 + 0.05 * ny2;
      const folia = 1 + 0.036 * Math.sin(ny * 28 + nz * 5) * smoothstep(0.55, 0.95, r);

      const tiltY = -0.04 * nz * scale;
      const rf = r * folia;
      const x = hemiSign * nx * cbRx * rf;
      const y = cbCenterY + ny * cbRy * topFlatten * vermisNotch * rf + tiltY;
      const z = cbCenterZ + nz * cbRz * vermisNotch * rf;
      nodePositions[node.id] = [x, y, z];
      continue;
    }

    // 4. Cerebral hemispheres (~81.6 % hash share): unified anatomical volume
    const pull = CATEGORY_PULL[node.category] ?? CATEGORY_PULL.note;
    const hemiSign = u5 < pull.leftProb ? -1 : 1;

    // Exact uniform half-sphere sampling (nx >= 0), then smooth directional lobe pull
    let nx = u1;
    const ring = Math.sqrt(Math.max(0, 1 - nx * nx));
    const angle = u2 * TWO_PI;
    let ny = Math.sin(angle) * ring;
    let nz = Math.cos(angle) * ring;

    if (pull.xBias !== 0 || pull.yBias !== 0 || pull.zBias !== 0) {
      nx += pull.xBias;
      ny += pull.yBias;
      nz += pull.zBias;
      const invMag = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
      nx *= invMag;
      ny *= invMag;
      nz *= invMag;
    }

    const ux = hemiSign * nx;
    const uy = ny;
    const uz = nz;

    // Filled volume (~72.7 % in outer 35 %, crisp cortical mantle + solid interior)
    const r =
      u3 < 0.42 ? 0.75 * Math.cbrt(u3 * INV_042) : 0.75 + 0.25 * Math.sqrt((u3 - 0.42) * INV_058);
    const cortexMask = smoothstep(0.48, 0.94, r);

    // Superellipsoid shoulder fullness so frontal & occipital lobes are plump and rounded
    const z2 = uz * uz;
    const shoulder = 4 * z2 * (1 - z2);
    const frontFullness = (uz > 0 ? 0.145 : 0.08) * shoulder;

    // --- Top-view width profile: rounded front, widest at back third (parieto-temporal) ---
    const pwArg = (uz + 0.28) * 2.2727273;
    const parietalWidth = 0.16 * Math.exp(-(pwArg * pwArg));
    const frontNarrow = uz > 0.05 ? 0.14 * (uz - 0.05) : 0;
    const backTaperD = uz < -0.5 ? uz + 0.5 : 0;
    const backTaper = 0.14 * backTaperD * backTaperD;
    const widthScale = 0.89 + parietalWidth - frontNarrow - backTaper + 0.09 * shoulder;

    // --- Lateral dorsal arch: highest at parietal crown, full rounded frontal dome ---
    let dorsalScale = 1;
    if (uy > 0) {
      const pcArg = (uz + 0.16) * 2.0;
      const parietalCrown = 0.18 * Math.exp(-(pcArg * pcArg));
      let frontalDomeBoost = 0;
      if (uz > 0.1) {
        const fdArg = (uz - 0.58) * 2.7777778;
        frontalDomeBoost = 0.13 * Math.exp(-(fdArg * fdArg));
      }
      dorsalScale = 1 + parietalCrown + frontalDomeBoost;
    }

    // --- Ventral base sculpting: flattish orbital frontal base, broad temporal belly, occipital recess ---
    let ventralScale = 1;
    let temporalDrop = 0;
    let temporalBulgeX = 0;
    if (uy < 0) {
      // Flattish orbital base under the frontal lobe (distinct step ahead of temporal pole)
      const frontBaseMask = smoothstep(0.28, 0.58, uz);
      ventralScale -= 0.45 * frontBaseMask;

      // Tentorial recess under occipital lobe so the cerebellum fits tightly underneath
      const occipBaseMask = smoothstep(-0.2, -0.76, uz);
      ventralScale -= 0.42 * occipBaseMask;

      // Broad temporal lobe bulging downward and sideways on left & right
      const tzArg = (uz - 0.06) * 2.8571429;
      const tempZ = Math.exp(-(tzArg * tzArg));
      const tempLat = smoothstep(0.14, 0.48, nx);
      const negUy = -uy;
      const tempLow = Math.sqrt(negUy);
      temporalDrop = -scale * 0.17 * tempZ * tempLat * tempLow;
      temporalBulgeX = rx * 0.11 * tempZ * tempLat * negUy;
    }

    // Gentle anterior-posterior camber
    const camberY = scale * (0.04 - 0.06 * z2 + 0.03 * uz);

    // --- Lateral sulcus (Sylvian fissure) separating temporal lobe from frontal/parietal ---
    let sylvianIndent = 0;
    if (cortexMask > 0 && nx > 0.4 && uz > -0.36 && uz < 0.52) {
      const sylvianDist = (uy + 0.05 - 0.56 * (0.14 - uz)) * 10;
      const sylvianLat = smoothstep(0.4, 0.76, nx);
      const sylvianSpan = smoothstep(-0.36, -0.14, uz) * smoothstep(0.52, 0.3, uz);
      sylvianIndent = 0.09 * Math.exp(-(sylvianDist * sylvianDist)) * sylvianLat * sylvianSpan;
    }

    // --- Domain-warped organic gyri & sulci folds on the cortical mantle ---
    let gyriFactor = 1;
    if (cortexMask > 0) {
      const px = ux * 1.95;
      const py = uy * 1.7;
      const pz = uz * 2.25;
      const wx = px + 0.44 * Math.sin(py * 2.2 + pz * 1.8) + 0.24 * Math.cos(pz * 3.0 - px * 1.7);
      const wy = py + 0.44 * Math.sin(pz * 2.0 - px * 2.3) + 0.24 * Math.cos(px * 2.8 + py * 2.1);
      const wz = pz + 0.44 * Math.sin(px * 2.1 + py * 1.9) + 0.24 * Math.cos(py * 3.1 - pz * 1.8);
      const f1 = Math.abs(Math.sin(wx * 2.6 + wy * 2.1 + wz * 1.6));
      const f2 = Math.abs(Math.sin(wx * 1.7 - wy * 2.4 + wz * 2.8 + 1.1));
      const minF = f1 < f2 ? f1 : f2;
      // sqrt(|sin|) yields plump rounded gyri cushions and crisp narrow sulci valleys
      const ridge = Math.sqrt(minF * 0.65 + (f1 + f2) * 0.175);
      gyriFactor = 1 + ((ridge - 0.74) * 0.14 - sylvianIndent) * cortexMask;
    }

    // --- Narrow, shallow longitudinal fissure ONLY on top & subtle pole dimples (no central gap!) ---
    let fissureDipY = 0;
    let fissurePoleNotchZ = 0;
    let fissurePartX = 0;
    if (cortexMask > 0 && nx < 0.45) {
      const topMask = smoothstep(0.2, 0.6, uy);
      const absUz = uz < 0 ? -uz : uz;
      const poleMask = smoothstep(0.74, 0.98, absUz);
      if (topMask > 0 || poleMask > 0) {
        const mArg = nx * 11.764706; // 1 / 0.085
        const midGauss = Math.exp(-(mArg * mArg));
        const pArg = nx * 6.25; // 1 / 0.16
        const partGauss = Math.exp(-(pArg * pArg));
        const fissureSurface = (topMask > poleMask * 0.6 ? topMask : poleMask * 0.6) * cortexMask;
        fissureDipY = -scale * 0.06 * topMask * midGauss * cortexMask;
        fissurePoleNotchZ = (uz >= 0 ? -1 : 1) * rz * 0.034 * poleMask * midGauss * cortexMask;
        fissurePartX = hemiSign * scale * 0.022 * fissureSurface * partGauss;
      }
    }

    const yScale = uy >= 0 ? dorsalScale : ventralScale;
    const zFull = 1 + frontFullness * (uy > -0.25 ? 1 : 0.45);
    const rg = r * gyriFactor;

    const x = (ux * rx * widthScale + hemiSign * temporalBulgeX) * rg + fissurePartX;
    const y = yCenter + (uy * ry * yScale + temporalDrop + camberY) * rg + fissureDipY;
    const z = uz * rz * zFull * rg + fissurePoleNotchZ;

    nodePositions[node.id] = [x, y, z];
  }

  const virtualAnchors: VirtualAnchor[] | undefined = params.show_virtual_anchors
    ? [
        {
          id: "anchor:brain:prefrontal",
          label: "Prefrontal",
          position: [0, yCenter + scale * 0.04, rz * 0.96],
          kind: "region",
          color: "#60A5FA",
        },
        {
          id: "anchor:brain:left",
          label: "Left Cortex",
          position: [-rx * 0.98, yCenter + scale * 0.06, -scale * 0.16],
          kind: "region",
          color: "#34D399",
        },
        {
          id: "anchor:brain:right",
          label: "Right Cortex",
          position: [rx * 0.98, yCenter + scale * 0.06, -scale * 0.16],
          kind: "region",
          color: "#FBBF24",
        },
        {
          id: "anchor:brain:occipital",
          label: "Occipital",
          position: [0, yCenter - scale * 0.02, -rz * 0.96],
          kind: "region",
          color: "#94A3B8",
        },
        {
          id: "anchor:brain:core",
          label: "Corpus Callosum",
          position: [0, scale * 0.16, 0],
          kind: "region",
          color: "#FACC15",
        },
        {
          id: "anchor:brain:cerebellum",
          label: "Cerebellum",
          position: [0, cbCenterY - scale * 0.02, cbCenterZ],
          kind: "region",
          color: "#C084FC",
        },
      ]
    : undefined;

  const result: LayoutResult = { nodePositions, virtualAnchors };
  return result;
};
