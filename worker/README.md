# 영수증 인식 중계 서버 (Cloudflare Worker)

앱이 보낸 영수증 사진을 Claude API(claude-opus-5-5)에 넘겨 날짜·상호·금액을 받아 돌려줍니다.
API 키는 Cloudflare 비밀값에만 저장되고, 앱 코드나 휴대폰에는 없습니다.

## 처음 한 번 설정 (Cloudflare 대시보드, 무료)
1. https://dash.cloudflare.com 가입/로그인
2. Workers & Pages → Create → **Import a repository** → GitHub 연결 → `meal-receipt-app` 선택
3. 설정 화면에서 **Root directory** 를 `worker` 로 지정하고 Deploy
4. 만들어진 Worker → Settings → Variables and Secrets 에서 **Secret** 두 개 추가
   - `ANTHROPIC_API_KEY`: Claude API 키 (https://platform.claude.com 에서 발급)
   - `APP_PASSCODE`: 앱 설정에 넣을 암호 (동료에게 알려줄 값)
5. Worker 주소(`https://meal-receipt-app.<내이름>.workers.dev`)를 앱의 `config.js` 에 넣기

이후 main 브랜치에 올리면 Cloudflare가 자동으로 다시 배포합니다.

## 보호 장치
- 앱 암호(`X-App-Passcode`)가 맞아야만 Claude를 부릅니다.
- 앱 주소(`ALLOWED_ORIGIN`)에서 온 요청만 브라우저가 허용합니다.
- JPEG, 1.5MB 이하만 받습니다.
