/**
 * math.ts — 3D 草稿的**纯数学**：TRS 组合 / 分解。
 *
 * 只为什么存在一件事：**解除组合**时必须把孩子相对组的变换折成世界（= 父）空间。
 * 少这一步，「组转过 30° 再解除」会让孩子跳回未旋转的姿态 —— 而这个跳变在所有
 * 截图 diff 里都像「用户自己拖歪了」。
 *
 * 不能直接用 `three` 的 Matrix4：本文件被 `document.ts` import，而后者被
 * `core/schema.ts` import。`core/` 不许依赖 three（见根 AGENTS.md 的分层）。
 * 列主序 4×4，与 WebGL / three 一致（`m[0..3]` 是第一列）。
 */

export type Vec3 = [number, number, number];

export type Mat4 = number[];

export const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const DEG = Math.PI / 180;

export function vec3(x = 0, y = 0, z = 0): Vec3 {
  return [x, y, z];
}

/** 欧拉角（度，XYZ 内在序）→ 旋转矩阵。列主序。 */
export function mat4FromEuler(rot: Vec3, out: Mat4 = IDENTITY.slice()): Mat4 {
  const x = rot[0] * DEG;
  const y = rot[1] * DEG;
  const z = rot[2] * DEG;
  const cx = Math.cos(x), sx = Math.sin(x);
  const cy = Math.cos(y), sy = Math.sin(y);
  const cz = Math.cos(z), sz = Math.sin(z);
  // R = Rz * Ry * Rx（three 的 'XYZ' 欧拉序是同一份组合）
  const m00 = cy * cz;
  const m01 = -cy * sz;
  const m02 = sy;
  const m10 = cx * sz + sx * sy * cz;
  const m11 = cx * cz - sx * sy * sz;
  const m12 = -sx * cy;
  const m20 = sx * sz - cx * sy * cz;
  const m21 = sx * cz + cx * sy * sz;
  const m22 = cx * cy;
  out[0] = m00; out[1] = m10; out[2] = m20; out[3] = 0;
  out[4] = m01; out[5] = m11; out[6] = m21; out[7] = 0;
  out[8] = m02; out[9] = m12; out[10] = m22; out[11] = 0;
  out[12] = 0; out[13] = 0; out[14] = 0; out[15] = 1;
  return out;
}

/** 平移 × 旋转 × 缩放。 */
export function mat4Compose(pos: Vec3, rot: Vec3, scl: Vec3): Mat4 {
  const m = mat4FromEuler(rot);
  m[0] *= scl[0]; m[1] *= scl[0]; m[2] *= scl[0];
  m[4] *= scl[1]; m[5] *= scl[1]; m[6] *= scl[1];
  m[8] *= scl[2]; m[9] *= scl[2]; m[10] *= scl[2];
  m[12] = pos[0]; m[13] = pos[1]; m[14] = pos[2];
  return m;
}

/** a × b（先 b 后 a）。 */
export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r]! * b[c * 4 + k]!;
      out[c * 4 + r] = s;
    }
  }
  return out;
}

