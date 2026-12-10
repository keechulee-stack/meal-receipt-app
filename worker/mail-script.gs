// 밥값노트 메일 발송 스크립트 (Google Apps Script, 무료)
// 앱이 PDF를 보내면, 이 스크립트를 만든 사람의 Gmail로 바로 보낸다 (본인 + 담당자).
// 비밀값 설정은 필요 없다: 앱 암호가 맞는지는 인식 중계 서버(Worker)에 물어서 확인한다.
//
// 설정 방법 (한 번만)
// 1. script.google.com → 새 프로젝트 → 이 코드를 통째로 붙여넣고 저장
// 2. 배포 → 새 배포 → 유형 선택(톱니) "웹 앱" → 실행 사용자: 나 / 액세스 권한: 모든 사용자 → 배포
// 3. 권한 검토 → 계정 선택 → "고급" → "(안전하지 않음)으로 이동" → 허용
// 4. 나온 웹 앱 URL(https://script.google.com/macros/s/…/exec)을 Claude에게 알려주기

var WORKER_URL = 'https://meal-receipt-app.keechulee.workers.dev/';
var EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    if (!passcodeOk(req.passcode)) return reply({ ok: false, status: 401, error: '앱 암호가 맞지 않아요.' });
    var to = (req.to || []).map(function (a) { return String(a).trim(); });
    if (!to.length || to.length > 2 || !to.every(function (a) { return EMAIL_RE.test(a); })) {
      return reply({ ok: false, error: '받을 메일 주소를 확인해 주세요.' });
    }
    var name = String(req.name || '').slice(0, 40);
    var month = String(req.month || '').slice(0, 20); // 예: 2026년 12월
    var who = name ? name + ' ' : '';
    var filename = '식대_' + month.replace(/\s+/g, '') + (name ? '_' + name : '') + '.pdf';
    var pdf = Utilities.newBlob(Utilities.base64Decode(req.pdf), 'application/pdf', filename);
    if (pdf.getBytes().length > 15 * 1024 * 1024) return reply({ ok: false, error: 'PDF가 너무 커요.' });
    GmailApp.sendEmail(to.join(','), '[밥값노트] ' + who + month + ' 식대 영수증',
      who + month + ' 식대 영수증 PDF를 보내드립니다.\n\n- 밥값노트에서 자동 발송된 메일입니다.', {
        name: name ? name + ' (밥값노트)' : '밥값노트', // 보낸 사람 이름은 사용자 이름으로
        replyTo: to[0],                                  // 답장은 사용자 본인에게
        attachments: [pdf],
      });
    return reply({ ok: true, to: to });
  } catch (err) {
    return reply({ ok: false, error: '메일 발송 중 오류: ' + err.message });
  }
}

// 중계 서버에 빈 요청을 보내 암호만 확인한다 (틀리면 401, 맞으면 다른 코드)
function passcodeOk(passcode) {
  if (!passcode) return false;
  var res = UrlFetchApp.fetch(WORKER_URL, {
    method: 'post', contentType: 'image/jpeg', payload: '',
    headers: { 'X-App-Passcode': String(passcode), 'Origin': 'https://keechulee-stack.github.io' },
    muteHttpExceptions: true,
  });
  return res.getResponseCode() !== 401;
}

// 브라우저로 주소를 열어 보면 살아 있는지 확인할 수 있다
function doGet() {
  return reply({ ok: true, service: '밥값노트 메일' });
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
