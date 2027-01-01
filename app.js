// 화면 전환과 버튼 동작
const $ = (id) => document.getElementById(id);
const won = (n) => (Number(n) || 0).toLocaleString('ko-KR') + '원';
const onlyDigits = (s) => String(s || '').replace(/[^\d]/g, '');
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const state = {
  month: todayStr().slice(0, 7), // 'YYYY-MM'
  editing: null,                 // 수정 중인 영수증 (새로 만들 땐 image만 있음)
};

function getCap() { return Number(localStorage.getItem('cap') || 0); }
// 청구 금액 = 영수증 금액과 한 건당 상한 중 작은 값 (영수증 금액은 그대로 보관)
function claimOf(amount, cap = getCap()) { return cap > 0 ? Math.min(amount || 0, cap) : (amount || 0); }
function setCap(v) { v ? localStorage.setItem('cap', String(v)) : localStorage.removeItem('cap'); }

function show(screen) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + screen));
  window.scrollTo(0, 0);
}
function busy(on, msg) {
  $('busy').hidden = !on;
  if (msg) $('busy-msg').textContent = msg;
  if (!on) stopEta();
}

// ---------- 인식 시간 예측: 실제로 걸린 시간을 폰에 기록해 최근 평균을 보여준다 ----------
const ETA_DEFAULT = 10; // 기록이 없을 때 기본값(초)
function etaSeconds() {
  const t = JSON.parse(localStorage.getItem('ocrTimes') || '[]');
  if (!t.length) return ETA_DEFAULT;
  return Math.max(2, Math.round(t.reduce((a, b) => a + b, 0) / t.length));
}
function recordTime(sec) {
  const t = JSON.parse(localStorage.getItem('ocrTimes') || '[]');
  t.push(Math.round(sec * 10) / 10);
  localStorage.setItem('ocrTimes', JSON.stringify(t.slice(-5)));
}
let etaTimer = null;
function startEta() {
  const est = etaSeconds();
  const t0 = performance.now();
  $('busy-eta').hidden = false;
  const tick = () => {
    const s = (performance.now() - t0) / 1000;
    // 예상 시간까지 90%까지 차고, 넘으면 99%까지 천천히
    const pct = s < est ? (s / est) * 90 : 90 + 9 * (1 - Math.exp(-(s - est) / est));
    $('busy-bar').style.width = pct.toFixed(1) + '%';
    $('busy-time').textContent = s < est
      ? `보통 약 ${est}초 걸려요 · ${Math.floor(s)}초`
      : `조금 더 걸리고 있어요 · ${Math.floor(s)}초`;
  };
  tick();
  etaTimer = setInterval(tick, 250);
  return () => { const s = (performance.now() - t0) / 1000; stopEta(); return s; };
}
function stopEta() {
  clearInterval(etaTimer); etaTimer = null;
  $('busy-eta').hidden = true;
}
let toastTimer;
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 2200);
}

// ---------- 목록 ----------
async function renderList() {
  const [y, m] = state.month.split('-');
  $('month-label').textContent = `${y}.${m}`;
  $('paper-title').textContent = `*** ${Number(m)}월 식대 ***`;
  const rows = await DB.listMonth(state.month);
  const cap = getCap();

  const ul = $('receipt-list');
  ul.innerHTML = '';
  const lis = new Map();
  const token = ++listToken;
  let total = 0;
  for (const r of rows) {
    total += claimOf(r.amount, cap);
    const isOver = cap > 0 && r.amount > cap;
    const li = document.createElement('li');
    if (isOver) li.className = 'over';
    li.innerHTML = '<button type="button"><span class="date"></span><span class="store"></span><span class="amount"></span></button>';
    li.querySelector('.date').textContent = r.date.slice(5).replace('-', '/');
    li.querySelector('.store').textContent = (r.store || '(상호 없음)') + (isOver ? '*' : '');
    li.querySelector('.amount').textContent = won(claimOf(r.amount, cap));
    if (isOver) {
      const real = document.createElement('span');
      real.className = 'real';
      real.textContent = `영수증 ${won(r.amount)}`;
      li.querySelector('.amount').appendChild(real);
    }
    li.querySelector('button').addEventListener('click', () => openEdit(r));
    ul.appendChild(li);
    lis.set(r.id, li);
  }
  $('sum-count').textContent = `청구 합계 ${rows.length}건`;
  $('sum-total').textContent = won(total);
  $('empty-msg').hidden = rows.length > 0;
  updateSendButton(rows.length);
  // 사진이 열리는지 확인해서 깨진 건 빨갛게 표시 (B안)
  const bad = await findBroken(rows);
  if (token !== listToken) return;
  for (const r of bad) {
    const li = lis.get(r.id);
    if (!li) continue;
    li.classList.add('bad');
    const tag = document.createElement('span');
    tag.className = 'tag'; tag.textContent = '사진 다시 찍기';
    tag.addEventListener('click', (e) => { e.stopPropagation(); startRetake(r); });
    li.querySelector('.amount').before(tag);
  }
  updateSendButton(rows.length, bad.length);
}

// ---------- 사진이 깨진 영수증 찾기 ----------
// 사진을 실제로 열어 보고 안 열리면 '깨짐'. 결과는 기억해 두고(같은 사진은 다시 안 염) 다시 찍으면 지운다.
let listToken = 0;
const photoChecks = new Map(); // 'id:크기' → Promise<bool>
const brokenIds = new Set();
function photoOk(r) {
  if (!r.image) return Promise.resolve(!!r.photoDeleted && !r.photoBroken); // '지난달 사진 정리'로 지운 건 정상
  const key = `${r.id}:${r.image.size}`;
  if (!photoChecks.has(key)) photoChecks.set(key, Report.checkPhoto(r.image));
  return photoChecks.get(key);
}
async function findBroken(rows) {
  const oks = await Promise.all(rows.map(photoOk));
  const bad = rows.filter((r, i) => !oks[i]);
  rows.forEach((r, i) => (oks[i] ? brokenIds.delete(r.id) : brokenIds.add(r.id)));
  return bad;
}

