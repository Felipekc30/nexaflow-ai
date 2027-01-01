// webbuilder-pedidos — pedido + pagamento do Felipe Costa Web Builder.
// Edge Function (Deno), projeto nexaflow-ai-sao-paulo. verify_jwt = false:
// a autenticação é feita no código, por rota.
//
// Fluxo: cliente monta na prévia -> pedido.html envia briefing + fotos ->
// fábrica produz o site -> admin marca "site pronto" com link -> cliente
// aprova em acompanhar.html -> paga no Mercado Pago (Checkout Pro) ->
// webhook confirma -> status "pago".
//
// Rotas:
//   GET  /webbuilder-pedidos/health
//   POST /webbuilder-pedidos/criar-pedido      (multipart: briefing + fotos)
//   POST /webbuilder-pedidos/consultar-pedido  {codigo, email}
//   POST /webbuilder-pedidos/aprovar           {codigo, email}
//   POST /webbuilder-pedidos/criar-pagamento   {codigo, email}
//   POST /webbuilder-pedidos/webhook           (Mercado Pago, HMAC)
//   POST /webbuilder-pedidos/admin-listar      (JWT admin, role no banco)
//   POST /webbuilder-pedidos/admin-atualizar   (JWT admin) {id,status,site_url}
//   GET  /webbuilder-pedidos/push-public-key   (chave pública VAPID)
//   POST /webbuilder-pedidos/admin-push-assinar (JWT admin) {subscription}
//   POST /webbuilder-pedidos/admin-push-remover (JWT admin) {endpoint}
//   POST /webbuilder-pedidos/admin-push-teste   (JWT admin)
//   POST /webbuilder-pedidos/prospeccao-listar    (JWT admin) {estado,nicho,status}
//   POST /webbuilder-pedidos/prospeccao-atualizar (JWT admin) {id,status,notes,follow_up_at}
//   POST /webbuilder-pedidos/prospeccao-criar     (JWT admin) {empresas:[...]}
//   POST /webbuilder-pedidos/prospeccao-pedir-busca (JWT admin) {estado,cidade,nicho}
//   POST /webbuilder-pedidos/prospeccao-buscas    (JWT admin) lista pedidos de busca
//   POST /webbuilder-pedidos/admin-gerar-site     (JWT admin) {id}
//        gera/atualiza o link público do site do cliente
//        (site.html?pedido=WB-XXXXXX), preenche site_url e marca
//        site_pronto_aguardando_aprovacao (sem regredir status avançado)
//   POST /webbuilder-pedidos/site-publico         {codigo} ou {empresa}
//        vitrine pública do site gerado: SOMENTE dados comerciais do
//        negócio; nunca e-mail, responsável ou status de pagamento.
//        Pedido cancelado/sem link gerado e empresa sem demonstrativo
//        gerado não expõem nada (404).
//   POST /webbuilder-pedidos/prospeccao-gerar-site (JWT admin) {id}
//        gera o link demonstrativo da empresa a partir dos dados do mapa
//        cadastrados e troca o link dentro da mensagem pronta.
//
// Prospecção (aba 🎯 no painel): empresas sem site próprio encontradas pelo
// Muse (skill web_builder_prospeccao), tabelas webbuilder_prospects e
// webbuilder_prospect_searches com RLS sem policies. O sistema NÃO envia
// mensagem: o painel só abre o wa.me com o texto pronto; quem envia é o
// FELIPE, 1 a 1. Pedido de nova busca fica registrado até o Muse rodar
// a busca e cadastrar a leva via prospeccao-criar.
//
// Notificações push (Web Push/VAPID) para o celular do FELIPE: novo pedido
// e pagamento confirmado disparam na hora para as assinaturas admin
// (tabela webbuilder_push_subscriptions, RLS sem policies). Falha de push
// nunca derruba pedido nem webhook. Segredos: VAPID_PUBLIC_KEY,
// VAPID_PRIVATE_KEY, VAPID_SUBJECT (privada só aqui no servidor).
//
// Segurança: tabela webbuilder_orders com RLS e NENHUMA policy; bucket
// privado webbuilder-fotos sem policies. Só esta função (service_role
// injetado pelo Supabase) acessa. Preço sempre definido aqui no servidor.
// Segredos reusados: MP_ACCESS_TOKEN, MP_WEBHOOK_SECRET, MP_SANDBOX.

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

const MP_API = "https://api.mercadopago.com";
const SITE = "https://exemplo.com.br";
const BUCKET = "webbuilder-fotos";
const PLANOS: Record<string, { nome: string; price_cents: number }> = {
  landing: { nome: "Landing Page — Felipe Costa Web Builder", price_cents: 19700 },
  completo: { nome: "Site Completo — Felipe Costa Web Builder", price_cents: 39700 },
  app: { nome: "App Web — Felipe Costa Web Builder", price_cents: 69700 },
};
const MAX_FOTOS = 10;
const MAX_FOTO_BYTES = 5 * 1024 * 1024;
const TIPOS_FOTO = ["image/jpeg", "image/png", "image/webp"];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isSandbox() {
  return (Deno.env.get("MP_SANDBOX") ?? "true") !== "false";
}

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

function texto(v: unknown, max: number): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

// Níveis do motor visual (visual-engine.js): padrão premium.
const VISUAIS = ["convencional", "cinematografico", "3d", "scroll", "premium"];
function nivelVisual(v: unknown): string {
  const s = texto(v, 30).toLowerCase();
  return VISUAIS.includes(s) ? s : "premium";
}
// Teto visual por plano vendido (mesma promessa da home/prévia/pedido):
// servidor nunca grava nível acima do plano pago — sem reembolso por promessa.
const TETO_VISUAL_PLANO: Record<string, string> = {
  landing: "cinematografico", completo: "scroll", app: "premium",
};
function visualDoPlano(plano: unknown, v: unknown): string {
  const teto = TETO_VISUAL_PLANO[String(plano)] ?? "premium";
  const nivel = nivelVisual(v);
  return VISUAIS.indexOf(nivel) > VISUAIS.indexOf(teto) ? teto : nivel;
}

function emailValido(e: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e) && e.length <= 160;
}

function novoCodigo(): string {
  const chars = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  return "WB-" + [...buf].map((b) => chars[b % chars.length]).join("");
}

