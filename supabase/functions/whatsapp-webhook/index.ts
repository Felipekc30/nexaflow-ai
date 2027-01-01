// whatsapp-webhook — Nexaflow AI
// Edge Function (Deno) — projeto nexaflow-ai-sao-paulo. verify_jwt=false:
// a segurança é própria (verify token no GET + assinatura da Meta no POST).
//
// O que faz:
//   GET  — verificação do webhook da Meta (hub.challenge).
//   POST — recebe eventos da Cloud API oficial do WhatsApp:
//          mensagens de clientes finais, status de entrega e echoes da
//          coexistência (dono respondeu pelo celular -> agente pausa).
//          Grava conversa/mensagem (idempotente por wa_message_id), gera a
//          resposta com a IA já usada (Groq via AI_API_*) a partir da config
//          do cliente em whatsapp_clients.agent_config e envia pela Cloud API
//          respeitando a janela de 24h. Sem WHATSAPP_ACCESS_TOKEN (ou sem
//          phone_number_id no cliente), roda em MODO SIMULAÇÃO: processa tudo
//          e grava a resposta como "simulada", sem enviar nada.
//
// Secrets (Supabase, nunca no frontend/repositório):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (injetados pelo Supabase)
//   WHATSAPP_VERIFY_TOKEN  — token de verificação do webhook (tela da Meta)
//   WHATSAPP_APP_SECRET    — App Secret do app na Meta (assinatura HMAC)
//   WHATSAPP_ACCESS_TOKEN  — token da Cloud API (só existe após conectar na Meta)
//   AI_API_KEY / AI_API_URL / AI_MODEL — IA já usada pelos agentes (Groq)
//
// URL pública: https://seu-projeto.supabase.co/functions/v1/whatsapp-webhook
// Guia de instalação: ~/workspace/nexaflow-projeto/whatsapp/GUIA-INSTALACAO.md

import { createClient } from "jsr:@supabase/supabase-js@2";

const PAUSE_HOURS_WHEN_OWNER_REPLIES = 12;
const HISTORY_LIMIT = 10;
const GRAPH_VERSION = "v21.0";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");

async function validSignature(rawBody: string, header: string | null, secret: string) {
  if (!header?.startsWith("sha256=")) return false;
  const expected = header.slice("sha256=".length).trim().toLowerCase();
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const hex = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

function buildSystemPrompt(client: any) {
  const cfg = client.agent_config ?? {};
  const servicos = Array.isArray(cfg.servicos)
    ? cfg.servicos.map((s: any) => `- ${s.nome}${s.preco ? `: ${s.preco}` : ""}`).join("\n")
    : "";
  const faq = Array.isArray(cfg.faq)
    ? cfg.faq.map((f: any) => `P: ${f.pergunta}\nR: ${f.resposta}`).join("\n")
    : "";
  return `Você é o funcionário de atendimento no WhatsApp do negócio "${client.business_name}"${
    client.niche ? ` (${client.niche})` : ""
  }. Responda sempre em português do Brasil, em mensagens curtas de WhatsApp (no máximo 3 frases por vez, sem textão).
Tom: ${cfg.tom ?? "simpático, direto e profissional"}.
${cfg.saudacao ? `Saudação de referência (só na primeira mensagem): ${cfg.saudacao}` : ""}
${servicos ? `Serviços e preços (use SOMENTE estes valores):\n${servicos}` : ""}
${cfg.horarios ? `Horários: ${cfg.horarios}` : ""}
${cfg.endereco ? `Endereço: ${cfg.endereco}` : ""}
${cfg.formas_pagamento ? `Formas de pagamento: ${cfg.formas_pagamento}` : ""}
${faq ? `Perguntas frequentes:\n${faq}` : ""}
${cfg.instrucoes_extra ?? ""}

Regras obrigatórias:
- Nunca invente preço, horário, endereço, disponibilidade ou prazo que não esteja nas informações acima.
- Se o cliente quiser agendar, colete: serviço, dia/horário desejado e nome. Quando tiver os três, confirme que o pedido foi registrado e que o negócio confirma em seguida. Ao final da sua mensagem, acrescente exatamente uma linha no formato: [AGENDAMENTO: serviço | dia e horário pedidos | nome do cliente]
- Se não souber responder, se for reclamação, negociação de preço, urgência ou pedido para falar com uma pessoa: responda com uma frase curta dizendo que já chamou o responsável e acrescente ao final exatamente: [CHAMAR_DONO]
- Nunca prometa resultado garantido. Não peça senha, código ou dados de cartão.`;
}

async function generateReply(client: any, history: any[], incoming: string) {
  const apiKey = Deno.env.get("AI_API_KEY");
  if (!apiKey) return null;
  const apiUrl = Deno.env.get("AI_API_URL") ?? "https://api.openai.com/v1/chat/completions";
  const model = Deno.env.get("AI_MODEL") ?? "gpt-4o-mini";
  const messages = [
    { role: "system", content: buildSystemPrompt(client) },
    ...history.map((m) => ({
      role: m.sender === "cliente" ? "user" : "assistant",
      content: m.content ?? "",
    })),
    { role: "user", content: incoming },
  ];
  const res = await fetch(apiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, temperature: 0.6, max_tokens: 400 }),
  });
  if (!res.ok) {
    console.error("ai provider error", res.status);
    return null;
  }
  const data = await res.json();
  return data?.choices?.[0]?.message?.content?.trim() || null;
}

