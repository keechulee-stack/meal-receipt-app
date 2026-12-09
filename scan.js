// 사진 → "스캔한 것 같은" 영수증 이미지로 바꾸는 부분.
// 1) 사진을 작업용 크기로 줄여 불러오기  2) 네 모서리로 원근 보정해서 펴기
// 3) 흑백 + 밝기 보정(종이는 하얗게, 글씨는 진하게)  4) JPEG로 압축(목표 300KB 이하)
const Scan = (() => {
  const WORK_MAX = 2000;   // 자르기 화면에서 쓰는 사진 최대 변 길이
  const OUT_MAX = 1600;    // 저장할 이미지 최대 변 길이
  const TARGET_BYTES = 300 * 1024;

  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        // 요즘 브라우저는 사진의 회전 정보(EXIF)를 자동 반영해서 그려준다.
        const scale = Math.min(1, WORK_MAX / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * scale);
        c.height = Math.round(img.naturalHeight * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('사진을 열 수 없어요.')); };
      img.src = url;
    });
  }

  function rotate90(canvas) {
    const c = document.createElement('canvas');
    c.width = canvas.height;
    c.height = canvas.width;
    const ctx = c.getContext('2d');
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(canvas, 0, 0);
    return c;
  }

  // 8x8 연립방정식 풀이 (가우스 소거)
  function solve(A, b) {
    const n = b.length;
    for (let i = 0; i < n; i++) {
      let p = i;
      for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
      [A[i], A[p]] = [A[p], A[i]];
      [b[i], b[p]] = [b[p], b[i]];
      for (let r = i + 1; r < n; r++) {
        const f = A[r][i] / A[i][i];
        for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
        b[r] -= f * b[i];
      }
    }
    const x = new Array(n);
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i];
      for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
      x[i] = s / A[i][i];
    }
    return x;
  }

  // 출력 사각형 좌표 → 원본 사진 좌표로 보내는 변환(호모그래피)
  function homography(from, to) {
    const A = [], b = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = from[i], [u, v] = to[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
      A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
    }
    const h = solve(A, b);
    return [...h, 1];
  }

  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  // corners: [좌상, 우상, 우하, 좌하] (원본 캔버스 좌표)
  function warp(src, corners) {
    const [tl, tr, br, bl] = corners;
    let w = Math.max(dist(tl, tr), dist(bl, br));
    let h = Math.max(dist(tl, bl), dist(tr, br));
    const s = Math.min(1, OUT_MAX / Math.max(w, h));
    w = Math.max(1, Math.round(w * s));
    h = Math.max(1, Math.round(h * s));

    const H = homography([[0, 0], [w, 0], [w, h], [0, h]], corners);
    const sw = src.width, sh = src.height;
    const sdata = src.getContext('2d').getImageData(0, 0, sw, sh).data;
    const out = new Uint8ClampedArray(w * h); // 흑백 한 채널

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const d = H[6] * x + H[7] * y + 1;
        let sx = (H[0] * x + H[1] * y + H[2]) / d;
        let sy = (H[3] * x + H[4] * y + H[5]) / d;
        if (sx < 0) sx = 0; else if (sx > sw - 1.001) sx = sw - 1.001;
        if (sy < 0) sy = 0; else if (sy > sh - 1.001) sy = sh - 1.001;
        const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
        const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4;
        // 밝기(회색값) = 0.299R + 0.587G + 0.114B, 주변 4픽셀 보간
        const g = (i) => 0.299 * sdata[i] + 0.587 * sdata[i + 1] + 0.114 * sdata[i + 2];
        out[y * w + x] =
          (g(i00) * (1 - fx) + g(i10) * fx) * (1 - fy) +
          (g(i01) * (1 - fx) + g(i11) * fx) * fy;
      }
    }
    return { gray: out, w, h };
  }

  // 종이는 하얗게, 글씨는 진하게 (히스토그램 기반 레벨 보정)
  function enhance({ gray, w, h }) {
    const hist = new Uint32Array(256);
    for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
    const pct = (p) => {
      const target = gray.length * p;
      let acc = 0;
      for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= target) return v; }
      return 255;
    };
    const black = pct(0.01);
    const white = Math.max(black + 30, pct(0.6)); // 영수증은 대부분 종이 → 중간값 위쪽을 하얀색으로
    const lut = new Uint8ClampedArray(256);
    for (let v = 0; v < 256; v++) {
      const t = Math.min(1, Math.max(0, (v - black) / (white - black)));
      lut[v] = Math.round(255 * Math.pow(t, 1.4)); // 글씨를 조금 더 진하게
    }
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let i = 0, j = 0; i < gray.length; i++, j += 4) {
      const v = lut[gray[i]];
      img.data[j] = img.data[j + 1] = img.data[j + 2] = v;
      img.data[j + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return c;
  }

  function toBlob(canvas, q) {
    return new Promise((r) => canvas.toBlob(r, 'image/jpeg', q));
  }

  async function compress(canvas) {
    let q = 0.7, blob = await toBlob(canvas, q);
    while (blob.size > TARGET_BYTES && q > 0.35) {
      q -= 0.1;
      blob = await toBlob(canvas, q);
    }
    if (blob.size > TARGET_BYTES) { // 그래도 크면 크기를 줄인다
      const s = Math.sqrt(TARGET_BYTES / blob.size);
      const c = document.createElement('canvas');
      c.width = Math.round(canvas.width * s);
      c.height = Math.round(canvas.height * s);
      c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
      blob = await toBlob(c, q);
    }
    return blob;
  }

  async function process(src, corners) {
    const warped = warp(src, corners);
    const enhanced = enhance(warped);
    return compress(enhanced);
  }

  return { loadImage, rotate90, process };
})();

