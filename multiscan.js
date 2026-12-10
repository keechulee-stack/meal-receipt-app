// 여러 장 한 번에 찍기 (C안)
// 1) 사진을 Claude가 줄이지 않는 크기로 맞춰 중계 서버(/multi)로 보낸다
// 2) Claude가 영수증마다 대략적인 네 모서리 + 날짜·상호·금액을 돌려준다
// 3) 휴대폰이 그 근처에서 종이 테두리를 정확히 찾아 모서리를 다듬는다 (못 찾으면 Claude 위치 그대로)
// 4) 영수증마다 펴기 + 흑백 스캔 보정 + 압축 (scan.js)
const MultiScan = (() => {
  // Claude(4.7 이후 모델)가 이미지를 줄이는 기준: 긴 변 2576px, 28px 칸 4784개
  const MAX_EDGE = 2576, MAX_TOKENS = 4784;

  function claudeSize(width, height) {
    const fits = (w, h) => Math.ceil(w / 28) * 28 <= MAX_EDGE && Math.ceil(h / 28) * 28 <= MAX_EDGE &&
      Math.ceil(w / 28) * Math.ceil(h / 28) <= MAX_TOKENS;
    if (fits(width, height)) return [width, height];
    if (height > width) { const [h, w] = claudeSize(height, width); return [w, h]; }
    const aspect = width / height;
    let lo = 1, hi = width;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (fits(mid, Math.max(Math.round(mid / aspect), 1))) lo = mid; else hi = mid;
    }
    return [lo, Math.max(Math.round(lo / aspect), 1)];
  }

  function loadForClaude(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const [w, h] = claudeSize(img.naturalWidth, img.naturalHeight);
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 열 수 없어요.')); };
      img.src = url;
    });
  }

  async function detect(canvas) {
    let q = 0.85, blob;
    do {
      blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
      q -= 0.1;
    } while (blob.size > 3.5 * 1024 * 1024 && q > 0.4);
    const url = window.OCR_SERVER_URL.replace(/\/+$/, '') + '/multi';
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'image/jpeg',
          'X-App-Passcode': localStorage.getItem('passcode') || '',
          'X-Image-Width': String(canvas.width),
          'X-Image-Height': String(canvas.height),
        },
        body: blob,
      });
    } catch {
      throw new Error('인식 서버에 연결하지 못했어요.');
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(body.error || `인식 서버 오류 (${res.status})`), { status: res.status });
    const W = canvas.width, H = canvas.height;
    const clamp = (v, max) => Math.min(max, Math.max(0, Number(v) || 0));
    return (body.receipts || [])
      .filter((r) => Array.isArray(r.corners) && r.corners.length === 4)
      .map((r) => ({
        corners: r.corners.map((p) => [clamp(p.x, W), clamp(p.y, H)]),
        date: r.date || '',
        store: r.store || '',
        amount: Number(r.amount) || 0,
        time: /^\d{1,2}:\d{2}$/.test(r.time || '') ? r.time.padStart(5, '0') : '',
      }))
      .filter((r) => quadArea(r.corners) > W * H * 0.005);
  }

  // ---------- 테두리 다듬기 ----------
  function quadArea(q) {
    let a = 0;
    for (let i = 0; i < 4; i++) {
      const [x1, y1] = q.at(i), [x2, y2] = q.at((i + 1) % 4);
      a += x1 * y2 - x2 * y1;
    }
    return Math.abs(a) / 2;
  }

  function grayOf(canvas) {
    const { width: w, height: h } = canvas;
    const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
    const g = new Uint8Array(w * h);
    for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (d[j] * 77 + d[j + 1] * 150 + d[j + 2] * 29) >> 8;
    return { g, w, h };
  }

  function otsu(hist, total) {
    let sum = 0;
    for (let i = 0; i < 256; i++) sum += i * hist[i];
    let sumB = 0, wB = 0, best = 0, thr = 128;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sum - sumB) / wF;
      const between = wB * wF * (mB - mF) * (mB - mF);
      if (between > best) { best = between; thr = t; }
    }
    return thr;
  }

  // Claude가 준 모서리(quad) 근처에서 밝은 종이 덩어리를 찾아, 각 모서리 방향으로 가장 먼 점을 새 모서리로
  function refine(gray, quad) {
    const { g, w: W, h: H } = gray;
    const xs = quad.map((p) => p[0]), ys = quad.map((p) => p[1]);
    const bw = Math.max(...xs) - Math.min(...xs), bh = Math.max(...ys) - Math.min(...ys);
    const pad = Math.max(bw, bh) * 0.08;
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
    const x1 = Math.min(W, Math.ceil(Math.max(...xs) + pad)), y1 = Math.min(H, Math.ceil(Math.max(...ys) + pad));
    // 계산을 가볍게: 영역을 긴 변 400px 정도로 성기게 본다
    const step = Math.max(1, Math.round(Math.max(x1 - x0, y1 - y0) / 400));
    const rw = Math.floor((x1 - x0) / step), rh = Math.floor((y1 - y0) / step);
    if (rw < 20 || rh < 20) return null;
    const r = new Uint8Array(rw * rh), hist = new Uint32Array(256);
    for (let y = 0; y < rh; y++) for (let x = 0; x < rw; x++) {
      const v = g[(y0 + y * step) * W + (x0 + x * step)];
      r[y * rw + x] = v; hist[v]++;
    }
    const thr = otsu(hist, rw * rh);
    // 글자 때문에 종이에 구멍이 나지 않도록 밝은 쪽만 표시
    const mask = new Uint8Array(rw * rh);
    for (let i = 0; i < mask.length; i++) mask[i] = r[i] > thr ? 1 : 0;

    // 시작점: 모서리 평균(중심)에서 가까운 밝은 점
    const cx = (xs.reduce((a, b) => a + b) / 4 - x0) / step, cy = (ys.reduce((a, b) => a + b) / 4 - y0) / step;
    let seed = -1;
    for (let rad = 0; rad < Math.min(rw, rh) / 4 && seed < 0; rad += 2) {
      for (let a = 0; a < 16 && seed < 0; a++) {
        const sx = Math.round(cx + rad * Math.cos(a * Math.PI / 8)), sy = Math.round(cy + rad * Math.sin(a * Math.PI / 8));
        if (sx >= 0 && sy >= 0 && sx < rw && sy < rh && mask[sy * rw + sx]) seed = sy * rw + sx;
      }
    }
    if (seed < 0) return null;

    // 이어진 밝은 덩어리 채우기 (글자 구멍은 상관없음: 바깥 경계만 쓴다)
    const comp = new Uint8Array(rw * rh), stack = [seed];
    comp[seed] = 1;
    let count = 0, edgeTouch = 0;
    const pts = [];
    while (stack.length) {
      const i = stack.pop();
      count++;
      const x = i % rw, y = (i - x) / rw;
      if (x === 0 || y === 0 || x === rw - 1 || y === rh - 1) edgeTouch++;
      pts.push(x, y);
      if (x > 0 && mask[i - 1] && !comp[i - 1]) { comp[i - 1] = 1; stack.push(i - 1); }
      if (x < rw - 1 && mask[i + 1] && !comp[i + 1]) { comp[i + 1] = 1; stack.push(i + 1); }
      if (y > 0 && mask[i - rw] && !comp[i - rw]) { comp[i - rw] = 1; stack.push(i - rw); }
      if (y < rh - 1 && mask[i + rw] && !comp[i + rw]) { comp[i + rw] = 1; stack.push(i + rw); }
    }
    // 테이블이나 옆 영수증과 붙어서 영역 가장자리까지 번졌으면 믿지 않는다
    if (edgeTouch > 2 * (rw + rh) * 0.08) return null;

    // 각 모서리 방향으로 가장 멀리 있는 점
    const ccx = cx, ccy = cy;
    const out = quad.map(([qx, qy]) => {
      const dx = (qx - x0) / step - ccx, dy = (qy - y0) / step - ccy;
      const len = Math.hypot(dx, dy) || 1, ux = dx / len, uy = dy / len;
      let best = -Infinity, bx = 0, by = 0;
      for (let k = 0; k < pts.length; k += 2) {
        const v = (pts[k] - ccx) * ux + (pts[k + 1] - ccy) * uy;
        if (v > best) { best = v; bx = pts[k]; by = pts[k + 1]; }
      }
      return [x0 + (bx + 0.5) * step, y0 + (by + 0.5) * step];
    });

    // 검증: 넓이와 모서리 위치가 Claude 값과 크게 다르면 버린다
    const ratio = quadArea(out) / quadArea(quad);
    const diag = Math.hypot(bw, bh);
    const far = out.some(([x, y], i) => Math.hypot(x - quad.at(i)[0], y - quad.at(i)[1]) > diag * 0.15);
    if (ratio < 0.7 || ratio > 1.35 || far) return null;
    return out;
  }

  return { claudeSize, loadForClaude, detect, refine, grayOf, quadArea };
})();