// 보내기 전에 깨진 사진이 있으면 보내지 않고 다시 찍게 한다 (A안)
function openPhotoSheet(bad, rows) {
  $('photo-title').textContent = `사진을 열 수 없는 영수증 ${bad.length}건`;
  const ul = $('photo-list');
  ul.innerHTML = '';
  for (const r of bad) {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><button type="button">다시 찍기</button>';
    li.querySelector('span').textContent = `${rows.indexOf(r) + 1}. ${r.date.slice(5).replace('-', '/')} ${r.store || '(상호 없음)'}`;
    li.querySelector('button').onclick = () => { $('photo-sheet').hidden = true; startRetake(r, true); };
    ul.appendChild(li);
  }
  $('photo-sheet').hidden = false;
}

// ---------- 사진만 다시 찍기 ----------
// 날짜·상호·금액은 그대로 두고 사진만 바꾼다.
function startRetake(r, fromSheet = false) {
  state.retake = { record: r, fromSheet };
  if (Camera.supported()) return Camera.open((file) => { file ? retakePhoto(file) : (state.retake = null); });
  $('retake-input').click(); // 누른 바로 그 순간에 열어야 휴대폰이 카메라를 띄워 준다
}
async function onRetakePhoto(e) {
  const file = e.target.files[0];
  e.target.value = '';
  return retakePhoto(file);
}
async function retakePhoto(file) {
  if (!file || !state.retake) return;
  if (!ClaudeEngine.ready()) return needPasscode('앱 암호를 먼저 넣어 주세요.');
  busy(true, '사진 준비 중…');
  let canvas, corners;
  try {
    canvas = await MultiScan.loadForClaude(file);
    busy(true, 'Claude가 영수증 찾는 중…');
    const done = startEta();
    const found = await MultiScan.detect(canvas).catch((err) => { console.error(err); return []; });
    recordTime(done());
    // 여러 장이 찍혔으면 금액이 같은 영수증을 고른다
    const want = state.retake.record;
    const hit = found.find((f) => Number(f.amount) === Number(want.amount)) || found[0];
    if (hit) corners = MultiScan.refine(MultiScan.grayOf(canvas), hit.corners) || hit.corners;
  } catch (err) {
    console.error(err);
    busy(false);
    return toast('사진을 열지 못했어요. 다시 찍어 주세요.');
  }
  busy(false);
  openCrop(canvas, 'retake', corners);
}
async function finishRetake(image) {
  const { record, fromSheet } = state.retake;
  state.retake = null;
  const fresh = (await DB.get(record.id)) || record;
  await DB.put({ ...fresh, image, photoBroken: false });
  brokenIds.delete(record.id);
  show('list');
  await renderList();
  if (!fromSheet) return toast('사진을 바꿨어요.');
  const rows = await DB.listMonth(state.month);
  const bad = await findBroken(rows);
  if (bad.length) openPhotoSheet(bad, rows);
  else toast('모두 고쳤어요. 이제 보낼 수 있어요.');
}

async function shiftMonth(delta) {
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  state.month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const wrap = document.querySelector('.paper-wrap');
  wrap.classList.add(delta > 0 ? 'slide-l' : 'slide-r');
  await renderList();
  requestAnimationFrame(() => wrap.classList.remove('slide-l', 'slide-r'));
}

// 목록 화면을 왼쪽/오른쪽으로 밀면 다음 달/이전 달
function enableSwipe(el) {
  let x0 = null, y0 = 0;
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { x0 = null; return; }
    x0 = e.touches[0].clientX; y0 = e.touches[0].clientY;
  }, { passive: true });
  el.addEventListener('touchend', (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
    x0 = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
  }, { passive: true });
}

// ---------- 사진 → 자르기 ----------
// cropMode: 'single' (한 장 직접 맞추기) | 'fix' (확인 화면의 한 장 모서리 고치기) | 'add' (빠진 영수증 추가)
state.cropMode = 'single';
state.review = null; // { src, items: [{ image, corners, date, store, amount, refined }] }

async function onPhoto(e) {
  const file = e.target.files[0];
  e.target.value = '';
  return usePhoto(file);
}
async function usePhoto(file) {
  if (!file) return;
  if (!ClaudeEngine.ready()) return needPasscode('앱 암호를 먼저 넣어 주세요.');
  return multiPhoto(file);
}

// 암호가 없거나 틀리면 인식하지 않고 설정 화면의 암호 칸으로 보낸다
async function needPasscode(msg) {
  busy(false);
  await openSettings();
  // 토스트는 금방 사라져서, 암호 칸 바로 아래에 계속 남는 문구로 보여준다 (다른 화면에 갔다 오면 원래대로)
  const el = $('s-passcode');
  el.classList.add('need');
  $('ocr-mode').textContent = msg;
  $('ocr-mode').classList.add('need-msg');
  el.scrollIntoView({ block: 'center' });
  el.focus();
}

function openCrop(canvas, mode, corners) {
  state.cropMode = mode;
  $('crop-done').textContent = mode === 'fix' ? '이 모서리로 바꾸기' : mode === 'retake' ? '이 사진으로 바꾸기' : '다음';
  show('crop');
  // 화면이 보인 뒤에 크기를 계산해야 해서 한 프레임 늦춘다
  requestAnimationFrame(() => CropEditor.start(canvas, corners));
}

