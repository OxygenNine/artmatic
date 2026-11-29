/* 3D 隧道 · 几何 --------------------------------------------------------------
 *
 * 拓扑**建一次，永不重建**。`position` 只存规范坐标：
 *
 *     position = (cos θ, sin θ, zc)     θ ∈ [0, 2π)，zc ∈ [0, 48]
 *     uv       = (θ/2π, zc/48)          归一化参数，着色器按米再缩放
 *
 * 半径、截面、路径偏移、扭转、收腰全在顶点着色器里算。所以 seed 变化只需要
 * 重写一张 48 texel 的纹理，不重建任何顶点 —— 这是「滑杆随便拖都不卡」和
 * 「seed 能当滑杆拖」的全部原因。反过来（每次 seed 重建 typed array）会让
 * 三万个顶点每次变化都重算一遍。
 *
 * 环的**最后一个点与第一个点重合**（segs + 1 个点）：环向没有接缝，省掉
 * 一圈法线跳变，uv 的 u 也才能从 0 连续走到 1。代价是每环多一个顶点。
 *
 * zc 上界取 48：路径是周期函数，第 144 环正好落在第 0 环的位置上，于是
 * 「一份周期 + 一份平移副本」能无缝接起来（见 index.js）。
 *
 * uv 走顶点属性而不是在片元里 `atan`：`varying float` 跨 ±π 那条缝会插值出
 * 一条横贯画面的错误条带，而三角形内部的角度也只能近似还原。
 */

function buildShell(rings, segs) {
  var per = segs + 1;
  var count = rings * per;
  var pos = new Float32Array(count * 3);
  var nrm = new Float32Array(count * 3);
  var uv = new Float32Array(count * 2);
  var idx = new Uint16Array((rings - 1) * segs * 6);

  var p = 0;
  var t = 0;
  for (var i = 0; i < rings; i++) {
    var zc = (i * 48) / (rings - 1);
    for (var j = 0; j < per; j++) {
      var a = (j / segs) * 6.28318530718;
      var c = Math.cos(a);
      var s = Math.sin(a);
      pos[p] = c;
      pos[p + 1] = s;
      pos[p + 2] = zc;
      /* 占位的径向法线（朝内）。真法线在顶点着色器里从**形变后**的位置重算：
       * 顶点被路径与扭转搬过之后，这个属性就不再成立了。 */
      nrm[p] = -c;
      nrm[p + 1] = -s;
      nrm[p + 2] = 0;
      uv[t] = j / segs;
      uv[t + 1] = zc / 48;
      p += 3;
      t += 2;
    }
  }

  var q = 0;
  for (var r = 0; r < rings - 1; r++) {
    for (var k = 0; k < segs; k++) {
      var a0 = r * per + k;
      var b0 = a0 + 1;
      var c0 = a0 + per;
      var d0 = c0 + 1;
      /* 从管道内部看，绕序让正面朝里。 */
      idx[q] = a0; idx[q + 1] = c0; idx[q + 2] = b0;
      idx[q + 3] = b0; idx[q + 4] = c0; idx[q + 5] = d0;
      q += 6;
    }
  }

  return { position: pos, normal: nrm, uv: uv, index: idx, rings: rings, segs: segs };
}

/* 装饰构件：每个 cell 沿环向均布 `slots` 根**棱柱**。
 *
 * **这是种子的落点。**壳体的半径 / 截面 / 路径 / 扭转全部由用户参数决定，
 * 种子只决定这 48 × 3 × slots 根柱子里哪些存在、多大、什么形状。
 *
 * 顶点只存两个数：`position.x` = 截面上的方位（0..1），`position.y` = 沿轴
 * 的 0/1 两端。真正的 N 边形由顶点着色器按 `uShapeN` **量化**出来 ——
 * 所以「三棱柱 / 方柱 / 六角 / 圆柱」是同一个拓扑的连续谱，改它不需要重建。
 *
 * 柱轴是**径向**（从壁面往里伸），截面在 (环向, 轴向) 平面上。 */
function buildDecor(cells, slots) {
  var segs = 12; /* 固定 12 段：uShapeN 只能向下吸附到这个分辨率 */
  var per = segs * 2;
  var count = cells * slots * per;
  var pos = new Float32Array(count * 3);
  var nrm = new Float32Array(count * 3);
  var tag = new Float32Array(count * 2);
  var idx = new Uint16Array(cells * slots * segs * 6);

  var p = 0;
  var t = 0;
  for (var c = 0; c < cells; c++) {
    for (var s = 0; s < slots; s++) {
      for (var ring = 0; ring < 2; ring++) {
        for (var k = 0; k < segs; k++) {
          var a = (k / segs) * 6.28318530718;
          pos[p] = k / segs;
          pos[p + 1] = ring;
          pos[p + 2] = 0;
          nrm[p] = Math.cos(a);
          nrm[p + 1] = Math.sin(a);
          nrm[p + 2] = 0;
          p += 3;
          tag[t] = s;
          tag[t + 1] = c;
          t += 2;
        }
      }
    }
  }

  var q = 0;
  for (var i = 0; i < cells * slots; i++) {
    var base = i * per;
    for (var k2 = 0; k2 < segs; k2++) {
      var a0 = base + k2;
      var b0 = base + ((k2 + 1) % segs);
      var c0 = a0 + segs;
      var d0 = b0 + segs;
      idx[q] = a0; idx[q + 1] = c0; idx[q + 2] = b0;
      idx[q + 3] = b0; idx[q + 4] = c0; idx[q + 5] = d0;
      q += 6;
    }
  }

  return { position: pos, normal: nrm, tag: tag, index: idx, cells: cells, slots: slots };
}