async function mpFetch(path: string, init: RequestInit = {}) {
  const token = Deno.env.get("MP_ACCESS_TOKEN");
  return await fetch(`${MP_API}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
}

// Assinatura do webhook do Mercado Pago (mesmo padrão do trex-mercadopago):
// x-signature: ts=<ts>,v1=<hmac>; manifesto "id:<data.id>;request-id:<id>;ts:<ts>;"
async function validSignature(req: Request, dataId: string): Promise<boolean> {
  const secret = Deno.env.get("MP_WEBHOOK_SECRET");
  const signature = req.headers.get("x-signature") ?? "";
  const requestId = req.headers.get("x-request-id") ?? "";
  const parts = Object.fromEntries(
    signature.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()];
    }),
  );
  const ts = parts["ts"];
  const v1 = parts["v1"];
  if (!secret || !ts || !v1 || !dataId) return false;
  const manifest = `id:${dataId.toLowerCase()};request-id:${requestId};ts:${ts};`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(manifest),
  );
  const hex = [...new Uint8Array(mac)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
  if (hex.length !== v1.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ v1.charCodeAt(i);
  return diff === 0;
}

// ---------- Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID, WebCrypto) ----
function b64uToBytes(s: string): Uint8Array {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function bytesToB64u(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.length; }
  return out;
}
async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array) {
  const key = await crypto.subtle.importKey(
    "raw", keyBytes as BufferSource, { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, data as BufferSource));
}
async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number) {
  const chunks: Uint8Array[] = [];
  let t: Uint8Array = new Uint8Array(0);
  let counter = 1;
  let total = 0;
  while (total < length) {
    const data = new Uint8Array(t.length + info.length + 1);
    data.set(t);
    data.set(info, t.length);
    data[data.length - 1] = counter++;
    t = await hmacSha256(prk, data);
    chunks.push(t);
    total += t.length;
  }
  return concatBytes(...chunks).slice(0, length);
}
async function vapidJwt(endpoint: string): Promise<string | null> {
  const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
  const privateKey = Deno.env.get("VAPID_PRIVATE_KEY");
  const subject = Deno.env.get("VAPID_SUBJECT") ?? "mailto:contato@exemplo.com";
  if (!publicKey || !privateKey) return null;
  const enc = new TextEncoder();
  const header = bytesToB64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const payload = bytesToB64u(enc.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: subject,
  })));
  const unsigned = `${header}.${payload}`;
  const pub = b64uToBytes(publicKey);
  const key = await crypto.subtle.importKey("jwk", {
    kty: "EC", crv: "P-256",
    x: bytesToB64u(pub.slice(1, 33)),
    y: bytesToB64u(pub.slice(33, 65)),
    d: privateKey,
  }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, key, enc.encode(unsigned),
  ));
  return `${unsigned}.${bytesToB64u(sig)}`;
}
async function encryptPushPayload(
  p256dhB64u: string, authB64u: string, plaintext: string,
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const uaPublic = b64uToBytes(p256dhB64u);
  const authSecret = b64uToBytes(authB64u);
  const eph = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"],
  );
  const asPublic = new Uint8Array(
    await crypto.subtle.exportKey("raw", eph.publicKey),
  );
  const uaKey = await crypto.subtle.importKey(
    "raw", uaPublic as BufferSource, { name: "ECDH", namedCurve: "P-256" }, false, [],
  );
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: "ECDH", public: uaKey }, eph.privateKey, 256,
  ));
  const keyInfo = concatBytes(
    enc.encode("WebPush: info"), new Uint8Array([0]), uaPublic, asPublic,
  );
  const ikm = await hkdfExpand(await hmacSha256(authSecret, shared), keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmacSha256(salt, ikm);
  const cek = await hkdfExpand(prk, concatBytes(
    enc.encode("Content-Encoding: aes128gcm"), new Uint8Array([0]),
  ), 16);
  const nonce = await hkdfExpand(prk, concatBytes(
    enc.encode("Content-Encoding: nonce"), new Uint8Array([0]),
  ), 12);
  const padded = concatBytes(enc.encode(plaintext), new Uint8Array([2]));
  const aesKey = await crypto.subtle.importKey(
    "raw", cek as BufferSource, { name: "AES-GCM" }, false, ["encrypt"],
  );
  const cipher = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: nonce as BufferSource, tagLength: 128 },
    aesKey, padded as BufferSource,
  ));
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096);
  return concatBytes(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

// Envia para todas as assinaturas admin. Nunca lança: falha de push não pode
// derrubar pedido nem webhook. Assinatura morta (404/410) é apagada.
async function notificarAdmin(
  svc: ReturnType<typeof serviceClient>,
  titulo: string, corpo: string, tag: string, url = "/pedidos-admin.html",
): Promise<{ enviadas: number; removidas: number; falhas: number }> {
  const resultado = { enviadas: 0, removidas: 0, falhas: 0 };
  try {
    if (!svc) return resultado;
    const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
    if (!publicKey || !Deno.env.get("VAPID_PRIVATE_KEY")) {
      console.error("push nao configurado (VAPID ausente)");
      return resultado;
    }
    const { data: subs, error } = await svc
      .from("webbuilder_push_subscriptions")
      .select("id, endpoint, p256dh, auth")
      .limit(20);
    if (error) {
      console.error("push listar assinaturas erro", error.message);
      return resultado;
    }
    const payload = JSON.stringify({
      title: titulo, body: corpo, url, tag,
    });
    for (const sub of subs ?? []) {
      try {
        const jwt = await vapidJwt(String(sub.endpoint));
        if (!jwt) { resultado.falhas++; continue; }
        const body = await encryptPushPayload(
          String(sub.p256dh), String(sub.auth), payload,
        );
        const res = await fetch(String(sub.endpoint), {
          method: "POST",
          headers: {
            "Authorization": `vapid t=${jwt}, k=${publicKey}`,
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": "86400",
            "Urgency": "high",
          },
          body: body as BodyInit,
        });
        if (res.status === 404 || res.status === 410) {
          await svc.from("webbuilder_push_subscriptions")
            .delete().eq("id", sub.id);
          resultado.removidas++;
        } else if (res.ok) {
          resultado.enviadas++;
          await svc.from("webbuilder_push_subscriptions")
            .update({ last_ok_at: new Date().toISOString(), last_error: null })
            .eq("id", sub.id);
        } else {
          resultado.falhas++;
          await svc.from("webbuilder_push_subscriptions")
            .update({ last_error: `http_${res.status}` })
            .eq("id", sub.id);
        }
      } catch (err) {
        resultado.falhas++;
        console.error("push envio erro", String(err).slice(0, 200));
      }
    }
    console.log("push resultado", JSON.stringify(resultado));
  } catch (err) {
    console.error("push notificar erro", String(err).slice(0, 200));
  }
  return resultado;
}

// Dispara sem atrasar a resposta ao cliente quando o runtime permite.
function dispararPush(p: Promise<unknown>) {
  const rt = (globalThis as Record<string, unknown>)["EdgeRuntime"] as
    { waitUntil?: (p: Promise<unknown>) => void } | undefined;
  if (rt?.waitUntil) rt.waitUntil(p);
  else p.catch(() => {});
}

function brlDeCentavos(cents: number): string {
  return "R$ " + (cents / 100).toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
  });
}

type Pedido = Record<string, unknown>;

async function buscarPedidoCliente(
  svc: ReturnType<typeof serviceClient>,
  codigo: string,
  email: string,
): Promise<Pedido | null> {
  if (!svc || !codigo || !emailValido(email)) return null;
  const { data } = await svc
    .from("webbuilder_orders")
    .select("*")
    .eq("public_code", codigo.toUpperCase())
    .ilike("email", email)
    .maybeSingle();
  return data ?? null;
}

function visaoCliente(p: Pedido) {
  return {
    codigo: p.public_code,
    plano: p.plan,
    plano_nome: PLANOS[String(p.plan)]?.nome ?? p.plan,
    price_cents: p.price_cents,
    status: p.status,
    business_name: p.business_name,
    site_url: p.site_url ?? null,
    criado_em: p.created_at,
    pago_em: p.paid_at ?? null,
  };
}

// ---------- Site gerado do cliente (vitrine pública) ----------
// O link público é site.html?pedido=WB-XXXXXX e a página busca aqui só os
// dados de vitrine. Nada de e-mail/responsável/pagamento nesta resposta.
function linkSitePedido(codigo: string): string {
  return `${SITE}/site.html?pedido=${encodeURIComponent(codigo)}`;
}

function digitosWhats(v: unknown): string {
  let d = String(v ?? "").replace(/\D/g, "");
  if (d.length === 10 || d.length === 11) d = "55" + d;
  return d.length >= 12 && d.length <= 13 ? d : "";
}

// Nota/avaliações do Google chegam nas Observações do pedido
// ("Nota no Google: 4,5 (181 avaliações)") vindas da prévia/prospecção.
function notaDoPedido(p: Pedido): { nota: number | null; avaliacoes: number | null } {
  const briefing = (p.briefing ?? {}) as Record<string, unknown>;
  const obs = String(briefing.observacoes ?? "");
  const m = obs.match(/Nota no Google:\s*([\d.,]+)(?:\s*\((\d+)\s*avalia)/i);
  if (!m) return { nota: null, avaliacoes: null };
  const nota = Number(m[1].replace(",", "."));
  return {
    nota: nota > 0 && nota <= 5 ? nota : null,
    avaliacoes: m[2] ? Number(m[2]) : null,
  };
}

async function fotosAssinadas(
  svc: ReturnType<typeof serviceClient>,
  photos: unknown,
): Promise<{ logo_url: string | null; fotos: string[] }> {
  const logo_url: string | null = null;
  const fotos: string[] = [];
  if (!svc || !Array.isArray(photos)) return { logo_url, fotos };
  let logo: string | null = null;
  for (const f of photos.slice(0, MAX_FOTOS + 1)) {
    const path = texto((f as Record<string, unknown>)?.path, 300);
    if (!path) continue;
    const { data: signed } = await svc.storage
      .from(BUCKET)
      .createSignedUrl(path, 3600);
    if (!signed?.signedUrl) continue;
    if ((f as Record<string, unknown>)?.tipo === "logo" && !logo) {
      logo = signed.signedUrl;
    } else {
      fotos.push(signed.signedUrl);
    }
  }
  return { logo_url: logo, fotos };
}

function descricaoVitrine(p: Pedido): string | null {
  const d = texto(p.description, 3000);
  // Descrição que é só um e-mail (erro de preenchimento) não vai para a vitrine.
  if (!d || (/^\S+@\S+\.\S+$/.test(d))) return null;
  return d;
}

async function vitrinePedido(
  svc: ReturnType<typeof serviceClient>,
  p: Pedido,
) {
  const briefing = (p.briefing ?? {}) as Record<string, unknown>;
  const { nota, avaliacoes } = notaDoPedido(p);
  const { logo_url, fotos } = await fotosAssinadas(svc, p.photos);
  const items = (Array.isArray(p.items) ? p.items : [])
    .map((it) => {
      const o = it as Record<string, unknown>;
      return { nome: texto(o?.nome, 120), preco: Number(o?.preco) || 0 };
    })
    .filter((it) => it.nome);
  return {
    tipo: "pedido",
    plano: p.plan,
    business_name: p.business_name,
    niche: p.niche ?? null,
    slogan: texto(briefing.slogan, 200) || null,
    description: descricaoVitrine(p),
    city: p.city ?? null,
    address: p.address ?? null,
    schedule: p.schedule ?? null,
    whatsapp: digitosWhats(p.whatsapp) || null,
    instagram: p.instagram ?? null,
    color: p.color ?? null,
    visual: visualDoPlano(p.plan, briefing.visual),
    nota,
    avaliacoes,
    items,
    logo_url,
    fotos,
  };
}

function avisoWhatsAppSitePronto(p: Pedido, siteUrl: string): string {
  const tel = digitosWhats(p.whatsapp);
  if (!tel) return "";
  const nome = texto(p.customer_name, 120).split(" ")[0];
  const acompanhar = `${SITE}/acompanhar.html?codigo=${p.public_code}`;
  const textoMsg = `Olá${nome ? ", " + nome : ""}! Seu site ficou pronto 🎉 ` +
    `Dá uma olhada: ${siteUrl} — se gostar, é só aprovar e pagar aqui: ` +
    `${acompanhar} (código ${p.public_code}). ` +
    `Depois do pagamento eu coloco no seu domínio.`;
  return `https://wa.me/${tel}?text=${encodeURIComponent(textoMsg)}`;
}

// Botão "⚙️ Gerar site e link" do painel: o site é renderizado a partir
// dos dados atuais do pedido, então regenerar só atualiza o mesmo link
// (e o status, sem regredir aprovado/pago/entregue).
async function adminGerarSite(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const id = texto(body?.id, 40);
  const codigo = texto(body?.codigo, 20).toUpperCase();
  if (!id && !codigo) return json({ error: "dados_invalidos" }, 400);
  let query = svc.from("webbuilder_orders").select("*");
  query = id ? query.eq("id", id) : query.eq("public_code", codigo);
  const { data: pedido, error } = await query.maybeSingle();
  if (error || !pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  if (pedido.status === "cancelado") {
    return json({
      error: "pedido_cancelado",
      message: "Pedido cancelado não gera site. Reabra o status antes de gerar.",
    }, 409);
  }
  const siteUrl = linkSitePedido(String(pedido.public_code));
  // Nível visual: o do painel manda; sem ele, preserva o escolhido pelo
  // cliente no briefing (nunca rebaixa para premium à toa).
  const briefingAtual = (pedido.briefing ?? {}) as Record<string, unknown>;
  const visual = visualDoPlano(pedido.plan,
    body?.visual != null ? body.visual : briefingAtual.visual);
  const patch: Record<string, unknown> = {
    site_url: siteUrl,
    briefing: { ...briefingAtual, visual },
    updated_at: new Date().toISOString(),
  };
  if (pedido.status === "briefing_recebido" ||
      pedido.status === "site_pronto_aguardando_aprovacao") {
    patch.status = "site_pronto_aguardando_aprovacao";
  }
  const { data, error: erroUpdate } = await svc
    .from("webbuilder_orders")
    .update(patch)
    .eq("id", pedido.id)
    .select("id, public_code, status, site_url, plan, business_name")
    .single();
  if (erroUpdate || !data) return json({ error: "gerar_falhou" }, 502);
  return json({
    ok: true,
    pedido: data,
    site_url: siteUrl,
    visual,
    aviso_whatsapp_url: avisoWhatsAppSitePronto(pedido, siteUrl),
    app_web_etapa_seguinte: pedido.plan === "app",
  });
}

async function sitePublico(req: Request) {
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const url = new URL(req.url);
  const body = req.method === "POST"
    ? await req.json().catch(() => ({}))
    : {};
  const codigo = texto(
    body?.codigo ?? url.searchParams.get("codigo") ?? url.searchParams.get("pedido"),
    20,
  ).toUpperCase();
  const empresa = texto(
    body?.empresa ?? url.searchParams.get("empresa"),
    40,
  );
  if (codigo) {
    const { data: pedido } = await svc
      .from("webbuilder_orders")
      .select("*")
      .eq("public_code", codigo)
      .maybeSingle();
    // Só expõe depois que o FELIPE gerou o link no painel; cancelado, nunca.
    if (!pedido || pedido.status === "cancelado" || !pedido.site_url ||
        !String(pedido.site_url).includes("/site.html")) {
      return json({ error: "site_nao_encontrado" }, 404);
    }
    return json({ ok: true, site: await vitrinePedido(svc, pedido) });
  }
  if (empresa) {
    const { data: e } = await svc
      .from("webbuilder_prospects")
      .select("*")
      .eq("id", empresa)
      .maybeSingle();
    // Demonstrativo só existe depois do botão no painel (preview_url vira
    // o link do site gerado); cadastro comum não expõe nada.
    if (!e || !String(e.preview_url ?? "").includes("/site.html")) {
      return json({ error: "site_nao_encontrado" }, 404);
    }
    let visualDemo: string | null = null;
    try {
      visualDemo = new URL(String(e.preview_url)).searchParams.get("visual");
    } catch { /* preview_url antigo sem URL válida: premium */ }
    return json({
      ok: true,
      site: {
        tipo: "demonstrativo",
        visual: nivelVisual(visualDemo),
        plano: "completo",
        business_name: e.business_name,
        niche: e.niche ?? null,
        slogan: null,
        description: null,
        city: e.city ? `${e.city}${e.state ? " - " + e.state : ""}` : null,
        address: e.address ?? null,
        schedule: null,
        whatsapp: digitosWhats(e.phone) || null,
        instagram: null,
        color: null,
        nota: e.rating != null ? Number(e.rating) : null,
        avaliacoes: e.reviews_count ?? null,
        items: [],
        logo_url: null,
        fotos: [],
      },
    });
  }
  return json({ error: "site_nao_encontrado" }, 404);
}

// Mensagem de abordagem padrão Mente Magna (2026-12-16): reconhecimento
// específico com dados reais do cadastro, situação digital em uma frase
// sem acusação, posse antes de preço, preço honesto do plano recomendado
// e pergunta aberta fácil. Dado ausente não vira fato.
function fraseSituacao(situacao: string | null): string {
  const s = (situacao ?? "").toLowerCase();
  if (!s) return "dá para vocês terem uma casa própria na internet, com o nome de vocês";
  if (s.includes("linktree") && (s.includes("cardápio") || s.includes("cardapio") || s.includes("terceiros")))
    return "hoje o link de vocês é um linktree com cardápio de terceiros, sem um site próprio com o nome de vocês";
  if (s.includes("linktree"))
    return "hoje o link de vocês é um linktree, sem um site próprio com o nome de vocês";
  if (s.includes("canva"))
    return "hoje a página de vocês está improvisada no Canva, sem um domínio próprio com o nome de vocês";
  if (s.includes("agendamento"))
    return "hoje o agendamento de vocês fica numa página de terceiros, sem um site próprio com o nome de vocês";
  if (/plataforma|delivery|ifood|cardápio de terceiros|cardapio de terceiros|pedidos|anota|instadelivery|menudino|brendi|yooga|pedir/.test(s))
    return "hoje o pedido de vocês passa por uma plataforma de terceiros, sem um site próprio com o nome de vocês";
  const insta = s.includes("instagram"), face = s.includes("facebook");
  if (insta && face)
    return "vocês divulgam só pelo Instagram e Facebook, sem um site próprio com o nome de vocês";
  if (insta)
    return "vocês divulgam só pelo Instagram, sem um site próprio com o nome de vocês";
  if (face)
    return "vocês divulgam só pelo Facebook, sem um site próprio com o nome de vocês";
  if (s.includes("nenhum link") || s.includes("nenhum site") || s.includes("não encontrado") || s.includes("nao encontrado"))
    return "nos dados do Google não aparece um site próprio de vocês — quem procura acaba não encontrando vocês direto";
  if (s.includes("sem site"))
    return "vocês ainda não têm um site próprio com o nome de vocês";
  return "dá para vocês terem uma casa própria na internet, com o nome de vocês";
}
function linkPreviaEmpresa(e: Record<string, unknown>): string {
  const preview = String(e.preview_url ?? "");
  if (preview.includes("/site.html")) return preview;
  const q = new URLSearchParams();
  try { if (preview) for (const [k, v] of new URL(preview).searchParams) q.set(k, v); } catch { /* link novo */ }
  if (!q.get("nome") && e.business_name) q.set("nome", String(e.business_name));
  if (!q.get("nicho") && e.niche) q.set("nicho", String(e.niche));
  if (!q.get("cidade") && e.city) q.set("cidade", String(e.city) + (e.state ? " - " + e.state : ""));
  const tel = String(e.phone ?? "").replace(/\D/g, "");
  if (tel) q.set("whats", tel); // trava: WhatsApp da própria empresa
  if (e.address) q.set("endereco", String(e.address));
  if (e.rating != null) q.set("nota", Number(e.rating).toLocaleString("pt-BR", { minimumFractionDigits: 1 }));
  if (e.reviews_count) q.set("avaliacoes", String(e.reviews_count));
  if (q.get("visual")) q.set("visual", nivelVisual(q.get("visual")));
  q.set("cliente", "1");
  return `${SITE}/previa.html?${q.toString()}`;
}
function mensagemAbordagem(e: Record<string, unknown>, link?: string): string {
  const nome = String(e.business_name ?? "vocês");
  const cidade = e.city ? String(e.city) : "";
  const nota = e.rating != null
    ? Number(e.rating).toLocaleString("pt-BR", { minimumFractionDigits: 1 }) : null;
  const avaliacoes = e.reviews_count ? Number(e.reviews_count) : null;
  let abertura: string;
  if (nota && avaliacoes)
    abertura = `Vi ${nome} no Google — ${nota} estrelas com ${avaliacoes} avaliações, reputação que vocês construíram${cidade ? " aí em " + cidade : ""}. 👏`;
  else if (nota)
    abertura = `Vi ${nome} no Google — ${nota} estrelas, reputação que vocês construíram${cidade ? " aí em " + cidade : ""}. 👏`;
  else
    abertura = `Vi ${nome}${cidade ? " aí em " + cidade : ""} e montei uma coisa para vocês verem.`;
  const nicho = String(e.niche ?? "").toLowerCase();
  const acao = /barbearia|salao|salão|clinica|clínica|academia/.test(nicho)
    ? "o agendamento" : /oficina|servicos|serviços|imobiliaria|imobiliária/.test(nicho)
    ? "o pedido de orçamento" : "o pedido";
  const url = link ?? linkPreviaEmpresa(e);
  return `Olá! Aqui é o Felipe, do Felipe Costa Web Builder. ${abertura}\n\n` +
    `Notei que ${fraseSituacao(e.site_situation ? String(e.site_situation) : null)}. ` +
    `Montei uma prévia de como ficaria um site próprio de ${nome}, com o nome de vocês` +
    `${nota ? ", a nota do Google" : ""} e ${acao} caindo direto no WhatsApp de vocês, sem taxa no meio: ${url}\n\n` +
    `A prévia mostra a versão completa de demonstração. Os planos: Landing Page R$ 0,00 (visual cinematográfico), Site Completo R$ 0,00 (visual com animações de scroll) e App Web R$ 0,00 (visual premium completo, com montar pedido e objeto 3D) — pagamento único, sem mensalidade obrigatória, domínio no nome de vocês. ` +
    `Dá uma olhada na prévia com calma e me diz o que achou?`;
}

// Botão opcional na aba Prospecção: site demonstrativo a partir dos dados
// do mapa já cadastrados. Troca o link dentro da mensagem pronta.
async function prospeccaoGerarSite(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const id = texto(body?.id, 40);
  if (!id) return json({ error: "dados_invalidos" }, 400);
  const { data: e, error } = await svc
    .from("webbuilder_prospects")
    .select("*")
    .eq("id", id)
    .maybeSingle();
  if (error || !e) return json({ error: "empresa_nao_encontrada" }, 404);
  const visual = nivelVisual(body?.visual);
  const siteUrl = `${SITE}/site.html?empresa=${e.id}&visual=${visual}`;
  const patch: Record<string, unknown> = {
    preview_url: siteUrl,
    updated_at: new Date().toISOString(),
  };
  if (e.status === "a_abordar") {
    patch.message_text = mensagemAbordagem(e, siteUrl);
  } else if (e.message_text) {
    patch.message_text = String(e.message_text).replace(
      /https?:\/\/[^\s]*(?:previa|site)\.html[^\s]*/,
      siteUrl,
    );
  }
  const { data, error: erroUpdate } = await svc
    .from("webbuilder_prospects")
    .update(patch)
    .eq("id", e.id)
    .select("id, business_name, status, preview_url, message_text")
    .single();
  if (erroUpdate || !data) return json({ error: "gerar_falhou" }, 502);
  return json({ ok: true, empresa: data, site_url: siteUrl, visual });
}

async function criarPedido(req: Request) {
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return json({ error: "form_invalido", message: "Envio inválido. Tente de novo." }, 400);
  }
  // Honeypot anti-spam: campo invisível que humano não preenche.
  if (texto(form.get("website"), 50)) return json({ ok: true });

  const plano = texto(form.get("plano"), 20);
  if (!PLANOS[plano]) {
    return json({ error: "plano_invalido", message: "Escolha um plano válido." }, 400);
  }
  const customer_name = texto(form.get("customer_name"), 120);
  const email = texto(form.get("email"), 160).toLowerCase();
  const business_name = texto(form.get("business_name"), 120);
  if (customer_name.length < 2) {
    return json({ error: "nome_obrigatorio", message: "Informe seu nome." }, 400);
  }
  if (!emailValido(email)) {
    return json({ error: "email_invalido", message: "Informe um e-mail válido — é com ele que você acompanha o pedido." }, 400);
  }
  if (business_name.length < 2) {
    return json({ error: "negocio_obrigatorio", message: "Informe o nome do seu negócio." }, 400);
  }

  let items: unknown = [];
  try {
    const raw = JSON.parse(texto(form.get("items"), 20000) || "[]");
    if (Array.isArray(raw)) {
      items = raw.slice(0, 60).map((it) => ({
        nome: texto(it?.nome, 120),
        preco: Number(it?.preco) || 0,
      })).filter((it) => it.nome);
    }
  } catch { items = []; }

  const arquivos: { file: File; tipo: string }[] = [];
  const logo = form.get("logo");
  if (logo instanceof File && logo.size > 0) arquivos.push({ file: logo, tipo: "logo" });
  for (const f of form.getAll("fotos")) {
    if (f instanceof File && f.size > 0) arquivos.push({ file: f, tipo: "foto" });
  }
  if (arquivos.length > MAX_FOTOS + 1) {
    return json({ error: "fotos_demais", message: `Envie no máximo ${MAX_FOTOS} fotos + a logo.` }, 400);
  }
  for (const { file } of arquivos) {
    if (!TIPOS_FOTO.includes(file.type)) {
      return json({ error: "foto_tipo_invalido", message: "As fotos precisam ser JPG, PNG ou WEBP." }, 400);
    }
    if (file.size > MAX_FOTO_BYTES) {
      return json({ error: "foto_muito_grande", message: "Cada foto pode ter no máximo 5 MB." }, 400);
    }
  }

  const id = crypto.randomUUID();
  const fotosSalvas: { path: string; tipo: string; nome: string }[] = [];
  for (let i = 0; i < arquivos.length; i++) {
    const { file, tipo } = arquivos[i];
    const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
    const path = `${id}/${tipo}-${i + 1}.${ext}`;
    const { error } = await svc.storage.from(BUCKET).upload(
      path,
      new Uint8Array(await file.arrayBuffer()),
      { contentType: file.type, upsert: false },
    );
    if (error) {
      console.error("upload foto erro", error.message);
      return json({ error: "upload_falhou", message: "Não consegui salvar uma das fotos. Tente de novo." }, 502);
    }
    fotosSalvas.push({ path, tipo, nome: texto(file.name, 120) });
  }

  const briefing = {
    visual: visualDoPlano(plano, form.get("visual")),
    slogan: texto(form.get("slogan"), 200),
    modo: texto(form.get("modo"), 20),
    observacoes: texto(form.get("observacoes"), 2000),
    origem: texto(form.get("origem"), 40) || "site",
  };
  const base = {
    id,
    plan: plano,
    price_cents: PLANOS[plano].price_cents, // preço do servidor, nunca do navegador
    status: "briefing_recebido",
    customer_name,
    email,
    whatsapp: texto(form.get("whatsapp"), 30) || null,
    business_name,
    niche: texto(form.get("niche"), 80) || null,
    city: texto(form.get("city"), 120) || null,
    address: texto(form.get("address"), 300) || null,
    instagram: texto(form.get("instagram"), 120) || null,
    domain_info: texto(form.get("domain_info"), 200) || null,
    description: texto(form.get("description"), 3000) || null,
    schedule: texto(form.get("schedule"), 200) || null,
    color: texto(form.get("color"), 60) || null,
    items,
    briefing,
    photos: fotosSalvas,
    is_test: texto(form.get("is_test"), 5) === "1" &&
      email.endsWith("@example.com"),
  };

  // Código público único, com novas tentativas em caso de colisão.
  for (let tentativa = 0; tentativa < 5; tentativa++) {
    const public_code = novoCodigo();
    const { data, error } = await svc
      .from("webbuilder_orders")
      .insert({ ...base, public_code })
      .select("public_code, plan, price_cents, status")
      .single();
    if (!error && data) {
      // JurisFlow: aceite eletrônico dos termos (se enviado pela página) e
      // documentos iniciais; sem aceite, alerta de conformidade é criado.
      try {
        const pedidoNovo = { ...base, public_code };
        if (["1","true"].includes(texto(form.get("aceite_termos"), 5).toLowerCase())) {
          const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
          await svc.from("jurisflow_acceptances").upsert({
            order_id: id, terms_version: JF_TERMOS_VERSAO,
            privacy_version: JF_PRIVACIDADE_VERSAO,
            ip_hash: ip ? await jfSha256(ip) : null,
            user_agent: texto(req.headers.get("user-agent"), 300) || null,
            evidence: { origem: "pedido.html", versao_enviada: texto(form.get("versao_termos"), 40) },
          }, { onConflict: "order_id,terms_version,privacy_version", ignoreDuplicates: true });
          await jfGerarDocumento(svc, pedidoNovo, "registro_aceite", "cliente");
        }
        await jfGarantirDocumentos(svc, pedidoNovo);
        await jfConformidade(svc, pedidoNovo);
      } catch (e) { console.error("jurisflow criar-pedido", String(e).slice(0, 200)); }
      // Notifica o celular do FELIPE na mesma hora (sem atrasar o cliente).
      dispararPush(notificarAdmin(
        svc,
        base.is_test
          ? "[TESTE] Novo cliente no Web Builder 🎉"
          : "Novo cliente no Web Builder 🎉",
        `${business_name} — ${PLANOS[plano].nome.split(" — ")[0]} · ` +
          `${brlDeCentavos(data.price_cents)} · ${data.public_code}`,
        String(data.public_code),
      ));
      return json({
        ok: true,
        codigo: data.public_code,
        plano: data.plan,
        price_cents: data.price_cents,
        status: data.status,
        acompanhar_url: `${SITE}/acompanhar.html?codigo=${data.public_code}`,
      }, 201);
    }
    if (error && !String(error.message).includes("duplicate")) {
      console.error("insert pedido erro", error.message);
      return json({ error: "pedido_falhou", message: "Não consegui registrar o pedido. Tente de novo." }, 502);
    }
  }
  return json({ error: "pedido_falhou", message: "Não consegui registrar o pedido. Tente de novo." }, 502);
}

async function consultarPedido(req: Request) {
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const body = await req.json().catch(() => ({}));
  const pedido = await buscarPedidoCliente(
    svc,
    texto(body?.codigo, 20),
    texto(body?.email, 160),
  );
  if (!pedido) {
    return json({ error: "pedido_nao_encontrado", message: "Não encontrei esse pedido. Confira o código e o e-mail usados no pedido." }, 404);
  }
  return json({ ok: true, pedido: visaoCliente(pedido) });
}

async function aprovarPedido(req: Request) {
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const body = await req.json().catch(() => ({}));
  const pedido = await buscarPedidoCliente(
    svc,
    texto(body?.codigo, 20),
    texto(body?.email, 160),
  );
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  if (pedido.status === "aprovado" || pedido.status === "pago" ||
      pedido.status === "entregue") {
    return json({ ok: true, pedido: visaoCliente(pedido) });
  }
  if (pedido.status !== "site_pronto_aguardando_aprovacao") {
    return json({ error: "site_ainda_nao_pronto", message: "Seu site ainda está sendo produzido. Assim que ficar pronto, o botão de aprovar aparece aqui." }, 409);
  }
  const { data, error } = await svc
    .from("webbuilder_orders")
    .update({ status: "aprovado", updated_at: new Date().toISOString() })
    .eq("id", pedido.id)
    .eq("status", "site_pronto_aguardando_aprovacao")
    .select("*")
    .single();
  if (error || !data) return json({ error: "aprovar_falhou" }, 502);
  return json({ ok: true, pedido: visaoCliente(data) });
}

async function criarPagamento(req: Request) {
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  if (!Deno.env.get("MP_ACCESS_TOKEN")) {
    return json({ error: "payment_not_configured", message: "Pagamento em configuração. Nada foi cobrado." }, 503);
  }
  const body = await req.json().catch(() => ({}));
  const pedido = await buscarPedidoCliente(
    svc,
    texto(body?.codigo, 20),
    texto(body?.email, 160),
  );
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  if (pedido.status === "pago" || pedido.status === "entregue") {
    return json({ error: "pedido_ja_pago", message: "Esse pedido já está pago." }, 409);
  }
  if (pedido.status !== "aprovado") {
    return json({ error: "pedido_nao_aprovado", message: "O pagamento libera depois que você aprovar o site pronto." }, 409);
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const plano = PLANOS[String(pedido.plan)];
  const prefRes = await mpFetch("/checkout/preferences", {
    method: "POST",
    headers: { "X-Idempotency-Key": `wb-pref-${pedido.id}` },
    body: JSON.stringify({
      items: [{
        id: `webbuilder-${pedido.plan}`,
        title: plano.nome,
        description: `Site de ${texto(pedido.business_name, 80)} — pedido ${pedido.public_code}`,
        quantity: 1,
        currency_id: "BRL",
        unit_price: Number(pedido.price_cents) / 100,
      }],
      external_reference: String(pedido.id),
      notification_url: `${supabaseUrl}/functions/v1/webbuilder-pedidos/webhook`,
      back_urls: {
        success: `${SITE}/pagamento.html?status=sucesso&codigo=${pedido.public_code}`,
        pending: `${SITE}/pagamento.html?status=pendente&codigo=${pedido.public_code}`,
        failure: `${SITE}/pagamento.html?status=falha&codigo=${pedido.public_code}`,
      },
      auto_return: "approved",
      statement_descriptor: "FELIPEWEB",
      payer: { email: pedido.email, name: pedido.customer_name },
      metadata: { public_code: pedido.public_code, plan: pedido.plan },
    }),
  });
  const pref = await prefRes.json().catch(() => null);
  if (!prefRes.ok || !pref?.id) {
    console.error("mp preference error", prefRes.status);
    return json({ error: "preference_failed", message: "Não consegui abrir o pagamento agora. Tente de novo em instantes." }, 502);
  }
  await svc.from("webbuilder_orders")
    .update({ mp_preference_id: String(pref.id), updated_at: new Date().toISOString() })
    .eq("id", pedido.id);
  const checkoutUrl = isSandbox()
    ? (pref.sandbox_init_point ?? pref.init_point)
    : pref.init_point;
  if (!checkoutUrl) return json({ error: "preference_failed" }, 502);
  return json({
    ok: true,
    checkout_url: checkoutUrl,
    price_cents: pedido.price_cents,
    sandbox: isSandbox(),
  });
}

async function webhook(req: Request) {
  if (!Deno.env.get("MP_ACCESS_TOKEN") || !Deno.env.get("MP_WEBHOOK_SECRET")) {
    return json({ error: "payment_not_configured" }, 503);
  }
  const url = new URL(req.url);
  const body = await req.json().catch(() => ({}));
  const type = body?.type ?? body?.topic ?? url.searchParams.get("type") ??
    url.searchParams.get("topic");
  const dataId = String(
    body?.data?.id ?? url.searchParams.get("data.id") ??
      url.searchParams.get("id") ?? "",
  );
  if (type !== "payment" || !dataId) {
    return json({ received: true, ignored: type ?? null });
  }
  if (!(await validSignature(req, dataId))) {
    console.error("wb webhook invalid signature");
    return json({ error: "invalid_signature" }, 401);
  }
  // Nunca confiar no corpo: buscar o pagamento na API do Mercado Pago.
  const payRes = await mpFetch(`/v1/payments/${encodeURIComponent(dataId)}`);
  const payment = await payRes.json().catch(() => null);
  if (!payRes.ok || !payment?.id) {
    console.error("wb payment fetch error", payRes.status);
    return json({ error: "payment_fetch_failed" }, 502);
  }
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const { data: pedido } = await svc
    .from("webbuilder_orders")
    .select("*")
    .eq("id", String(payment.external_reference ?? ""))
    .maybeSingle();
  if (!pedido) return json({ received: true, ignored: "order_not_found" });

  const status = String(payment.status ?? "");
  if (status === "approved") {
    const paidCents = Math.round(Number(payment.transaction_amount) * 100);
    if (payment.currency_id !== "BRL" || paidCents !== pedido.price_cents) {
      console.error("wb webhook amount mismatch", {
        order_id: pedido.id, paidCents, expected: pedido.price_cents,
      });
      return json({ error: "amount_mismatch" }, 422);
    }
    if (pedido.status === "pago" || pedido.status === "entregue") {
      await jfRegistrarTransacao(svc, pedido, payment);
      await jfGarantirDocumentos(svc, { ...pedido, status: "pago" });
      return json({ received: true, result: "ja_pago" }); // idempotente
    }
    const { error } = await svc.from("webbuilder_orders").update({
      status: "pago",
      mp_payment_id: String(payment.id),
      paid_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }).eq("id", pedido.id);
    if (error) return json({ error: "confirm_failed" }, 502);
    await jfRegistrarTransacao(svc, pedido, payment);
    await jfGarantirDocumentos(svc, {
      ...pedido, status: "pago", mp_payment_id: String(payment.id),
      paid_at: new Date().toISOString(),
    });
    await jfConformidade(svc, { ...pedido, status: "pago" });
    dispararPush(notificarAdmin(
      svc,
      pedido.is_test
        ? "[TESTE] Pagamento confirmado 💰"
        : "Pagamento confirmado 💰",
      `${texto(pedido.business_name, 80)} — ` +
        `${PLANOS[String(pedido.plan)]?.nome.split(" — ")[0] ?? pedido.plan} · ` +
        `${brlDeCentavos(pedido.price_cents)} · ${pedido.public_code}`,
      String(pedido.public_code),
    ));
    return json({ received: true, result: "pago", codigo: pedido.public_code });
  }
  if ((status === "refunded" || status === "charged_back") &&
      pedido.status === "pago") {
    await svc.from("webbuilder_orders").update({
      status: "cancelado",
      mp_payment_id: String(payment.id),
      updated_at: new Date().toISOString(),
    }).eq("id", pedido.id);
    await jfRegistrarTransacao(svc, pedido, payment);
    await jfGarantirDocumentos(svc, { ...pedido, status: "cancelado" });
    return json({ received: true, result: status });
  }
  await jfRegistrarTransacao(svc, pedido, payment);
  return json({ received: true, pending_status: status });
}

async function exigirAdmin(req: Request) {
  const svc = serviceClient();
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!svc || !authHeader.startsWith("Bearer ")) return null;
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return null;
  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error } = await userClient.auth.getUser();
  if (error || !userData?.user) return null;
  const { data: perfil } = await svc
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (perfil?.role !== "admin") return null;
  return svc;
}

