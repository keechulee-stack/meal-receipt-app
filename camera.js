// 앱 안에서 바로 찍는 카메라 (안드로이드용).
// 휴대폰 카메라 앱을 따로 띄우면, 그 사이 안드로이드가 메모리를 비우려고 크롬을 꺼서
// 사진이 사라지고 첫 화면으로 돌아가는 일이 있다. 그래서 앱을 떠나지 않고 찍는다.
const Camera = (() => {
  const el = (id) => document.getElementById(id);
  const SHORT_OF = 2200;  // 영상의 긴 변이 이보다 작으면 사진 촬영 기능(takePhoto)으로 더 크게 찍어 본다
  const PHOTO_EDGE = 2600; // 그때 요청할 긴 변 길이 (인식에 쓰는 크기가 최대 2576)
  let stream = null, onDone = null, shot = null, shotUrl = '', token = 0, pushed = false;

  // 아이폰은 지금 방식이 잘 되고, 앱 안 카메라는 권한을 자꾸 물어서 안드로이드에서만 쓴다
  const supported = () => /Android/i.test(navigator.userAgent) &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

  function mode(m) { // 'wait' | 'live' | 'check' | 'error'
    el('cam-ov').dataset.mode = m;
    el('cam-title').textContent = m === 'check' ? '사진 확인' : '영수증 찍기';
    el('cam-shoot').disabled = m !== 'live';
  }
  function stop() {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    el('cam-video').srcObject = null;
  }
  function dropShot() {
    if (shotUrl) URL.revokeObjectURL(shotUrl);
    shotUrl = ''; shot = null;
    el('cam-shot').removeAttribute('src');
  }

  async function start() {
    const my = ++token;
    stop();
    mode('wait');
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } },
      });
      if (my !== token) return s.getTracks().forEach((t) => t.stop()); // 기다리는 사이 닫았다
      stream = s;
      const v = el('cam-video');
      v.srcObject = s;
      await v.play();
      if (my === token) mode('live');
    } catch (err) {
      if (my !== token) return;
      console.error(err);
      stop();
      el('cam-error-msg').textContent = err && err.name === 'NotAllowedError'
        ? '카메라 권한이 꺼져 있어요. 크롬 주소창 왼쪽 아이콘 → 권한에서 카메라를 허용하거나, 아래 방법으로 넣어 주세요.'
        : '카메라를 열지 못했어요. 아래 방법으로 넣어 주세요.';
      mode('error');
    }
  }

  function grabFrame() {
    const v = el('cam-video'), c = document.createElement('canvas');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('사진을 만들지 못했어요.'))), 'image/jpeg', 0.92));
  }
  async function takeLarge() {
    const ic = new ImageCapture(stream.getVideoTracks()[0]);
    const { imageWidth: w, imageHeight: h } = await ic.getPhotoCapabilities();
    if (!w || !h) throw new Error('사진 크기를 알 수 없음');
    const k = Math.min(1, PHOTO_EDGE / Math.max(w.max, h.max));
    return ic.takePhoto({ imageWidth: Math.round(w.max * k), imageHeight: Math.round(h.max * k) });
  }
  async function shoot() {
    const my = token, v = el('cam-video');
    el('cam-shoot').disabled = true;
    try {
      let blob = null;
      if (Math.max(v.videoWidth, v.videoHeight) < SHORT_OF && window.ImageCapture) {
        // 안 되거나 4초 넘게 걸리면 화면에 보이는 그대로 쓴다
        blob = await Promise.race([takeLarge(), new Promise((r) => setTimeout(r, 4000, null))]).catch(() => null);
      }
      if (!blob || !blob.size) blob = await grabFrame();
      if (my !== token) return;
      dropShot();
      shot = blob;
      shotUrl = URL.createObjectURL(blob);
      el('cam-shot').src = shotUrl;
      mode('check');
    } catch (err) {
      console.error(err);
      if (my === token) start();
    }
  }

  function close(file) {
    if (el('cam-ov').hidden) return;
    token++;
    stop();
    dropShot();
    el('cam-ov').hidden = true;
    document.body.classList.remove('no-scroll');
    if (pushed) { pushed = false; history.back(); }
    const cb = onDone;
    onDone = null;
    if (cb) cb(file || null);
  }

  // cb(사진 파일 또는 null). 취소하면 null
  function open(cb) {
    onDone = cb;
    el('cam-ov').hidden = false;
    document.body.classList.add('no-scroll');
    // 휴대폰 '뒤로' 버튼을 누르면 앱이 꺼지지 않고 촬영 화면만 닫히게
    history.pushState({ cam: 1 }, '');
    pushed = true;
    start();
  }

  function init() {
    el('cam-cancel').onclick = () => close();
    el('cam-shoot').onclick = shoot;
    el('cam-again').onclick = () => {
      dropShot();
      const t = stream && stream.getVideoTracks()[0];
      t && t.readyState === 'live' ? mode('live') : start();
    };
    el('cam-use').onclick = () => close(shot);
    ['cam-gallery', 'cam-native'].forEach((id) => (el(id).onchange = (e) => {
      const file = e.target.files[0];
      e.target.value = '';
      if (file) close(file);
    }));
    window.addEventListener('popstate', () => { if (pushed) { pushed = false; close(); } });
    // 다른 앱에 다녀와서 카메라가 끊겼으면 다시 켠다
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || el('cam-ov').hidden || el('cam-ov').dataset.mode !== 'live') return;
      const t = stream && stream.getVideoTracks()[0];
      if (!t || t.readyState !== 'live') start(); else el('cam-video').play().catch(() => start());
    });
  }

  return { supported, open, init };
})();
