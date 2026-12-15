// 한 달 치 식대 PDF 만들기 + 메일 보내기.
// 1쪽~: 회사 양식 "N월 독신자 식대" (번호/날짜/이름(상호)/금액/서명, 30줄 + 소계)
// 이어서: 영수증 사진 증빙 (한 쪽에 4장)
// 한글 글꼴을 PDF에 넣지 않으려고, 각 쪽을 캔버스에 그린 뒤 JPEG 그림으로 PDF에 붙인다.
const Report = (() => {
  const W = 1240, H = 1754;            // A4 약 150dpi
  const PT_W = 595.28, PT_H = 841.89;  // A4 (pt)
  const ROWS = 30;
  const FONT = '"Apple SD Gothic Neo","Malgun Gothic","Noto Sans KR","Noto Sans CJK KR",sans-serif';
  const won = (n) => (Number(n) || 0).toLocaleString('ko-KR');

  function newPage() {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#000'; g.strokeStyle = '#000'; g.textBaseline = 'middle';
    return { c, g };
  }
  const font = (g, px, weight = 400) => { g.font = `${weight} ${px}px ${FONT}`; };
  function line(g, x1, y1, x2, y2, w = 1.5) { g.lineWidth = w; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); }
  function fitText(g, text, maxW) {
    if (g.measureText(text).width <= maxW) return text;
    let t = text;
    while (t.length && g.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }

  // 회사 양식 한 쪽
  function formPage({ monthNum, name, rows, startNo, signature, showTotal, total }) {
    const { c, g } = newPage();
    const L = 110, R = W - 110;
    font(g, 40, 500); g.textAlign = 'center';
    g.fillText(`${monthNum}월          독신자 식대`, W / 2, 175);
    // 성명 칸
    font(g, 24); g.textAlign = 'right'; g.fillText('성명:', R - 230, 268);
    g.lineWidth = 2; g.strokeRect(R - 215, 245, 215, 46);
    g.textAlign = 'center'; g.fillText(name || '', R - 107, 268);
    // 표
    const cols = [L, L + 100, L + 270, R - 330, R - 170, R]; // 번호|날짜|이름|금액|서명
    const top = 300, headH = 46, rowH = 41;
    const bottom = top + headH + rowH * ROWS + headH;
    font(g, 22); g.textAlign = 'center';
    ['번호', '날짜', '이름', '금액', '서명'].forEach((t, i) => g.fillText(t, (cols[i] + cols[i + 1]) / 2, top + headH / 2));
    for (let i = 0; i < ROWS; i++) {
      const y = top + headH + rowH * i, cy = y + rowH / 2;
      const r = rows[i];
      font(g, 21); g.textAlign = 'center'; g.fillText(String(startNo + i), (cols[0] + cols[1]) / 2, cy);
      if (!r) continue;
      g.fillText(r.date, (cols[1] + cols[2]) / 2, cy);
      g.textAlign = 'left'; g.fillText(fitText(g, r.store || '', cols[3] - cols[2] - 24), cols[2] + 12, cy);
      g.textAlign = 'right'; g.fillText(won(r.claim), cols[4] - 12, cy);
      if (signature) {
        const sh = rowH - 8, sw = Math.min(cols[5] - cols[4] - 16, sh * signature.width / signature.height);
        g.filter = 'brightness(0)'; // 서명은 검정으로
        g.drawImage(signature, (cols[4] + cols[5] - sw) / 2, y + 4, sw, sh);
        g.filter = 'none';
      }
    }
    // 소계
    const sy = top + headH + rowH * ROWS;
    font(g, 22, 500); g.textAlign = 'center';
    g.fillText('소계', (cols[0] + cols[3]) / 2, sy + headH / 2);
    if (showTotal) { g.textAlign = 'right'; g.fillText(won(total), cols[4] - 12, sy + headH / 2); }
    // 선
    for (let i = 0; i <= ROWS; i++) line(g, L, top + headH + rowH * i, R, top + headH + rowH * i, 1.2);
    line(g, L, top + headH, R, top + headH, 3);
    line(g, L, sy, R, sy, 3);
    cols.forEach((x, i) => line(g, x, top, x, i === 0 || i === 5 || i === 3 || i === 4 ? bottom : sy, i === 0 || i === 5 ? 3 : 1.2));
    line(g, L, top, R, top, 3); line(g, L, bottom, R, bottom, 3);
    return c;
  }

  // 사진 열기: createImageBitmap 이 안 되면 <img> 로 한 번 더 시도. 둘 다 안 되면 null.
  async function decodeImage(blob) {
    if (!(blob instanceof Blob) || !blob.size) return null;
    try { return await createImageBitmap(blob); } catch {}
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image(); img.src = url;
      await img.decode();
      return img.naturalWidth ? img : null;
    } catch { return null; } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
  }
  // 사진이 열리는지 확인 (보내기 전 점검용)
  async function checkPhoto(blob) {
    const img = await decodeImage(blob);
    if (img && img.close) img.close();
    return !!img;
  }

  // 증빙 한 쪽 (최대 4장)
  async function evidencePage({ monthNum, name, items, pageNo, pageCount }) {
    const { c, g } = newPage();
    const L = 90, R = W - 90;
    font(g, 30, 500); g.textAlign = 'left'; g.fillText(`${monthNum}월 식대 영수증 증빙`, L, 95);
    font(g, 20); g.textAlign = 'right'; g.fillStyle = '#555';
    g.fillText(`${name ? name + ' · ' : ''}${pageNo}/${pageCount}쪽`, R, 95); g.fillStyle = '#000';
    const gap = 28, cw = (R - L - gap) / 2, ch = (H - 150 - 70 - gap) / 2;
    for (const [i, it] of items.entries()) {
      const x = L + (i % 2) * (cw + gap), y = 150 + Math.floor(i / 2) * (ch + gap);
      g.strokeStyle = '#aaa'; g.lineWidth = 1.5; g.strokeRect(x, y, cw, ch); g.strokeStyle = '#000';
      font(g, 20); g.textAlign = 'left';
      g.fillText(fitText(g, `${it.no}. ${it.date.slice(5)} ${it.store || ''}`, cw * 0.55), x + 14, y + 26);
      g.textAlign = 'right';
      if (it.amount > it.claim) { g.fillText(`${won(it.claim)}원 (영수증 ${won(it.amount)}원)`, x + cw - 14, y + 26); }
      else g.fillText(`${won(it.claim)}원`, x + cw - 14, y + 26);
      const bx = x + 12, by = y + 50, bw = cw - 24, bh = ch - 62;
      const img = await decodeImage(it.image);
      if (img) {
        const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
        const s = Math.min(bw / w, bh / h);
        const dw = w * s, dh = h * s;
        g.drawImage(img, bx + (bw - dw) / 2, by + (bh - dh) / 2, dw, dh);
        img.close && img.close();
      } else {
        font(g, 18); g.textAlign = 'center'; g.fillStyle = '#888'; g.fillText('사진을 불러오지 못했어요', bx + bw / 2, by + bh / 2); g.fillStyle = '#000';
      }
    }
    return c;
  }

  // 출력물은 전부 흑백으로
  function toGray(c) {
    const g = c.getContext('2d'), img = g.getImageData(0, 0, c.width, c.height), d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      d[i] = d[i + 1] = d[i + 2] = v;
    }
    g.putImageData(img, 0, 0);
    return c;
  }

  // JPEG 쪽들로 PDF 만들기 (외부 라이브러리 없이)
  async function toPdf(canvases) {
    const jpgs = [];
    for (const c of canvases) {
      toGray(c);
      const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
      jpgs.push(new Uint8Array(await blob.arrayBuffer()));
    }
    const enc = new TextEncoder();
    const parts = []; const offsets = []; let len = 0;
    const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const n = jpgs.length;
    // 객체 번호: 1 카탈로그, 2 페이지들, 그다음 쪽마다 (페이지, 그림, 내용) 3개
    const obj = (id, body) => { offsets[id] = len; push(`${id} 0 obj\n`); body(); push('\nendobj\n'); };
    obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
    const kids = Array.from({ length: n }, (_, i) => `${3 + i * 3} 0 R`).join(' ');
    obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
    jpgs.forEach((jpg, i) => {
      const p = 3 + i * 3, im = p + 1, ct = p + 2;
      obj(p, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PT_W} ${PT_H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${ct} 0 R >>`));
      obj(im, () => { push(`<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); push(jpg); push('\nendstream'); });
      const draw = `q ${PT_W} 0 0 ${PT_H} 0 0 cm /Im0 Do Q`;
      obj(ct, () => push(`<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`));
    });
    const xref = len, total = 3 + n * 3;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
    push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  async function loadSignature(dataUrl) {
    if (!dataUrl) return null;
    const img = new Image(); img.src = dataUrl;
    await img.decode().catch(() => null);
    return img.width ? img : null;
  }

  // month: 'YYYY-MM', rows: DB 기록, profile: { name, signature(dataURL) }, cap: 상한
  async function build(month, rows, profile, cap) {
    const monthNum = Number(month.split('-')[1]);
    const list = rows.map((r, i) => ({ ...r, no: i + 1, claim: cap > 0 ? Math.min(r.amount || 0, cap) : (r.amount || 0) }));
    const total = list.reduce((a, r) => a + r.claim, 0);
    const signature = await loadSignature(profile.signature);
    const pages = [];
    const formCount = Math.max(1, Math.ceil(list.length / ROWS));
    for (let p = 0; p < formCount; p++) {
      pages.push(formPage({ monthNum, name: profile.name, rows: list.slice(p * ROWS, (p + 1) * ROWS), startNo: p * ROWS + 1, signature, showTotal: p === formCount - 1, total }));
    }
    const withPhoto = list.filter((r) => r.image || r.photoBroken);
    const evCount = Math.ceil(withPhoto.length / 4);
    for (let p = 0; p < evCount; p++) {
      pages.push(await evidencePage({ monthNum, name: profile.name, items: withPhoto.slice(p * 4, p * 4 + 4), pageNo: p + 1, pageCount: evCount }));
    }
    return toPdf(pages);
  }

  async function blobToBase64(blob) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  // Apps Script로 보내기 (본인 + 담당자)
  async function send({ pdf, to, name, monthLabel }) {
    let res;
    try {
      res = await fetch(window.MAIL_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // 미리 묻는 요청(CORS) 없이 보내려고 text/plain
        body: JSON.stringify({ passcode: localStorage.getItem('passcode') || '', to, name, month: monthLabel, pdf: await blobToBase64(pdf) }),
      });
    } catch {
      throw new Error('메일 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
    }
    const body = await res.json().catch(() => ({}));
    if (!body.ok) throw Object.assign(new Error(body.error || '메일을 보내지 못했어요.'), { status: body.status });
    return body;
  }

  return { build, send, checkPhoto };
})();