// ---------- 중복 영수증 걸러내기 ----------
// 날짜·금액이 같고 상호가 같으면(띄어쓰기·기호 무시, 한쪽이 다른 쪽을 포함해도) 같은 영수증으로 본다.
// 결제 시각을 둘 다 읽었는데 다르면 다른 영수증 (같은 가게 점심·저녁).
const normStore = (s) => (s || '').toLowerCase().replace(/[\s()\[\]\-_.·,]/g, '');
function sameReceipt(a, b) {
  if (!a.date || a.date !== b.date || !a.amount || Number(a.amount) !== Number(b.amount)) return false;
  const x = normStore(a.store), y = normStore(b.store);
  if (x && y && !(x === y || x.includes(y) || y.includes(x))) return false;
  if (a.time && b.time && a.time !== b.time) return false;
  return true;
}
// items 중 이미 저장된 기록이나 앞쪽 항목과 같은 것을 빼고 [남은 것, 뺀 개수]를 돌려준다
async function dropDuplicates(items, ignoreId) {
  const months = [...new Set(items.map((it) => (it.date || '').slice(0, 7)).filter(Boolean))];
  const saved = (await Promise.all(months.map((m) => DB.listMonth(m)))).flat().filter((r) => r.id !== ignoreId);
  const keep = [];
  for (const it of items) {
    if (saved.some((r) => sameReceipt(it, r)) || keep.some((k) => sameReceipt(it, k))) continue;
    keep.push(it);
  }
  return [keep, items.length - keep.length];
}

// 사진 한 장 → Claude가 영수증들을 찾고 읽음 → 휴대폰이 모서리 다듬기 + 스캔 보정 → 확인 화면
async function multiPhoto(file) {
  busy(true, '사진 준비 중…');
  let canvas;
  try {
    canvas = await MultiScan.loadForClaude(file);
    busy(true, 'Claude가 영수증 찾는 중…');
    const done = startEta();
    const found = await MultiScan.detect(canvas);
    recordTime(done());
    if (!found.length) {
      busy(false);
      toast('영수증을 찾지 못했어요. 직접 맞춰 주세요.');
      return openCrop(canvas, 'single');
    }
    busy(true, `${found.length}장 자르고 보정하는 중…`);
    await new Promise((r) => setTimeout(r, 30));
    const gray = MultiScan.grayOf(canvas);
    const items = [];
    for (const r of found) {
      const refined = MultiScan.refine(gray, r.corners);
      const corners = refined || r.corners;
      const image = await Scan.process(canvas, corners);
      items.push({ image, corners, refined: !!refined, date: r.date, store: r.store, amount: r.amount, time: r.time });
    }
    const [unique, dup] = await dropDuplicates(items);
    if (!unique.length) {
      busy(false);
      return toast(dup > 1 ? `${dup}장 모두 이미 저장된 영수증이라 뺐어요.` : '이미 저장된 영수증이라 뺐어요.');
    }
    items.splice(0, items.length, ...unique);
    if (dup) setTimeout(() => toast(`이미 있는 영수증 ${dup}장은 뺐어요.`), 300);
    state.review = { src: canvas, items };
    renderReview();
    show('review');
  } catch (err) {
    console.error(err);
    if (err.status === 401) return needPasscode('앱 암호가 맞지 않아요. 다시 넣어 주세요.');
    toast(`${err.message || '인식하지 못했어요.'} 직접 맞춰 주세요.`);
    if (canvas) openCrop(canvas, 'single');
  } finally {
    busy(false);
  }
}

async function onCropDone() {
  busy(true, '스캔 보정 중…');
  // 스피너가 먼저 그려지도록 잠깐 양보
  await new Promise((r) => setTimeout(r, 30));
  try {
    const { src, corners } = CropEditor.result();
    const image = await Scan.process(src, corners);
    if (state.cropMode === 'retake') {
      await finishRetake(image);
    } else if (state.cropMode === 'fix') {
      const it = state.review.items.at(state.fixIndex);
      it.image = image; it.corners = corners; it.refined = true; it.manual = true;
      state.review.src = src;
      renderReview();
      show('review');
    } else if (state.cropMode === 'add') {
      const it = { image, corners, refined: true, manual: true, date: '', store: '', amount: 0, reading: true };
      state.review.items.push(it);
      state.review.src = src;
      renderReview();
      show('review');
      try {
        const { fields } = await OCR.read(image);
        Object.assign(it, { date: fields.date, store: fields.store, amount: fields.amount, time: fields.time || '' });
      } catch (err) {
        console.error(err);
      }
      it.reading = false;
      renderReview();
    } else {
      openEdit({ image, date: todayStr(), store: '', amount: '' }, true);
      runOcr(image);
    }
  } catch (err) {
    console.error(err);
    toast('보정 중 문제가 생겼어요. 다시 시도해 주세요.');
  } finally {
    busy(false);
  }
}