export function mat4Invert(m: Mat4): Mat4 {
  const inv = new Array<number>(16);
  inv[0] = m[5]! * m[10]! * m[15]! - m[5]! * m[11]! * m[14]! - m[9]! * m[6]! * m[15]! + m[9]! * m[7]! * m[14]! + m[13]! * m[6]! * m[11]! - m[13]! * m[7]! * m[10]!;
  inv[4] = -m[4]! * m[10]! * m[15]! + m[4]! * m[11]! * m[14]! + m[8]! * m[6]! * m[15]! - m[8]! * m[7]! * m[14]! - m[12]! * m[6]! * m[11]! + m[12]! * m[7]! * m[10]!;
  inv[8] = m[4]! * m[9]! * m[15]! - m[4]! * m[11]! * m[13]! - m[8]! * m[5]! * m[15]! + m[8]! * m[7]! * m[13]! + m[12]! * m[5]! * m[11]! - m[12]! * m[7]! * m[9]!;
  inv[12] = -m[4]! * m[9]! * m[14]! + m[4]! * m[10]! * m[13]! + m[8]! * m[5]! * m[14]! - m[8]! * m[6]! * m[13]! - m[12]! * m[5]! * m[10]! + m[12]! * m[6]! * m[9]!;
  inv[1] = -m[1]! * m[10]! * m[15]! + m[1]! * m[11]! * m[14]! + m[9]! * m[2]! * m[15]! - m[9]! * m[3]! * m[14]! - m[13]! * m[2]! * m[11]! + m[13]! * m[3]! * m[10]!;
  inv[5] = m[0]! * m[10]! * m[15]! - m[0]! * m[11]! * m[14]! - m[8]! * m[2]! * m[15]! + m[8]! * m[3]! * m[14]! + m[12]! * m[2]! * m[11]! - m[12]! * m[3]! * m[10]!;
  inv[9] = -m[0]! * m[9]! * m[15]! + m[0]! * m[11]! * m[13]! + m[8]! * m[1]! * m[15]! - m[8]! * m[3]! * m[13]! - m[12]! * m[1]! * m[11]! + m[12]! * m[3]! * m[9]!;
  inv[13] = m[0]! * m[9]! * m[14]! - m[0]! * m[10]! * m[13]! - m[8]! * m[1]! * m[14]! + m[8]! * m[2]! * m[13]! + m[12]! * m[1]! * m[10]! - m[12]! * m[2]! * m[9]!;
  inv[2] = m[1]! * m[6]! * m[15]! - m[1]! * m[7]! * m[14]! - m[5]! * m[2]! * m[15]! + m[5]! * m[3]! * m[14]! + m[13]! * m[2]! * m[7]! - m[13]! * m[3]! * m[6]!;
  inv[6] = -m[0]! * m[6]! * m[15]! + m[0]! * m[7]! * m[14]! + m[4]! * m[2]! * m[15]! - m[4]! * m[3]! * m[14]! - m[12]! * m[2]! * m[7]! + m[12]! * m[3]! * m[6]!;
  inv[10] = m[0]! * m[5]! * m[15]! - m[0]! * m[7]! * m[13]! - m[4]! * m[1]! * m[15]! + m[4]! * m[3]! * m[13]! + m[12]! * m[1]! * m[7]! - m[12]! * m[3]! * m[5]!;
  inv[14] = -m[0]! * m[5]! * m[14]! + m[0]! * m[6]! * m[13]! + m[4]! * m[1]! * m[14]! - m[4]! * m[2]! * m[13]! - m[12]! * m[1]! * m[6]! + m[12]! * m[2]! * m[5]!;
  inv[3] = -m[1]! * m[6]! * m[11]! + m[1]! * m[7]! * m[10]! + m[5]! * m[2]! * m[11]! - m[5]! * m[3]! * m[10]! - m[9]! * m[2]! * m[7]! + m[9]! * m[3]! * m[6]!;
  inv[7] = m[0]! * m[6]! * m[11]! - m[0]! * m[7]! * m[10]! - m[4]! * m[2]! * m[11]! + m[4]! * m[3]! * m[10]! + m[8]! * m[2]! * m[7]! - m[8]! * m[3]! * m[6]!;
  inv[11] = -m[0]! * m[5]! * m[11]! + m[0]! * m[7]! * m[9]! + m[4]! * m[1]! * m[11]! - m[4]! * m[3]! * m[9]! - m[8]! * m[1]! * m[7]! + m[8]! * m[3]! * m[5]!;
  inv[15] = m[0]! * m[5]! * m[10]! - m[0]! * m[6]! * m[9]! - m[4]! * m[1]! * m[10]! + m[4]! * m[2]! * m[9]! + m[8]! * m[1]! * m[6]! - m[8]! * m[2]! * m[5]!;

  const det = m[0]! * inv[0]! + m[1]! * inv[4]! + m[2]! * inv[8]! + m[3]! * inv[12]!;
  if (!det) return IDENTITY.slice();
  const d = 1 / det;
  for (let i = 0; i < 16; i++) inv[i] = inv[i]! * d;
  return inv;
}

/**
 * 分解 TRS（假定矩阵只含 T/R/S，即我们自己合成的那些）。
 *
 * 缩放取三列的长度；负行列式把符号塞进 X 缩放（镜像），与 three 的
 * `Matrix4.decompose` 同一口径 —— 结构里没有「镜像」这个字段，只能这么表达。
 */
export function mat4Decompose(m: Mat4): { pos: Vec3; rot: Vec3; scl: Vec3 } {
  // 列主序：列 i 是 (m[i*4], m[i*4+1], m[i*4+2])
  const sx = Math.hypot(m[0]!, m[1]!, m[2]!);
  const sy = Math.hypot(m[4]!, m[5]!, m[6]!);
  const sz = Math.hypot(m[8]!, m[9]!, m[10]!);
  // 归一化后的旋转矩阵元素（行列都按「第几行第几列」读，与 three 的
  // makeRotationFromEuler('XYZ') 逐项对应）
  const r00 = m[0]! / (sx || 1), r10 = m[1]! / (sx || 1), r20 = m[2]! / (sx || 1);
  const r01 = m[4]! / (sy || 1), r11 = m[5]! / (sy || 1), r21 = m[6]! / (sy || 1);
  const r02 = m[8]! / (sz || 1), r12 = m[9]! / (sz || 1), r22 = m[10]! / (sz || 1);
  const y = Math.asin(Math.max(-1, Math.min(1, r02)));
  let x: number;
  let z: number;
  if (Math.abs(r02) < 0.9999999) {
    x = Math.atan2(-r12, r22);
    z = Math.atan2(-r01, r00);
  } else {
    // 万向锁：y = ±90°，x 与 z 只有和（或差）有意义，约定 z = 0
    x = Math.atan2(r21, r11);
    z = 0;
  }
  const det =
    m[0]! * (m[5]! * m[10]! - m[6]! * m[9]!) -
    m[4]! * (m[1]! * m[10]! - m[2]! * m[9]!) +
    m[8]! * (m[1]! * m[6]! - m[2]! * m[5]!);
  return {
    pos: [m[12]!, m[13]!, m[14]!],
    rot: [x / DEG, y / DEG, z / DEG],
    scl: [det < 0 ? -sx : sx, sy, sz],
  };
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** 有限数，越界 / NaN 一律取 fallback（文档清洗的通用判据）。 */
export function num(v: unknown, fallback: number, lo = -Infinity, hi = Infinity): number {
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, lo, hi);
}

/** 三元组清洗：坏形状/坏值整组取 fallback。 */
export function vec3Of(v: unknown, fallback: Vec3, lo = -1e4, hi = 1e4): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) return [...fallback] as Vec3;
  return [num(v[0], fallback[0], lo, hi), num(v[1], fallback[1], lo, hi), num(v[2], fallback[2], lo, hi)];
}
