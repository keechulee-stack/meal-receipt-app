// 밥값노트 영수증 인식 중계 서버 (Cloudflare Worker, 무료)
// 앱이 보낸 영수증 사진을 Claude에 넘겨 날짜·상호·금액을 받아 돌려준다.
// API 키는 여기(Cloudflare 비밀값)에만 있고, 앱 코드나 휴대폰에는 없다.
//
// 비밀값(Cloudflare에 등록):
//   ANTHROPIC_API_KEY  내 Claude API 키
//   APP_PASSCODE       앱 설정에 넣는 암호 (아무나 내 크레딧을 쓰지 못하게)
//   MAIL_SCRIPT_URL    메일 발송용 Google Apps Script 웹 앱 주소 (worker/mail-script.gs)
//   MAIL_SECRET        Apps Script와 같이 정해 둔 비밀 문구 (스크립트 주소만 알아서는 못 보내게)
// 일반 설정(wrangler.toml):
//   ALLOWED_ORIGIN     앱 주소 (https://keechulee-stack.github.io)

import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";

interface Env {
  ANTHROPIC_API_KEY: string;
  APP_PASSCODE: string;
  ALLOWED_ORIGIN: string;
  MAIL_SCRIPT_URL?: string;
  MAIL_SECRET?: string;
}

const MAX_PDF_BYTES = 15 * 1024 * 1024;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;

// 앱이 만든 PDF를 Apps Script로 넘겨 현철님 Gmail로 보낸다 (본인 + 담당자, 주소는 앱 설정에서)
async function sendMail(request: Request, env: Env, h: Record<string, string>): Promise<Response> {
  if (!env.MAIL_SCRIPT_URL || !env.MAIL_SECRET) {
    return json({ error: "메일 발송이 아직 설정되지 않았어요." }, 503, h);
  }
  // X-Mail-To: 본인 주소, 담당자 주소 (쉼표로 최대 2개, 앱 설정에서 입력)
  const list = (request.headers.get("X-Mail-To") || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!list.length || list.length > 2 || !list.every((x) => EMAIL_RE.test(x))) {
    return json({ error: "받을 메일 주소를 확인해 주세요." }, 400, h);
  }
  const dec = (k: string) => {
    try { return decodeURIComponent(request.headers.get(k) || ""); } catch { return ""; }
  };
  const name = dec("X-Mail-Name").slice(0, 40);
  const month = dec("X-Mail-Month").slice(0, 20); // 예: 2026년 12월
  if (!(request.headers.get("Content-Type") || "").startsWith("application/pdf")) {
    return json({ error: "PDF만 보낼 수 있어요." }, 415, h);
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_PDF_BYTES) {
    return json({ error: "PDF 크기가 너무 크거나 비었어요." }, 413, h);
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));

  const recipients = [...new Set(list.map((x) => x.toLowerCase()))];
  const who = name ? `${name} ` : "";
  const res = await fetch(env.MAIL_SCRIPT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      secret: env.MAIL_SECRET,
      to: recipients,
      // 보낸 사람 주소는 현철님 Gmail이지만, 이름은 사용자 이름으로 보이고 답장은 사용자 본인에게 간다
      fromName: name ? `${name} (밥값노트)` : "밥값노트",
      replyTo: list[0],
      subject: `[밥값노트] ${who}${month} 식대 영수증`,
      body: `${who}${month} 식대 영수증 PDF를 보내드립니다.\n\n- 밥값노트에서 자동 발송된 메일입니다.`,
      filename: `식대_${month.replace(/\s+/g, "")}${name ? "_" + name : ""}.pdf`,
      pdf: btoa(bin),
    }),
  }).catch(() => null);
  const out = res ? ((await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null) : null;
  if (!out || !out.ok) return json({ error: (out && out.error) || "메일을 보내지 못했어요. 잠시 뒤 다시 해 주세요." }, 502, h);
  return json({ ok: true, to: recipients }, 200, h);
}

const Receipt = z.object({
  date: z.string().describe("결제 날짜 YYYY-MM-DD. 못 찾으면 빈 문자열"),
  store: z.string().describe("가게 이름(상호). 지점명 포함. 못 찾으면 빈 문자열"),
  amount: z.number().int().describe("실제로 결제한 최종 금액(원). 못 찾으면 0"),
  time: z.string().describe("결제 시각 HH:MM (24시간). 못 찾으면 빈 문자열"),
});

const PROMPT = `이 사진은 한국 식당·카페 영수증(또는 카드 매출전표)이야. 식대 정산에 쓸 항목만 뽑아줘.
- date: 결제(거래) 날짜를 YYYY-MM-DD로. 연도가 두 자리면 20을 붙여.
- store: 가게 이름. 사업자명보다 간판 이름을 우선하고, 지점명이 있으면 포함해. 주소·전화번호는 빼.
- amount: 손님이 실제로 낸 최종 금액(받을금액/결제금액/합계). 부가세·공급가액·할인액·거스름돈은 아님.
- time: 결제(거래) 시각을 24시간제 HH:MM으로. 같은 영수증을 두 번 찍었는지 가려내는 데 쓴다.
읽을 수 없는 칸은 빈 문자열이나 0으로 둬. 추측해서 지어내지 마.`;

// 여러 장 모드: 사진 한 장에 영수증이 여러 장 있을 때
const Point = z.object({ x: z.number(), y: z.number() });
const MultiResult = z.object({
  receipts: z.array(
    z.object({
      corners: z.array(Point).describe("영수증 종이의 네 모서리 픽셀 좌표: 왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래 순서"),
      date: z.string().describe("결제 날짜 YYYY-MM-DD. 못 찾으면 빈 문자열"),
      store: z.string().describe("가게 이름(상호). 못 찾으면 빈 문자열"),
      amount: z.number().int().describe("실제로 결제한 최종 금액(원). 못 찾으면 0"),
      time: z.string().describe("결제 시각 HH:MM (24시간). 못 찾으면 빈 문자열"),
    }),
  ),
});

