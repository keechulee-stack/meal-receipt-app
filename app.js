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
function setCap(v) { v ? localStorage.setItem('cap', String(v)) : localStorage.removeItem('cap'); }

function show(screen) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + screen));
  window.scrollTo(0, 0);
}
function busy(on, msg) { $('busy').hidden = !on; if (msg) $('busy-msg').textContent = msg; }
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
  let total = 0, over = 0;
  for (const r of rows) {
    total += r.amount || 0;
    const isOver = cap > 0 && r.amount > cap;
    if (isOver) over++;
    const li = document.createElement('li');
    if (isOver) li.className = 'over';
    li.innerHTML = '<button type="button"><span class="date"></span><span class="store"></span><span class="amount"></span></button>';
    li.querySelector('.date').textContent = r.date.slice(5).replace('-', '/');
    li.querySelector('.store').textContent = (r.store || '(상호 없음)') + (isOver ? '*' : '');
    li.querySelector('.amount').textContent = (r.amount || 0).toLocaleString('ko-KR');
    li.querySelector('button').addEventListener('click', () => openEdit(r));
    ul.appendChild(li);
  }
  $('sum-count').textContent = `합계 ${rows.length}건`;
  $('sum-total').textContent = total.toLocaleString('ko-KR');
  $('sum-over').textContent = `${over}건`;
  $('over-row').hidden = over === 0;
  $('empty-msg').hidden = rows.length > 0;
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
async function onPhoto(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  busy(true, '사진 불러오는 중…');
  try {
    const canvas = await Scan.loadImage(file);
    show('crop');
    // 화면이 보인 뒤에 크기를 계산해야 해서 한 프레임 늦춘다
    requestAnimationFrame(() => CropEditor.start(canvas));
  } catch (err) {
    toast(err.message);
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
    openEdit({ image, date: todayStr(), store: '', amount: '' }, true);
    runOcr(image);
  } catch (err) {
    console.error(err);
    toast('보정 중 문제가 생겼어요. 다시 시도해 주세요.');
  } finally {
    busy(false);
  }
}

// ---------- 입력/수정 ----------
let previewUrl;
function openEdit(r, isNew = false) {
  state.editing = { ...r };
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = URL.createObjectURL(r.image);
  $('edit-preview').src = previewUrl;
  $('edit-size').textContent = `저장 크기 약 ${Math.round(r.image.size / 1024)}KB`;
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
  if (over) $('over-warn').textContent = `상한 ${won(cap)} 초과 (+${(amt - cap).toLocaleString('ko-KR')})`;
}

async function onSave() {
  const date = $('f-date').value;
  const amount = Number(onlyDigits($('f-amount').value));
  if (!date) return toast('날짜를 입력해 주세요.');
  if (!amount) return toast('금액을 입력해 주세요.');
  const r = state.editing;
  const record = {
    id: r.id || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()),
    createdAt: r.createdAt || Date.now(),
    image: r.image,
    date,
    store: $('f-store').value.trim(),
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
  $('s-passcode').type = 'password';
  $('pass-toggle').setAttribute('aria-pressed', 'false');
  updateOcrMode();
  show('settings');
  const info = $('storage-info');
  if (navigator.storage && navigator.storage.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    info.textContent = `사용 중 약 ${(usage / 1024 / 1024).toFixed(1)}MB` + (quota ? ` / 사용 가능 약 ${Math.round(quota / 1024 / 1024).toLocaleString()}MB` : '');
  } else {
    info.textContent = '이 브라우저는 저장 공간 정보를 알려주지 않아요.';
  }
}

function settingsChanged() {
  return Number(onlyDigits($('s-cap').value)) !== getCap() ||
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

async function saveSettings() {
  setCap(Number(onlyDigits($('s-cap').value)));
  const pass = $('s-passcode').value.trim();
  busy(true, '저장하는 중…');
  const check = await checkPasscode(pass);
  busy(false);
  if (check === 'wrong') {
    toast('앱 암호가 틀렸어요. 상한선만 저장했어요.');
  } else {
    pass ? localStorage.setItem('passcode', pass) : localStorage.removeItem('passcode');
    toast(check === 'offline' ? '저장했어요. (서버 연결은 확인하지 못했어요)' : '저장했어요.');
  }
  updateOcrMode();
}

function updateOcrMode() {
  const server = !!window.OCR_SERVER_URL;
  const pass = !!localStorage.getItem('passcode');
  $('ocr-mode').textContent = server && pass
    ? '지금은 Claude로 영수증을 읽어요.'
    : server
      ? '앱 암호를 넣으면 Claude로 더 정확하게 읽어요. 지금은 휴대폰 안의 무료 인식을 써요.'
      : '지금은 휴대폰 안의 무료 인식을 써요.';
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

// ---------- 시작 ----------
function init() {
  CropEditor.init($('crop-canvas'));
  $('prev-month').onclick = () => shiftMonth(-1);
  $('next-month').onclick = () => shiftMonth(1);
  enableSwipe($('screen-list'));
  $('camera-input').onchange = onPhoto;
  $('gallery-input').onchange = onPhoto;
  $('crop-cancel').onclick = () => show('list');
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
  $('settings-back').onclick = async () => {
    if (settingsChanged() && confirm('바뀐 설정을 저장할까요?')) await saveSettings();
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
