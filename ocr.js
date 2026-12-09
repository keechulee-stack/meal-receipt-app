// 영수증 글자 인식.
// 지금은 무료 Tesseract(휴대폰 안에서 실행)를 쓰고, 나중에 Claude API로 바꿀 수 있게
// "엔진"만 갈아끼우는 구조로 만들었다. 엔진은 { read(blob, onProgress) → { text, fields } } 모양이면 된다.
// fields = { date: 'YYYY-MM-DD' | '', store: '', amount: 숫자 | 0 }

// ---------- 인식된 글자에서 날짜·상호·금액 뽑기 ----------
const ReceiptParser = (() => {
  const pad = (n) => String(n).padStart(2, '0');
  const squash = (s) => s.replace(/\s+/g, '');

  function validDate(y, m, d) {
    if (y < 100) y += 2000;
    if (y < 2015 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return '';
    const dt = new Date(y, m - 1, d);
    if (dt.getMonth() !== m - 1) return '';
    return `${y}-${pad(m)}-${pad(d)}`;
  }

  function findDate(lines) {
    const pats = [
      /(20\d{2})\s*[-./년]\s*(\d{1,2})\s*[-./월]\s*(\d{1,2})/,  // 2026-12-08, 2026.12.08, 2026년 12월 8일
      /(20\d{2})(\d{2})(\d{2})/,                                // 20261208
      /(?<!\d)(\d{2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{1,2})(?!\d)/, // 26-12-08
    ];
    // "일시/거래일/판매일" 같은 말이 있는 줄을 먼저 본다
    const keyed = lines.filter((l) => /(일시|일자|거래일|판매일|결제일|승인일|날짜)/.test(squash(l)));
    for (const group of [keyed, lines]) {
      for (const l of group) {
        for (const p of pats) {
          const m = l.match(p);
          if (m) {
            const v = validDate(+m[1], +m[2], +m[3]);
            if (v) return v;
          }
        }
      }
    }
    return '';
  }

  // 줄에서 금액처럼 보이는 숫자들 (1,000 / 12000 / 12.000 등)
  function numbersIn(line) {
    const out = [];
    const re = /(?<![\d-])(\d{1,3}(?:[,.]\d{3})+|\d{3,7})(?![\d-])/g;
    let m;
    while ((m = re.exec(line))) {
      const n = Number(m[1].replace(/[,.]/g, ''));
      if (n >= 100 && n <= 3000000) out.push(n);
    }
    return out;
  }

  const AMOUNT_KEYS = [
    /(받을금액|결제금액|청구금액|승인금액|카드결제|결제액|실결제)/,
    /(합계금액|총합계|총결제|총금액|총액|합계|총계)/,
    /(판매금액|매출금액|금액)/,
  ];
  const NOT_AMOUNT = /(부가세|부가가치세|과세|면세|공급가|봉사료|할인|거스름|잔돈|포인트|사업자|전화|TEL|카드번호|승인번호|No\.)/i;

  function findAmount(lines) {
    for (const key of AMOUNT_KEYS) {
      let best = 0;
      lines.forEach((l, i) => {
        const s = squash(l);
        if (!key.test(s) || NOT_AMOUNT.test(s)) return;
        // 금액이 다음 줄에 따로 찍히는 영수증도 있다
        let nums = numbersIn(l);
        if (!nums.length) nums = numbersIn(lines[i + 1] || '');
        nums.forEach((n) => { if (n > best) best = n; });
      });
      if (best) return best;
    }
    // 키워드를 못 찾으면: 쉼표가 들어간 숫자 중 가장 큰 값
    let best = 0;
    lines.forEach((l) => {
      if (NOT_AMOUNT.test(squash(l))) return;
      (l.match(/\d{1,3}(?:,\d{3})+/g) || []).forEach((t) => {
        const n = Number(t.replace(/,/g, ''));
        if (n <= 3000000 && n > best) best = n;
      });
    });
    return best;
  }

  const NOT_STORE = /(영수증|전표|매출|사업자|등록번호|주소|전화|TEL|대표|일시|날짜|카드|승인|POS|번호|고객|손님|테이블|주문|[0-9]{3,})/i;

  function cleanStore(s) {
    if (/^([가-힣]\s)+[가-힣]/.test(s.trim())) s = s.replace(/(?<=[가-힣])\s(?=[가-힣])/g, ''); // '스 타 벅 스' → '스타벅스'
    return s.replace(/^[\s:：\-|]+/, '').replace(/[|_~]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 30);
  }

  function findStore(lines) {
    for (const l of lines) {
      const m = l.match(/(상\s*호|가\s*맹\s*점\s*명?|매\s*장\s*명|점\s*포\s*명)\s*[:：]?\s*(.+)/);
      if (m) {
        const v = cleanStore(m[2]);
        if (v.replace(/[^가-힣A-Za-z]/g, '').length >= 2) return v;
      }
    }
    // 맨 위쪽 몇 줄 중 한글이 2자 이상이고 잡다한 정보가 아닌 첫 줄
    for (const l of lines.slice(0, 6)) {
      const hangul = (l.match(/[가-힣]/g) || []).length;
      if (hangul >= 2 && !NOT_STORE.test(squash(l))) return cleanStore(l);
    }
    return '';
  }

  function parse(text) {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return { date: findDate(lines), store: findStore(lines), amount: findAmount(lines) };
  }

  return { parse };
})();

// ---------- 엔진: Tesseract (무료, 휴대폰 안에서 실행) ----------
// 처음 한 번 인식 엔진과 한글 데이터(약 10MB)를 받아오고, 그 뒤로는 휴대폰에 보관해 둔 걸 쓴다.
const TesseractEngine = (() => {
  const CDN = 'https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/tesseract.min.js';
  let workerPromise;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      if (window.Tesseract) return resolve();
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('인식 엔진을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.'));
      document.head.appendChild(s);
    });
  }

  let progressCb = () => {};
  async function getWorker() {
    if (!workerPromise) {
      workerPromise = (async () => {
        const paths = window.OCR_PATHS || {}; // 테스트할 때만 로컬 경로로 바꿔 끼운다
        await loadScript(paths.script || CDN);
        const opts = { logger: (m) => progressCb(m) };
        ['workerPath', 'corePath', 'langPath'].forEach((k) => paths[k] && (opts[k] = paths[k]));
        return Tesseract.createWorker(['kor', 'eng'], 1, opts);
      })();
      workerPromise.catch(() => { workerPromise = null; });
    }
    return workerPromise;
  }

  return {
    name: 'tesseract',
    async read(blob, onProgress = () => {}) {
      progressCb = (m) => {
        if (m.status === 'recognizing text') onProgress(`글자 읽는 중 ${Math.round(m.progress * 100)}%`);
        else if (/load|init/.test(m.status)) onProgress('인식 엔진 준비 중 (처음 한 번만 오래 걸려요)');
      };
      const worker = await getWorker();
      const { data } = await worker.recognize(blob);
      return { text: data.text, fields: ReceiptParser.parse(data.text) };
    },
  };
})();

// ---------- 엔진: Claude (중계 서버를 거쳐 Claude API 사용) ----------
// 중계 서버 주소는 config.js의 OCR_SERVER_URL, 앱 암호는 각자 설정 화면에서 넣는다.
const ClaudeEngine = (() => {
  return {
    name: 'claude',
    ready() { return !!(window.OCR_SERVER_URL && localStorage.getItem('passcode')); },
    async read(blob, onProgress = () => {}) {
      onProgress('Claude가 영수증 읽는 중…');
      let res;
      try {
        res = await fetch(window.OCR_SERVER_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'image/jpeg', 'X-App-Passcode': localStorage.getItem('passcode') || '' },
          body: blob,
        });
      } catch {
        throw new Error('인식 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.');
      }
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `인식 서버 오류 (${res.status})`);
      return {
        text: '',
        fields: { date: body.date || '', store: body.store || '', amount: Number(body.amount) || 0 },
      };
    },
  };
})();

// 서버 주소와 앱 암호가 있으면 Claude, 없으면 무료 Tesseract
const OCR = {
  read(blob, onProgress) {
    return (ClaudeEngine.ready() ? ClaudeEngine : TesseractEngine).read(blob, onProgress);
  },
};