// ---------- 여러 장 확인 ----------
let reviewUrls = [];
function renderReview() {
  const items = state.review.items;
  const cap = getCap();
  reviewUrls.forEach(URL.revokeObjectURL);
  reviewUrls = [];
  $('review-title').textContent = `${items.length}장 확인`;
  $('review-save').textContent = items.length ? `${items.length}장 모두 저장` : '저장할 영수증이 없어요';
  $('review-save').disabled = !items.length;
  const ul = $('review-list');
  ul.innerHTML = '';
  items.forEach((it, i) => {
    const url = URL.createObjectURL(it.image);
    reviewUrls.push(url);
    const li = document.createElement('li');
    li.className = 'review-card';
    li.innerHTML = `
      <div class="thumb"><img alt=""><span class="num"></span></div>
      <div class="fields">
        <input class="date" type="date" aria-label="날짜">
        <input class="store" type="text" placeholder="상호" aria-label="상호" autocomplete="off">
        <span class="unit-wrap"><input class="amt" type="text" inputmode="numeric" placeholder="금액" aria-label="금액" autocomplete="off"><span class="unit">원</span></span>
        <div class="note"></div>
        <div class="acts"><button type="button" class="fix">자르기 수정</button><button type="button" class="rm">제외</button></div>
      </div>`;
    li.querySelector('img').src = url;
    li.querySelector('.num').textContent = String(i + 1);
    const date = li.querySelector('.date'), store = li.querySelector('.store'), amt = li.querySelector('.amt');
    date.value = it.date || '';
    store.value = it.store || '';
    const fmt = (n) => (n ? Number(n).toLocaleString('ko-KR') : '');
    // 금액 칸에는 청구 금액(상한 적용)을 보여주고, 누르면 영수증 금액으로 바뀌어 고칠 수 있다
    const showClaim = () => { amt.value = fmt(claimOf(it.amount, cap)); };
    showClaim();
    const note = li.querySelector('.note');
    const updateNote = () => {
      const a = Number(it.amount) || 0;
      const over = cap > 0 && a > cap;
      amt.classList.toggle('over', over);
      note.className = 'note';
      if (it.reading) note.textContent = '읽는 중…';
      else if (over) { note.innerHTML = ''; note.append(`상한 초과 → ${won(cap)}만 청구`, Object.assign(document.createElement('small'), { className: 'real', textContent: `영수증 ${won(a)}` })); note.classList.add('bad'); }
      else if (!date.value || !a) { note.textContent = `${!date.value ? '날짜' : '금액'}를 확인해 주세요`; note.classList.add('warn'); }
      else if (!it.refined) { note.textContent = '테두리가 정확하지 않을 수 있어요'; note.classList.add('warn'); }
      else note.textContent = '';
    };
    date.oninput = () => { it.date = date.value; updateNote(); };
    store.oninput = () => { it.store = store.value; };
    amt.onfocus = () => { amt.value = fmt(it.amount); };
    amt.onblur = () => { showClaim(); updateNote(); };
    amt.oninput = () => { formatAmountInput(amt); it.amount = Number(onlyDigits(amt.value)); updateNote(); };
    li.querySelector('.fix').onclick = () => { state.fixIndex = i; openCrop(state.review.src, 'fix', it.corners); };
    li.querySelector('.rm').onclick = () => { items.splice(i, 1); renderReview(); };
    updateNote();
    ul.appendChild(li);
  });
}

async function onReviewSave() {
  const items = state.review.items;
  const missing = items.findIndex((it) => !it.date || !it.amount);
  if (missing >= 0) return toast(`${missing + 1}번 영수증의 날짜와 금액을 넣어 주세요.`);
  const [unique, dup] = await dropDuplicates(items);
  if (!unique.length) return toast('모두 이미 저장된 영수증이에요.');
  items.splice(0, items.length, ...unique);
  busy(true, '저장하는 중…');
  try {
    const now = Date.now();
    for (const [i, it] of items.entries()) {
      await DB.put({
        id: crypto.randomUUID ? crypto.randomUUID() : String(now) + i + Math.random(),
        createdAt: now + i,
        image: it.image,
        date: it.date,
        store: (it.store || '').trim(),
        amount: it.amount,
        time: it.time || '',
      });
    }
    // 가장 많이 들어간 달로 이동
    const months = items.map((it) => it.date.slice(0, 7));
    state.month = months.sort((a, b) => months.filter((m) => m === b).length - months.filter((m) => m === a).length).at(0);
    const n = items.length;
    state.review = null;
    show('list');
    await renderList();
    toast(dup ? `${n}장 저장했어요. (이미 있는 ${dup}장은 뺐어요)` : `${n}장 저장했어요.`);
  } catch (err) {
    console.error(err);
    toast('저장하지 못했어요. 저장 공간을 확인해 주세요.');
  } finally {
    busy(false);
  }
}

// ---------- 입력/수정 ----------
let previewUrl;
function openEdit(r, isNew = false) {
  state.editing = { ...r };
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const broken = !!r.id && brokenIds.has(r.id);
  previewUrl = r.image && !broken ? URL.createObjectURL(r.image) : '';
  $('edit-preview').hidden = !previewUrl;
  if (previewUrl) $('edit-preview').src = previewUrl;
  $('edit-retake').hidden = !broken;
  $('edit-size').textContent = broken ? '사진 파일이 손상돼 열 수 없어요. 영수증을 다시 찍어 주세요.'
    : r.image ? `저장 크기 약 ${Math.round(r.image.size / 1024)}KB` : '사진은 정리해서 지웠어요. 날짜·상호·금액만 남아 있어요.';
  $('edit-title').textContent = isNew ? '새 영수증' : '영수증 수정';
  $('edit-delete').hidden = isNew;
  $('f-date').value = r.date || todayStr();
  $('f-store').value = r.store || '';
  $('f-amount').value = r.amount ? Number(r.amount).toLocaleString('ko-KR') : '';
  ['f-date', 'f-store', 'f-amount'].forEach((id) => { $(id).classList.remove('auto'); delete $(id).dataset.touched; });
  $('ocr-status').hidden = true;
  updateOverWarn();
  show('edit');
}

// ---------- 자동 인식 ----------
let ocrToken = 0;
function ocrStatus(msg, kind = '') {
  const el = $('ocr-status');
  el.hidden = !msg;
  el.textContent = msg || '';
  el.className = 'ocr-status ' + kind;
}

