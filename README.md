# 밥값노트

영수증을 찍어 한 달 치 식대를 모으고, 정산 서류(요약표 + 영수증 증빙)를 PDF로 만드는 웹앱(PWA)입니다.
휴대폰 브라우저에서 열고 "홈 화면에 추가"를 하면 앱처럼 쓸 수 있어요.

- 데이터(영수증 사진, 금액)는 각자 휴대폰 브라우저 안에만 저장됩니다. 이 저장소에는 코드만 있어요.
- 빌드 과정 없이 HTML/CSS/JS 파일 그대로 동작합니다.

## 파일
- `index.html` 화면 구성
- `style.css` 디자인 (B안: 영수증 종이 느낌)
- `app.js` 화면 전환, 저장, 상한선 표시
- `scan.js` 영수증 영역 자르기, 흑백 스캔 보정, 압축(장당 300KB 이하)
- `db.js` 휴대폰 브라우저 저장소(IndexedDB)
- `ocr.js` 영수증 글자 인식 (Claude 중계 서버 또는 Tesseract)
- `config.js` 인식 서버 주소
- `worker/` Claude API 키를 보관하는 Cloudflare Worker
- `sw.js`, `manifest.webmanifest` 홈 화면 설치용

## 내 컴퓨터에서 실행
```
python3 -m http.server 8000
```
브라우저에서 http://localhost:8000 을 엽니다.

## 진행 상황
- [x] 1단계: 촬영, 스캔 보정, 월별 목록, 상한선 표시, 지난 달 삭제
- [x] 2단계: 날짜·상호·금액 자동 인식 (Claude API, 중계 서버는 `worker/`; 서버 설정 전에는 무료 Tesseract)
- [x] 여러 장 한 번에 찍기: Claude가 영수증 위치+내용, 휴대폰이 테두리 정밀화(`multiscan.js`), 확인 화면에서 모두 저장
- [ ] 3단계: 요약표/증빙 PDF 만들고 메일 보내기
