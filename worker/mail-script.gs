// 밥값노트 메일 발송 스크립트 (Google Apps Script, 무료)
// 중계 서버(Cloudflare Worker)가 PDF를 보내면, 이 스크립트를 만든 사람의 Gmail로 바로 보낸다.
//
// 설정 방법
// 1. script.google.com → 새 프로젝트 → 이 코드를 통째로 붙여넣고 저장
// 2. 왼쪽 톱니(프로젝트 설정) → 스크립트 속성 → 속성 추가: 이름 MAIL_SECRET, 값은 아무도 모를 문구
//    (Cloudflare의 MAIL_SECRET과 똑같이 넣는다)
// 3. 오른쪽 위 배포 → 새 배포 → 유형: 웹 앱
//    실행 사용자: 나 / 액세스 권한: 모든 사용자 → 배포 → Gmail 권한 허용
// 4. 나온 웹 앱 URL(…/exec)을 Cloudflare 비밀값 MAIL_SCRIPT_URL에 넣는다

function doPost(e) {
  try {
    var req = JSON.parse(e.postData.contents);
    var secret = PropertiesService.getScriptProperties().getProperty('MAIL_SECRET');
    if (!secret || req.secret !== secret) return reply({ ok: false, error: '발송 암호가 맞지 않아요.' });
    var to = (req.to || []).filter(function (a) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(a); });
    if (!to.length || to.length > 3) return reply({ ok: false, error: '받는 사람이 올바르지 않아요.' });
    var pdf = Utilities.newBlob(Utilities.base64Decode(req.pdf), 'application/pdf', req.filename || '식대.pdf');
    var opts = { name: String(req.fromName || '밥값노트').slice(0, 60), attachments: [pdf] };
    // 답장은 앱 사용자 본인에게 가도록
    if (/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(req.replyTo || '')) opts.replyTo = req.replyTo;
    GmailApp.sendEmail(to.join(','), req.subject || '[밥값노트] 식대 영수증', req.body || '', opts);
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: '메일 발송 중 오류: ' + err.message });
  }
}

// 브라우저로 주소를 열어 보면 살아 있는지 확인할 수 있다
function doGet() {
  return reply({ ok: true, service: '밥값노트 메일' });
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
