// agent-memory — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo.
// Memória entre sessões: busca nas mensagens das conversas do próprio
// usuário (ou de todas, se admin) por um termo, e devolve os trechos.
// Base: departamento 01, Claude-Mem (thedotmack/claude-mem — memória
// persistente e contexto entre sessões). Aqui a "memória" é o próprio banco:
// conversations + messages, com o RLS garantindo que cada um só busca no
// que é seu. Sem chave de IA, sem custo por uso.
//
// GET /agent-memory?q=termo — header Authorization: Bearer <jwt do usuário>

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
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
    if (req.method !== "GET") return json({ error: "method_not_allowed" }, 405);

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

    const q = new URL(req.url).searchParams.get("q")?.trim() ?? "";
    if (q.length < 3 || q.length > 200) return json({ error: "invalid_query" }, 400);

    // O RLS de messages só devolve mensagens das conversas do usuário
    // (ou todas, se admin). A busca nunca vaza conversa alheia.
    const { data, error } = await supabase
      .from("messages")
      .select("id, conversation_id, sender, content, created_at")
      .ilike("content", `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`)
      .order("created_at", { ascending: false })
      .limit(10);
    if (error) return json({ error: "search_failed" }, 500);

    return json({ query: q, results: data ?? [] });
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
