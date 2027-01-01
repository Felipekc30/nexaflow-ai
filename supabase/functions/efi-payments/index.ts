// efi-payments — Nexaflow AI x Efí Pay
// Edge Function (Deno) para o Supabase — projeto nexaflow-ai-sao-paulo.
// O que ela faz: cria cobranças na Efí (boleto/cartão via API Cobranças e
// Pix via API Pix) e recebe as notificações de pagamento da Efí.
//
// Fontes verificadas na documentação oficial Efí (dev.efipay.com.br, 2026-12-10):
//   API Cobranças — boleto, cartão, carnê, links, assinaturas. SEM certificado.
//     Produção: https://cobrancas.api.efipay.com.br
//     Homologação: https://cobrancas-h.api.efipay.com.br
//     Token: POST /v1/authorize (Basic client_id:client_secret), vale 600s.
//     Cobrança em um passo: POST /v1/charge/one-step. Valores em centavos.
//     Respostas vêm no envelope {code, data} (o token, não).
//   API Pix — cobrança imediata (QR + copia e cola), Pix automático.
//     Produção: https://pix.api.efipay.com.br
//     Homologação: https://pix-h.api.efipay.com.br
//     Token: POST /oauth/token (Basic). Certificado P12/PEM OBRIGATÓRIO em
//     TODAS as requisições, inclusive na autorização (mTLS).
//
// Limite técnico honesto: o fetch do Deno (Edge Functions) não aceita
// certificado de cliente, então a cobrança Pix direta NÃO roda aqui ainda.
// A ação "pix_charge" devolve 503 pix_certificate_missing até a fase 2
// (chamada Pix pelo n8n, que aceita pfx, ou link de pagamento da Efí).
//
// Secrets necessários no Supabase (nunca no frontend, nunca no repositório):
//   EFI_CLIENT_ID     — Client_Id da aplicação Efí (do ambiente escolhido)
//   EFI_CLIENT_SECRET — Client_Secret da aplicação Efí
//   EFI_SANDBOX       — "true" homologação, "false" produção
//   EFI_PIX_CERT_BASE64 — (fase 2) certificado PEM em base64
//
// verify_jwt = false no config.toml: a autenticação é feita no código.
// Criar cobrança exige JWT do usuário (validação via auth.getUser).
// O webhook da Efí não traz JWT: ele é validado pelo token de notificação
// da própria Efí (GET /v1/notification/:token na API Cobranças).

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const COBRANCAS_PROD = "https://cobrancas.api.efipay.com.br";
const COBRANCAS_SANDBOX = "https://cobrancas-h.api.efipay.com.br";
const PIX_PROD = "https://pix.api.efipay.com.br";
const PIX_SANDBOX = "https://pix-h.api.efipay.com.br";

const MAX_AMOUNT_CENTS = 1_000_000; // R$ 0,00 por cobrança, limite de segurança

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isSandbox() {
  return (Deno.env.get("EFI_SANDBOX") ?? "true") !== "false";
}

function cobrancasBase() {
  return isSandbox() ? COBRANCAS_SANDBOX : COBRANCAS_PROD;
}

function pixBase() {
  return isSandbox() ? PIX_SANDBOX : PIX_PROD;
}

function efiCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = Deno.env.get("EFI_CLIENT_ID");
  const clientSecret = Deno.env.get("EFI_CLIENT_SECRET");
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

// Token da API Cobranças. Resposta NÃO vem no envelope {code, data}.
// Devolve o status HTTP da Efí quando a autorização falha, para diagnosticar
// sem expor as credenciais (401 = par inválido ou trocado; 403 = escopo não
// ativado no ambiente; 400 = corpo/grant inválido).
async function getCobrancasToken(): Promise<
  { token: string } | { errorStatus: number }