async function sendWhatsApp(client: any, to: string, text: string) {
  const token = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  if (!token || !client.phone_number_id) return { sent: false, reason: "simulation" };
  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${client.phone_number_id}/messages`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        messaging_product: "whatsapp", recipient_type: "individual",
        to, type: "text", text: { body: text },
      }),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error("graph send error", res.status, JSON.stringify(data).slice(0, 300));
    return { sent: false, reason: "graph_error", status: res.status };
  }
  return { sent: true, waMessageId: data?.messages?.[0]?.id ?? null };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // ---- GET: verificação do webhook (tela da Meta) ----
  if (req.method === "GET") {
    const mode = url.searchParams.get("hub.mode");
    const token = url.searchParams.get("hub.verify_token");
    const challenge = url.searchParams.get("hub.challenge");
    const expected = Deno.env.get("WHATSAPP_VERIFY_TOKEN");
    if (mode === "subscribe" && expected && token === expected && challenge) {
      return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return json({ error: "verification_failed" }, 403);
  }

  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  // ---- POST: eventos da Meta ----
  const rawBody = await req.text();
  const appSecret = Deno.env.get("WHATSAPP_APP_SECRET");
  const signatureHeader = req.headers.get("x-hub-signature-256");
  const signatureOk = appSecret
    ? await validSignature(rawBody, signatureHeader, appSecret)
    : false;
  if (!signatureOk) {
    // Assinatura é obrigatória e o payload recusado NÃO é processado.
    // Log só de metadados não sensíveis (object, nomes de field, tamanho,
    // user-agent, presença do header) — sem conteúdo, números ou IDs —
    // para distinguir fluxo estranho da Meta de webhook legítimo quebrado.
    let objectName: string | null = null;
    const fieldNames: string[] = [];
    try {
      const parsed = JSON.parse(rawBody);
      if (typeof parsed?.object === "string") objectName = parsed.object.slice(0, 100);
      for (const entry of Array.isArray(parsed?.entry) ? parsed.entry : []) {
        for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
          if (typeof change?.field === "string" && fieldNames.length < 20) {
            fieldNames.push(change.field.slice(0, 100));
          }
        }
      }
    } catch { /* payload não-JSON: metadados ficam nulos/vazios */ }
    console.warn(JSON.stringify({
      event: "whatsapp_webhook_signature_rejected",
      reason: appSecret ? "invalid_signature" : "app_secret_missing",
      object: objectName,
      fields: [...new Set(fieldNames)],
      body_bytes: new TextEncoder().encode(rawBody).length,
      user_agent: (req.headers.get("user-agent") ?? "").slice(0, 200) || null,
      has_signature_header: Boolean(signatureHeader),
    }));
    return json({ error: "invalid_signature" }, 401);
  }

  let payload: any;
  try { payload = JSON.parse(rawBody); } catch { return json({ error: "invalid_json" }, 400); }
  if (payload?.object !== "whatsapp_business_account") {
    return json({ ok: true, ignored: "not_whatsapp" });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json({ error: "supabase_not_configured" }, 500);
  const db = createClient(supabaseUrl, serviceKey);

  const summary: any[] = [];

  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const phoneNumberId = value.metadata?.phone_number_id ?? null;
      const displayNumber = digits(value.metadata?.display_phone_number);

      // Localiza o cliente dono deste número (multi-cliente).
      let client: any = null;
      if (phoneNumberId) {
        const { data } = await db.from("whatsapp_clients")
          .select("*").eq("phone_number_id", phoneNumberId).maybeSingle();
        client = data;
      }
      if (!client && displayNumber) {
        const { data } = await db.from("whatsapp_clients")
          .select("*").eq("whatsapp_number", displayNumber).maybeSingle();
        client = data;
      }
      if (!client) {
        summary.push({ ignored: "unknown_number", phoneNumberId, displayNumber });
        continue;
      }
      // Primeira mensagem real com phone_number_id: registra a conexão.
      if (phoneNumberId && !client.phone_number_id) {
        await db.from("whatsapp_clients")
          .update({ phone_number_id: phoneNumberId, waba_id: entry.id ?? client.waba_id,
                    status: "conectado", updated_at: new Date().toISOString() })
          .eq("id", client.id);
        client.phone_number_id = phoneNumberId;
      }

      const contactName = value.contacts?.[0]?.profile?.name ?? null;

      async function getConversation(contactWaId: string) {
        const { data: existing } = await db.from("whatsapp_conversations")
          .select("*").eq("client_id", client.id).eq("contact_wa_id", contactWaId).maybeSingle();
        if (existing) return existing;
        const { data: created, error } = await db.from("whatsapp_conversations")
          .insert({ client_id: client.id, contact_wa_id: contactWaId, contact_name: contactName })
          .select("*").single();
        if (error) throw error;
        return created;
      }

      // ---- Status de entrega das mensagens enviadas ----
      // Atualiza a linha do wamid com status final E o erro literal da Meta
      // (código/motivo em raw.meta_errors). Se o status chegar antes da
      // gravação do envio, cria a linha aqui para a falha não se perder.
      for (const st of value.statuses ?? []) {
        const map: Record<string, string> = {
          sent: "enviado", delivered: "entregue", read: "lido", failed: "falhou",
        };
        const errorMeta = (Array.isArray(st.errors) ? st.errors : [])
          .map((e: any) => ({ code: e?.code ?? null, title: e?.title ?? null }));
        let matched = false;
        let dbErrorCode: string | null = null;
        if (st.id && map[st.status]) {
          const { data: existing, error: selErr } = await db.from("whatsapp_messages")
            .select("id, raw").eq("wa_message_id", st.id).maybeSingle();
          if (selErr) dbErrorCode = selErr.code ?? "select_failed";
          // Evento de status sem o número do destinatário (a conversa já o
          // guarda); errors da Meta ficam inteiros para o motivo da falha.
          const { recipient_id: _recipientId, ...statusEvent } = st;
          const prevRaw = (existing?.raw && typeof existing.raw === "object" && !Array.isArray(existing.raw))
            ? existing.raw : {};
          const prevHistory = Array.isArray(prevRaw.delivery_status_history)
            ? prevRaw.delivery_status_history : [];
          const mergedRaw = {
            ...prevRaw,
            delivery_status_history: [...prevHistory, statusEvent],
            last_status_event: statusEvent,
            meta_errors: st.errors ?? null,
            status_updated_at: new Date().toISOString(),
          };
          if (existing) {
            matched = true;
            const { error: updErr } = await db.from("whatsapp_messages")
              .update({ status: map[st.status], raw: mergedRaw })
              .eq("id", existing.id);
            if (updErr) dbErrorCode = updErr.code ?? "update_failed";
          } else if (!selErr) {
            // Status chegou antes da gravação do envio: cria a linha aqui
            // para delivered/failed (+ erro) não se perder.
            const recipient = digits(st.recipient_id);
            if (recipient) {
              try {
                const conv = await getConversation(recipient);
                const { error: insErr } = await db.from("whatsapp_messages").insert({
                  client_id: client.id, conversation_id: conv.id,
                  wa_message_id: st.id, direction: "outbound", sender: "sistema",
                  message_type: "template", content: null,
                  status: map[st.status], raw: mergedRaw,
                });
                if (insErr && insErr.code !== "23505") {
                  dbErrorCode = insErr.code ?? "insert_failed";
                } else {
                  matched = true;
                }
              } catch (e) {
                dbErrorCode = (e as { code?: string })?.code ?? "record_failed";
              }
            }
          }
        }
        // Log só de metadados: status, códigos/títulos de erro e se casou.
        // Sem número do destinatário e sem ID da mensagem.
        console.log(JSON.stringify({
          event: "whatsapp_delivery_status",
          status: st.status ?? null,
          matched,
          errors: errorMeta,
          ...(dbErrorCode ? { db_error_code: dbErrorCode } : {}),
        }));
        summary.push({ status_update: st.id, status: st.status, matched, errors: errorMeta });
      }

      // ---- Coexistência: dono respondeu pelo celular -> agente pausa ----
      if (change.field === "smb_message_echoes") {
        for (const echo of value.message_echoes ?? []) {
          const contactWaId = digits(echo.to);
          if (!contactWaId) continue;
          const conv = await getConversation(contactWaId);
          const { error: dupErr } = await db.from("whatsapp_messages").insert({
            client_id: client.id, conversation_id: conv.id,
            wa_message_id: echo.id ?? null, direction: "outbound", sender: "dono",
            message_type: echo.type ?? "text",
            content: echo.text?.body ?? null, status: "enviado", raw: echo,
          });
          if (dupErr && dupErr.code !== "23505") console.error("echo insert", dupErr);
          const pausedUntil = new Date(Date.now() + PAUSE_HOURS_WHEN_OWNER_REPLIES * 3600_000);
          await db.from("whatsapp_conversations").update({
            status: "pausada_dono", agent_paused_until: pausedUntil.toISOString(),
            last_message_at: new Date().toISOString(), updated_at: new Date().toISOString(),
          }).eq("id", conv.id);
          summary.push({ owner_echo: contactWaId, agent_paused_until: pausedUntil.toISOString() });
        }
        continue;
      }

      // ---- Mensagens recebidas de clientes finais ----
      for (const msg of value.messages ?? []) {
        const contactWaId = digits(msg.from);
        if (!contactWaId) continue;
        const conv = await getConversation(contactWaId);
        const type = msg.type ?? "text";
        const content = type === "text" ? (msg.text?.body ?? "")
          : (msg[type]?.caption ?? `[${type} recebido]`);
        const nowIso = new Date().toISOString();

        const { error: insertErr } = await db.from("whatsapp_messages").insert({
          client_id: client.id, conversation_id: conv.id,
          wa_message_id: msg.id ?? null, direction: "inbound", sender: "cliente",
          message_type: type, content, status: "recebido", raw: msg,
        });
        if (insertErr) {
          if (insertErr.code === "23505") { // idempotência: mensagem repetida
            summary.push({ duplicate: msg.id });
            continue;
          }
          console.error("inbound insert", insertErr);
          summary.push({ error: "save_failed", id: msg.id });
          continue;
        }

        await db.from("whatsapp_conversations").update({
          contact_name: contactName ?? conv.contact_name,
          last_message_at: nowIso, last_inbound_at: nowIso,
          unread_count: (conv.unread_count ?? 0) + 1, updated_at: nowIso,
        }).eq("id", conv.id);

        const paused = conv.agent_paused_until &&
          new Date(conv.agent_paused_until).getTime() > Date.now();
        if (!client.agent_enabled || paused || conv.status === "precisa_humano") {
          summary.push({ recorded_only: contactWaId,
            reason: !client.agent_enabled ? "agent_disabled"
              : paused ? "owner_paused" : "needs_human" });
          continue;
        }

        let reply: string | null = null;
        if (type !== "text") {
          reply = "Recebi sua mensagem! Para eu te ajudar mais rápido, pode me mandar por texto o que você precisa? Já avisei o responsável também.";
        } else {
          const { data: history } = await db.from("whatsapp_messages")
            .select("sender, content, created_at")
            .eq("conversation_id", conv.id)
            .order("created_at", { ascending: false }).limit(HISTORY_LIMIT + 1);
          const past = (history ?? []).slice(1).reverse(); // sem a mensagem atual
          reply = await generateReply(client, past, content);
        }
        if (!reply) {
          await db.from("whatsapp_conversations")
            .update({ status: "precisa_humano", updated_at: nowIso }).eq("id", conv.id);
          summary.push({ ai_failed: contactWaId, marked: "precisa_humano" });
          continue;
        }

        // Marcadores internos da IA (não vão para o cliente final).
        let needsHuman = type !== "text";
        if (reply.includes("[CHAMAR_DONO]")) {
          needsHuman = true;
          reply = reply.replaceAll("[CHAMAR_DONO]", "").trim();
        }
        const apptMatch = reply.match(/\[AGENDAMENTO:\s*([^|\]]+)\|\s*([^|\]]+)\|\s*([^\]]+)\]/);
        if (apptMatch) {
          reply = reply.replace(apptMatch[0], "").trim();
          await db.from("whatsapp_appointments").insert({
            client_id: client.id, conversation_id: conv.id,
            contact_wa_id: contactWaId,
            contact_name: apptMatch[3].trim() || contactName,
            service: apptMatch[1].trim(), requested_text: apptMatch[2].trim(),
            status: "solicitado",
            notes: "Pedido registrado pelo agente; aguardando confirmação do negócio.",
          });
        }
        if (!reply) reply = "Já chamei o responsável para te atender. Um momento, por favor.";

        const send = await sendWhatsApp(client, contactWaId, reply);
        await db.from("whatsapp_messages").insert({
          client_id: client.id, conversation_id: conv.id,
          wa_message_id: send.waMessageId ?? null,
          direction: "outbound", sender: "agente", message_type: "text",
          content: reply, status: send.sent ? "enviado" : "simulada",
          raw: { simulation: !send.sent, reason: send.reason ?? null },
        });
        await db.from("whatsapp_conversations").update({
          status: needsHuman ? "precisa_humano" : "aberta",
          last_message_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }).eq("id", conv.id);

        summary.push({
          replied_to: contactWaId, simulated: !send.sent,
          needs_human: needsHuman, appointment: Boolean(apptMatch), reply,
        });
      }
    }
  }

  return json({ ok: true, processed: summary });
});
