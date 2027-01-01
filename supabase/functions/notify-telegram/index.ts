// notify-telegram — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo.
// Envia uma mensagem para um chat do Telegram via Bot API.
// Base: departamento 06, Telegram Bots (python-telegram-bot — biblioteca
// Python assíncrona para a API de bots). A biblioteca é Python e não roda
// numa Edge Function Deno; o passo equivalente, seguindo a documentação da
// Bot API, é chamar direto o endpoint sendMessage com o token do bot:
// POST https://api.telegram.org/bot<TOKEN>/sendMessage
// { "chat_id": "...", "text": "..." }.
// Como obter: falar com @BotFather no Telegram, criar o bot e copiar o
// token; mandar uma mensagem ao bot e descobrir o chat_id.
// Quem pode chamar: um admin logado (JWT + role admin) OU uma automação
// com o segredo compartilhado no header X-Automation-Secret.
// Secrets: TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID, AUTOMATION_SECRET.
//
// POST /notify-telegram { "text": "Novo lead: ..." }

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-automation-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function isAdminCaller(req: Request): Promise<boolean> {
  const secret = Deno.env.get("AUTOMATION_SECRET");
  if (secret && req.headers.get("X-Automation-Secret") === secret) return true;

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) return false;
  const token = authHeader.slice("Bearer ".length);
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !supabaseAnonKey) return false;
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data: { user } } = await supabase.auth.getUser(token);
  if (!user) return false;
  const { data: profile } = await supabase
    .from("profiles").select("role").eq("id", user.id).maybeSingle();
  return profile?.role === "admin";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);
    if (!(await isAdminCaller(req))) return json({ error: "unauthorized" }, 401);

    const body = await req.json().catch(() => null);
    const text = body?.text;
    if (typeof text !== "string" || !text.trim() || text.length > 2000) {
      return json({ error: "invalid_input" }, 400);
    }

    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const chatId = Deno.env.get("TELEGRAM_CHAT_ID");
    if (!botToken || !chatId) return json({ error: "telegram_not_configured" }, 503);

    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: text.trim() }),
    });
    if (!res.ok) return json({ error: "telegram_error" }, 502);
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