async function adminListar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const { data, error } = await svc
    .from("webbuilder_orders")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return json({ error: "listar_falhou" }, 502);
  const pedidos = [];
  for (const p of data ?? []) {
    const fotos = [];
    for (const f of (Array.isArray(p.photos) ? p.photos : [])) {
      const { data: signed } = await svc.storage
        .from(BUCKET)
        .createSignedUrl(f.path, 3600);
      fotos.push({ tipo: f.tipo, nome: f.nome, url: signed?.signedUrl ?? null });
    }
    pedidos.push({ ...p, fotos });
  }
  return json({ ok: true, pedidos });
}

async function adminAtualizar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const id = texto(body?.id, 40);
  const status = texto(body?.status, 50);
  const siteUrl = texto(body?.site_url, 500);
  const permitidos = [
    "briefing_recebido", "site_pronto_aguardando_aprovacao", "aprovado",
    "pago", "entregue", "cancelado",
  ];
  if (!id || !permitidos.includes(status)) {
    return json({ error: "dados_invalidos" }, 400);
  }
  if (siteUrl && !siteUrl.startsWith("https://")) {
    return json({ error: "site_url_invalida", message: "O link do site precisa começar com https://" }, 400);
  }
  const patch: Record<string, unknown> = {
    status,
    updated_at: new Date().toISOString(),
  };
  if (siteUrl) patch.site_url = siteUrl;
  const { data, error } = await svc
    .from("webbuilder_orders")
    .update(patch)
    .eq("id", id)
    .select("id, public_code, status, site_url")
    .single();
  if (error || !data) return json({ error: "atualizar_falhou" }, 502);
  return json({ ok: true, pedido: data });
}