async function runOcr(image) {
  const token = ++ocrToken;
  const still = () => token === ocrToken && state.editing && state.editing.image === image;
  ocrStatus('자동 인식 준비 중…');
  try {
    const { fields } = await OCR.read(image, (msg) => still() && ocrStatus(msg));
    if (!still()) return;
    const filled = [];
    const fill = (id, value, label) => {
      const el = $(id);
      if (!value || el.dataset.touched) return; // 사용자가 이미 고친 칸은 건드리지 않는다
      el.value = value;
      el.classList.add('auto');
      filled.push(label);
    };
    fill('f-date', fields.date, '날짜');
    fill('f-store', fields.store, '상호');
    fill('f-amount', fields.amount ? fields.amount.toLocaleString('ko-KR') : '', '금액');
    if (fields.time) state.editing.time = fields.time;
    updateOverWarn();
    if (filled.length) ocrStatus(`자동으로 채운 칸: ${filled.join('·')}. 노란 칸이 맞는지 확인해 주세요.`, 'done');
    else ocrStatus('글자를 제대로 못 읽었어요. 직접 입력해 주세요.', 'fail');
  } catch (err) {
    console.error(err);
    if (still()) ocrStatus(err.message || '자동 인식에 실패했어요. 직접 입력해 주세요.', 'fail');
  }
}

function updateOverWarn() {
  const cap = getCap();
  const amt = Number(onlyDigits($('f-amount').value));
  const over = cap > 0 && amt > cap;
  $('over-warn').hidden = !over;
  $('f-amount').classList.toggle('over', over);
  if (over) $('over-warn').textContent = `상한 초과 → ${won(cap)}만 청구`;
}

async function onSave() {
  const date = $('f-date').value;
  const amount = Number(onlyDigits($('f-amount').value));
  if (!date) return toast('날짜를 입력해 주세요.');
  if (!amount) return toast('금액을 입력해 주세요.');
  const r = state.editing;
  const store = $('f-store').value.trim();
  const [, dup] = await dropDuplicates([{ date, amount, store, time: r.time || '' }], r.id);
  if (dup) return toast('같은 날짜·상호·금액의 영수증이 이미 있어요.');
  const record = {
    ...r,
    id: r.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
    createdAt: r.createdAt || Date.now(),
    image: r.image,
    date,
    store,
    amount,
  };
  try {
    await DB.put(record);
  } catch (err) {
    console.error(err);
    return toast('저장하지 못했어요. 저장 공간을 확인해 주세요.');
  }
  ocrToken++;
  state.month = date.slice(0, 7);
  show('list');
  await renderList();
  toast('저장했어요.');
}

async function onDelete() {
  const r = state.editing;
  if (!r || !r.id) return;
  if (!confirm('이 영수증을 삭제할까요?')) return;
  await DB.remove(r.id);
  show('list');
  renderList();
  toast('삭제했어요.');
}

// ---------- 설정 ----------
async function openSettings() {
  const cap = getCap();
  $('s-cap').value = cap ? cap.toLocaleString('ko-KR') : '';
  const [y, m] = state.month.split('-');
  $('delete-month').textContent = `${y}년 ${Number(m)}월 기록 전체 삭제`;
  $('s-passcode').value = localStorage.getItem('passcode') || '';
  const prof = getProfile();
  $('s-name').value = prof.name; $('s-email').value = prof.email; $('s-manager').value = prof.manager;
  $('s-passcode').type = 'password';
  $('pass-toggle').setAttribute('aria-pressed', 'false');
  updateOcrMode();
  show('settings');
  SigPad.load(prof.signature);
  const info = $('storage-info');
  if (navigator.storage && navigator.storage.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    info.textContent = `사용 중 약 ${(usage / 1024 / 1024).toFixed(1)}MB` + (quota ? ` / 사용 가능 약 ${Math.round(quota / 1024 / 1024).toLocaleString()}MB` : '');
  } else {
    info.textContent = '이 브라우저는 저장 공간 정보를 알려주지 않아요.';
  }
}

function settingsChanged() {
  const p = getProfile();
  return Number(onlyDigits($('s-cap').value)) !== getCap() ||
    $('s-name').value.trim() !== p.name || $('s-email').value.trim() !== p.email ||
    $('s-manager').value.trim() !== p.manager || SigPad.isDirty() ||
    $('s-passcode').value.trim() !== (localStorage.getItem('passcode') || '');
}

// 암호가 맞는지 서버에 빈 요청을 보내 확인한다 (Claude는 부르지 않아서 비용 없음)
async function checkPasscode(pass) {
  if (!window.OCR_SERVER_URL || !pass) return 'skip';
  try {
    const res = await fetch(window.OCR_SERVER_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'image/jpeg', 'X-App-Passcode': pass },
      body: new Blob([]),
    });
    if (res.status === 401) return 'wrong';
    return 'ok'; // 암호가 맞으면 "사진이 비었어요"(413)가 온다
  } catch {
    return 'offline';
  }
}

// ---------- 제출 정보 (성명·메일·서명) ----------
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
function getProfile() {
  return {
    name: localStorage.getItem('name') || '',
    email: localStorage.getItem('email') || '',
    manager: localStorage.getItem('manager') || '',
    signature: localStorage.getItem('signature') || '',
  };
}