// 자르기 화면: 사진 위에 네 모서리 동그라미를 끌어서 영역을 정한다.
const CropEditor = (() => {
  let src, canvas, ctx, corners, scale, dragging = -1;
  const HANDLE = 14;

  function defaultCorners() {
    const mx = src.width * 0.06, my = src.height * 0.06;
    return [[mx, my], [src.width - mx, my], [src.width - mx, src.height - my], [mx, src.height - my]];
  }

  function layout() {
    const stage = canvas.parentElement;
    const maxW = stage.clientWidth - 24, maxH = stage.clientHeight - 24;
    scale = Math.min(maxW / src.width, maxH / src.height, 1);
    canvas.width = Math.round(src.width * scale);
    canvas.height = Math.round(src.height * scale);
    draw();
  }

  function draw() {
    ctx.drawImage(src, 0, 0, canvas.width, canvas.height);
    const p = corners.map(([x, y]) => [x * scale, y * scale]);
    // 바깥 영역 어둡게
    ctx.save();
    ctx.fillStyle = 'rgba(0,0,0,.45)';
    ctx.beginPath();
    ctx.rect(0, 0, canvas.width, canvas.height);
    ctx.moveTo(p[0][0], p[0][1]);
    for (let i = 3; i >= 1; i--) ctx.lineTo(p[i][0], p[i][1]);
    ctx.closePath();
    ctx.fill('evenodd');
    ctx.restore();
    ctx.strokeStyle = '#f2b8a8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    p.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    p.forEach(([x, y]) => {
      ctx.beginPath();
      ctx.arc(x, y, HANDLE, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(242,184,168,.35)';
      ctx.fill();
      ctx.stroke();
    });
  }

  function pos(e) {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)];
  }

  function onDown(e) {
    const [x, y] = pos(e);
    let best = -1, bestD = 40;
    corners.forEach(([cx, cy], i) => {
      const d = Math.hypot(cx * scale - x, cy * scale - y);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best >= 0) {
      dragging = best;
      canvas.setPointerCapture(e.pointerId);
      e.preventDefault();
    }
  }
  function onMove(e) {
    if (dragging < 0) return;
    const [x, y] = pos(e);
    corners[dragging] = [
      Math.min(src.width, Math.max(0, x / scale)),
      Math.min(src.height, Math.max(0, y / scale)),
    ];
    draw();
    e.preventDefault();
  }
  function onUp() { dragging = -1; }

  function init(canvasEl) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');
    canvas.addEventListener('pointerdown', onDown);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp);
    window.addEventListener('resize', () => src && layout());
  }

  return {
    init,
    start(sourceCanvas, initial) { src = sourceCanvas; corners = initial ? initial.map((c) => c.slice()) : defaultCorners(); layout(); },
    rotate() { src = Scan.rotate90(src); corners = defaultCorners(); layout(); },
    result() { return { src, corners: corners.map((c) => c.slice()) }; },
  };
})();