// ---------- Aprovacoes da empresa (mundo corporativo do Trex) ----------
// NPC pede aprovacao -> notificacao no WB Painel + push no celular do
// FELIPE com o nome EXATO do item. Sem dado pessoal de cliente.
// Criar/decidir: dono da empresa (username unico no jogo) ou admin.
// Listar: admin (painel) ou dono.
async function exigirDonoEmpresa(req: Request) {
  const svc = serviceClient();
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!svc || !authHeader.startsWith("Bearer ")) return null;
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) return null;
  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error } = await userClient.auth.getUser();
  if (error || !userData?.user) return null;
  const { data: jogador } = await svc.from("trex_players")
    .select("username").eq("id", userData.user.id).maybeSingle();
  if ((jogador?.username ?? "").toLowerCase() === "f.i.l.y.p.e.7.7.7.6.9") return svc;
  const { data: perfil } = await svc.from("profiles")
    .select("role").eq("id", userData.user.id).maybeSingle();
  return perfil?.role === "admin" ? svc : null;
}

async function empresaNotificacao(req: Request) {
  const svc = await exigirDonoEmpresa(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const itemId = texto(body?.item_id, 80);
  const quem = texto(body?.quem, 40);
  const titulo = texto(body?.titulo, 160);
  const detalhe = texto(body?.detalhe, 400);
  if (!itemId || !quem || !titulo) return json({ error: "item_invalido" }, 400);
  const { data: existente } = await svc.from("webbuilder_notificacoes")
    .select("id, status, decisao, push_result").eq("item_id", itemId).maybeSingle();
  if (existente) {
    return json({ ok: true, nova: false, status: existente.status,
      decisao: existente.decisao, push: existente.push_result });
  }
  const { data: criada, error } = await svc.from("webbuilder_notificacoes")
    .insert({ item_id: itemId, quem, titulo, detalhe })
    .select("id").single();
  if (error || !criada) {
    console.error("notificacao criar erro", error?.message);
    return json({ error: "criar_falhou" }, 502);
  }
  const push = await notificarAdmin(
    svc,
    `${quem} pede aprovação: ${titulo}`,
    detalhe || "Toque para decidir no painel ou no seu mundo corporativo.",
    `empresa-${itemId}`,
    "/pedidos-admin.html#empresa",
  );
  await svc.from("webbuilder_notificacoes")
    .update({ push_result: push }).eq("id", criada.id);
  console.log("notificacao empresa", itemId, JSON.stringify(push));
  return json({ ok: true, nova: true, status: "pendente", push });
}

async function empresaNotificacoesListar(req: Request) {
  const svc = await exigirDonoEmpresa(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const { data, error } = await svc.from("webbuilder_notificacoes")
    .select("item_id, quem, titulo, detalhe, status, decisao, push_result, created_at, decided_at")
    .order("created_at", { ascending: false }).limit(30);
  if (error) return json({ error: "listar_falhou" }, 502);
  return json({ ok: true, notificacoes: data ?? [] });
}

async function empresaDecisao(req: Request) {
  const svc = await exigirDonoEmpresa(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const itemId = texto(body?.item_id, 80);
  const decisao = texto(body?.decisao, 20);
  if (!itemId || !["aprovado", "ajustar", "recusado"].includes(decisao)) {
    return json({ error: "decisao_invalida" }, 400);
  }
  const { error } = await svc.from("webbuilder_notificacoes")
    .update({ status: "decidido", decisao, decided_at: new Date().toISOString() })
    .eq("item_id", itemId);
  if (error) return json({ error: "decidir_falhou" }, 502);
  return json({ ok: true });
}

async function adminPushAssinar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const sub = body?.subscription ?? {};
  const endpoint = texto(sub?.endpoint, 1000);
  const p256dh = texto(sub?.keys?.p256dh, 200);
  const auth = texto(sub?.keys?.auth, 100);
  if (!endpoint.startsWith("https://") || p256dh.length < 80 || auth.length < 16) {
    return json({ error: "assinatura_invalida" }, 400);
  }
  const { error } = await svc.from("webbuilder_push_subscriptions").upsert({
    endpoint,
    p256dh,
    auth,
    user_agent: texto(req.headers.get("user-agent"), 300) || null,
    updated_at: new Date().toISOString(),
    last_error: null,
  }, { onConflict: "endpoint" });
  if (error) {
    console.error("push assinar erro", error.message);
    return json({ error: "assinar_falhou" }, 502);
  }
  return json({ ok: true });
}

async function adminPushRemover(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const endpoint = texto(body?.endpoint, 1000);
  if (!endpoint) return json({ error: "endpoint_obrigatorio" }, 400);
  const { error } = await svc.from("webbuilder_push_subscriptions")
    .delete().eq("endpoint", endpoint);
  if (error) return json({ error: "remover_falhou" }, 502);
  return json({ ok: true });
}

async function adminPushTeste(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const resultado = await notificarAdmin(
    svc,
    "Notificações ativadas 🔔",
    "É assim que você vai ser avisado quando um novo cliente entrar.",
    "wb-teste",
  );
  return json({ ok: true, ...resultado });
}

const PROSPECT_STATUS = [
  "a_abordar", "abordado", "respondeu", "em_conversa", "fechou",
  "sem_interesse",
];

async function prospeccaoListar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const estado = texto(body?.estado, 2).toUpperCase();
  const nicho = texto(body?.nicho, 60);
  const status = texto(body?.status, 30);
  let query = svc.from("webbuilder_prospects").select("*")
    .order("created_at", { ascending: true }).limit(1000);
  if (estado) query = query.eq("state", estado);
  if (nicho) query = query.eq("niche", nicho);
  if (status && PROSPECT_STATUS.includes(status)) {
    query = query.eq("status", status);
  }
  const { data, error } = await query;
  if (error) return json({ error: "listar_falhou" }, 502);
  const empresas = data ?? [];
  const contadores: Record<string, number> = {};
  for (const s of PROSPECT_STATUS) contadores[s] = 0;
  // Contadores sobre a lista filtrada por estado/nicho (sem o filtro de
  // status), para o painel mostrar o funil inteiro da leva.
  let q2 = svc.from("webbuilder_prospects").select("status").limit(2000);
  if (estado) q2 = q2.eq("state", estado);
  if (nicho) q2 = q2.eq("niche", nicho);
  const { data: todos } = await q2;
  for (const r of todos ?? []) {
    if (r.status in contadores) contadores[r.status]++;
  }
  return json({ ok: true, empresas, contadores });
}

async function prospeccaoAtualizar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const id = texto(body?.id, 40);
  if (!id) return json({ error: "dados_invalidos" }, 400);
  const patch: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  const status = texto(body?.status, 30);
  if (status) {
    if (!PROSPECT_STATUS.includes(status)) {
      return json({ error: "status_invalido" }, 400);
    }
    patch.status = status;
    if (status === "abordado") patch.approached_at = new Date().toISOString();
  }
  if (typeof body?.notes === "string") patch.notes = texto(body.notes, 1000) || null;
  if (typeof body?.follow_up_at === "string") {
    const f = texto(body.follow_up_at, 40);
    patch.follow_up_at = f && !Number.isNaN(Date.parse(f)) ? f : null;
  }
  const { data, error } = await svc.from("webbuilder_prospects")
    .update(patch).eq("id", id)
    .select("id, business_name, status, approached_at, follow_up_at, notes")
    .single();
  if (error || !data) return json({ error: "atualizar_falhou" }, 502);
  return json({ ok: true, empresa: data });
}