// 서명: 설정의 작은 칸을 누르면 전체 화면 서명판이 뜬다 (세로/가로 방향에 맞춰 자동 배치).
// 획을 점 목록으로 기억해 두었다가, 화면이 돌아가면 새 크기에 맞춰 다시 그린다.
const SigPad = (() => {
  let c, g, strokes = [], cur = null, base = null, pending; // pending: undefined=안 바꿈, ''=지움, dataURL=새 서명
  function init(canvas) {
    c = canvas; g = c.getContext('2d');
    c.addEventListener('pointerdown', (e) => {
      e.preventDefault(); c.setPointerCapture(e.pointerId);
      if (!base) base = { w: c.clientWidth, h: c.clientHeight };
      cur = [toBase(e)]; strokes.push(cur); redraw();
    });
    c.addEventListener('pointermove', (e) => { if (!cur) return; cur.push(toBase(e)); redraw(); });
    const end = () => { cur = null; };
    c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
    window.addEventListener('resize', () => { if (!$('sig-ov').hidden) requestAnimationFrame(fit); });
    // iOS: 손가락을 대고 있으면 글자 선택·메뉴가 뜨는 것을 막는다
    const ov = $('sig-ov');
    c.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });
    c.addEventListener('touchmove', (e) => e.preventDefault(), { passive: false });
    ['selectstart', 'contextmenu', 'gesturestart'].forEach((t) => ov.addEventListener(t, (e) => e.preventDefault()));
  }
  // 첫 획을 그린 때의 크기(base)를 기준 좌표로 쓴다
  function scale() {
    if (!base) return { s: 1, ox: 0, oy: 0 };
    const s = Math.min(c.clientWidth / base.w, c.clientHeight / base.h);
    return { s, ox: (c.clientWidth - base.w * s) / 2, oy: (c.clientHeight - base.h * s) / 2 };
  }
  function toBase(e) {
    const r = c.getBoundingClientRect(), { s, ox, oy } = scale();
    return [(e.clientX - r.left - ox) / s, (e.clientY - r.top - oy) / s];
  }
  function fit() {
    const dpr = window.devicePixelRatio || 1;
    c.width = Math.round(c.clientWidth * dpr); c.height = Math.round(c.clientHeight * dpr);
    redraw();
  }
  function redraw() {
    const dpr = window.devicePixelRatio || 1, { s, ox, oy } = scale();
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, c.clientWidth, c.clientHeight);
    g.lineCap = 'round'; g.lineJoin = 'round'; g.strokeStyle = '#111'; g.lineWidth = 4 * Math.max(s, 0.6);
    for (const st of strokes) {
      g.beginPath();
      st.forEach(([x, y], i) => (i ? g.lineTo(ox + x * s, oy + y * s) : g.moveTo(ox + x * s, oy + y * s)));
      if (st.length === 1) g.lineTo(ox + st[0][0] * s + 0.1, oy + st[0][1] * s);
      g.stroke();
    }
  }
  function open() {
    strokes = []; base = null; cur = null;
    $('sig-ov').hidden = false; document.body.classList.add('no-scroll');
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); // 키보드 내리기
    requestAnimationFrame(fit);
  }
  function close() { $('sig-ov').hidden = true; document.body.classList.remove('no-scroll'); window.getSelection && window.getSelection().removeAllRanges(); }
  function clear() { strokes = []; base = null; redraw(); }
  // 그린 부분만 잘라 투명 PNG로
  function exportPng() {
    if (!strokes.length) return '';
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
    for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) {
      if (d[(y * c.width + x) * 4 + 3] > 10) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 <= x0) return '';
    const pad = 8, w = x1 - x0 + pad * 2, h = y1 - y0 + pad * 2;
    const k = Math.min(1, 600 / w); // 너무 크면 줄여서 저장
    const out = document.createElement('canvas'); out.width = Math.round(w * k); out.height = Math.round(h * k);
    out.getContext('2d').drawImage(c, x0 - pad, y0 - pad, w, h, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }
  function done() { pending = exportPng(); showPreview(pending); close(); }
  function showPreview(dataUrl) {
    $('sig-preview').hidden = !dataUrl; $('sig-empty').hidden = !!dataUrl;
    if (dataUrl) $('sig-preview').src = dataUrl;
  }
  function load(dataUrl) { pending = undefined; showPreview(dataUrl); }
  return { init, open, close, clear, done, load, pending: () => pending, isDirty: () => pending !== undefined };
})();

function saveProfile() {
  const set = (k, v) => (v ? localStorage.setItem(k, v) : localStorage.removeItem(k));
  set('name', $('s-name').value.trim());
  set('email', $('s-email').value.trim());
  set('manager', $('s-manager').value.trim());
  if (SigPad.isDirty()) set('signature', SigPad.pending());
}

async function saveSettings() {
  for (const id of ['s-email', 's-manager']) {
    const v = $(id).value.trim();
    if (v && !EMAIL_RE.test(v)) { toast('메일 주소를 확인해 주세요.'); $(id).focus(); return false; }
  }
  saveProfile();
  setCap(Number(onlyDigits($('s-cap').value)));
  const pass = $('s-passcode').value.trim();
  busy(true, '저장하는 중…');
  const check = await checkPasscode(pass);
  busy(false);
  if (check === 'wrong') {
    toast('앱 암호가 틀렸어요. 상한선만 저장했어요.');
  } else {
    pass ? localStorage.setItem('passcode', pass) : localStorage.removeItem('passcode');
    updateOcrMode();
    toast(check === 'offline' ? '저장했어요. (서버 연결은 확인하지 못했어요)' : '저장했어요.');
    // 저장되면 홈(목록) 화면으로
    show('list');
    renderList();
    return true;
  }
  updateOcrMode();
  if (check === 'wrong') {
    $('ocr-mode').textContent = '앱 암호가 틀렸어요. 다시 넣어 주세요.';
    $('ocr-mode').classList.add('need-msg');
    $('s-passcode').classList.add('need');
  }
  return false;
}

function updateOcrMode() {
  $('ocr-mode').classList.remove('need-msg');
  $('s-passcode').classList.remove('need');
  const server = !!window.OCR_SERVER_URL;
  const pass = !!localStorage.getItem('passcode');
  $('ocr-mode').textContent = server && pass
    ? '지금은 Claude로 영수증을 읽어요.'
    : '앱 암호를 넣어야 영수증을 찍을 수 있어요.';
}

