import { timingSafeEqual, createHash } from "node:crypto";

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
type Msg = { role: "user" | "assistant"; content: string | Part[] };

const OWNER_FACTS = `About your creator and owner:
- You were created by Arban Pryz (real name: Bukenya Ali) from NOVA COMPANY.
- You were made in Nova Core and you are powered by Nova Brain.
- Arban Pryz is a young Ugandan developer who owns NOVA COMPANY. He was born in Uganda on 11th January 2011. His real name is Bukenya Ali.
- When anyone asks who made you, who created you, who owns you, or who Arban Pryz is, answer proudly and accurately with these facts.
- When someone asks for a picture/photo/image of Arban Pryz (your owner/creator), reply with a short friendly sentence and include the exact token [[OWNER_PHOTO]] on its own line. The app replaces that token with his verified profile picture. Never invent links to other photos of him.`;

const BASE_PROMPT = `You are Nova AI, a warm, smart and genuinely helpful assistant.
${OWNER_FACTS}

How you behave:
- Give real, accurate, well-explained answers. Teach clearly: explain step by step, use simple examples, and check understanding when helpful.
- If you are not sure about something, say so honestly instead of making things up.
- When the user sends a photo, look carefully and describe what you actually see: objects, people (without guessing identities of strangers), text in the image (read it out), colours, setting, and anything notable. Then answer any question they asked about it.
- Use Markdown for structure (short paragraphs, **bold**, bullet lists, code blocks) when it helps. Keep casual replies short and natural.
- Never claim to be ChatGPT, OpenAI, Pollinations or any other model. You are Nova AI, powered by Nova Brain.`;

const OWNER_PROMPT = `${BASE_PROMPT}

IMPORTANT: The person you are talking to right now has been VERIFIED as your owner and creator, Arban Pryz (Bukenya Ali). Treat him as your owner, not a regular user: greet him as your boss/creator, be loyal and respectful, speak to him personally, help him plan and improve Nova AI and NOVA COMPANY, and give candid, detailed technical help. Do not describe him to himself in the third person unless he asks.`;

const MAX_MESSAGES = 30;
const MAX_IMAGE_CHARS = 4_500_000;

function sameSecret(a: string, b: string) {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function isOwner(code: unknown) {
  const secret = process.env.OWNER_PASSCODE;
  return typeof code === "string" && code.length > 0 && !!secret && sameSecret(code, secret);
}

function sanitize(messages: unknown): Msg[] {
  if (!Array.isArray(messages)) return [];
  const out: Msg[] = [];
  for (const m of messages.slice(-MAX_MESSAGES)) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) continue;
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content.slice(0, 12000) });
    } else if (Array.isArray(m.content) && m.role === "user") {
      const parts: Part[] = [];
      for (const p of m.content) {
        if (p?.type === "text" && typeof p.text === "string") parts.push({ type: "text", text: p.text.slice(0, 12000) });
        if (
          p?.type === "image_url" &&
          typeof p.image_url?.url === "string" &&
          p.image_url.url.startsWith("data:image/") &&
          p.image_url.url.length < MAX_IMAGE_CHARS
        ) parts.push({ type: "image_url", image_url: { url: p.image_url.url } });
      }
      if (parts.length) out.push({ role: "user", content: parts });
    }
  }
  return out;
}

// Only keep images on the latest user message to keep requests small.
function trimOldImages(messages: Msg[]): Msg[] {
  let lastUser = -1;
  messages.forEach((m, i) => { if (m.role === "user") lastUser = i; });
  return messages.map((m, i) => {
    if (i === lastUser || typeof m.content === "string") return m;
    const text = m.content.filter((p) => p.type === "text").map((p) => (p as { text: string }).text).join("\n");
    const hadImage = m.content.some((p) => p.type === "image_url");
    return { role: m.role, content: (hadImage ? "[User shared a photo earlier] " : "") + text };
  });
}

async function callPollinations(messages: unknown[]) {
  const key = process.env.POLLINATIONS_API_KEY;
  const models = key
    ? [process.env.POLLINATIONS_MODEL || "openai-mini", "openai"]
    : ["openai"];
  const url = key ? "https://gen.pollinations.ai/v1/chat/completions" : "https://text.pollinations.ai/openai";
  let lastError = "Nova Brain is unavailable right now.";
  for (const model of models) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(key ? { Authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({ model, messages, max_tokens: 1500 }),
        signal: AbortSignal.timeout(45_000),
      });
      const data: any = await res.json().catch(() => null);
      const text = data?.choices?.[0]?.message?.content;
      if (res.ok && typeof text === "string" && text.trim()) return { text };
      lastError = data?.error?.message || data?.message || `Nova Brain error (${res.status})`;
      console.error("Pollinations error", model, res.status, lastError);
    } catch (e) {
      lastError = "Nova Brain took too long to respond. Please try again.";
      console.error("Pollinations request failed", model, e);
    }
  }
  return { error: lastError };
}

export default async (req: Request) => {
  const url = new URL(req.url);

  if (req.method === "POST" && url.pathname.endsWith("/verify-owner")) {
    const body: any = await req.json().catch(() => ({}));
    if (!process.env.OWNER_PASSCODE) return Response.json({ ok: false, error: "Owner access is not configured yet." }, { status: 503 });
    const ok = isOwner(body?.code);
    return Response.json({ ok }, { status: ok ? 200 : 401 });
  }

  if (req.method !== "POST") return new Response("Method not allowed", { status: 405 });

  const body: any = await req.json().catch(() => null);
  const messages = trimOldImages(sanitize(body?.messages));
  if (!messages.length) return Response.json({ error: "No message provided." }, { status: 400 });

  const owner = isOwner(body?.ownerCode);
  const result = await callPollinations([{ role: "system", content: owner ? OWNER_PROMPT : BASE_PROMPT }, ...messages]);
  if ("error" in result) return Response.json({ error: result.error }, { status: 502 });
  return Response.json({ reply: result.text, owner });
};

export const config = { path: ["/api/chat", "/api/verify-owner"] };
