// 화면 전환과 버튼 동작
const $ = (id) => document.getElementById(id);
const won = (n) => (Number(n) || 0).toLocaleString('ko-KR') + '원';
const onlyDigits = (s) => String(s || '').replace(/[^\d]/g, '');
const pad = (n) => String(n).padStart(2, '0');
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

const state = {
  month: todayStr().slice(0, 7), // 'YYYY-MM'
  editing: null,                 // 수정 중인 영수증 (새로 만들 땐 image만 있음)
  thumbUrls: [],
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
  $('month-label').textContent = `${y}년 ${Number(m)}월`;
  const rows = await DB.listMonth(state.month);
  const cap = getCap();

  state.thumbUrls.forEach(URL.revokeObjectURL);
  state.thumbUrls = [];
  const ul = $('receipt-list');
  ul.innerHTML = '';
  let total = 0, over = 0;
  for (const r of rows) {
    total += r.amount || 0;
    const isOver = cap > 0 && r.amount > cap;
    if (isOver) over++;
    const url = URL.createObjectURL(r.image);
    state.thumbUrls.push(url);
    const li = document.createElement('li');
    if (isOver) li.className = 'over';
    li.innerHTML = `<img alt=""><div class="info"><div class="store"></div><div class="date"></div></div><div class="amount"></div>`;
    li.querySelector('img').src = url;
    li.querySelector('.store').textContent = r.store || '(상호 없음)';
    li.querySelector('.date').textContent = r.date.slice(5).replace('-', '/') + (isOver ? ` · 상한 ${won(r.amount - cap)} 초과` : '');
    li.querySelector('.amount').textContent = won(r.amount);
    li.addEventListener('click', () => openEdit(r));
    ul.appendChild(li);
  }
  $('sum-count').textContent = rows.length;
  $('sum-total').textContent = won(total);
  $('sum-over').textContent = over;
  $('sum-over').classList.toggle('has', over > 0);
  $('empty-msg').hidden = rows.length > 0;
}

function shiftMonth(delta) {
  const [y, m] = state.month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  state.month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  renderList();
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
  updateOverWarn();
  show('edit');
}

function updateOverWarn() {
  const cap = getCap();
  const amt = Number(onlyDigits($('f-amount').value));
  const over = cap > 0 && amt > cap;
  $('over-warn').hidden = !over;
  if (over) $('over-warn').textContent = `상한선 ${won(cap)}보다 ${won(amt - cap)} 많아요.`;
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
  show('settings');
  const info = $('storage-info');
  if (navigator.storage && navigator.storage.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    info.textContent = `사용 중 약 ${(usage / 1024 / 1024).toFixed(1)}MB` + (quota ? ` / 사용 가능 약 ${Math.round(quota / 1024 / 1024).toLocaleString()}MB` : '');
  } else {
    info.textContent = '이 브라우저는 저장 공간 정보를 알려주지 않아요.';
  }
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
  $('camera-input').onchange = onPhoto;
  $('gallery-input').onchange = onPhoto;
  $('crop-cancel').onclick = () => show('list');
  $('crop-rotate').onclick = () => CropEditor.rotate();
  $('crop-done').onclick = onCropDone;
  $('edit-cancel').onclick = () => show('list');
  $('edit-save').onclick = onSave;
  $('edit-delete').onclick = onDelete;
  $('f-amount').oninput = (e) => { formatAmountInput(e.target); updateOverWarn(); };
  $('open-settings').onclick = openSettings;
  $('settings-back').onclick = () => { show('list'); renderList(); };
  $('s-cap').oninput = (e) => { formatAmountInput(e.target); setCap(Number(onlyDigits(e.target.value))); };
  $('delete-month').onclick = onDeleteMonth;

  // 브라우저가 공간이 부족할 때 임의로 지우지 않도록 요청
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  renderList();
}
init();