async function prospeccaoCriar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const lista = Array.isArray(body?.empresas) ? body.empresas.slice(0, 100) : [];
  if (!lista.length) return json({ error: "sem_empresas" }, 400);
  const rows = [];
  for (const e of lista) {
    const nome = texto(e?.business_name, 160);
    if (!nome) continue;
    const rating = typeof e?.rating === "number" && e.rating >= 0 && e.rating <= 5
      ? e.rating : null;
    const reviews = Number.isInteger(e?.reviews_count) && e.reviews_count >= 0
      ? e.reviews_count : null;
    rows.push({
      business_name: nome,
      niche: texto(e?.niche, 60) || null,
      city: texto(e?.city, 80) || null,
      state: texto(e?.state, 2).toUpperCase() || null,
      address: texto(e?.address, 240) || null,
      phone: texto(e?.phone, 20).replace(/\D/g, "") || null,
      rating,
      reviews_count: reviews,
      site_situation: texto(e?.site_situation, 240) || null,
      preview_url: texto(e?.preview_url, 600) || null,
      message_text: null, // gerada abaixo no padrão Mente Magna
      status: "a_abordar",
      source: texto(e?.source, 160) || null,
    });
  }
  for (const r of rows) r.message_text = mensagemAbordagem(r);
  if (!rows.length) return json({ error: "sem_empresas_validas" }, 400);
  // Não duplicar: pula empresa com mesmo telefone já cadastrado.
  const telefones = rows.map((r) => r.phone).filter(Boolean);
  let existentes = new Set<string>();
  if (telefones.length) {
    const { data } = await svc.from("webbuilder_prospects")
      .select("phone").in("phone", telefones);
    existentes = new Set((data ?? []).map((r) => r.phone));
  }
  const novas = rows.filter((r) => !r.phone || !existentes.has(r.phone));
  if (!novas.length) {
    return json({ ok: true, criadas: 0, puladas: rows.length });
  }
  const { data, error } = await svc.from("webbuilder_prospects")
    .insert(novas).select("id, business_name");
  if (error) {
    console.error("prospeccao criar erro", error.message);
    return json({ error: "criar_falhou" }, 502);
  }
  return json({
    ok: true,
    criadas: data?.length ?? 0,
    puladas: rows.length - novas.length,
    empresas: data ?? [],
  });
}

async function prospeccaoPedirBusca(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const estado = texto(body?.estado, 2).toUpperCase();
  const cidade = texto(body?.cidade, 80);
  const nicho = texto(body?.nicho, 60);
  if (estado.length !== 2 || !nicho) {
    return json({
      error: "dados_invalidos",
      message: "Escolha o estado (UF) e o nicho para pedir a busca.",
    }, 400);
  }
  // Não congestionar: pedido igual já aguardando não duplica.
  const { data: ja } = await svc.from("webbuilder_prospect_searches")
    .select("id, state, city, niche, status, created_at")
    .eq("state", estado).eq("niche", nicho).eq("status", "aguardando")
    .ilike("city", cidade || "").limit(1);
  if (ja && ja.length) return json({ ok: true, busca: ja[0], duplicada: true });
  const { data, error } = await svc.from("webbuilder_prospect_searches")
    .insert({ state: estado, city: cidade || null, niche: nicho })
    .select("id, state, city, niche, status, created_at").single();
  if (error || !data) return json({ error: "pedir_busca_falhou" }, 502);
  return json({ ok: true, busca: data });
}

async function prospeccaoBuscas(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const { data, error } = await svc.from("webbuilder_prospect_searches")
    .select("*").order("created_at", { ascending: false }).limit(300);
  if (error) return json({ error: "listar_falhou" }, 502);
  return json({ ok: true, buscas: data ?? [] });
}


