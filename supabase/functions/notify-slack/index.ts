// notify-slack — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo.
// Envia uma mensagem para um canal do Slack via Incoming Webhook.
// Base: departamento 06, Slack Automation (slackapi/python-slack-sdk — SDK
// oficial Python da API do Slack). O SDK é Python e não roda numa Edge
// Function Deno; o passo equivalente, seguindo a documentação do Slack, é
// o Incoming Webhook: POST com JSON { "text": "..." } na URL do webhook.
// Quem pode chamar: um admin logado (JWT + role admin) OU uma automação
// com o segredo compartilhado no header X-Automation-Secret.
// Secrets: SLACK_WEBHOOK_URL, AUTOMATION_SECRET.
//
// POST /notify-slack { "text": "Novo lead: ..." }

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

    const webhookUrl = Deno.env.get("SLACK_WEBHOOK_URL");
    if (!webhookUrl) return json({ error: "slack_not_configured" }, 503);

    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.trim() }),
    });
    if (!res.ok) return json({ error: "slack_error" }, 502);
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
