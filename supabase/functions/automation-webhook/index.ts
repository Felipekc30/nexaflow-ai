// automation-webhook — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo.
// Ponto de entrada para automações externas (n8n e similares).
// Base: departamentos 05 e 06, Automation Workflows / n8n Workflows
// (n8n-io/n8n — plataforma de automação visual com IA). O n8n não roda
// dentro do Supabase: ele roda no servidor dele e chama este webhook.
// O fluxo é: n8n detecta algo (novo lead, follow-up, etc.) → chama esta
// função → ela grava no banco do Nexaflow.
// Autenticação em duas camadas: header X-Automation-Secret com o segredo
// compartilhado E o JWT de um admin. Sem os dois, é 401. O segredo fica
// nos secrets do Supabase e nas credenciais do n8n, nunca no código.
// Secrets: AUTOMATION_SECRET.
//
// POST /automation-webhook
// Header: X-Automation-Secret: <segredo>
// Header: Authorization: Bearer <jwt de admin>
// Body:
//   { "event": "lead.created", "lead": { "name": "...", "email": "...",
//       "phone": "...", "company": "...", "interest": "...", "source": "n8n" } }
//   { "event": "conversation.start", "lead_id": "<uuid>", "owner_id": "<uuid>",
//     "channel": "web" }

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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

    const secret = Deno.env.get("AUTOMATION_SECRET");
    if (!secret || req.headers.get("X-Automation-Secret") !== secret) {
      return json({ error: "unauthorized" }, 401);
    }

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
    const event = body?.event;

    if (event === "lead.created") {
      const lead = body?.lead ?? {};
      if (typeof lead.name !== "string" || !lead.name.trim()) {
        return json({ error: "invalid_input" }, 400);
      }
      const { data, error } = await supabase.from("leads").insert({
        name: lead.name.trim(),
        email: lead.email ?? null,
        phone: lead.phone ?? null,
        company: lead.company ?? null,
        interest: lead.interest ?? null,
        source: lead.source ?? "n8n",
        status: "new",
        created_by: user.id,
      }).select("id").single();
      if (error) return json({ error: "insert_failed" }, 500);
      return json({ ok: true, lead_id: data.id });
    }

    if (event === "conversation.start") {
      const leadId = body?.lead_id;
      const ownerId = body?.owner_id;
      if (typeof leadId !== "string" || typeof ownerId !== "string") {
        return json({ error: "invalid_input" }, 400);
      }
      const { data: conv, error: convError } = await supabase.from("conversations").insert({
        lead_id: leadId,
        owner_id: ownerId,
        channel: body?.channel ?? "web",
        status: "open",
      }).select("id").single();
      if (convError) return json({ error: "insert_failed" }, 500);
      await supabase.from("messages").insert({
        conversation_id: conv.id,
        sender: "assistant",
        content: "Olá! Sou o agente da Nexaflow AI. Como posso ajudar você hoje?",
      });
      return json({ ok: true, conversation_id: conv.id });
    }

    return json({ error: "unknown_event" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