// ================= JurisFlow MCP =================
// Departamento digital de documentação, jurídico e conformidade.
// Apoio administrativo: NÃO é advogado, não emite parecer definitivo.
// Modelos v1 aguardam revisão de profissional habilitado (declarado nos textos).
const JF_TERMOS_VERSAO = "v1-2026-12-21";
const JF_PRIVACIDADE_VERSAO = "v1-2026-12-21";
const JF_DOC_TIPOS: Record<string, string> = {
  comprovante_contratacao: "Comprovante de contratação",
  resumo_pedido: "Resumo do pedido",
  termo_prestacao: "Termo de prestação de serviços",
  contrato: "Contrato de prestação de serviços",
  termos_uso: "Termos de uso",
  politica_privacidade: "Política de privacidade",
  registro_aceite: "Registro de aceite eletrônico",
  comprovante_pagamento: "Comprovante de pagamento",
  termo_cancelamento: "Termo de cancelamento",
  registro_reembolso: "Registro de reembolso",
  historico_alteracoes: "Histórico de alterações contratuais",
};
const JF_DOC_PAGOS = new Set([
  "comprovante_contratacao", "termo_prestacao", "contrato", "comprovante_pagamento",
]);
const jfRate = new Map<string, { n: number; reset: number }>();
function jfRateLimit(req: Request, limite = 60): boolean {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "sem-ip";
  const agora = Date.now();
  const atual = jfRate.get(ip);
  if (!atual || agora > atual.reset) {
    jfRate.set(ip, { n: 1, reset: agora + 60000 });
    return true;
  }
  atual.n++;
  return atual.n <= limite;
}
async function jfSha256(textoValor: string): Promise<string> {
  const hash = await crypto.subtle.digest(
    "SHA-256", new TextEncoder().encode(textoValor));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function jfAudit(
  svc: ReturnType<typeof serviceClient>, orderId: string | null,
  actorType: string, action: string, details: Record<string, unknown> = {},
) {
  try {
    await svc?.from("jurisflow_audit").insert({
      order_id: orderId, actor_type: actorType, action, details,
    });
  } catch { /* auditoria nunca derruba o fluxo */ }
}
async function jfAlerta(
  svc: ReturnType<typeof serviceClient>, orderId: string | null,
  tipo: string, mensagem: string, severidade = "media",
) {
  if (!svc) return;
  await svc.from("jurisflow_alerts").upsert({
    order_id: orderId, alert_type: tipo, severity: severidade,
    message: mensagem, dedupe_key: `${tipo}:${orderId ?? "geral"}`,
  }, { onConflict: "dedupe_key", ignoreDuplicates: true });
}
function jfTermosTexto(): string {
  return [
    "TERMOS DE USO — FELIPE COSTA WEB BUILDER (" + JF_TERMOS_VERSAO + ")",
    "",
    "1. Objeto: criação de sites e aplicativos web para negócios locais, nos planos Landing Page (R$ 0,00), Site Completo (R$ 0,00) e App Web (R$ 0,00), com manutenção opcional de R$ 0,00/mês. O escopo exato de cada plano é o exibido na página de planos e no resumo do pedido.",
    "2. Contratação: o cliente envia o briefing, recebe a prévia/site para aprovação e só paga após aprovar, pelo provedor de pagamentos indicado no checkout.",
    "3. Prazo: contado a partir do briefing completo e do pagamento confirmado, conforme o plano contratado.",
    "4. Cancelamento e arrependimento: solicitações podem ser feitas pela área do cliente ou pelo WhatsApp oficial; casos previstos no Código de Defesa do Consumidor são analisados individualmente.",
    "5. Responsabilidades: o cliente responde pelos dados, textos e imagens que enviar; o prestador responde pela entrega técnica do escopo contratado.",
    "6. Este documento é modelo administrativo gerado pelo JurisFlow e aguarda revisão de profissional jurídico habilitado; não constitui parecer jurídico.",
  ].join("\n");
}
function jfPrivacidadeTexto(): string {
  return [
    "POLÍTICA DE PRIVACIDADE — FELIPE COSTA WEB BUILDER (" + JF_PRIVACIDADE_VERSAO + ")",
    "",
    "Dados coletados: nome, e-mail, WhatsApp e dados do negócio enviados no pedido, usados apenas para produzir o site, cobrar pelo provedor de pagamentos e dar suporte (LGPD, Lei 13.709/2018).",
    "Compartilhamento: apenas com provedores necessários (pagamento, hospedagem e banco de dados), sem venda de dados pessoais.",
    "Direitos do titular: acesso, correção e exclusão podem ser solicitados pela área do cliente (solicitação de dados) ou pelo WhatsApp oficial.",
    "Segurança: acesso restrito por função, registros de auditoria e downloads de documentos apenas para o titular do pedido ou administrador autorizado.",
    "Este documento é modelo administrativo gerado pelo JurisFlow e aguarda revisão de profissional habilitado.",
  ].join("\n");
}
function jfCabecalho(p: Pedido, titulo: string): string[] {
  return [
    "FELIPE COSTA WEB BUILDER — JurisFlow MCP",
    titulo.toUpperCase(),
    "",
    `Pedido: ${p.public_code}`,
    `Cliente: ${texto(p.customer_name, 120)} <${texto(p.email, 160)}>`,
    `Negócio: ${texto(p.business_name, 120)}${p.city ? " — " + texto(p.city, 120) : ""}`,
    `Plano: ${PLANOS[String(p.plan)]?.nome ?? p.plan}`,
    `Valor contratado: ${brlDeCentavos(Number(p.price_cents) || 0)}`,
    `Status do pedido: ${p.status}`,
    `Emitido em: ${new Date().toISOString()}`,
    "",
  ];
}
function jfConteudoDoc(p: Pedido, tipo: string): string {
  const linhas = jfCabecalho(p, JF_DOC_TIPOS[tipo] ?? tipo);
  const pago = p.status === "pago" || p.status === "entregue";
  switch (tipo) {
    case "comprovante_contratacao":
      linhas.push(
        pago
          ? "Contratação confirmada com pagamento aprovado pelo provedor."
          : "ATENÇÃO: pagamento ainda não confirmado.",
        `Pagamento confirmado em: ${p.paid_at ?? "—"}`,
        `Transação do provedor: ${p.mp_payment_id ?? "—"}`,
      );
      break;
    case "resumo_pedido":
      linhas.push(
        `Nicho: ${texto(p.niche, 80) || "—"}`,
        `WhatsApp do negócio: ${texto(p.whatsapp, 30) || "—"}`,
        `Site gerado: ${texto(p.site_url, 300) || "ainda não gerado"}`,
        `Pedido criado em: ${p.created_at}`,
        pago ? "Pagamento: confirmado." : "Pagamento: ainda não confirmado.",
      );
      break;
    case "termo_prestacao":
    case "contrato":
      linhas.push(
        "Prestador: Felipe Costa Web Builder (dados fiscais completos pendentes de cadastro no JurisFlow — nenhuma informação foi inventada).",
        `Contratante: ${texto(p.customer_name, 120)}, responsável por ${texto(p.business_name, 120)}.`,
        `Escopo: ${PLANOS[String(p.plan)]?.nome ?? p.plan}, pelo valor de ${brlDeCentavos(Number(p.price_cents) || 0)}, conforme promessa do plano exibida na contratação.`,
        "Entrega após briefing completo e pagamento confirmado. Cancelamento/arrependimento conforme CDC, analisado caso a caso.",
        "Modelo administrativo JurisFlow v1 — aguarda revisão de profissional jurídico habilitado antes de uso como instrumento definitivo.",
      );
      break;
    case "termos_uso":
      linhas.push(jfTermosTexto());
      break;
    case "politica_privacidade":
      linhas.push(jfPrivacidadeTexto());
      break;
    case "comprovante_pagamento":
      linhas.push(
        `Valor: ${brlDeCentavos(Number(p.price_cents) || 0)} (BRL)`,
        `Provedor: Mercado Pago (Checkout Pro)`,
        `Transação: ${p.mp_payment_id ?? "—"}`,
        `Confirmado em: ${p.paid_at ?? "—"}`,
        "Comprovante gerado a partir da confirmação autenticada do provedor; o recibo oficial é o do provedor de pagamentos.",
      );
      break;
    case "termo_cancelamento":
      linhas.push(
        "Cancelamento registrado para este pedido.",
        "Efeitos financeiros, quando aplicáveis, seguem o registro de reembolso confirmado pelo provedor.",
      );
      break;
    case "registro_reembolso":
      linhas.push(
        "Reembolso confirmado pelo provedor de pagamentos para este pedido.",
        `Transação: ${p.mp_payment_id ?? "—"}`,
      );
      break;
    default:
      linhas.push("Documento gerado pelo JurisFlow MCP a partir dos dados reais do pedido.");
  }
  linhas.push("", "Documento gerado automaticamente pelo JurisFlow MCP. Apoio administrativo; não substitui advogado ou contador.");
  return linhas.join("\n");
}
async function jfGerarDocumento(
  svc: ReturnType<typeof serviceClient>, p: Pedido, tipo: string,
  actorType = "sistema",
) {
  if (!svc || !JF_DOC_TIPOS[tipo]) return null;
  const pago = p.status === "pago" || p.status === "entregue";
  if (JF_DOC_PAGOS.has(tipo) && !pago) return null;
  const conteudo = jfConteudoDoc(p, tipo);
  const sha = await jfSha256(conteudo);
  const { data, error } = await svc.from("jurisflow_documents").upsert({
    order_id: p.id, doc_type: tipo, title: JF_DOC_TIPOS[tipo],
    template_version: "v1", status: "disponivel", content: conteudo,
    sha256: sha, idempotency_key: `${p.id}:${tipo}:v1`,
    metadata: { public_code: p.public_code, plan: p.plan },
    updated_at: new Date().toISOString(),
  }, { onConflict: "idempotency_key" })
    .select("id, doc_type, title, template_version, status, sha256, created_at")
    .single();
  if (error) {
    console.error("jurisflow doc erro", error.message);
    await jfAlerta(svc, String(p.id), "falha_documento",
      `Falha ao gerar documento ${tipo} do pedido ${p.public_code}: ${error.message}`, "alta");
    return null;
  }
  await jfAudit(svc, String(p.id), actorType, "documento_gerado", { tipo });
  return data;
}
async function jfGarantirDocumentos(
  svc: ReturnType<typeof serviceClient>, p: Pedido,
) {
  if (!svc) return;
  const { data: existentes } = await svc.from("jurisflow_documents")
    .select("doc_type").eq("order_id", p.id);
  const tem = new Set((existentes ?? []).map((d) => d.doc_type));
  const tipos = ["resumo_pedido", "termos_uso", "politica_privacidade"];
  if (p.status === "pago" || p.status === "entregue") {
    tipos.push("comprovante_contratacao", "termo_prestacao", "contrato", "comprovante_pagamento");
  }
  await Promise.all(tipos.filter((t) => !tem.has(t))
    .map((t) => jfGerarDocumento(svc, p, t)));
  if (p.status === "pago" || p.status === "entregue") {
    await svc.from("jurisflow_invoices").upsert({
      order_id: p.id, status: "pendente",
      payload: { valor_cents: p.price_cents, plano: p.plan, municipio: "Rio Branco/AC" },
    }, { onConflict: "order_id", ignoreDuplicates: true });
  }
  if (p.status === "cancelado" && !tem.has("registro_reembolso")) {
    const { data: tx } = await svc.from("jurisflow_transactions")
      .select("id").eq("order_id", p.id)
      .in("status", ["refunded", "charged_back"]).limit(1);
    if (tx && tx.length) {
      await Promise.all([
        jfGerarDocumento(svc, p, "termo_cancelamento"),
        jfGerarDocumento(svc, p, "registro_reembolso"),
      ]);
    }
  }
}
async function jfConformidade(svc: ReturnType<typeof serviceClient>, p: Pedido) {
  if (!svc) return;
  const { data: aceites } = await svc.from("jurisflow_acceptances")
    .select("id").eq("order_id", p.id).limit(1);
  if (!aceites || !aceites.length) {
    await jfAlerta(svc, String(p.id), "sem_aceite",
      `Pedido ${p.public_code} sem registro de aceite dos termos.`);
  }
  if (!p.whatsapp || !p.city) {
    await jfAlerta(svc, String(p.id), "cadastro_incompleto",
      `Pedido ${p.public_code} com cadastro incompleto (WhatsApp/cidade).`, "baixa");
  }
  if (p.status === "pago" || p.status === "entregue") {
    const { data: docs } = await svc.from("jurisflow_documents")
      .select("id").eq("order_id", p.id).eq("doc_type", "comprovante_contratacao").limit(1);
    if (!docs || !docs.length) {
      await jfAlerta(svc, String(p.id), "pago_sem_documentacao",
        `Pedido ${p.public_code} pago sem documentação correspondente.`, "alta");
    }
    const { data: nota } = await svc.from("jurisflow_invoices")
      .select("status").eq("order_id", p.id).maybeSingle();
    if (!nota || nota.status === "pendente") {
      await jfAlerta(svc, String(p.id), "nota_fiscal_pendente",
        `Pedido ${p.public_code} pago com nota fiscal pendente (provedor NFS-e não configurado).`);
    }
    const { data: txs } = await svc.from("jurisflow_transactions")
      .select("amount_cents").eq("order_id", p.id).eq("status", "approved").limit(1);
    if (txs?.length && txs[0].amount_cents != null &&
        txs[0].amount_cents !== p.price_cents) {
      await jfAlerta(svc, String(p.id), "divergencia_valor",
        `Pedido ${p.public_code}: valor da transação diverge do contratado.`, "alta");
    }
  }
  const { data: cancels } = await svc.from("jurisflow_requests")
    .select("id").eq("order_id", p.id).eq("request_type", "cancelamento")
    .eq("status", "aberta").limit(1);
  if (cancels && cancels.length) {
    await jfAlerta(svc, String(p.id), "cancelamento_sem_tratamento",
      `Pedido ${p.public_code} com solicitação de cancelamento aguardando tratamento.`, "alta");
  }
}
async function jfRegistrarTransacao(
  svc: ReturnType<typeof serviceClient>, p: Pedido,
  payment: Record<string, unknown>,
) {
  if (!svc) return;
  await svc.from("jurisflow_transactions").upsert({
    order_id: p.id, provider: "mercado_pago",
    provider_payment_id: String(payment.id),
    status: String(payment.status ?? ""),
    amount_cents: Math.round(Number(payment.transaction_amount) * 100) || null,
    currency: String(payment.currency_id ?? "BRL"),
    raw: {
      status_detail: payment.status_detail ?? null,
      payment_type_id: payment.payment_type_id ?? null,
      date_approved: payment.date_approved ?? null,
    },
  }, { onConflict: "provider,provider_payment_id,status", ignoreDuplicates: true });
  await jfAudit(svc, String(p.id), "webhook", "transacao_registrada", {
    status: payment.status,
  });
}
function jfPdf(titulo: string, conteudo: string): Uint8Array {
  const limpo = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^\x20-\x7E\n]/g, "?");
  const linhas: string[] = [];
  for (const paragrafo of limpo(conteudo).split("\n")) {
    let resto = paragrafo;
    while (resto.length > 92) {
      let corte = resto.lastIndexOf(" ", 92);
      if (corte < 40) corte = 92;
      linhas.push(resto.slice(0, corte));
      resto = resto.slice(corte).trim();
    }
    linhas.push(resto);
  }
  const paginas: string[][] = [];
  for (let i = 0; i < linhas.length; i += 46) paginas.push(linhas.slice(i, i + 46));
  if (!paginas.length) paginas.push([""]);
  const objetos: string[] = [];
  const idsPaginas: number[] = [];
  let proximo = 4;
  const conteudos: { id: number; texto: string }[] = [];
  for (const pagina of paginas) {
    const idPagina = proximo++;
    const idConteudo = proximo++;
    idsPaginas.push(idPagina);
    const comandos = ["BT /F1 15 Tf 48 800 Td (FELIPE COSTA WEB BUILDER - JurisFlow MCP) Tj ET",
      "BT /F1 11 Tf 48 762 Td 15 TL"];
    pagina.forEach((linha, i) => {
      const esc = linha.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
      comandos.push(i === 0 ? `(${esc}) Tj` : `T* (${esc}) Tj`);
    });
    comandos.push("ET");
    conteudos.push({ id: idConteudo, texto: comandos.join("\n") });
    objetos[idPagina] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ` +
      `/Contents ${idConteudo} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`;
  }
  objetos[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objetos[2] = `<< /Type /Pages /Kids [${idsPaginas.map((i) => i + " 0 R").join(" ")}] /Count ${idsPaginas.length} >>`;
  objetos[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  for (const c of conteudos) {
    objetos[c.id] = `<< /Length ${c.texto.length} >>\nstream\n${c.texto}\nendstream`;
  }
  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 1; i < objetos.length; i++) {
    offsets[i] = pdf.length;
    pdf += `${i} 0 obj\n${objetos[i]}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += `xref\n0 ${objetos.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objetos.length; i++) {
    pdf += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  pdf += `trailer\n<< /Size ${objetos.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}
async function jfPedidoAdmin(
  svc: ReturnType<typeof serviceClient>, body: Record<string, unknown>,
): Promise<Pedido | null> {
  if (!svc) return null;
  const id = texto(body?.id, 40);
  const codigo = texto(body?.codigo, 20).toUpperCase();
  if (!id && !codigo) return null;
  let query = svc.from("webbuilder_orders").select("*");
  query = id ? query.eq("id", id) : query.eq("public_code", codigo);
  const { data } = await query.maybeSingle();
  return data ?? null;
}
async function jfDetalhePedido(svc: ReturnType<typeof serviceClient>, p: Pedido) {
  if (!svc) return null;
  await jfGarantirDocumentos(svc, p);
  await jfConformidade(svc, p);
  const [docs, aceites, nota, solicitacoes, alertas, transacoes] = await Promise.all([
    svc.from("jurisflow_documents")
      .select("id, doc_type, title, template_version, status, sha256, created_at")
      .eq("order_id", p.id).order("created_at"),
    svc.from("jurisflow_acceptances").select("*").eq("order_id", p.id),
    svc.from("jurisflow_invoices").select("*").eq("order_id", p.id).maybeSingle(),
    svc.from("jurisflow_requests").select("*").eq("order_id", p.id)
      .order("created_at", { ascending: false }),
    svc.from("jurisflow_alerts").select("*").eq("order_id", p.id)
      .order("created_at", { ascending: false }),
    svc.from("jurisflow_transactions")
      .select("provider, provider_payment_id, status, amount_cents, currency, processed_at")
      .eq("order_id", p.id).order("processed_at", { ascending: false }),
  ]);
  return {
    documentos: docs.data ?? [], aceites: aceites.data ?? [],
    nota_fiscal: nota.data ?? null, solicitacoes: solicitacoes.data ?? [],
    alertas: alertas.data ?? [], transacoes: transacoes.data ?? [],
  };
}
async function jfTermos() {
  const svc = serviceClient();
  if (svc) {
    await svc.from("jurisflow_templates").upsert([
      { doc_type: "termos_uso", version: JF_TERMOS_VERSAO, title: "Termos de uso", body: jfTermosTexto() },
      { doc_type: "politica_privacidade", version: JF_PRIVACIDADE_VERSAO, title: "Política de privacidade", body: jfPrivacidadeTexto() },
    ], { onConflict: "doc_type,version", ignoreDuplicates: true });
  }
  return json({
    ok: true,
    termos: { versao: JF_TERMOS_VERSAO, titulo: "Termos de uso", texto: jfTermosTexto() },
    privacidade: { versao: JF_PRIVACIDADE_VERSAO, titulo: "Política de privacidade", texto: jfPrivacidadeTexto() },
    aviso: "Modelos administrativos JurisFlow; aguardam revisão de profissional jurídico habilitado.",
  });
}
async function jfCliente(req: Request) {
  if (!jfRateLimit(req)) return json({ error: "muitas_requisicoes" }, 429);
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const body = await req.json().catch(() => ({}));
  const pedido = await buscarPedidoCliente(svc, texto(body?.codigo, 20), texto(body?.email, 160));
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const detalhe = await jfDetalhePedido(svc, pedido);
  await jfAudit(svc, String(pedido.id), "cliente", "area_documentos_acessada");
  const refundTx = (detalhe?.transacoes ?? []).some(
    (t: Record<string, unknown>) => t.status === "refunded" || t.status === "charged_back");
  return json({
    ok: true, pedido: visaoCliente(pedido),
    documentos: detalhe?.documentos ?? [], aceites: detalhe?.aceites ?? [],
    nota_fiscal: detalhe?.nota_fiscal ?? null,
    solicitacoes: detalhe?.solicitacoes ?? [],
    reembolso: { status: refundTx ? "confirmado" : "sem_reembolso_confirmado" },
  });
}
async function jfDocumentoDownload(req: Request) {
  if (!jfRateLimit(req)) return json({ error: "muitas_requisicoes" }, 429);
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const body = await req.json().catch(() => ({}));
  const documentoId = texto(body?.documento_id, 40);
  if (!documentoId) return json({ error: "dados_invalidos" }, 400);
  const { data: doc } = await svc.from("jurisflow_documents")
    .select("*").eq("id", documentoId).maybeSingle();
  if (!doc) return json({ error: "documento_nao_encontrado" }, 404);
  const admin = await exigirAdmin(req);
  if (!admin) {
    const pedido = await buscarPedidoCliente(svc, texto(body?.codigo, 20), texto(body?.email, 160));
    if (!pedido || String(pedido.id) !== String(doc.order_id)) {
      return json({ error: "nao_autorizado" }, 403);
    }
  }
  await jfAudit(svc, String(doc.order_id), admin ? "admin" : "cliente",
    "documento_baixado", { documento_id: documentoId, tipo: doc.doc_type });
  const pdf = jfPdf(String(doc.title), String(doc.content));
  return new Response(pdf as BodyInit, {
    headers: {
      ...corsHeaders, "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="jurisflow-${doc.doc_type}.pdf"`,
    },
  });
}
async function jfSolicitacaoCliente(req: Request, tipo: string) {
  if (!jfRateLimit(req, 20)) return json({ error: "muitas_requisicoes" }, 429);
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const body = await req.json().catch(() => ({}));
  const pedido = await buscarPedidoCliente(svc, texto(body?.codigo, 20), texto(body?.email, 160));
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const mensagem = texto(body?.motivo ?? body?.mensagem, 1000);
  const { data, error } = await svc.from("jurisflow_requests").insert({
    order_id: pedido.id, request_type: tipo, message: mensagem || null,
  }).select("*").single();
  if (error) return json({ error: "solicitacao_falhou" }, 502);
  await jfAudit(svc, String(pedido.id), "cliente", "solicitacao_criada", { tipo });
  if (tipo === "cancelamento") {
    await jfAlerta(svc, String(pedido.id), "cancelamento_sem_tratamento",
      `Pedido ${pedido.public_code} com solicitação de cancelamento aguardando tratamento.`, "alta");
    dispararPush(notificarAdmin(svc, "⚖️ JurisFlow: cancelamento solicitado",
      `${texto(pedido.business_name, 80)} · ${pedido.public_code}`, String(pedido.public_code)));
  }
  return json({ ok: true, solicitacao: data }, 201);
}
async function jfAceiteCliente(req: Request) {
  const svc = serviceClient();
  if (!svc) return json({ error: "server_misconfigured" }, 500);
  const body = await req.json().catch(() => ({}));
  const pedido = await buscarPedidoCliente(svc, texto(body?.codigo, 20), texto(body?.email, 160));
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "";
  const { data, error } = await svc.from("jurisflow_acceptances").upsert({
    order_id: pedido.id, terms_version: JF_TERMOS_VERSAO,
    privacy_version: JF_PRIVACIDADE_VERSAO,
    ip_hash: ip ? await jfSha256(ip) : null,
    user_agent: texto(req.headers.get("user-agent"), 300) || null,
    evidence: { origem: "area_do_cliente" },
  }, { onConflict: "order_id,terms_version,privacy_version", ignoreDuplicates: true })
    .select("*").maybeSingle();
  if (error) return json({ error: "aceite_falhou" }, 502);
  await jfGerarDocumento(svc, pedido, "registro_aceite", "cliente");
  return json({ ok: true, aceite: data });
}
async function jfDashboard(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const filtros = (body?.filtros ?? {}) as Record<string, unknown>;
  let query = svc.from("webbuilder_orders").select("*")
    .order("created_at", { ascending: false }).limit(200);
  if (texto(filtros.plano, 20)) query = query.eq("plan", texto(filtros.plano, 20));
  if (texto(filtros.status, 40)) query = query.eq("status", texto(filtros.status, 40));
  const dias = Number(filtros.periodo_dias) || 0;
  if (dias > 0) {
    query = query.gte("created_at", new Date(Date.now() - dias * 86400000).toISOString());
  }
  const { data: pedidos, error } = await query;
  if (error) return json({ error: "listar_falhou" }, 502);
  const busca = texto(filtros.busca, 80).toLowerCase();
  const lista = (pedidos ?? []).filter((p: Pedido) => !busca ||
    [p.public_code, p.customer_name, p.business_name, p.email]
      .some((v) => String(v ?? "").toLowerCase().includes(busca)));
  for (const p of lista.slice(0, 50)) {
    await jfGarantirDocumentos(svc, p);
    await jfConformidade(svc, p);
  }
  const [docs, aceites, notas, solicitacoes, alertas, historico] = await Promise.all([
    svc.from("jurisflow_documents").select("id, order_id, doc_type, status"),
    svc.from("jurisflow_acceptances").select("id, order_id"),
    svc.from("jurisflow_invoices").select("id, order_id, status"),
    svc.from("jurisflow_requests").select("*").order("created_at", { ascending: false }).limit(100),
    svc.from("jurisflow_alerts").select("*").eq("status", "aberto")
      .order("created_at", { ascending: false }).limit(100),
    svc.from("jurisflow_audit").select("*").order("created_at", { ascending: false }).limit(50),
  ]);
  const ids = new Set(lista.map((p: Pedido) => String(p.id)));
  const docsLista = (docs.data ?? []).filter((d) => ids.has(String(d.order_id)));
  const compras = lista.map((p: Pedido) => ({
    id: p.id, codigo: p.public_code, cliente: p.customer_name,
    empresa: p.business_name, email: p.email, plano: p.plan,
    valor_cents: p.price_cents, status: p.status, pago_em: p.paid_at,
    criado_em: p.created_at, is_test: p.is_test,
    documentos: docsLista.filter((d) => String(d.order_id) === String(p.id)).length,
    alertas: (alertas.data ?? []).filter((a) => String(a.order_id) === String(p.id)).length,
  })).filter((c) => {
    const pendencia = texto(filtros.pendencia, 40);
    if (!pendencia) return true;
    if (pendencia === "alertas") return c.alertas > 0;
    if (pendencia === "nota_fiscal") {
      return (notas.data ?? []).some((n) => String(n.order_id) === String(c.id) && n.status === "pendente");
    }
    if (pendencia === "sem_aceite") {
      return !(aceites.data ?? []).some((a) => String(a.order_id) === String(c.id));
    }
    return true;
  });
  await jfAudit(svc, null, "admin", "dashboard_acessado");
  return json({
    ok: true,
    resumo: {
      pedidos_confirmados: lista.filter((p: Pedido) => p.status === "pago" || p.status === "entregue").length,
      documentos_gerados: docsLista.length,
      documentos_pendentes: (alertas.data ?? []).filter((a) => a.alert_type === "pago_sem_documentacao").length,
      contratos: docsLista.filter((d) => d.doc_type === "contrato").length,
      termos_aceitos: (aceites.data ?? []).filter((a) => ids.has(String(a.order_id))).length,
      notas_pendentes: (notas.data ?? []).filter((n) => ids.has(String(n.order_id)) && n.status === "pendente").length,
      cancelamentos: (solicitacoes.data ?? []).filter((s) => s.request_type === "cancelamento" && s.status === "aberta").length,
      reembolsos: (solicitacoes.data ?? []).filter((s) => s.request_type === "reembolso").length,
      alertas_abertos: (alertas.data ?? []).length,
    },
    compras, alertas: alertas.data ?? [], historico: historico.data ?? [],
    solicitacoes: solicitacoes.data ?? [],
    aviso: "JurisFlow é apoio administrativo e de conformidade; não substitui advogado ou contador.",
  });
}
async function jfAdminPedido(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const pedido = await jfPedidoAdmin(svc, body);
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const detalhe = await jfDetalhePedido(svc, pedido);
  return json({ ok: true, pedido, ...detalhe });
}
async function jfAdminGerarDocumento(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const tipo = texto(body?.tipo, 60);
  if (!JF_DOC_TIPOS[tipo]) return json({ error: "tipo_invalido" }, 400);
  const pedido = await jfPedidoAdmin(svc, body);
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const doc = await jfGerarDocumento(svc, pedido, tipo, "admin");
  if (!doc) {
    return json({
      error: "documento_nao_aplicavel",
      message: "Documento exige pagamento confirmado ou houve falha de geração (alerta criado).",
    }, 409);
  }
  return json({ ok: true, documento: doc });
}
async function jfAdminNotaSolicitar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  if (body?.aprovado !== true) {
    return json({ error: "aprovacao_humana_necessaria" }, 400);
  }
  const pedido = await jfPedidoAdmin(svc, body);
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  if (pedido.status !== "pago" && pedido.status !== "entregue") {
    return json({ error: "pedido_nao_pago" }, 409);
  }
  const provedor = Deno.env.get("JURISFLOW_NF_PROVIDER");
  const token = Deno.env.get("JURISFLOW_NF_TOKEN");
  const { data, error } = await svc.from("jurisflow_invoices").upsert({
    order_id: pedido.id,
    status: provedor && token ? "processando" : "pendente",
    provider: provedor || null,
    payload: {
      valor_cents: pedido.price_cents, plano: pedido.plan,
      tomador: pedido.customer_name, email: pedido.email,
      municipio: "Rio Branco/AC",
      descricao: PLANOS[String(pedido.plan)]?.nome ?? pedido.plan,
    },
    error: provedor && token ? null
      : "Provedor NFS-e não configurado: defina JURISFLOW_NF_PROVIDER e JURISFLOW_NF_TOKEN nos segredos.",
    requested_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: "order_id" }).select("*").single();
  if (error) return json({ error: "nota_falhou" }, 502);
  await jfAudit(svc, String(pedido.id), "admin", "nota_solicitada", {
    provedor_configurado: Boolean(provedor && token),
  });
  return json({
    ok: true, nota_fiscal: data,
    provedor_configurado: Boolean(provedor && token),
  });
}
async function jfAdminNotaStatus(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const status = texto(body?.status, 30);
  if (!["pendente", "processando", "emitida", "rejeitada", "cancelada"].includes(status)) {
    return json({ error: "status_invalido" }, 400);
  }
  if (status === "emitida" && !texto(body?.external_id, 120)) {
    return json({
      error: "external_id_obrigatorio",
      message: "Nota só é marcada emitida com o identificador retornado pelo provedor.",
    }, 400);
  }
  const pedido = await jfPedidoAdmin(svc, body);
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const { data, error } = await svc.from("jurisflow_invoices").upsert({
    order_id: pedido.id, status,
    external_id: texto(body?.external_id, 120) || null,
    error: texto(body?.motivo, 500) || null,
    issued_at: status === "emitida" ? new Date().toISOString() : null,
    updated_at: new Date().toISOString(),
  }, { onConflict: "order_id" }).select("*").single();
  if (error) return json({ error: "nota_falhou" }, 502);
  await jfAudit(svc, String(pedido.id), "admin", "nota_status_atualizado", { status });
  return json({ ok: true, nota_fiscal: data });
}
async function jfAdminAlerta(req: Request, resolver: boolean) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  if (resolver) {
    const { data, error } = await svc.from("jurisflow_alerts")
      .update({ status: "resolvido", resolved_at: new Date().toISOString() })
      .eq("id", texto(body?.alerta_id, 40)).select("*").single();
    if (error) return json({ error: "alerta_nao_encontrado" }, 404);
    await jfAudit(svc, data.order_id, "admin", "alerta_resolvido", { alerta_id: data.id });
    return json({ ok: true, alerta: data });
  }
  const pedido = await jfPedidoAdmin(svc, body);
  const tipo = texto(body?.tipo, 60) || "manual";
  const mensagem = texto(body?.mensagem, 500);
  if (!mensagem) return json({ error: "mensagem_obrigatoria" }, 400);
  const { data, error } = await svc.from("jurisflow_alerts").insert({
    order_id: pedido?.id ?? null, alert_type: tipo,
    severity: ["baixa", "media", "alta"].includes(texto(body?.severidade, 10))
      ? texto(body?.severidade, 10) : "media",
    message: mensagem,
    dedupe_key: `manual:${crypto.randomUUID()}`,
  }).select("*").single();
  if (error) return json({ error: "alerta_falhou" }, 502);
  return json({ ok: true, alerta: data }, 201);
}
async function jfAdminSolicitacaoDecidir(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  const status = texto(body?.status, 30);
  if (!["em_analise", "aprovada", "recusada", "concluida"].includes(status)) {
    return json({ error: "status_invalido" }, 400);
  }
  const { data, error } = await svc.from("jurisflow_requests")
    .update({ status, updated_at: new Date().toISOString() })
    .eq("id", texto(body?.solicitacao_id, 40)).select("*").single();
  if (error) return json({ error: "solicitacao_nao_encontrada" }, 404);
  await jfAudit(svc, data.order_id, "admin", "solicitacao_decidida", { status });
  return json({ ok: true, solicitacao: data });
}
async function jfAdminExportar(req: Request) {
  const svc = await exigirAdmin(req);
  if (!svc) return json({ error: "nao_autorizado" }, 401);
  const body = await req.json().catch(() => ({}));
  if (body?.aprovado !== true) return json({ error: "aprovacao_humana_necessaria" }, 400);
  const pedido = await jfPedidoAdmin(svc, body);
  if (!pedido) return json({ error: "pedido_nao_encontrado" }, 404);
  const detalhe = await jfDetalhePedido(svc, pedido);
  const { data: docsCompletos } = await svc.from("jurisflow_documents")
    .select("doc_type, title, template_version, status, sha256, content, created_at")
    .eq("order_id", pedido.id);
  await jfAudit(svc, String(pedido.id), "admin", "documentos_exportados");
  return json({
    ok: true, exportado_em: new Date().toISOString(),
    pedido: visaoCliente(pedido), documentos: docsCompletos ?? [],
    aceites: detalhe?.aceites ?? [], nota_fiscal: detalhe?.nota_fiscal ?? null,
    solicitacoes: detalhe?.solicitacoes ?? [], transacoes: detalhe?.transacoes ?? [],
  });
}


Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  const path = new URL(req.url).pathname;
  try {
    if (path.endsWith("/health")) {
      return json({
        ok: true,
        service: "webbuilder-pedidos",
        sandbox: isSandbox(),
        mp_configured: Boolean(Deno.env.get("MP_ACCESS_TOKEN")),
        webhook_secret_configured: Boolean(Deno.env.get("MP_WEBHOOK_SECRET")),
        push_configured: Boolean(
          Deno.env.get("VAPID_PUBLIC_KEY") && Deno.env.get("VAPID_PRIVATE_KEY"),
        ),
      });
    }
    if (req.method === "GET" && path.endsWith("/push-public-key")) {
      const publicKey = Deno.env.get("VAPID_PUBLIC_KEY");
      if (!publicKey) return json({ error: "push_not_configured" }, 503);
      return json({ ok: true, public_key: publicKey });
    }
    if (req.method === "POST" && path.endsWith("/criar-pedido")) {
      return await criarPedido(req);
    }
    if (req.method === "POST" && path.endsWith("/consultar-pedido")) {
      return await consultarPedido(req);
    }
    if (req.method === "POST" && path.endsWith("/aprovar")) {
      return await aprovarPedido(req);
    }
    if (req.method === "POST" && path.endsWith("/criar-pagamento")) {
      return await criarPagamento(req);
    }
    if (req.method === "POST" && path.endsWith("/webhook")) {
      return await webhook(req);
    }
    if (req.method === "POST" && path.endsWith("/admin-listar")) {
      return await adminListar(req);
    }
    if (req.method === "POST" && path.endsWith("/admin-atualizar")) {
      return await adminAtualizar(req);
    }
    if (req.method === "POST" && path.endsWith("/empresa-notificacao")) {
      return await empresaNotificacao(req);
    }
    if (req.method === "POST" && path.endsWith("/empresa-notificacoes")) {
      return await empresaNotificacoesListar(req);
    }
    if (req.method === "POST" && path.endsWith("/empresa-decisao")) {
      return await empresaDecisao(req);
    }
    if (req.method === "POST" && path.endsWith("/admin-push-assinar")) {
      return await adminPushAssinar(req);
    }
    if (req.method === "POST" && path.endsWith("/admin-push-remover")) {
      return await adminPushRemover(req);
    }
    if (req.method === "POST" && path.endsWith("/admin-push-teste")) {
      return await adminPushTeste(req);
    }
    if (req.method === "POST" && path.endsWith("/prospeccao-listar")) {
      return await prospeccaoListar(req);
    }
    if (req.method === "POST" && path.endsWith("/prospeccao-atualizar")) {
      return await prospeccaoAtualizar(req);
    }
    if (req.method === "POST" && path.endsWith("/prospeccao-criar")) {
      return await prospeccaoCriar(req);
    }
    if (req.method === "POST" && path.endsWith("/prospeccao-pedir-busca")) {
      return await prospeccaoPedirBusca(req);
    }
    if (req.method === "POST" && path.endsWith("/prospeccao-buscas")) {
      return await prospeccaoBuscas(req);
    }
    if (req.method === "POST" && path.endsWith("/admin-gerar-site")) {
      return await adminGerarSite(req);
    }
    if ((req.method === "POST" || req.method === "GET") &&
        path.endsWith("/site-publico")) {
      return await sitePublico(req);
    }
    if (req.method === "POST" && path.endsWith("/prospeccao-gerar-site")) {
      return await prospeccaoGerarSite(req);
    }
    if (req.method === "POST" && path.endsWith("/jurisflow-termos")) return await jfTermos();
    if (req.method === "POST" && path.endsWith("/jurisflow-cliente")) return await jfCliente(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-documento")) return await jfDocumentoDownload(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-cancelamento")) return await jfSolicitacaoCliente(req, "cancelamento");
    if (req.method === "POST" && path.endsWith("/jurisflow-dados")) return await jfSolicitacaoCliente(req, "dados_lgpd");
    if (req.method === "POST" && path.endsWith("/jurisflow-aceite")) return await jfAceiteCliente(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-dashboard")) return await jfDashboard(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-pedido")) return await jfAdminPedido(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-gerar-documento")) return await jfAdminGerarDocumento(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-nota-solicitar")) return await jfAdminNotaSolicitar(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-nota-status")) return await jfAdminNotaStatus(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-alerta-resolver")) return await jfAdminAlerta(req, true);
    if (req.method === "POST" && path.endsWith("/jurisflow-alerta")) return await jfAdminAlerta(req, false);
    if (req.method === "POST" && path.endsWith("/jurisflow-solicitacao-decidir")) return await jfAdminSolicitacaoDecidir(req);
    if (req.method === "POST" && path.endsWith("/jurisflow-exportar")) return await jfAdminExportar(req);
    return json({ error: "not_found" }, 404);
  } catch (err) {
    console.error("webbuilder-pedidos error", err);
    return json({ error: "internal_error" }, 500);
  }
});
