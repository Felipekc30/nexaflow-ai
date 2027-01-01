// ai-support-agent — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo.
// Agente de suporte: responde dúvidas sobre o Nexaflow, orienta o uso da
// área do cliente e do CRM, e transfere para um humano quando não resolve.
// Base: departamento 05, Customer Support (lobehub/lobe-chat — atendimento
// com múltiplos agentes e base de conhecimento). Mesma base técnica do
// ai-sales-agent: sessão validada, conversa só do dono ou admin (RLS),
// histórico em messages. Secrets: AI_API_KEY, AI_API_URL, AI_MODEL.

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const SYSTEM_PROMPT = `Você é o agente de suporte da Nexaflow AI. Responda sempre em
português do Brasil, com passos numerados quando for orientar o uso da
plataforma. Você ajuda com: cadastro, login, recuperação de senha, área do
cliente, painel admin, leads e conversas. Nunca invente preços, planos ou
funcionalidades. Se não souber resolver, se for um erro do sistema, ou se
o cliente pedir para falar com uma pessoa, diga em uma frase que vai
transferir para um especialista e peça o melhor horário para retorno.
Nunca peça senha nem chave de ninguém.`;

const MAX_MESSAGE_LENGTH = 2000;
const HISTORY_LIMIT = 20;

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

    const body = await req.json().catch(() => null);
    const conversationId = body?.conversation_id;
    const message = body?.message;
    if (
      typeof conversationId !== "string" || !conversationId ||
      typeof message !== "string" || !message.trim() ||
      message.length > MAX_MESSAGE_LENGTH
    ) return json({ error: "invalid_input" }, 400);

    const { data: conversation, error: convError } = await supabase
      .from("conversations")
      .select("id")
      .eq("id", conversationId)
      .maybeSingle();
    if (convError || !conversation) return json({ error: "conversation_not_found" }, 404);

    const { data: history } = await supabase
      .from("messages")
      .select("sender, content, created_at")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .limit(HISTORY_LIMIT);

    const { error: insertError } = await supabase.from("messages").insert({
      conversation_id: conversationId,
      sender: "user",
      content: message.trim(),
    });
    if (insertError) return json({ error: "save_failed" }, 500);

    const apiKey = Deno.env.get("AI_API_KEY");
    if (!apiKey) return json({ error: "ai_not_configured" }, 503);
    const apiUrl = Deno.env.get("AI_API_URL") ?? "https://api.openai.com/v1/chat/completions";
    const model = Deno.env.get("AI_MODEL") ?? "gpt-4o-mini";

    const aiMessages = [
      { role: "system", content: SYSTEM_PROMPT },
      ...(history ?? []).map((m) => ({
        role: m.sender === "user" ? "user" : "assistant",
        content: m.content,
      })),
      { role: "user", content: message.trim() },
    ];

    const aiRes = await fetch(apiUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: aiMessages, temperature: 0.3, max_tokens: 800 }),
    });
    if (!aiRes.ok) return json({ error: "ai_error" }, 502);
    const aiJson = await aiRes.json();
    const reply = aiJson?.choices?.[0]?.message?.content?.trim();
    if (!reply) return json({ error: "ai_empty" }, 502);

    await supabase.from("messages").insert({
      conversation_id: conversationId,
      sender: "assistant",
      content: reply,
    });
    return json({ reply, conversation_id: conversationId });
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
