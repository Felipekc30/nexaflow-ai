// ai-sales-agent — Nexaflow AI
// Edge Function (Deno) para o Supabase — projeto nexaflow-ai-sao-paulo.
// O que ela faz: valida a sessão do usuário, confirma que a conversa é dele
// (ou que ele é admin, via RLS), lê o histórico, chama a IA e grava a resposta.
//
// Base de método: anthropics/skills (formato oficial de skill) e
// obra/superpowers (disciplina: validar antes, testar depois).
// NÃO é um dos 42 repositórios colado aqui: nenhum deles é uma Edge Function
// pronta. O que o carrossel dá de útil para este arquivo é método e
// documentação; o código é do Nexaflow.
//
// Secrets necessários no Supabase (nunca no frontend, nunca no repositório):
//   SUPABASE_URL, SUPABASE_ANON_KEY (o Supabase injeta sozinho na função)
//   AI_API_KEY   — chave do provedor de IA (OpenAI ou compatível)
//   AI_API_URL   — opcional, padrão https://api.openai.com/v1/chat/completions
//   AI_MODEL     — opcional, padrão gpt-4o-mini
//
// Deploy (depois de liberar o escopo edge_functions:write):
//   supabase functions deploy ai-sales-agent --project-ref uvzzqwvpvwxklmisphnq
//   supabase secrets set AI_API_KEY=... --project-ref uvzzqwvpvwxklmisphnq

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// Instruções do agente vendedor. Preços e planos NÃO estão ativos no
// Nexaflow, então o agente nunca inventa preço: ele qualifica o lead,
// apresenta os agentes/CRM/automações e passa para o atendimento humano
// quando pedirem valores, contrato ou falar com uma pessoa.
const SYSTEM_PROMPT = `Você é o agente vendedor da Nexaflow AI, uma empresa que cria
agentes de IA para vendas e atendimento, CRM e automações para pequenos
negócios. Responda sempre em português do Brasil, com frases curtas e
diretas. Seu trabalho: entender o que o cliente precisa, fazer no máximo
duas perguntas de qualificação por vez e mostrar como um agente da Nexaflow
pode ajudar no caso dele. Nunca invente preços, planos, prazos ou
funcionalidades que não foram confirmadas. Se pedirem preço, contrato ou
falar com uma pessoa, diga que um especialista vai responder e registre
o interesse. Se a pergunta for fora do assunto Nexaflow, responda em uma
frase e volte a oferecer ajuda com vendas, atendimento ou automação.`;

const MAX_MESSAGE_LENGTH = 2000;
const HISTORY_LIMIT = 20;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    if (req.method !== "POST") {
      return json({ error: "method_not_allowed" }, 405);
    }

    // 1. Sessão: exige o JWT do Supabase Auth no header Authorization.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "unauthorized" }, 401);
    }
    const token = authHeader.slice("Bearer ".length);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !supabaseAnonKey) {
      return json({ error: "supabase_not_configured" }, 500);
    }

    // Cliente com o token do usuário: todas as leituras e escritas passam
    // pelas políticas RLS do banco. Nada aqui usa service_role.
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });

    const { data: { user }, error: userError } = await supabase.auth.getUser(token);
    if (userError || !user) {
      return json({ error: "unauthorized" }, 401);
    }

    // 2. Entrada.
    const body = await req.json().catch(() => null);
    const conversationId = body?.conversation_id;
    const message = body?.message;
    if (
      typeof conversationId !== "string" || !conversationId ||
      typeof message !== "string" || !message.trim() ||
      message.length > MAX_MESSAGE_LENGTH
    ) {
      return json({ error: "invalid_input" }, 400);
    }

    // 3. Propriedade da conversa: o RLS só devolve a conversa se o usuário
    // for o dono (owner_id) ou admin. Se não devolver, é 404 — sem vazar
    // se a conversa existe ou não.
    const { data: conversation, error: convError } = await supabase
      .from("conversations")
      .select("id, owner_id, lead_id, channel, status")
      .eq("id", conversationId)
      .maybeSingle();
    if (convError || !conversation) {
      return json({ error: "conversation_not_found" }, 404);
    }

    // 4. Histórico da conversa (últimas mensagens, na ordem).
    const { data: history } = await supabase
      .from("messages")
      .select("sender, content, created_at")
      .eq("conversation_id", conversationId)
      .order("created_at", { ascending: true })
      .limit(HISTORY_LIMIT);

    // 5. Grava a mensagem do usuário.
    const { error: insertError } = await supabase.from("messages").insert({
      conversation_id: conversationId,
      sender: "user",
      content: message.trim(),
    });
    if (insertError) {
      console.error("insert user message failed", insertError);
      return json({ error: "save_failed" }, 500);
    }

    // 6. Chama a IA. Sem chave configurada, avisa em vez de falhar mudo.
    const apiKey = Deno.env.get("AI_API_KEY");
    if (!apiKey) {
      return json({ error: "ai_not_configured" }, 503);
    }
    const apiUrl = Deno.env.get("AI_API_URL") ??
      "https://api.openai.com/v1/chat/completions";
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
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: aiMessages,
        temperature: 0.7,
        max_tokens: 800,
      }),
    });
    if (!aiRes.ok) {
      console.error("ai provider error", aiRes.status);
      return json({ error: "ai_error" }, 502);
    }
    const aiJson = await aiRes.json();
    const reply = aiJson?.choices?.[0]?.message?.content?.trim();
    if (!reply) {
      return json({ error: "ai_empty" }, 502);
    }

    // 7. Grava a resposta do agente e devolve.
    const { error: replyInsertError } = await supabase.from("messages").insert({
      conversation_id: conversationId,
      sender: "assistant",
      content: reply,
    });
    if (replyInsertError) {
      console.error("insert assistant message failed", replyInsertError);
    }

    return json({ reply, conversation_id: conversationId });
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