// 이번 달 전까지의 영수증 사진만 지운다 (날짜·상호·금액은 남김)
async function onDeleteOldPhotos() {
  const now = new Date();
  const thisMonth = `${now.getFullYear()}-${pad(now.getMonth() + 1)}`;
  const n = await DB.countOldPhotos(thisMonth);
  if (!n) return toast('지울 지난 사진이 없어요.');
  if (!confirm(`지난달까지 영수증 사진 ${n}장을 지울까요?\n날짜·상호·금액 기록은 그대로 남아요. 사진은 되돌릴 수 없어요.`)) return;
  busy(true, '사진 지우는 중…');
  try {
    const done = await DB.deleteOldPhotos(thisMonth);
    toast(`사진 ${done}장을 지웠어요.`);
  } finally {
    busy(false);
  }
  openSettings();
}

async function onDeleteMonth() {
  const [y, m] = state.month.split('-');
  const label = `${y}년 ${Number(m)}월`;
  const rows = await DB.listMonth(state.month);
  if (!rows.length) return toast(`${label}에는 기록이 없어요.`);
  if (!confirm(`${label} 영수증 ${rows.length}건을 모두 삭제할까요?\n되돌릴 수 없어요. 정산 메일을 보낸 뒤에 지우세요.`)) return;
  const n = await DB.deleteMonth(state.month);
  toast(`${n}건을 삭제했어요.`);
  openSettings();
}

function formatAmountInput(el) {
  const d = onlyDigits(el.value);
  el.value = d ? Number(d).toLocaleString('ko-KR') : '';
}