function multiPrompt(w: number, h: number): string {
  return `이 사진(가로 ${w}px, 세로 ${h}px)에는 한국 식당·카페 영수증이나 카드 매출전표가 한 장 이상 놓여 있어. 테이블에 대충 펼쳐 찍은 사진이라 기울어지거나 살짝 겹쳐 있을 수 있어.
보이는 영수증 종이마다 하나씩 receipts에 넣어줘. 위쪽에 있는 것부터, 같은 높이면 왼쪽부터.
- corners: 그 영수증 종이 가장자리의 네 모서리를 이 사진 기준 픽셀 좌표(정수)로. 순서는 영수증 글자 방향 기준 왼쪽 위, 오른쪽 위, 오른쪽 아래, 왼쪽 아래. 종이 바깥(테이블)은 넣지 마.
- date: 결제(거래) 날짜를 YYYY-MM-DD로. 연도가 두 자리면 20을 붙여.
- store: 가게 이름. 간판 이름 우선, 지점명 포함, 주소·전화번호 제외.
- amount: 손님이 실제로 낸 최종 금액(받을금액/결제금액/합계). 부가세·공급가액·할인액·거스름돈은 아님.
- time: 결제(거래) 시각을 24시간제 HH:MM으로. 같은 영수증을 두 번 찍었는지 가려내는 데 쓴다.
읽을 수 없는 칸은 빈 문자열이나 0으로. 지어내지 마. 영수증이 아닌 종이(메모, 명함 등)는 넣지 마.`;
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function cors(env: Env, origin: string | null): Record<string, string> {
  const allowed = env.ALLOWED_ORIGIN.split(",").map((s) => s.trim());
  return {
    "Access-Control-Allow-Origin": origin && allowed.includes(origin) ? origin : allowed[0],
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-App-Passcode, X-Image-Width, X-Image-Height, X-Mail-To, X-Mail-Name, X-Mail-Month",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(body: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, "Content-Type": "application/json; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const h = cors(env, request.headers.get("Origin"));
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    if (request.method !== "POST") return json({ error: "POST만 받아요." }, 405, h);

    if (!env.APP_PASSCODE || request.headers.get("X-App-Passcode") !== env.APP_PASSCODE) {
      return json({ error: "앱 암호가 맞지 않아요. 설정에서 확인해 주세요." }, 401, h);
    }

    if (new URL(request.url).pathname.replace(/\/+$/, "") === "/mail") return sendMail(request, env, h);

    const type = request.headers.get("Content-Type") || "";
    if (!type.startsWith("image/jpeg")) return json({ error: "JPEG 사진만 받아요." }, 415, h);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
      return json({ error: "사진 크기가 너무 크거나 비었어요." }, 413, h);
    }

    // Uint8Array → base64
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    const data = btoa(bin);

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY });
    const multi = new URL(request.url).pathname.replace(/\/+$/, "") === "/multi";
    try {
      if (multi) {
        const w = Number(request.headers.get("X-Image-Width")) || 0;
        const hgt = Number(request.headers.get("X-Image-Height")) || 0;
        if (!w || !hgt) return json({ error: "사진 크기 정보가 없어요." }, 400, h);
        const response = await client.beta.messages.create({
          model: "claude-opus-5-5",
          max_tokens: 4000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "low", format: zodOutputFormat(MultiResult) },
          messages: [
            {
              role: "user",
              content: [
                { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
                { type: "text", text: multiPrompt(w, hgt) },
              ],
            },
          ],
        });
        if (response.stop_reason === "refusal") {
          return json({ error: "이 사진은 인식하지 못했어요. 직접 맞춰 주세요." }, 422, h);
        }
        const text = response.content.map((b) => (b.type === "text" ? b.text : "")).join("");
        const parsed = MultiResult.safeParse(JSON.parse(text));
        if (!parsed.success) return json({ error: "인식 결과를 읽지 못했어요." }, 502, h);
        return json(parsed.data, 200, h);
      }

      const response = await client.beta.messages.create({
        model: "claude-opus-5-5",
        max_tokens: 2000,
        // 안전 필터가 드물게 거절하면 서버가 다른 모델로 자동 재시도
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: zodOutputFormat(Receipt) },
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data } },
              { type: "text", text: PROMPT },
            ],
          },
        ],
      });

      if (response.stop_reason === "refusal") {
        return json({ error: "이 사진은 인식하지 못했어요. 직접 입력해 주세요." }, 422, h);
      }
      const text = response.content
        .map((b) => (b.type === "text" ? b.text : ""))
        .join("");
      const parsed = Receipt.safeParse(JSON.parse(text));
      if (!parsed.success) {
        return json({ error: "인식 결과를 읽지 못했어요. 직접 입력해 주세요." }, 502, h);
      }
      return json(parsed.data, 200, h);
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError) {
        return json({ error: "서버의 Claude API 키가 잘못됐어요." }, 500, h);
      } else if (err instanceof Anthropic.RateLimitError) {
        return json({ error: "잠시 요청이 많아요. 조금 뒤 다시 시도해 주세요." }, 429, h);
      } else if (err instanceof Anthropic.APIError) {
        return json({ error: `Claude 서버 오류 (${err.status})` }, 502, h);
      } else if (err instanceof SyntaxError) {
        return json({ error: "인식 결과를 읽지 못했어요. 직접 입력해 주세요." }, 502, h);
      }
      return json({ error: "알 수 없는 오류가 났어요." }, 500, h);
    }
  },
};
