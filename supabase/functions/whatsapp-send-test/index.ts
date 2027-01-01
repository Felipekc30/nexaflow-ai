// whatsapp-send-test — Nexaflow AI
// Envia UMA mensagem de teste (template hello_world) do número de teste da
// Meta para o WhatsApp do FELIPE, para abrir a conversa e permitir que ele
// responda e o agente (whatsapp-webhook) atenda.
//
// Proteção: exige header x-internal-secret igual ao WHATSAPP_VERIFY_TOKEN
// (segredo já existente no Supabase). Sem o header correto: 401.
// Destinatário e número de origem são FIXOS no código (teste único).
// O token da Cloud API vem do secret WHATSAPP_ACCESS_TOKEN e nunca é
// devolvido na resposta.

import { createClient } from "jsr:@supabase/supabase-js@2";

const PHONE_NUMBER_ID = "0000000000000"; // número de teste da Meta
const TO = "0000000000000"; // WhatsApp do FELIPE
const GRAPH_VERSION = "v23.0";

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const expected = Deno.env.get("WHATSAPP_VERIFY_TOKEN");
  const provided = req.headers.get("x-internal-secret");
  if (!expected || !provided || provided !== expected) {
    return json({ error: "unauthorized" }, 401);
  }

  const token = Deno.env.get("WHATSAPP_ACCESS_TOKEN");
  if (!token) return json({ error: "whatsapp_access_token_missing" }, 500);

  const st = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}?fields=display_phone_number,verified_name,status,code_verification_status,quality_rating`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  const phoneStatus = await st.json().catch(() => ({}));

  // Assina o app na conta do WhatsApp (WABA) — sem isso a Meta trata a
  // conta como não registrada para este app.
  const sub = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/000000000000000/subscribed_apps`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  const subData = await sub.json().catch(() => ({}));
  const subscribeResult = sub.ok
    ? { ok: true }
    : { ok: false, meta_status: sub.status, meta_error: subData?.error ?? subData };

  // A Meta recusou com (#133010) Account not registered: o número de teste
  // ainda não foi registrado na Cloud API. Registra (idempotente para o
  // nosso uso) antes de enviar.
  const reg = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/register`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ messaging_product: "whatsapp", pin: "123456" }),
    },
  );
  const regData = await reg.json().catch(() => ({}));
  const registerResult = reg.ok
    ? { ok: true }
    : { ok: false, meta_status: reg.status, meta_error: regData?.error ?? regData };

  const res = await fetch(
    `https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: TO,
        type: "template",
        template: { name: "hello_world", language: { code: "en_US" } },
      }),
    },
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return json({ ok: false, phone_status: phoneStatus, subscribe: subscribeResult, register: registerResult, meta_status: res.status, meta_error: data?.error ?? data }, 502);
  }

  // Grava o envio em whatsapp_messages com o wamid, para o webhook de status
  // ter onde pousar (delivered/failed + erro da Meta). Sem isso, "accepted"
  // não prova entrega e a falha fica invisível.
  const messageId = data?.messages?.[0]?.id ?? null;
  const messageStatus = data?.messages?.[0]?.message_status ?? null;
  // recorded:true/false na resposta; se a gravação falhar, NÃO reenvia —
  // devolve ok:true (a Meta aceitou) com recorded:false e o código do erro.
  let recorded = false;
  let recordErrorCode: string | null = null;
  let recordNote: string | null = null;
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!messageId) {
    recordErrorCode = "no_message_id";
  } else if (!supabaseUrl || !serviceKey) {
    recordErrorCode = "supabase_not_configured";
  } else {
    try {
      const db = createClient(supabaseUrl, serviceKey);
      const { data: client, error: clientErr } = await db.from("whatsapp_clients")
        .select("id").eq("phone_number_id", PHONE_NUMBER_ID).maybeSingle();
      if (clientErr) throw clientErr;
      if (!client) {
        recordErrorCode = "client_not_found";
      } else {
        let { data: conv, error: convSelErr } = await db.from("whatsapp_conversations")
          .select("id").eq("client_id", client.id).eq("contact_wa_id", TO).maybeSingle();
        if (convSelErr) throw convSelErr;
        if (!conv) {
          const { data: created, error: convErr } = await db.from("whatsapp_conversations")
            .insert({ client_id: client.id, contact_wa_id: TO, contact_name: "FELIPE (teste)" })
            .select("id").single();
          if (convErr) throw convErr;
          conv = created;
        }
        const raw = {
          test_send: true, template: "hello_world", to: TO,
          phone_number_id: PHONE_NUMBER_ID,
          message_status: messageStatus,
          sent_at: new Date().toISOString(),
        };
        const { error: insErr } = await db.from("whatsapp_messages").insert({
          client_id: client.id, conversation_id: conv.id,
          wa_message_id: messageId, direction: "outbound", sender: "sistema",
          message_type: "template", content: "hello_world",
          status: "enviado", raw,
        });
        if (insErr && insErr.code === "23505") {
          // Status webhook chegou antes e já criou a linha: só completa o
          // conteúdo, sem rebaixar o status final já registrado.
          const { error: updErr } = await db.from("whatsapp_messages")
            .update({ content: "hello_world", message_type: "template" })
            .eq("wa_message_id", messageId);
          if (updErr) throw updErr;
          recorded = true;
          recordNote = "row_already_created_by_status_webhook";
        } else if (insErr) {
          recordErrorCode = insErr.code ?? "insert_failed";
        } else {
          recorded = true;
        }
        await db.from("whatsapp_conversations")
          .update({ last_message_at: new Date().toISOString(), updated_at: new Date().toISOString() })
          .eq("id", conv.id);
      }
    } catch (e) {
      recorded = false;
      recordErrorCode = (e as { code?: string })?.code ?? "record_failed";
    }
  }

  return json({
    ok: true,
    subscribe: subscribeResult,
    register: registerResult,
    message_id: messageId,
    message_status: messageStatus,
    recorded,
    ...(recordErrorCode ? { record_error_code: recordErrorCode } : {}),
    ...(recordNote ? { record_note: recordNote } : {}),
    to: TO,
  });
});
