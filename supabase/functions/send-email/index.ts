// send-email — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo.
// Envia e-mail transacional via SendGrid.
// Base: departamento 04, Email Sequences (sendgrid/sendgrid-python —
// biblioteca oficial Python da API SendGrid v3). A biblioteca é Python e
// não roda numa Edge Function Deno; o passo equivalente, seguindo a
// documentação da API v3, é POST https://api.sendgrid.com/v3/mail/send
// com a chave no header Authorization. Precisa de conta SendGrid e de
// um remetente verificado (Single Sender ou autenticação de domínio).
// Quem pode chamar: só admin logado (JWT + role admin).
// Secrets: SENDGRID_API_KEY, EMAIL_FROM.
//
// POST /send-email { "to": "cliente@exemplo.com", "subject": "...", "text": "..." }

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "unauthorized" }, 401);
    const token = authHeader.slice("Bearer ".length);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !supabaseAnonKey) return json({ error: "supabase_not_configured" }, 500);

    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: { user }, error: userError } = await supabase.auth.getUser(token);
    if (userError || !user) return json({ error: "unauthorized" }, 401);

    const { data: profile } = await supabase
      .from("profiles").select("role").eq("id", user.id).maybeSingle();
    if (profile?.role !== "admin") return json({ error: "forbidden" }, 403);

    const body = await req.json().catch(() => null);
    const to = body?.to;
    const subject = body?.subject;
    const text = body?.text;
    if (
      typeof to !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) ||
      typeof subject !== "string" || !subject.trim() || subject.length > 200 ||
      typeof text !== "string" || !text.trim() || text.length > 10000
    ) return json({ error: "invalid_input" }, 400);

    const apiKey = Deno.env.get("SENDGRID_API_KEY");
    const from = Deno.env.get("EMAIL_FROM");
    if (!apiKey || !from) return json({ error: "email_not_configured" }, 503);

    const res = await fetch("https://api.sendgrid.com/v3/mail/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        personalizations: [{ to: [{ email: to }] }],
        from: { email: from },
        subject: subject.trim(),
        content: [{ type: "text/plain", value: text }],
      }),
    });
    if (!res.ok) return json({ error: "sendgrid_error" }, 502);
    return json({ ok: true });
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
