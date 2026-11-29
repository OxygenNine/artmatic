/* 3D 隧道 · 表面图案 ----------------------------------------------------------
 *
 * 一张 RGBA8 同时装 **高度场 + 切线空间法线**：
 *
 *     R = height（0..1）
 *     G = normal.x（-1..1 映射到 0..1）
 *     B = normal.y
 *     A = 自发光遮罩
 *
 * 为什么不是四张图：albedo / roughness / metalness 都能从高度场派生，分开存
 * 只会让「换了 detail 但只刷新了其中一张」这种不同步更难查 —— 而它的表现是
 * 「换了图案但画面只有一点点变化」。
 *
 * 所有图案**必须可平铺**：首尾行列的差 < 2/255。隧道沿轴无限延伸，接缝会在
 * 画面上变成一条横贯的硬线，而它看起来像「贴图没铺满」。
 *
 * 这里是纯函数：输入 (kind, 尺寸, salt)，输出字节数组。没有 THREE、没有
 * document —— 单测直接读这份源码求值。
 */

function sstep(a, b, x) {
  var t = (x - a) / (b - a);
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return t * t * (3 - 2 * t);
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/* 可平铺的格子哈希：`px`/`py` 是两个轴**各自的格数**，越界要分别回绕。
 *
 * 两个轴分开传是必须的：砖是 8 列 4 行，用同一个周期会让 `v+1` 落到别的
 * 格子上 —— 表现就是「图案在接缝处错位半块砖」，而那看起来像贴图没铺满。 */
function cellHash2(ix, iy, px, py, salt) {
  var x = ((ix % px) + px) % px;
  var y = ((iy % py) + py) % py;
  return hash32(salt, x * 73856093, y * 19349663) / 4294967296;
}

function cellHash(ix, iy, period, salt) {
  return cellHash2(ix, iy, period, period, salt);
}

/* 可平铺 value noise。u/v ∈ [0,1)，period 是格子数（必须是整数）。 */
function tileNoise(u, v, period, salt) {
  var x = u * period;
  var y = v * period;
  var ix = Math.floor(x);
  var iy = Math.floor(y);
  var fx = x - ix;
  var fy = y - iy;
  var sx = fx * fx * (3 - 2 * fx);
  var sy = fy * fy * (3 - 2 * fy);
  var a = cellHash(ix, iy, period, salt);
  var b = cellHash(ix + 1, iy, period, salt);
  var c = cellHash(ix, iy + 1, period, salt);
  var d = cellHash(ix + 1, iy + 1, period, salt);
  var top = a + (b - a) * sx;
  var bot = c + (d - c) * sx;
  return top + (bot - top) * sy;
}

function tileFbm(u, v, period, oct, salt) {
  var sum = 0;
  var amp = 0.5;
  var p = period;
  var norm = 0;
  for (var i = 0; i < oct; i++) {
    sum += tileNoise(u, v, p, salt + i * 977) * amp;
    norm += amp;
    amp *= 0.5;
    p *= 2;
  }
  return sum / Math.max(1e-6, norm);
}

/* 每种图案：`(u, v, salt) -> height`，u/v 都在 [0,1) 且必须首尾相接。 */
var DETAILS = {
  none: function () {
    return 0.5;
  },

  /* 砖：行高 1/4、错缝 1/2。缝是凹下去的，每块砖独立抖动。 */
  brick: function (u, v, s) {
    var rows = 4;
    var cols = 8;
    var ry = v * rows;
    var row = Math.floor(ry);
    var shift = (row % 2) * 0.5;
    var rx = (u * cols + shift) % cols;
    var col = Math.floor(rx);
    var dx = Math.min(rx - col, 1 - (rx - col));
    var dy = Math.min(ry - row, 1 - (ry - row));
    var seam = sstep(0.0, 0.07, Math.min(dx, dy));
    var jitter = (cellHash2(col, row, cols, rows, s) - 0.5) * 0.1;
    var grain = (tileNoise(u, v, 48, s + 13) - 0.5) * 0.06;
    return clamp01(0.2 + 0.72 * seam + jitter + grain);
  },

  /* 板材：**两个方向都有缝**。
   *
   * 只画轴向缝（`u` 方向）会出一个很具体的错觉：铺在管道内壁上之后，那些缝
   * 在透视下变成从消失点辐射出去的线，整面墙读起来是"扇贝"或"翅膀"，
   * 而不是"一段一段拼起来的墙"。环向那条缝才是提供纵深节奏的东西。 */
  panel: function (u, v, s) {
    var cols = 8;
    var rows = 2;
    var rx = u * cols;
    var col = Math.floor(rx);
    var dx = rx - col;
    var seamU = sstep(0.0, 0.05, Math.min(dx, 1 - dx));
    var ry = v * rows;
    var row = Math.floor(ry);
    var dy = ry - row;
    var seamV = sstep(0.0, 0.022, Math.min(dy, 1 - dy));
    var seam = Math.min(seamU, seamV);
    var jitter = (cellHash2(col, row, cols, rows, s) - 0.5) * 0.06;
    var ru = dx - 0.5;
    var rv = dy - 0.5;
    var rivet = Math.exp(-(ru * ru + rv * rv) * 120) * 0.28;
    var grain = (tileNoise(u, v, 24, s + 21) - 0.5) * 0.05;
    return clamp01(0.42 + 0.44 * seam + rivet + jitter + grain);
  },

  /* 线缆：沿轴走向的一组圆管 + 等距绑带。 */
  cable: function (u, v, s) {
    var wires = 14;
    var c = Math.abs(((u * wires) % 1) - 0.5) * 2;
    var tube = Math.sqrt(Math.max(0, 1 - c * c));
    var band = Math.abs(((v * 10) % 1) - 0.5) * 2;
    var strap = sstep(0.72, 0.94, band) * 0.45;
    var grain = (tileNoise(u, v, 32, s + 31) - 0.5) * 0.05;
    return clamp01(0.16 + 0.62 * tube + strap + grain);
  },

  /* 刻符：每格 4×4 里画几条随机方向的短划线。 */
  glyph: function (u, v, s) {
    var cells = 4;
    var cu = Math.floor(u * cells);
    var cv = Math.floor(v * cells);
    var lu = (u * cells - cu) - 0.5;
    var lv = (v * cells - cv) - 0.5;
    var best = 0;
    for (var i = 0; i < 4; i++) {
      var a = cellHash(cu, cv, cells, s + i * 131) * 6.28318530718;
      var half = 0.08 + cellHash(cu, cv, cells, s + i * 131 + 7) * 0.26;
      /* 点到直线的距离：直线过格中心，方向 (cos a, sin a) */
      var d = Math.abs(lu * Math.sin(a) - lv * Math.cos(a));
      var along = Math.abs(lu * Math.cos(a) + lv * Math.sin(a));
      if (along > half) continue;
      best = Math.max(best, 1 - sstep(0.0, 0.035, d));
    }
    var grain = (tileNoise(u, v, 20, s + 47) - 0.5) * 0.04;
    return clamp01(0.3 + 0.5 * best + grain);
  },

  /* 有机脉络：脊状分形（1-|2f-1|），提一次幂让脉络更细。 */
  vein: function (u, v, s) {
    var n = tileFbm(u, v, 5, 4, s);
    var ridge = 1 - Math.abs(n * 2 - 1);
    var fine = tileFbm(u, v, 13, 3, s + 71);
    return clamp01(Math.pow(ridge, 2.4) * 0.85 + fine * 0.2);
  },

  /* 电路：1/16 网格上的曼哈顿走线 + 焊盘。 */
  circuit: function (u, v, s) {
    var g = 16;
    var x = u * g;
    var y = v * g;
    var ix = Math.floor(x);
    var iy = Math.floor(y);
    var fx = x - ix;
    var fy = y - iy;
    var hRow = cellHash(ix, iy, g, s);
    var hCol = cellHash(ix, iy, g, s + 11);
    var line = 0;
    if (hRow > 0.52) line = Math.max(line, 1 - sstep(0.0, 0.1, Math.abs(fx - 0.5)));
    if (hCol > 0.52) line = Math.max(line, 1 - sstep(0.0, 0.1, Math.abs(fy - 0.5)));
    var pad = Math.exp(-((fx - 0.5) * (fx - 0.5) + (fy - 0.5) * (fy - 0.5)) * 26);
    return clamp01(0.24 + 0.5 * line + 0.26 * pad);
  }
};

function detailKinds() {
  return Object.keys(DETAILS);
}

/**
 * 生成一张可平铺的 detail 纹理（RGBA8，边长 S）。
 *
 * 法线从**高度场中心差分**算，不采样自己的输出：先写满高度再统一求导，
 * 这样边界处的邻居一定存在（直接就地写会让第一行读到未初始化的 0）。
 */
function buildDetail(kind, S, salt) {
  var f = DETAILS[kind] || DETAILS.none;
  var n = S * S;
  var h = new Float32Array(n);
  for (var y = 0; y < S; y++) {
    for (var x = 0; x < S; x++) {
      h[y * S + x] = clamp01(f((x + 0.5) / S, (y + 0.5) / S, salt));
    }
  }

  var data = new Uint8Array(n * 4);
  var strength = S / 96;
  for (var y2 = 0; y2 < S; y2++) {
    var yu = ((y2 - 1 + S) % S) * S;
    var yd = ((y2 + 1) % S) * S;
    var yc = y2 * S;
    for (var x2 = 0; x2 < S; x2++) {
      var xl = (x2 - 1 + S) % S;
      var xr = (x2 + 1) % S;
      var nx = (h[yc + xl] - h[yc + xr]) * strength;
      var ny = (h[yu + x2] - h[yd + x2]) * strength;
      var inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      var o = (yc + x2) * 4;
      data[o] = Math.round(h[yc + x2] * 255);
      data[o + 1] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  return data;
}