> {
  const creds = efiCredentials();
  if (!creds) return { errorStatus: 0 };
  const basic = btoa(`${creds.clientId}:${creds.clientSecret}`);
  const res = await fetch(`${cobrancasBase()}/v1/authorize`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Basic ${basic}`,
    },
    body: JSON.stringify({ grant_type: "client_credentials" }),
  });
  if (!res.ok) {
    console.error("efi cobrancas authorize error", res.status);
    return { errorStatus: res.status };
  }
  const data = await res.json().catch(() => null);
  return typeof data?.access_token === "string"
    ? { token: data.access_token }
    : { errorStatus: 502 };
}

function digitsOnly(value: unknown): string {
  return typeof value === "string" ? value.replace(/\D/g, "") : "";
}

function validCustomer(c: unknown): c is {
  name: string;
  cpf: string;
  email: string;
  phone_number?: string;
} {
  if (!c || typeof c !== "object") return false;
  const { name, cpf, email } = c as Record<string, unknown>;
  return (
    typeof name === "string" && name.trim().split(/\s+/).length >= 2 &&
    digitsOnly(cpf).length === 11 &&
    typeof email === "string" && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    // Saúde da função (sem autenticação).
    if (req.method === "GET") {
      return json({
        service: "efi-payments",
        sandbox: isSandbox(),
        efi_configured: efiCredentials() !== null,
        pix_configured: Boolean(Deno.env.get("EFI_PIX_CERT_BASE64")),
      });
    }
    if (req.method !== "POST") {
      return json({ error: "method_not_allowed" }, 405);
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return json({ error: "invalid_input" }, 400);
    }

    // Webhook da Efí: a Efí chama a notification_url com {notification: token}.
    // Sem JWT — a validação é buscar a notificação na própria Efí.
    if (typeof (body as Record<string, unknown>).notification === "string" &&
      !(body as Record<string, unknown>).action) {
      const token = (body as Record<string, unknown>).notification as string;
      const auth = await getCobrancasToken();
      if ("errorStatus" in auth) {
        return json({
          error: auth.errorStatus === 0
            ? "efi_not_configured"
            : "efi_auth_failed",
          efi_status: auth.errorStatus,
        }, 503);
      }
      const efiToken = auth.token;
      const res = await fetch(
        `${cobrancasBase()}/v1/notification/${encodeURIComponent(token)}`,
        { headers: { Authorization: `Bearer ${efiToken}` } },
      );
      if (!res.ok) {
        console.error("efi notification lookup error", res.status);
        return json({ error: "notification_not_found" }, 404);
      }
      const data = await res.json().catch(() => null);
      // TODO (após as tabelas de assinatura + decisão de planos): ativar o
      // plano do cliente quando data.data.status for "paid".
      console.log("efi notification", JSON.stringify(data?.data ?? data));
      return json({ ok: true });
    }

    // Todo o resto exige sessão do usuário.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "unauthorized" }, 401);
    }
    const userToken = authHeader.slice("Bearer ".length);
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const supabaseAnonKey = Deno.env.get("SUPABASE_ANON_KEY");
    if (!supabaseUrl || !supabaseAnonKey) {
      return json({ error: "supabase_not_configured" }, 500);
    }
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${userToken}` } },
    });
    const { data: { user }, error: userError } = await supabase.auth.getUser(userToken);
    if (userError || !user) {
      return json({ error: "unauthorized" }, 401);
    }

    const action = (body as Record<string, unknown>).action;
    const creds = efiCredentials();
    if (!creds) {
      return json({ error: "efi_not_configured" }, 503);
    }

    // --- Criar cobrança (boleto ou cartão) via API Cobranças ---
    if (action === "create_charge") {
      const amount = (body as Record<string, unknown>).amount_cents;
      const description = (body as Record<string, unknown>).description;
      const customer = (body as Record<string, unknown>).customer;
      const method = (body as Record<string, unknown>).method;
      const cardToken = (body as Record<string, unknown>).card_token;
      const expireDays = (body as Record<string, unknown>).expire_days;
      if (
        typeof amount !== "number" || !Number.isInteger(amount) ||
        amount <= 0 || amount > MAX_AMOUNT_CENTS ||
        typeof description !== "string" || !description.trim() ||
        description.length > 200 || !validCustomer(customer) ||
        (method !== "billet" && method !== "credit_card")
      ) {
        return json({ error: "invalid_input" }, 400);
      }
      if (method === "credit_card" && typeof cardToken !== "string") {
        // O token do cartão vem do JS da Efí no frontend (tokenização).
        return json({ error: "card_token_required" }, 400);
      }

      const auth = await getCobrancasToken();
      if ("errorStatus" in auth) {
        return json({
          error: auth.errorStatus === 0
            ? "efi_not_configured"
            : "efi_auth_failed",
          efi_status: auth.errorStatus,
        }, 502);
      }
      const efiToken = auth.token;

      const expireAt = new Date(Date.now() +
        (typeof expireDays === "number" && expireDays >= 1 && expireDays <= 30
          ? expireDays
          : 3) * 86400000).toISOString().slice(0, 10);

      const payment = method === "billet"
        ? {
          banking_billet: {
            expire_at: expireAt,
            message: `Nexaflow — ${description.trim()}`,
          },
        }
        : {
          credit_card: {
            payment_token: cardToken,
            customer: {
              name: customer.name,
              email: customer.email,
              birth: "1990-01-01",
              phone_number: customer.phone_number ?? "",
            },
            billing_address: {
              street: "", number: "", neighborhood: "",
              zipcode: "", city: "", state: "",
            },
          },
        };

      const chargeRes = await fetch(`${cobrancasBase()}/v1/charge/one-step`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${efiToken}`,
        },
        body: JSON.stringify({
          items: [{
            name: description.trim(),
            value: amount,
            amount: 1,
          }],
          metadata: {
            notification_url:
              `${supabaseUrl}/functions/v1/efi-payments`,
          },
          customer: {
            name: customer.name,
            cpf: digitsOnly(customer.cpf),
            email: customer.email,
            phone_number: customer.phone_number ?? "",
          },
          payment,
        }),
      });
      const chargeJson = await chargeRes.json().catch(() => null);
      if (!chargeRes.ok) {
        console.error("efi create charge error", chargeRes.status, chargeJson);
        return json({ error: "efi_charge_failed" }, 502);
      }
      // A API Cobranças responde no envelope {code, data}.
      return json({ charge: chargeJson?.data ?? chargeJson });
    }

    // --- Cobrança Pix (fase 2: exige certificado mTLS) ---
    if (action === "pix_charge") {
      if (!Deno.env.get("EFI_PIX_CERT_BASE64")) {
        return json({
          error: "pix_certificate_missing",
          detail:
            "Pix exige o certificado P12/PEM da Efí (mTLS). Configure EFI_PIX_CERT_BASE64 para ativar.",
        }, 503);
      }
      // O fetch do Deno não aceita certificado de cliente: a chamada Pix
      // precisa ir pelo n8n (Node aceita pfx) ou por link de pagamento.
      return json({ error: "pix_not_implemented" }, 501);
    }

    return json({ error: "unknown_action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: "internal_error" }, 500);
  }
});