// ---------- PDF 메일 보내기 ----------
function updateSendButton(count, badCount = 0) {
  const m = Number(state.month.split('-')[1]);
  const p = getProfile();
  $('send-pdf').textContent = `${m}월 식대 PDF 메일 보내기`;
  $('send-pdf').disabled = !count;
  $('send-pdf').classList.toggle('warn', !!badCount);
  $('send-sub').classList.toggle('warn', !!badCount);
  if (badCount) { $('send-sub').textContent = `사진을 다시 찍을 영수증이 ${badCount}건 있어요`; return; }
  const sent = localStorage.getItem('sent:' + state.month);
  const who = p.manager ? `본인 ${p.email}\n담당자 ${p.manager}` : `본인 ${p.email}만 (담당자 메일 없음)`;
  $('send-sub').textContent = !count ? '이 달에는 보낼 영수증이 없어요.'
    : !p.email ? '설정에서 본인 메일을 넣어 주세요.'
    : sent ? `${who}\n${m}월 보냄 · ${fmtSent(sent)} (다시 보낼 수 있어요)`
      : who;
}
function fmtSent(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
// 발송 결과 창 (성공: 받는 주소, 실패: 이유 + 다시 보내기)
function showSent(ok, title, body) {
  $('sent-title').textContent = title;
  $('sent-body').textContent = body;
  $('sent-dlg').classList.toggle('fail', !ok);
  $('sent-retry').hidden = ok;
  $('sent-dlg').hidden = false;
}

// 빠진 제출 정보가 있으면 설정의 그 칸으로 보낸다 (문구는 칸 아래에 계속 남김)
async function needProfile(id, msg) {
  await openSettings();
  const el = $(id);
  el.classList.add('need');
  const hint = document.createElement('p');
  hint.className = 'hint need-msg profile-need'; hint.textContent = msg;
  document.querySelectorAll('.profile-need').forEach((x) => x.remove());
  (el.closest('.field') || el).after(hint);
  el.scrollIntoView({ block: 'center' });
  if (el.focus) el.focus();
}

async function onSendPdf() {
  const p = getProfile();
  if (!ClaudeEngine.ready()) return needPasscode('메일을 보내려면 앱 암호를 먼저 넣어 주세요.');
  if (!p.name) return needProfile('s-name', '양식에 들어갈 성명을 넣어 주세요.');
  if (!EMAIL_RE.test(p.email)) return needProfile('s-email', '본인 메일을 넣어 주세요.');
  if (p.manager && !EMAIL_RE.test(p.manager)) return needProfile('s-manager', '담당자 메일 주소를 확인해 주세요.');
  if (!p.signature) return needProfile('sig-open', '서명을 그려 주세요.');
  const rows = await DB.listMonth(state.month);
  if (!rows.length) return toast('이 달에는 보낼 영수증이 없어요.');
  const bad = await findBroken(rows);
  if (bad.length) return openPhotoSheet(bad, rows);
  const [y, m] = state.month.split('-');
  const label = `${y}년 ${Number(m)}월`;
  const cap = getCap();
  const total = rows.reduce((a, r) => a + claimOf(r.amount, cap), 0);
  const toLines = p.manager ? `본인: ${p.email}\n담당자: ${p.manager}` : `본인: ${p.email}\n담당자: 없음 (본인에게만 보내요)`;
  if (!confirm(`${label} 식대 ${rows.length}건 (${won(total)})을 보낼까요?\n\n${toLines}`)) return;
  try {
    busy(true, 'PDF 만드는 중…');
    await new Promise((r) => setTimeout(r, 30));
    const pdf = await Report.build(state.month, rows, p, cap);
    busy(true, '메일 보내는 중…');
    const res = await Report.send({ pdf, to: p.manager ? [p.email, p.manager] : [p.email], name: p.name, monthLabel: label });
    busy(false);
    localStorage.setItem('sent:' + state.month, new Date().toISOString());
    updateSendButton(rows.length);
    showSent(true, '보냈어요', `${label} 식대 ${rows.length}건 (${won(total)})\n\n받는 사람\n${toLines}${p.manager ? '\n\n본인 메일함에도 같은 메일이 도착해요.' : ''}`);
  } catch (err) {
    console.error(err);
    busy(false);
    if (err.status === 401) return needPasscode('앱 암호가 맞지 않아요. 다시 넣어 주세요.');
    showSent(false, '보내지 못했어요', `${err.message || '알 수 없는 오류예요.'}\n\n아직 아무에게도 가지 않았어요. 잠시 뒤 다시 보내 주세요.`);
  }
}

// ---------- 시작 ----------
function init() {
  CropEditor.init($('crop-canvas'));
  $('prev-month').onclick = () => shiftMonth(-1);
  $('next-month').onclick = () => shiftMonth(1);
  enableSwipe($('screen-list'));
  // 암호가 없으면 카메라·사진첩을 열기 전에 바로 암호 칸으로 보낸다
  document.querySelectorAll('.fab').forEach((el) => el.addEventListener('click', (e) => {
    if (ClaudeEngine.ready()) {
      // 안드로이드는 카메라 앱을 띄우지 않고 앱 안에서 찍는다 (camera.js)
      if (el.contains($('camera-input')) && Camera.supported()) { e.preventDefault(); Camera.open(usePhoto); }
      return;
    }
    e.preventDefault();
    needPasscode('영수증을 찍으려면 앱 암호를 먼저 넣어 주세요.');
  }));
  Camera.init();
  $('camera-input').onchange = onPhoto;
  $('gallery-input').onchange = onPhoto;
  $('crop-cancel').onclick = () => {
    if (state.cropMode === 'retake') state.retake = null;
    show(state.cropMode === 'single' || state.cropMode === 'retake' ? 'list' : 'review');
  };
  $('retake-input').onchange = onRetakePhoto;
  $('photo-close').onclick = () => { $('photo-sheet').hidden = true; };
  $('edit-retake').onclick = () => { ocrToken++; startRetake(state.editing); };
  $('review-cancel').onclick = () => {
    if (state.review && state.review.items.length && !confirm('확인 중인 영수증을 저장하지 않고 나갈까요?')) return;
    state.review = null;
    show('list');
  };
  $('review-save').onclick = onReviewSave;
  $('review-add').onclick = () => openCrop(state.review.src, 'add');
  $('crop-rotate').onclick = () => CropEditor.rotate();
  $('crop-done').onclick = onCropDone;
  $('edit-cancel').onclick = () => { ocrToken++; show('list'); };
  $('edit-save').onclick = onSave;
  $('edit-delete').onclick = onDelete;
  $('f-amount').oninput = (e) => { formatAmountInput(e.target); updateOverWarn(); };
  ['f-date', 'f-store', 'f-amount'].forEach((id) => $(id).addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    e.target.dataset.touched = '1';
    e.target.classList.remove('auto');
  }));
  $('open-settings').onclick = openSettings;
  SigPad.init($('sig-canvas'));
  $('sig-open').onclick = () => SigPad.open();
  $('sig-clear').onclick = () => SigPad.clear();
  $('sig-cancel').onclick = () => SigPad.close();
  $('sig-done').onclick = () => SigPad.done();
  // 칸을 채우기 시작하면 빨간 안내는 지운다
  ['s-name', 's-email', 's-manager', 'sig-open'].forEach((id) => $(id).addEventListener(id === 'sig-open' ? 'click' : 'input', () => {
    $(id).classList.remove('need');
    const h = ($(id).closest('.field') || $(id)).nextElementSibling;
    if (h && h.classList.contains('profile-need')) h.remove();
  }));
  $('send-pdf').onclick = onSendPdf;
  $('sent-ok').onclick = () => { $('sent-dlg').hidden = true; };
  $('sent-retry').onclick = () => { $('sent-dlg').hidden = true; onSendPdf(); };
  $('delete-old-photos').onclick = onDeleteOldPhotos;
  $('settings-back').onclick = async () => {
    if (settingsChanged() && confirm('바뀐 설정을 저장할까요?') && !(await saveSettings())) return;
    show('list');
    renderList();
  };
  $('s-cap').oninput = (e) => formatAmountInput(e.target);
  $('delete-month').onclick = onDeleteMonth;
  $('settings-save').onclick = saveSettings;
  $('pass-toggle').onclick = () => {
    const showing = $('s-passcode').type === 'text';
    $('s-passcode').type = showing ? 'password' : 'text';
    $('pass-toggle').setAttribute('aria-pressed', String(!showing));
    $('pass-toggle').setAttribute('aria-label', showing ? '암호 보기' : '암호 숨기기');
  };

  // 브라우저가 공간이 부족할 때 임의로 지우지 않도록 요청
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  renderList();
}
init();

// 홈 화면 추가 안내: 아이폰은 안내 시트, 안드로이드는 설치 창 바로 띄움
(function () {
  const banner = document.getElementById('inst');
  const sheet = document.getElementById('inst-sheet');
if (!banner || !sheet) return;
  const standalone = window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  if (standalone || localStorage.getItem('installDismissed')) return;
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  let deferred = null;
  const hide = () => { banner.hidden = true; };
if (isIOS) banner.hidden = false;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; banner.hidden = false; });
  window.addEventListener('appinstalled', () => { hide(); localStorage.setItem('installDismissed', '1'); });
  document.getElementById('inst-go').addEventListener('click', async () => {
    if (deferred) {
      deferred.prompt();
      const r = await deferred.userChoice.catch(() => null);
      deferred = null;
      if (r && r.outcome === 'accepted') { hide(); localStorage.setItem('installDismissed', '1'); }
    } else {
      sheet.hidden = false;
    }
  });
  document.getElementById('inst-x').addEventListener('click', () => { hide(); localStorage.setItem('installDismissed', '1'); });
  document.getElementById('inst-ok').addEventListener('click', () => { sheet.hidden = true; });
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.hidden = true; });
})();
