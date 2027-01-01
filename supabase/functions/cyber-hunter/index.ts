// cyber-hunter — CYBER HUNTER SENIOR EDITION (webapp + aba no WB Painel).
// Edge Function (Deno), projeto nexaflow-ai-sao-paulo. verify_jwt = false:
// a autenticação é feita no código (JWT + profiles.role='admin').
//
// Investigação SOMENTE PASSIVA (Ambiente 1 da skill): informação pública,
// sem autenticação no alvo, sem cookies, sem sondas ativas, sem coleta,
// teste ou uso de credenciais de terceiros. Dado sensível detectado é
// reportado só por tipo e local, nunca pelo valor.
//
// REGRA DURA — jogos de azar/apostas: alvos dessa categoria são
// BLOQUEADOS por padrão de domínio/caminho ANTES de qualquer requisição.
// O site não é buscado e a URL não é gravada (só hash + categoria no log).
//
// Guarda SSRF: só http/https nas portas 80/443, sem credenciais na URL,
// localhost/IPs privados/link-local/metadata bloqueados, hostname
// resolvido via DoH público e conferido antes de buscar, redirects
// manuais (máx. 5) revalidando cada salto (categoria + SSRF).
// Limite honesto: entre a checagem DoH e o fetch existe janela teórica
// de DNS rebinding; o fetch sai da rede da Edge Function, sem acesso à
// rede interna do FELIPE, e só nas portas 80/443.
//
// Rotas (todas POST, só admin):
//   /cyber-hunter/investigar      {url}
//   /cyber-hunter/investigar-deep {url}   (DEEP INTELLIGENCE 2.0)
//   /cyber-hunter/historico
//   /cyber-hunter/detalhe         {id}
//   /cyber-hunter/evidencias      {categoria?,gravidade?,confianca?,periodo_dias?,domain?}
//   /cyber-hunter/reclamacoes     {domain}
//   /cyber-hunter/reclamacao-criar {domain,fonte,url_fonte?,data_ocorrencia?,resumo,classificacao}
//   GET /cyber-hunter/health
//
// Banco: cyber_hunter_investigations (RLS sem policies; só esta função
// com service_role acessa). Score é heurística de triagem, não prova.

import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

// Retorna {svc, userId} ou {erro, status}: 401 sem login válido,
// 403 logado mas sem role admin.
async function exigirAdmin(req) {
  const svc = serviceClient();
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!svc) return { erro: "servidor_sem_configuracao", status: 500 };
  if (!authHeader.startsWith("Bearer ")) {
    return { erro: "nao_autorizado", status: 401 };
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!supabaseUrl || !anonKey) {
    return { erro: "servidor_sem_configuracao", status: 500 };
  }
  const userClient = createClient(supabaseUrl, anonKey, {
    auth: { persistSession: false },
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error } = await userClient.auth.getUser();
  if (error || !userData?.user) return { erro: "nao_autorizado", status: 401 };
  const { data: perfil } = await svc
    .from("profiles")
    .select("role")
    .eq("id", userData.user.id)
    .maybeSingle();
  if (perfil?.role !== "admin") return { erro: "sem_permissao_admin", status: 403 };
  return { svc, userId: userData.user.id };
}

// === FUNCOES PURAS INICIO ===
// (sem anotações de tipo de propósito: os testes locais extraem este
// trecho e rodam com node; continua sendo TypeScript válido)

// Aceita "dominio.com/caminho" ou URL completa. Retorna URL ou null.
function normalizarUrl(entrada) {
  if (typeof entrada !== "string") return null;
  let s = entrada.trim().slice(0, 2000);
  if (!s || /\s/.test(s)) return null;
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s)) s = "https://" + s;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.username || u.password) return null;
  if (!u.hostname || !u.hostname.includes(".")) return null;
  u.hash = "";
  return u;
}

// --- Bloqueio de categoria: jogos de azar/apostas ---
// Por token de domínio/caminho e TLDs de aposta. Nenhum domínio de
// operador real é citado aqui; são só palavras genéricas da categoria.
const TOKENS_BLOQUEADOS = [
  "casino", "cassino", "aposta", "apostas", "slot", "slots", "roleta",
  "poker", "bingo", "blackjack", "bacara", "baccarat", "betting",
];
const TLDS_BLOQUEADOS = ["bet", "casino", "poker", "bingo", "slots"];

function tokenBloqueado(token) {
  if (!token) return false;
  if (TOKENS_BLOQUEADOS.includes(token)) return true;
  // token colado com outras palavras/números: "casinoonline", "onlinecasino"
  for (const t of TOKENS_BLOQUEADOS) {
    if (t.length >= 5 && token.includes(t)) return true;
  }
  // "bet" só como token próprio ou colado a número (evita "betania",
  // "alfabeto", "betume"): bet, bets, bet123, 123bet
  if (/^bets?\d*$/.test(token) || /^\d+bets?$/.test(token)) return true;
  return false;
}

function categoriaBloqueada(url) {
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const rotulos = host.split(".");
  const tld = rotulos[rotulos.length - 1];
  if (TLDS_BLOQUEADOS.includes(tld)) return true;
  // segundo nível de aposta: exemplo.bet.br
  if (rotulos.length >= 3 && TLDS_BLOQUEADOS.includes(rotulos[rotulos.length - 2])) {
    return true;
  }
  for (const rotulo of rotulos) {
    for (const token of rotulo.split(/[^a-z0-9]+/)) {
      if (tokenBloqueado(token)) return true;
    }
    if (tokenBloqueado(rotulo.replace(/[^a-z0-9]/g, ""))) return true;
  }
  const caminho = decodeURIComponent(url.pathname || "/").toLowerCase();
  for (const token of caminho.split(/[^a-z0-9]+/)) {
    if (tokenBloqueado(token)) return true;
  }
  return false;
}

// --- Guarda SSRF (parte pura) ---
function ipPrivado(ip) {
  if (typeof ip !== "string") return true;
  const s = ip.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (s.includes(":")) {
    // IPv6: loopback, unspecified, link-local, unique-local, multicast,
    // documentação e IPv4-mapeado privado
    if (s === "::1" || s === "::") return true;
    if (/^fe[89ab]/.test(s)) return true;        // fe80::/10
    if (/^f[cd]/.test(s)) return true;           // fc00::/7
    if (/^ff/.test(s)) return true;              // multicast
    if (s.startsWith("2001:db8")) return true;   // documentação
    const mapeado = s.match(/::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapeado) return ipPrivado(mapeado[1]);
    return false;
  }
  const partes = s.split(".");
  if (partes.length !== 4) return true;
  const n = partes.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (n.some((x) => x < 0 || x > 255)) return true;
  const [a, b] = n;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;              // link-local/metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0) return true;                // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51) return true;               // documentação
  if (a === 203 && b === 0) return true;                // documentação
  if (a === 100 && b >= 64 && b <= 127) return true;    // CGNAT
  if (a >= 224) return true;                            // multicast/reservado
  return false;
}

function ehIpLiteral(host) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":");
}

function hostnameInterno(host) {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  if (h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan")) {
    return true;
  }
  if (h === "metadata.google.internal") return true;
  if (ehIpLiteral(h)) return ipPrivado(h);
  return false;
}

// Validação estrutural de um salto (sem rede): protocolo, porta, interno.
function saltoPermitido(url) {
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  const porta = url.port ? Number(url.port) : (url.protocol === "https:" ? 443 : 80);
  if (porta !== 80 && porta !== 443) return false;
  if (hostnameInterno(url.hostname)) return false;
  return true;
}

// Domínio registrável aproximado (para RDAP/idade).
const SEGUNDO_NIVEL_BR = ["com", "net", "org", "gov", "edu", "mil", "art", "eco", "emp", "ind", "inf", "pro", "srv", "tur", "adv", "arq", "eng", "med", "odo", "psi", "vet", "adm", "blog", "flog", "nom", "psc", "rec", "slg", "tmp", "vlog", "wiki"];
function apexDominio(host) {
  const rotulos = host.toLowerCase().replace(/\.$/, "").split(".");
  if (rotulos.length <= 2) return rotulos.join(".");
  const tld = rotulos[rotulos.length - 1];
  const segundo = rotulos[rotulos.length - 2];
  if (tld === "br" && SEGUNDO_NIVEL_BR.includes(segundo)) {
    return rotulos.slice(-3).join(".");
  }
  if (["co", "com", "net", "org", "ac", "gov"].includes(segundo) &&
      ["uk", "au", "nz", "za", "jp", "kr", "in", "mx", "ar", "co"].includes(tld)) {
    return rotulos.slice(-3).join(".");
  }
  return rotulos.slice(-2).join(".");
}

function nivelDoScore(score) {
  if (score >= 75) return "critico";
  if (score >= 50) return "alto";
  if (score >= 25) return "medio";
  return "baixo";
}

// --- DEEP INTELLIGENCE 2.0: faixas, pesos e subscores ---
// Score geral = média ponderada dos 5 subscores (cada um 0-100, soma
// dos pontos dos indicadores do seu bucket, com teto). É triagem
// heurística documentada, não prova de fraude.
const FAIXAS_RISCO = [
  { id: "poucos_indicadores", rotulo: "Poucos indicadores", min: 0, max: 19 },
  { id: "atencao", rotulo: "Atenção", min: 20, max: 39 },
  { id: "moderado", rotulo: "Risco moderado", min: 40, max: 59 },
  { id: "elevado", rotulo: "Risco elevado", min: 60, max: 79 },
  { id: "critico", rotulo: "Risco crítico", min: 80, max: 100 },
];

const PESOS_SUBSCORES = {
  risco_fraude: 0.30,
  reputacao_publica: 0.25,
  seguranca_tecnica: 0.20,
  transparencia_empresarial: 0.15,
  regularidade_regulatoria: 0.10,
};

function limitarScore(valor) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function faixaRisco(score) {
  const s = limitarScore(score);
  for (const faixa of FAIXAS_RISCO) {
    if (s >= faixa.min && s <= faixa.max) return { ...faixa };
  }
  return { ...FAIXAS_RISCO[FAIXAS_RISCO.length - 1] };
}

function scoreGeralPonderado(subscores) {
  const s = subscores || {};
  let total = 0;
  for (const [chave, peso] of Object.entries(PESOS_SUBSCORES)) {
    total += limitarScore(s[chave] || 0) * peso;
  }
  return limitarScore(total);
}

// Cada indicador pertence a um dos 5 subscores; desconhecido cai em
// risco_fraude (padrão conservador documentado).
const BUCKETS_INDICADORES = {
  seguranca_tecnica: [
    "sem_https", "cabecalhos_ausentes", "cookie_sem_secure",
    "cookie_sem_httponly", "cookie_sem_samesite",
    "formulario_senha_http", "form_action_insegura", "chave_exposta",
  ],
  transparencia_empresarial: [
    "sem_cnpj", "sem_contato", "sem_termos", "sem_mx",
    "sem_reembolso_cancelamento", "sem_endereco",
  ],
  reputacao_publica: [
    "alerta_reputacao", "suspeita_reputacao", "reclamacoes_registradas",
  ],
  regularidade_regulatoria: [
    "licenca_declarada_nao_verificada", "rdap_ausente",
    "dominio_expirando",
  ],
  risco_fraude: [
    "promessa_ganho", "urgencia", "depoimentos", "pix_promessa",
    "dominio_novo", "dominio_jovem", "punycode", "dominio_suspeito",
    "tld_risco", "muitos_subdominios", "redirect_outro_dominio",
    "login_dominio_novo", "falsificacao_marca", "homografo_marca",
  ],
};

function bucketIndicador(id) {
  for (const [bucket, ids] of Object.entries(BUCKETS_INDICADORES)) {
    if (ids.includes(id)) return bucket;
  }
  return "risco_fraude";
}

// Gravidade a partir dos pontos do indicador (escala interna minúscula,
// igual à constraint da tabela de evidências).
function gravidadeDosPontos(pontos) {
  const p = Number(pontos) || 0;
  if (p >= 20) return "critica";
  if (p >= 12) return "alta";
  if (p >= 5) return "media";
  if (p >= 1) return "baixa";
  return "informativa";
}

// Mesma escala, rótulo de exibição do diagnóstico de achados.
function gravidadeAchado(pontos) {
  const mapa = {
    critica: "CRÍTICA", alta: "ALTA", media: "MÉDIA",
    baixa: "BAIXA", informativa: "INFORMATIVA",
  };
  return mapa[gravidadeDosPontos(pontos)];
}

// Normaliza uma evidência para os enums do banco; valor inválido vira o
// padrão seguro (nunca infla confiança nem classificação).
function normalizarEvidencia(entrada) {
  const e = entrada || {};
  const texto = (v, teto) =>
    typeof v === "string" ? v.slice(0, teto || 2000) : "";
  return {
    categoria: texto(e.categoria, 80) || "geral",
    titulo: texto(e.titulo, 300) || "Evidência",
    observacao: texto(e.observacao, 4000),
    fonte: texto(e.fonte, 300) || "coleta passiva",
    metodo: texto(e.metodo, 500) || "consulta pública passiva",
    confianca: ["alta", "media", "baixa"].includes(e.confianca)
      ? e.confianca : "media",
    classificacao: ["fato", "suspeita", "nao_verificado"]
      .includes(e.classificacao) ? e.classificacao : "nao_verificado",
    gravidade: ["informativa", "baixa", "media", "alta", "critica"]
      .includes(e.gravidade) ? e.gravidade : "informativa",
    evidence_hash: texto(e.evidence_hash, 128) || null,
    url_investigada: texto(e.url_investigada, 2000) || null,
    coletado_em: texto(e.coletado_em, 64) || null,
  };
}

// --- Falsificação de marca (heurística, sem acessar o alvo) ---
const MARCAS_CONHECIDAS = [
  "paypal", "nubank", "itau", "bradesco", "santander", "caixa",
  "correios", "mercadolivre", "amazon", "google", "microsoft",
  "apple", "netflix", "gov",
];

function normalizarHomografo(rotulo) {
  return rotulo.toLowerCase()
    .replace(/rn/g, "m").replace(/vv/g, "w")
    .replace(/0/g, "o").replace(/1/g, "l").replace(/3/g, "e")
    .replace(/5/g, "s").replace(/@/g, "a");
}

function detectarFalsificacao(host, apex) {
  const achados = [];
  const h = String(host || "").toLowerCase().replace(/\.$/, "");
  const a = String(apex || apexDominio(h)).toLowerCase().replace(/\.$/, "");
  if (!h || !a) return achados;
  const rotulosHost = h.split(".");
  const rotulosApex = a.split(".");
  const subRotulos = rotulosHost.slice(0,
    Math.max(0, rotulosHost.length - rotulosApex.length));
  const rotuloPrincipal = rotulosApex[0] || "";
  for (const marca of MARCAS_CONHECIDAS) {
    const apexEhDaMarca = rotuloPrincipal === marca;
    if (!apexEhDaMarca) {
      for (const sub of subRotulos) {
        const limpo = sub.replace(/[^a-z0-9]/g, "");
        if (limpo === marca || limpo.includes(marca)) {
          achados.push({
            tipo: "marca_em_subdominio", marca,
            detalhe: "O subdomínio “" + sub + "” usa o nome “" + marca +
              "”, mas o domínio registrável é " + a +
              " — padrão clássico de página que imita uma marca.",
          });
          break;
        }
      }
      const principalLimpo = rotuloPrincipal.replace(/[^a-z0-9]/g, "");
      if (principalLimpo !== marca && principalLimpo.includes(marca) &&
          marca.length >= 5) {
        achados.push({
          tipo: "marca_no_dominio", marca,
          detalhe: "O domínio " + a + " contém o nome “" + marca +
            "” sem ser o domínio da marca — conferir se há relação real.",
        });
      }
    }
    // Homógrafo: paypa1, g00gle, rnicrosoft etc. (comparação após
    // desfazer substituições visuais comuns).
    for (const rotulo of [...subRotulos, rotuloPrincipal]) {
      const limpo = rotulo.replace(/[^a-z0-9]/g, "");
      if (limpo && limpo !== marca &&
          normalizarHomografo(limpo) === marca) {
        achados.push({
          tipo: "homografo", marca,
          detalhe: "O trecho “" + rotulo + "” imita visualmente “" +
            marca + "” com troca de caracteres (homógrafo).",
        });
        break;
      }
    }
  }
  return achados;
}

// --- Intérpretes de fontes de reputação (puros, testáveis com fixture).
// Estado honesto: alerta | suspeita | sem_alerta | indisponivel.
// "sem_alerta" significa só que a fonte não listava na consulta.
function interpretarUrlhaus(dados) {
  if (!dados || typeof dados !== "object") {
    return { estado: "indisponivel", detalhe: "URLhaus não retornou dados utilizáveis." };
  }
  if (dados.query_status === "no_results") {
    return { estado: "sem_alerta", detalhe: "URLhaus não lista URLs maliciosas para este host na consulta." };
  }
  if (dados.query_status === "ok") {
    const urls = Array.isArray(dados.urls) ? dados.urls : [];
    if (urls.length > 0) {
      return { estado: "alerta",
        detalhe: "URLhaus lista " + urls.length + " URL(s) maliciosa(s) associada(s) a este host." };
    }
    return { estado: "sem_alerta", detalhe: "URLhaus respondeu sem URLs maliciosas para este host." };
  }
  return { estado: "indisponivel",
    detalhe: "URLhaus retornou estado não interpretável (" +
      String(dados.query_status || "sem status").slice(0, 40) + ")." };
}

function interpretarPhishtank(dados) {
  const r = dados && typeof dados === "object" ? dados.results : null;
  if (!r || typeof r !== "object" || typeof r.in_database !== "boolean") {
    return { estado: "indisponivel", detalhe: "PhishTank não retornou dados utilizáveis." };
  }
  if (!r.in_database) {
    return { estado: "sem_alerta", detalhe: "PhishTank não lista esta URL na consulta." };
  }
  if (r.valid === false) {
    return { estado: "sem_alerta",
      detalhe: "PhishTank já listou esta URL, mas ela não consta mais como phishing válido." };
  }
  if (r.verified === true) {
    return { estado: "alerta",
      detalhe: "PhishTank lista esta URL como phishing verificado." };
  }
  return { estado: "suspeita",
    detalhe: "PhishTank tem esta URL registrada, ainda sem verificação concluída." };
}

function interpretarSafeBrowsing(dados) {
  if (!dados || typeof dados !== "object") {
    return { estado: "indisponivel", detalhe: "Safe Browsing não retornou dados utilizáveis." };
  }
  if (dados.matches === undefined) {
    return { estado: "sem_alerta", detalhe: "Safe Browsing não apontou ameaça para esta URL na consulta." };
  }
  if (!Array.isArray(dados.matches)) {
    return { estado: "indisponivel", detalhe: "Safe Browsing retornou formato não interpretável." };
  }
  if (dados.matches.length > 0) {
    const tipos = [...new Set(dados.matches
      .map((m) => String(m?.threatType || "ameaça")).slice(0, 4))];
    return { estado: "alerta",
      detalhe: "Safe Browsing aponta ameaça (" + tipos.join(", ") + ") para esta URL." };
  }
  return { estado: "sem_alerta", detalhe: "Safe Browsing não apontou ameaça para esta URL na consulta." };
}

function interpretarVirusTotal(dados) {
  const stats = dados?.data?.attributes?.last_analysis_stats;
  if (!stats || typeof stats !== "object") {
    return { estado: "indisponivel", detalhe: "VirusTotal não retornou estatísticas utilizáveis." };
  }
  const maliciosos = Number(stats.malicious) || 0;
  const suspeitos = Number(stats.suspicious) || 0;
  if (maliciosos >= 1) {
    return { estado: "alerta",
      detalhe: "VirusTotal: " + maliciosos + " motor(es) classificam o domínio como malicioso" +
        (suspeitos ? " e " + suspeitos + " como suspeito" : "") + "." };
  }
  if (suspeitos >= 1) {
    return { estado: "suspeita",
      detalhe: "VirusTotal: " + suspeitos + " motor(es) classificam o domínio como suspeito, nenhum como malicioso." };
  }
  return { estado: "sem_alerta",
    detalhe: "VirusTotal: nenhum motor classificou o domínio como malicioso ou suspeito na consulta." };
}

// --- Relacionamentos (Módulo E): nós/arestas com evidência e confiança.
// Relação observada NÃO prova mesma organização/propriedade.
function construirRelacionamentos(entrada) {
  const e = entrada || {};
  const nos = new Map();
  const arestas = [];
  const vistas = new Set();
  const bloqueado = (host) => {
    const u = normalizarUrl("https://" + host);
    return !u || categoriaBloqueada(u);
  };
  const addNo = (id, tipo) => {
    const limpo = String(id || "").toLowerCase().replace(/\.$/, "");
    if (!limpo || !limpo.includes(".") || bloqueado(limpo)) return null;
    if (!nos.has(limpo)) nos.set(limpo, { id: limpo, tipo });
    return limpo;
  };
  const addAresta = (de, para, relacao, evidencia, confianca) => {
    if (!de || !para || de === para) return;
    const chave = de + "|" + para + "|" + relacao;
    if (vistas.has(chave)) return;
    vistas.add(chave);
    arestas.push({ de, para, relacao, evidencia, confianca });
  };
  const alvo = addNo(e.dominio, "alvo");
  for (const sub of e.subdominios || []) {
    const no = addNo(sub, "subdominio");
    if (alvo && no) {
      addAresta(alvo, no, "subdominio_certificado",
        "Subdomínio listado em certificado TLS público (transparência de certificados).",
        "media");
    }
  }
  for (const r of e.redirects || []) {
    let de = null, para = null;
    try { de = new URL(r.de).hostname; } catch { /* ignora */ }
    try { para = new URL(r.para).hostname; } catch { /* ignora */ }
    const noDe = addNo(de, de === e.dominio ? "alvo" : "dominio");
    const noPara = addNo(para, "dominio");
    if (noDe && noPara) {
      addAresta(noDe, noPara, "redirecionamento",
        "Redirecionamento HTTP observado na coleta passiva.", "alta");
    }
  }
  for (const ns of e.nameservers || []) {
    const no = addNo(String(ns).trim().split(/\s+/).pop(), "nameserver");
    if (alvo && no) {
      addAresta(alvo, no, "dns",
        "Nameserver público do domínio (registro DNS NS).", "alta");
    }
  }
  for (const mx of e.mx || []) {
    const hostMx = String(mx).trim().split(/\s+/).pop();
    const no = addNo(hostMx, "email");
    if (alvo && no) {
      addAresta(alvo, no, "email",
        "Servidor de e-mail público do domínio (registro DNS MX).", "alta");
    }
  }
  for (const externo of e.externos || []) {
    const no = addNo(externo, "dominio_externo");
    if (alvo && no) {
      addAresta(alvo, no, "link_externo",
        "A página investigada linka para este domínio.", "media");
    }
  }
  return {
    nos: [...nos.values()],
    arestas,
    aviso: "Relacionamentos são observações públicas (DNS, certificados, " +
      "redirecionamentos e links). Compartilhar infraestrutura ou link " +
      "não prova mesma organização, mesmo dono ou mesma operação.",
  };
}

// --- Diagnóstico de achados (9 campos por achado) ---
// Cabeçalho ausente NUNCA é CRÍTICA/ALTA: HSTS/CSP = MÉDIA, demais
// BAIXA (Permissions-Policy = INFORMATIVA).
const DIAGNOSTICO_INDICADORES = {
  formulario_senha_http: {
    impacto: "Senha digitada pode ser lida ou alterada no caminho (sem criptografia).",
    recomendacao: "Servir a página só por HTTPS e redirecionar HTTP para HTTPS.",
    referencia: "OWASP Transport Layer Protection Cheat Sheet",
    confianca: "alta",
  },
  form_action_insegura: {
    impacto: "Dados do formulário podem ir para endereço sem criptografia ou de terceiro.",
    recomendacao: "Enviar formulários apenas para HTTPS no próprio domínio.",
    referencia: "OWASP Transport Layer Protection Cheat Sheet",
    confianca: "alta",
  },
  sem_https: {
    impacto: "Tráfego sem criptografia: leitura e alteração no caminho são possíveis.",
    recomendacao: "Ativar HTTPS com certificado válido e redirecionar HTTP.",
    referencia: "OWASP Transport Layer Protection Cheat Sheet",
    confianca: "alta",
  },
  chave_exposta: {
    impacto: "Chave pública no HTML pode ser reutilizada por terceiros.",
    recomendacao: "Revogar a chave exposta e mover segredos para o servidor.",
    referencia: "OWASP Secrets Management Cheat Sheet",
    confianca: "media",
  },
  alerta_reputacao: {
    impacto: "Fonte pública de reputação lista o endereço como malicioso/phishing.",
    recomendacao: "Não pagar nem informar dados; confirmar em canal oficial independente.",
    referencia: "Listas públicas de reputação (URLhaus/PhishTank/Safe Browsing/VirusTotal)",
    confianca: "alta",
  },
  suspeita_reputacao: {
    impacto: "Fonte pública registra suspeita ainda não confirmada sobre o endereço.",
    recomendacao: "Tratar com cautela e confirmar em canal oficial antes de pagar.",
    referencia: "Listas públicas de reputação (URLhaus/PhishTank/Safe Browsing/VirusTotal)",
    confianca: "media",
  },
  falsificacao_marca: {
    impacto: "Visitante pode acreditar que está no site de uma marca conhecida.",
    recomendacao: "Conferir o domínio registrável e entrar pelo canal oficial da marca.",
    referencia: "Heurística anti-phishing: marca em subdomínio de domínio alheio",
    confianca: "media",
  },
  homografo_marca: {
    impacto: "Nome imita visualmente uma marca com troca de caracteres.",
    recomendacao: "Conferir o domínio letra a letra e usar o canal oficial da marca.",
    referencia: "Heurística anti-phishing: homógrafos (IDN homograph attack)",
    confianca: "media",
  },
  promessa_ganho: {
    impacto: "Promessa de retorno pode induzir pagamento em operação sem lastro.",
    recomendacao: "Exigir identificação completa e conferir registro antes de qualquer Pix.",
    referencia: "CDC art. 37 (publicidade enganosa); alertas da CVM sobre promessas de retorno",
    confianca: "media",
  },
  licenca_declarada_nao_verificada: {
    impacto: "Licença apenas declarada na página não comprova autorização de operação.",
    recomendacao: "Conferir a licença no órgão regulador competente antes de confiar.",
    referencia: "Declaração na página ≠ verificação em fonte oficial",
    confianca: "media",
  },
};

function construirAchados(indicadores, contextoSeguranca, contextoUrl) {
  const url = (contextoUrl && contextoUrl.url) || "";
  const cabecalhos = (contextoSeguranca &&
    Array.isArray(contextoSeguranca.cabecalhos))
    ? contextoSeguranca.cabecalhos : [];
  const achados = [];
  for (const ind of indicadores || []) {
    // Com a lista de cabeçalhos, o indicador agregado vira um achado
    // por cabeçalho ausente (abaixo), sem duplicar.
    if (ind.id === "cabecalhos_ausentes" && cabecalhos.length) continue;
    const diag = DIAGNOSTICO_INDICADORES[ind.id] || {};
    achados.push({
      id: ind.id,
      pontos: Number(ind.pontos) || 0,
      nome: ind.titulo || ind.id,
      descricao_tecnica: ind.detalhe || ind.titulo || ind.id,
      url_componente: url,
      evidencia_observada: ind.detalhe || ind.titulo || ind.id,
      impacto_potencial: diag.impacto ||
        "Padrão associado a operações fraudulentas contra consumidores; pede verificação humana.",
      gravidade: gravidadeAchado(ind.pontos),
      nivel_confianca: diag.confianca || "media",
      recomendacao_correcao: diag.recomendacao ||
        "Verificar a identidade do responsável e confirmar em canal oficial antes de pagar ou informar dados.",
      referencia_tecnica: diag.referencia ||
        "Heurística Cyber Hunter de triagem passiva (fato x suspeita)",
    });
  }
  const gravidadeCabecalho = (nome) => {
    if (nome === "HSTS" || nome === "Content-Security-Policy") return "MÉDIA";
    if (nome === "Permissions-Policy") return "INFORMATIVA";
    return "BAIXA";
  };
  for (const cab of cabecalhos) {
    if (cab.presente) continue;
    achados.push({
      id: "cabecalho_ausente_" + String(cab.nome).toLowerCase()
        .replace(/[^a-z0-9]+/g, "_"),
      pontos: 0,
      nome: "Cabeçalho ausente: " + cab.nome,
      descricao_tecnica: "A resposta HTTP não trouxe o cabeçalho " +
        cab.nome + ".",
      url_componente: url,
      evidencia_observada: "Cabeçalho " + cab.nome +
        " ausente na resposta coletada.",
      impacto_potencial: cab.nome === "HSTS"
        ? "Sem HSTS, o navegador pode aceitar HTTP e sofrer downgrade."
        : cab.nome === "Content-Security-Policy"
        ? "Sem CSP, injeção de script (XSS) tem menos barreiras."
        : "Proteção adicional do navegador ausente; risco isolado baixo.",
      gravidade: gravidadeCabecalho(cab.nome),
      nivel_confianca: "alta",
      recomendacao_correcao: "Configurar o cabeçalho " + cab.nome +
        " no servidor/CDN.",
      referencia_tecnica: "OWASP Secure Headers Project",
    });
  }
  const ordem = { "CRÍTICA": 0, "ALTA": 1, "MÉDIA": 2, "BAIXA": 3, "INFORMATIVA": 4 };
  achados.sort((a, b) =>
    (ordem[a.gravidade] - ordem[b.gravidade]) || (b.pontos - a.pontos));
  return achados;
}

function contadoresGravidade(achados) {
  const contadores = {
    "CRÍTICA": 0, "ALTA": 0, "MÉDIA": 0, "BAIXA": 0, "INFORMATIVA": 0,
  };
  for (const a of achados || []) {
    if (Object.prototype.hasOwnProperty.call(contadores, a.gravidade)) {
      contadores[a.gravidade]++;
    }
  }
  return contadores;
}

// === FUNCOES PURAS FIM ===

// ---------- Rede passiva (DoH, RDAP, fetch com guarda) ----------

const UA = "CyberHunter/1.0 (investigacao passiva de plataforma suspeita; " +
  "sem login, sem cookies; Felipe Costa Web Builder)";

async function fetchComTimeout(url, init, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms || 10000);
  try {
    return await fetch(url, { ...(init || {}), signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

// DNS-over-HTTPS público (JSON). Retorna lista de respostas ou null.
async function doh(nome, tipo) {
  try {
    const r = await fetchComTimeout(
      "https://cloudflare-dns.com/dns-query?name=" +
        encodeURIComponent(nome) + "&type=" + tipo,
      { headers: { "Accept": "application/dns-json" } },
      6000,
    );
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    if (!d || !Array.isArray(d.Answer)) return [];
    // Só registros do tipo pedido: resposta A pode trazer o CNAME junto,
    // e hostname na lista de IPs barraria a guarda SSRF por engano.
    const codigos = { A: 1, NS: 2, CNAME: 5, SOA: 6, MX: 15, TXT: 16, AAAA: 28 };
    const codigo = codigos[tipo];
    return d.Answer
      .filter((a) => !codigo || a.type === codigo)
      .map((a) => String(a.data || "").replace(/\.$/, ""));
  } catch {
    return null;
  }
}

// Resolve A/AAAA e bloqueia se qualquer IP for privado/interno.
// Retorna {ips} ou {erro}.
async function validarResolucao(host, cache) {
  const h = host.toLowerCase().replace(/\.$/, "");
  if (cache.has(h)) return cache.get(h);
  let resultado;
  if (ehIpLiteral(h)) {
    resultado = ipPrivado(h) ? { erro: "alvo_interno_bloqueado" } : { ips: [h] };
  } else {
    const [a, aaaa, cname] = await Promise.all([
      doh(h, "A"), doh(h, "AAAA"), doh(h, "CNAME"),
    ]);
    const ips = [...(a || []), ...(aaaa || [])];
    // CNAME apontando para nome interno ou categoria bloqueada também barra
    for (const alvo of cname || []) {
      const alvoUrl = normalizarUrl("https://" + alvo);
      if (hostnameInterno(alvo) || (alvoUrl && categoriaBloqueada(alvoUrl))) {
        resultado = { erro: "alvo_interno_bloqueado" };
        break;
      }
    }
    if (!resultado) {
      if (a === null && aaaa === null) {
        resultado = { erro: "dns_indisponivel" };
      } else if (ips.length === 0) {
        resultado = { erro: "dominio_nao_resolve" };
      } else if (ips.some((ip) => ipPrivado(ip))) {
        resultado = { erro: "alvo_interno_bloqueado" };
      } else {
        resultado = { ips, cname: cname || [] };
      }
    }
  }
  cache.set(h, resultado);
  return resultado;
}

async function lerCorpoLimitado(resp, teto) {
  const limite = teto || 512 * 1024;
  if (!resp.body) return { bytes: new Uint8Array(0), truncado: false };
  const reader = resp.body.getReader();
  const partes = [];
  let total = 0;
  let truncado = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > limite) {
      partes.push(value.slice(0, limite - total));
      total = limite;
      truncado = true;
      try { await reader.cancel(); } catch { /* ignora */ }
      break;
    }
    partes.push(value);
    total += value.length;
  }
  const bytes = new Uint8Array(total);
  let pos = 0;
  for (const p of partes) { bytes.set(p, pos); pos += p.length; }
  return { bytes, truncado };
}

// Fetch passivo com redirects manuais revalidando categoria + SSRF a
// cada salto. Retorna {urlFinal, status, headers, bytes, truncado,
// redirects:[...]} ou {erro, statusHttp}.
async function fetchPassivo(urlInicial, cacheDns, tetoBytes) {
  let atual = urlInicial;
  const redirects = [];
  for (let salto = 0; salto <= 5; salto++) {
    if (categoriaBloqueada(atual)) {
      return { erro: "categoria_bloqueada", statusHttp: 422 };
    }
    if (!saltoPermitido(atual)) {
      return { erro: "alvo_nao_permitido", statusHttp: 422 };
    }
    const resolucao = await validarResolucao(atual.hostname, cacheDns);
    if (resolucao.erro) return { erro: resolucao.erro, statusHttp: 422 };
    let resp;
    try {
      resp = await fetchComTimeout(atual.toString(), {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": UA,
          "Accept": "text/html,application/xhtml+xml,text/plain;q=0.8,*/*;q=0.5",
          "Accept-Language": "pt-BR,pt;q=0.9",
        },
      }, 12000);
    } catch {
      return { erro: "alvo_inacessivel", statusHttp: 502 };
    }
    if ([301, 302, 303, 307, 308].includes(resp.status)) {
      const destino = resp.headers.get("location");
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      if (!destino) {
        return { erro: "redirect_sem_destino", statusHttp: 502 };
      }
      let proxima;
      try { proxima = new URL(destino, atual); } catch {
        return { erro: "redirect_invalido", statusHttp: 502 };
      }
      proxima.hash = "";
      redirects.push({
        de: atual.toString(), para: proxima.toString(), status: resp.status,
      });
      atual = proxima;
      continue;
    }
    const { bytes, truncado } = await lerCorpoLimitado(resp, tetoBytes);
    const headers = {};
    resp.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
    let setCookies = [];
    try {
      if (typeof resp.headers.getSetCookie === "function") {
        setCookies = resp.headers.getSetCookie();
      }
    } catch { /* ignora */ }
    if (!setCookies.length && headers["set-cookie"]) {
      setCookies = [headers["set-cookie"]];
    }
    return {
      urlFinal: atual, status: resp.status, headers, bytes, truncado,
      redirects, setCookies,
    };
  }
  return { erro: "redirects_demais", statusHttp: 502 };
}

async function rdapDominio(apex) {
  try {
    const r = await fetchComTimeout(
      "https://rdap.org/domain/" + encodeURIComponent(apex),
      { headers: { "Accept": "application/rdap+json", "User-Agent": UA } },
      8000,
    );
    if (!r.ok) return null;
    const d = await r.json().catch(() => null);
    if (!d) return null;
    let registradoEm = null, expiraEm = null, atualizadoEm = null;
    for (const ev of d.events || []) {
      if (ev.eventAction === "registration") registradoEm = ev.eventDate;
      if (ev.eventAction === "expiration") expiraEm = ev.eventDate;
      if (ev.eventAction === "last changed") atualizadoEm = ev.eventDate;
    }
    let registrador = null;
    for (const ent of d.entities || []) {
      if ((ent.roles || []).includes("registrar")) {
        const vcard = ent.vcardArray?.[1] || [];
        for (const campo of vcard) {
          if (campo[0] === "fn") registrador = String(campo[3] || "");
        }
        if (!registrador && ent.handle) registrador = String(ent.handle);
      }
    }
    const idadeDias = registradoEm
      ? Math.max(0, Math.floor((Date.now() - Date.parse(registradoEm)) / 86400000))
      : null;
    const nameservers = Array.isArray(d.nameservers)
      ? d.nameservers
        .map((ns) => String(ns?.ldhName || "").toLowerCase().replace(/\.$/, ""))
        .filter(Boolean).slice(0, 10)
      : [];
    return {
      registrado_em: registradoEm, expira_em: expiraEm,
      atualizado_em: atualizadoEm, registrador, idade_dias: idadeDias,
      status: Array.isArray(d.status) ? d.status.slice(0, 6) : [],
      nameservers,
    };
  } catch {
    return null;
  }
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- Análise passiva + score heurístico ----------
// Score 0–100 = soma dos pontos dos indicadores (teto 100). É triagem:
// aponta onde olhar, não prova fraude. Fato = observado na coleta;
// suspeita = padrão que merece verificação humana.

function semAcento(s) {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function textoVisivel(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ").trim();
}

function analisar(ctx) {
  const html = ctx.html;
  const texto = textoVisivel(html);
  const t = semAcento(texto);
  const h = ctx.headers;
  const host = ctx.urlFinal.hostname.toLowerCase();
  const indicadores = [];
  const fatos = [];
  const positivos = [];
  const add = (id, titulo, pontos, detalhe) =>
    indicadores.push({ id, titulo, pontos, detalhe });

  const tituloMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const titulo = tituloMatch
    ? textoVisivel(tituloMatch[1]).slice(0, 200) : null;
  if (titulo) fatos.push("Título da página: “" + titulo + "”");
  fatos.push("Respondeu HTTP " + ctx.status + " em " + ctx.urlFinal.toString());
  if (ctx.redirects.length) {
    fatos.push(ctx.redirects.length + " redirecionamento(s) até o endereço final");
    const hostInicial = new URL(ctx.redirects[0].de).hostname;
    if (hostInicial !== host) {
      add("redirect_outro_dominio", "Redireciona para outro domínio", 8,
        "O link divulgado (" + hostInicial + ") cai em " + host +
        " — padrão comum para trocar de endereço quando um é derrubado.");
    }
  }
  if (ctx.urlFinal.protocol === "https:") {
    positivos.push("Usa HTTPS no endereço final");
  } else {
    add("sem_https", "Sem HTTPS", 15,
      "A página final é HTTP puro: dados digitados trafegam sem criptografia.");
  }

  // Cabeçalhos de segurança
  const cabecalhosSeg = {
    "strict-transport-security": "HSTS",
    "content-security-policy": "Content-Security-Policy",
    "x-content-type-options": "X-Content-Type-Options",
    "x-frame-options": "X-Frame-Options",
    "referrer-policy": "Referrer-Policy",
    "permissions-policy": "Permissions-Policy",
  };
  const presentes = [], ausentes = [];
  const cabecalhos = [];
  for (const [chave, nome] of Object.entries(cabecalhosSeg)) {
    (h[chave] ? presentes : ausentes).push(nome);
    cabecalhos.push({
      nome, presente: !!h[chave],
      valor: h[chave] ? String(h[chave]).slice(0, 300) : null,
    });
  }
  if (presentes.length) {
    positivos.push("Cabeçalhos de segurança presentes: " + presentes.join(", "));
  }
  if (ausentes.length >= 4) {
    add("cabecalhos_ausentes", "Poucos cabeçalhos de segurança", 6,
      "Ausentes: " + ausentes.join(", ") + ".");
  } else if (ausentes.length) {
    fatos.push("Cabeçalhos de segurança ausentes: " + ausentes.join(", "));
  }
  if (h["server"]) fatos.push("Servidor declarado: " + h["server"].slice(0, 80));
  // Cookies: só nomes e flags; valores NUNCA são coletados/expostos.
  const listaCookies = (ctx.setCookies && ctx.setCookies.length)
    ? ctx.setCookies
    : (h["set-cookie"] ? [h["set-cookie"]] : []);
  const nomesCookies = [];
  for (const bruto of listaCookies) {
    const nome = String(bruto).split("=")[0].trim();
    if (/^[A-Za-z0-9_\-.]{1,64}$/.test(nome) &&
        !nomesCookies.includes(nome)) {
      nomesCookies.push(nome);
    }
    if (nomesCookies.length >= 20) break;
  }
  const temFlag = (regex) => listaCookies.length > 0 &&
    listaCookies.every((c) => regex.test(c));
  const cookies = {
    presente: listaCookies.length > 0,
    nomes: nomesCookies,
    flags: {
      secure: temFlag(/;\s*secure/i),
      httponly: temFlag(/;\s*httponly/i),
      samesite: temFlag(/;\s*samesite/i),
    },
  };
  if (cookies.presente) {
    const flags = [];
    if (cookies.flags.secure) flags.push("Secure");
    if (cookies.flags.httponly) flags.push("HttpOnly");
    if (cookies.flags.samesite) flags.push("SameSite");
    fatos.push("Define cookie(s) na primeira visita" +
      (flags.length ? " com " + flags.join(", ") : " sem flags de proteção"));
    if (!cookies.flags.secure && ctx.urlFinal.protocol === "https:") {
      add("cookie_sem_secure", "Cookie sem flag Secure", 4,
        "Cookie pode trafegar também por HTTP.");
    }
    if (!cookies.flags.httponly) {
      add("cookie_sem_httponly", "Cookie sem flag HttpOnly", 3,
        "Cookie acessível por JavaScript da página (risco maior se houver XSS).");
    }
    if (!cookies.flags.samesite) {
      add("cookie_sem_samesite", "Cookie sem flag SameSite", 2,
        "Cookie sem SameSite fica mais exposto a requisições de outros sites (CSRF).");
    }
  }

  // Tecnologias (fingerprint público)
  const tecnologias = [];
  const marca = (nome, cond) => { if (cond) tecnologias.push(nome); };
  marca("Cloudflare", !!h["cf-ray"] || /cloudflare/i.test(h["server"] || ""));
  marca("WordPress", /wp-content|wp-includes|wordpress/i.test(html));
  marca("Shopify", /cdn\.shopify\.com|shopify/i.test(html));
  marca("Wix", /wixstatic|wix\.com/i.test(html));
  marca("Squarespace", /squarespace/i.test(html));
  marca("Next.js", /__NEXT_DATA__|\/_next\//.test(html));
  marca("React", /data-reactroot|react-dom|__REACT/i.test(html));
  marca("Vue.js", /data-v-[a-f0-9]{8}|vue(\.min)?\.js/i.test(html));
  marca("Angular", /ng-version|angular(\.min)?\.js/i.test(html));
  marca("jQuery", /jquery[.-]/i.test(html));
  marca("Bootstrap", /bootstrap(\.min)?\.(css|js)/i.test(html));
  marca("Google Analytics/Tag Manager", /gtag\(|googletagmanager/i.test(html));
  marca("Meta Pixel", /connect\.facebook\.net|fbq\(/i.test(html));
  if (h["x-powered-by"]) {
    tecnologias.push("X-Powered-By: " + h["x-powered-by"].slice(0, 60));
  }
  if (tecnologias.length) {
    fatos.push("Tecnologias identificadas: " + tecnologias.join(", "));
  }

  // Sinais comerciais e de fraude
  const temPix = /\bpix\b/.test(t);
  const temPreco = /r\$\s?\d/.test(t) || /\bpreco\b|\bcomprar\b|\bassinar\b/.test(t);
  const temCadastro = /cadastre|criar conta|registrar|faca login|entrar na conta/.test(t) ||
    /<input[^>]+type=["']password["']/i.test(html);
  const comercial = temPix || temPreco || temCadastro;

  // Formulários: senha em HTTP e action insegura/externa.
  const blocosForm = [...html.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form>/gi)];
  const tagsForm = [...html.matchAll(/<form\b[^>]*>/gi)].map((m) => m[0]);
  const temSenha = /<input[^>]+type=["']password["']/i.test(html);
  let actionHttp = false;
  let actionExternaComSenha = false;
  const actionsExternas = [];
  tagsForm.forEach((tag, i) => {
    const mAction = tag.match(/action=["']([^"']*)["']/i);
    if (!mAction || !mAction[1]) return;
    let destino;
    try { destino = new URL(mAction[1], ctx.urlFinal); } catch { return; }
    const bloco = blocosForm[i] ? blocosForm[i][1] : "";
    const formTemSenha = /<input[^>]+type=["']password["']/i.test(bloco);
    if (destino.protocol === "http:" &&
        ctx.urlFinal.protocol === "https:") actionHttp = true;
    if (destino.hostname && destino.hostname !== host) {
      if (!actionsExternas.includes(destino.hostname)) {
        actionsExternas.push(destino.hostname);
      }
      if (formTemSenha) actionExternaComSenha = true;
    }
    if (formTemSenha && destino.protocol === "http:") actionHttp = true;
  });
  const formularios = {
    tem_senha: temSenha,
    senha_http: temSenha && ctx.urlFinal.protocol === "http:",
    action_insegura: actionHttp || actionExternaComSenha,
    total_formularios: tagsForm.length,
    actions_externas: actionsExternas.slice(0, 10),
  };
  if (formularios.senha_http) {
    add("formulario_senha_http", "Campo de senha em página HTTP", 25,
      "A página pede senha sem HTTPS: a senha trafega sem criptografia.");
  }
  if (formularios.action_insegura &&
      !(formularios.senha_http && !actionExternaComSenha)) {
    add("form_action_insegura", "Formulário envia para destino inseguro", 10,
      actionExternaComSenha
        ? "Formulário com senha envia para outro domínio (" +
          actionsExternas.slice(0, 3).join(", ") + ")."
        : "Formulário envia dados para endereço HTTP sem criptografia.");
  }
  if (temPix) fatos.push("Menciona Pix na página");
  if (/<input[^>]+type=["']password["']/i.test(html)) {
    fatos.push("Página tem campo de senha (login/cadastro)");
  }

  const promessas = [
    /ganho garantido|lucro garantido|retorno garantido|renda garantida/,
    /sem risco|risco zero|100% garantido/,
    /dobre (seu|o) dinheiro|triplique/,
    /\d+\s?%\s*(ao|por)\s*(dia|mes|semana)/,
    /fique rico|enriqueca|milionario/,
    /investimento (seguro|garantido)/,
  ];
  if (promessas.some((r) => r.test(t))) {
    add("promessa_ganho", "Promessa de ganho/rendimento", 25,
      "A página promete ganho, retorno ou enriquecimento — promessa que " +
      "nenhuma operação legítima pode garantir.");
  }
  if (/so hoje|ultimas vagas|oferta expira|tempo limitado|corra|nao perca|vagas limitadas|encerra em/.test(t)) {
    add("urgencia", "Pressão de urgência", 10,
      "Linguagem de urgência/escassez para forçar decisão sem pensar.");
  }
  if (/depoimentos?|testemunhos?|o que dizem|clientes satisfeitos/.test(t) && comercial) {
    add("depoimentos", "Depoimentos como prova social", 5,
      "Depoimentos exibidos sem forma de conferir se são reais.");
  }
  if (temPix && promessas.some((r) => r.test(t))) {
    add("pix_promessa", "Pix combinado com promessa de ganho", 12,
      "Pagamento instantâneo e irreversível pedido junto de promessa de retorno.");
  }

  const temCnpj = /\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b/.test(texto) ||
    /\bcnpj\b/.test(t);
  const temContato = /[\w.+-]+@[\w-]+\.[\w.]+/.test(texto) ||
    /wa\.me\/|api\.whatsapp\.com|whatsapp/.test(semAcento(html)) ||
    /\(\d{2}\)\s?\d{4,5}-\d{4}/.test(texto);
  const temTermos = /termos de uso|termos e condicoes|politica de privacidade|politica de reembolso/.test(t);
  const temEndereco = /\bcep\b|\brua\b|\bavenida\b|\bendereco\b/.test(t);
  const temPrivacidade = /politica de privacidade|privacidade/.test(t);
  const temReembolso = /reembolso|devolucao|estorno/.test(t);
  const temCancelamento =
    /cancelamento|cancelar (assinatura|plano|conta|servico)/.test(t);
  const licencaDeclarada =
    /\blicenca\b|licenciado|autorizado pel[ao]|regulamentado|\boutorga\b/
      .test(t);
  const razaoSocialDeclarada = /razao social/.test(t) ||
    /\b(LTDA|EIRELI|S\.A\.)\b/.test(texto);
  // Só presença/ausência: valor de CNPJ e nome da razão social nunca saem.
  const transparencia = {
    cnpj_presente: temCnpj,
    contato: temContato,
    endereco: temEndereco,
    termos: temTermos,
    privacidade: temPrivacidade,
    reembolso: temReembolso,
    cancelamento: temCancelamento,
    licenca_declarada: licencaDeclarada,
    licenca_declarada_trecho: licencaDeclarada
      ? "A página declara possuir licença/autorização. Declaração na " +
        "página não é verificação em fonte oficial."
      : null,
    razao_social_declarada: razaoSocialDeclarada,
  };
  if (temReembolso || temCancelamento) {
    positivos.push("Menciona reembolso/cancelamento na página");
  }
  if (licencaDeclarada) {
    add("licenca_declarada_nao_verificada",
      "Licença declarada, não verificada", 8,
      "A página declara licença/autorização, mas isso não foi " +
      "conferido em fonte oficial do regulador.");
  }
  if (comercial && !temReembolso && !temCancelamento) {
    add("sem_reembolso_cancelamento",
      "Sem política de reembolso/cancelamento visível", 5,
      "Página comercial sem menção a reembolso, devolução ou cancelamento.");
  }
  if (temCnpj) positivos.push("Exibe CNPJ ou menção a CNPJ (conferir se é da própria empresa)");
  if (temContato) positivos.push("Exibe canal de contato público");
  if (temTermos) positivos.push("Linka termos/privacidade");
  if (comercial && !temCnpj) {
    add("sem_cnpj", "Vende sem exibir CNPJ", 12,
      "Página comercial sem CNPJ visível: difícil identificar o responsável.");
  }
  if (comercial && !temContato) {
    add("sem_contato", "Sem canal de contato visível", 8,
      "Nenhum e-mail, telefone ou WhatsApp público encontrado na página.");
  }
  if (comercial && !temTermos) {
    add("sem_termos", "Sem termos/privacidade visíveis", 6,
      "Nenhum link de termos de uso ou política de privacidade na página.");
  }
  if (comercial && !temEndereco) {
    fatos.push("Nenhum endereço físico identificado na página");
  }

  // Domínio: idade, formato, TLD
  const rdap = ctx.rdap;
  if (rdap?.idade_dias !== null && rdap?.idade_dias !== undefined) {
    fatos.push("Domínio registrado há " + rdap.idade_dias + " dia(s)" +
      (rdap.registrador ? " via " + rdap.registrador : ""));
    if (rdap.idade_dias < 30) {
      add("dominio_novo", "Domínio recém-registrado", 20,
        "Menos de 30 dias de registro — golpes trocam de domínio com frequência.");
    } else if (rdap.idade_dias < 180) {
      add("dominio_jovem", "Domínio com menos de 6 meses", 10,
        "Registro recente pede cautela redobrada antes de pagar.");
    } else if (rdap.idade_dias > 1095) {
      positivos.push("Domínio com mais de 3 anos de registro");
    }
    if (rdap.expira_em) {
      const diasExpira = Math.floor((Date.parse(rdap.expira_em) - Date.now()) / 86400000);
      if (diasExpira >= 0 && diasExpira < 90) {
        add("dominio_expirando", "Domínio perto de expirar", 5,
          "Expira em " + diasExpira + " dia(s): operação pode sumir sem renovar.");
      }
    }
  } else {
    fatos.push("Não foi possível confirmar idade/registrador via RDAP público");
    if (comercial) {
      add("rdap_ausente", "Registro do domínio não confirmado", 6,
        "RDAP público não retornou dados do domínio.");
    }
  }
  const apex = apexDominio(host);
  const rotuloPrincipal = apex.split(".")[0];
  if (host.includes("xn--")) {
    add("punycode", "Domínio em punycode (xn--)", 8,
      "Pode imitar visualmente o nome de uma marca conhecida.");
  }
  if ((rotuloPrincipal.match(/-/g) || []).length >= 2 ||
      (rotuloPrincipal.match(/\d/g) || []).length >= 4) {
    add("dominio_suspeito", "Nome de domínio com muitos hífens/números", 6,
      "Padrão frequente em domínios descartáveis: " + apex);
  }
  const tld = host.split(".").pop();
  if (["xyz", "top", "click", "buzz", "icu", "sbs", "cfd", "rest", "quest"].includes(tld)) {
    add("tld_risco", "Extensão de domínio muito usada em golpes", 6,
      "TLD ." + tld + " aparece com frequência em páginas fraudulentas (heurística).");
  }
  if (host.split(".").length >= 4) {
    add("muitos_subdominios", "Muitos subdomínios", 4,
      "Endereço com vários níveis pode esconder o domínio real: " + host);
  }

  // Infraestrutura pública
  if (ctx.dns.mx?.length) fatos.push("Tem MX (e-mail próprio): " + ctx.dns.mx.slice(0, 3).join(", "));
  if (comercial && ctx.dns.mx !== null && !ctx.dns.mx?.length) {
    add("sem_mx", "Domínio sem e-mail próprio (sem MX)", 4,
      "Empresa que vende online normalmente tem e-mail no próprio domínio.");
  }
  fatos.push(ctx.robots
    ? "robots.txt presente" : "robots.txt ausente ou inacessível");
  fatos.push(ctx.securityTxt
    ? "security.txt presente" : "security.txt ausente");

  // Dados sensíveis expostos: só tipo e quantidade, nunca o valor
  const sensiveis = [];
  const conta = (regex) => (html.match(regex) || []).length;
  const nEmail = conta(/[\w.+-]+@[\w-]+\.[\w.]+/g);
  if (nEmail) sensiveis.push({ tipo: "e-mail", quantidade: nEmail, local: "corpo da página" });
  const nCpf = conta(/\b\d{3}\.\d{3}\.\d{3}-\d{2}\b/g);
  if (nCpf) sensiveis.push({ tipo: "CPF (formato)", quantidade: nCpf, local: "corpo da página" });
  const nChave = conta(/\b(sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,})/g);
  if (nChave) {
    sensiveis.push({ tipo: "possível chave de API", quantidade: nChave, local: "corpo da página" });
    add("chave_exposta", "Possível chave de API exposta na página", 15,
      "Padrão de chave encontrado no HTML público (valor não coletado).");
  }

  // Links externos
  const hrefs = [...html.matchAll(/href=["']([^"']+)["']/gi)].map((m) => m[1]);
  const externos = new Set();
  for (const href of hrefs) {
    try {
      const u = new URL(href, ctx.urlFinal);
      if (u.hostname && u.hostname !== host) externos.add(u.hostname);
    } catch { /* ignora */ }
  }
  if (externos.size) {
    fatos.push("Linka para " + externos.size + " domínio(s) externo(s): " +
      [...externos].slice(0, 8).join(", "));
  }

  const score = Math.min(100,
    indicadores.reduce((soma, i) => soma + i.pontos, 0));
  return {
    titulo, score, nivel: nivelDoScore(score), indicadores, fatos,
    positivos, tecnologias, sensiveis,
    comercial, tem_pix: temPix, tem_cadastro: temCadastro,
    cabecalhos, cookies, formularios, transparencia,
    externos: [...externos].slice(0, 30),
    cabecalhos_seguranca: { presentes, ausentes },
  };
}

// ---------- Rotas ----------

const MSG_BLOQUEIO =
  "Este link foi bloqueado: a Cyber Hunter não acessa, analisa nem " +
  "armazena links de jogos de azar/apostas. Cole o link de uma " +
  "plataforma suspeita de outro tipo de fraude contra consumidores.";

async function investigar(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const body = await req.json().catch(() => ({}));
  const url = normalizarUrl(body?.url);
  if (!url) {
    return json({
      error: "url_invalida",
      message: "Cole um link válido, por exemplo https://site-suspeito.com/pagina",
    }, 400);
  }
  // Bloqueio de categoria antes de qualquer requisição; URL não é gravada.
  if (categoriaBloqueada(url)) {
    const hash = await sha256Hex(new TextEncoder().encode(url.toString()));
    console.log("cyber-hunter bloqueio categoria jogos_azar hash=" + hash);
    return json({ error: "categoria_bloqueada", message: MSG_BLOQUEIO }, 422);
  }
  if (!saltoPermitido(url)) {
    return json({
      error: "alvo_nao_permitido",
      message: "Este endereço não pode ser investigado (rede interna, " +
        "porta não padrão ou formato não permitido).",
    }, 422);
  }

  const coletadoEm = new Date().toISOString();
  const cacheDns = new Map();
  const pagina = await fetchPassivo(url, cacheDns, 512 * 1024);
  if (pagina.erro) {
    if (pagina.erro === "categoria_bloqueada") {
      return json({ error: pagina.erro, message: MSG_BLOQUEIO }, 422);
    }
    const mensagens = {
      alvo_interno_bloqueado: "O domínio resolve para rede interna e foi bloqueado por segurança.",
      dns_indisponivel: "Não consegui consultar o DNS público agora. Tente de novo em instantes.",
      dominio_nao_resolve: "Este domínio não resolve no DNS público (pode não existir ou já ter caído).",
      alvo_inacessivel: "Não consegui acessar a página (tempo esgotado ou conexão recusada). O site pode estar fora do ar.",
      alvo_nao_permitido: "Um redirecionamento apontou para endereço não permitido e foi bloqueado.",
    };
    return json({
      error: pagina.erro,
      message: mensagens[pagina.erro] ||
        "A investigação passiva não conseguiu coletar a página agora.",
    }, pagina.statusHttp || 502);
  }

  const hostFinal = pagina.urlFinal.hostname.toLowerCase();
  const apex = apexDominio(hostFinal);
  const origem = pagina.urlFinal.origin;
  const [dnsA, dnsAaaa, dnsMx, dnsNs, dnsTxt, rdap, robots, securityTxt] =
    await Promise.all([
      doh(hostFinal, "A"), doh(hostFinal, "AAAA"),
      doh(apex, "MX"), doh(apex, "NS"), doh(apex, "TXT"),
      rdapDominio(apex),
      fetchPassivo(new URL("/robots.txt", origem), cacheDns, 64 * 1024)
        .then((r) => !r.erro && r.status === 200).catch(() => false),
      fetchPassivo(new URL("/.well-known/security.txt", origem), cacheDns, 64 * 1024)
        .then((r) => !r.erro && r.status === 200).catch(() => false),
    ]);

  const html = new TextDecoder("utf-8", { fatal: false }).decode(pagina.bytes);
  const evidenceHash = await sha256Hex(pagina.bytes);
  const analise = analisar({
    html, headers: pagina.headers, urlFinal: pagina.urlFinal,
    status: pagina.status, redirects: pagina.redirects,
    setCookies: pagina.setCookies,
    dns: { a: dnsA, aaaa: dnsAaaa, mx: dnsMx, ns: dnsNs, txt: dnsTxt },
    rdap, robots, securityTxt,
  });

  const resultado = {
    url_solicitada: url.toString(),
    url_final: pagina.urlFinal.toString(),
    dominio: hostFinal,
    dominio_registravel: apex,
    status_http: pagina.status,
    redirects: pagina.redirects,
    titulo: analise.titulo,
    score: analise.score,
    nivel: analise.nivel,
    indicadores: analise.indicadores,
    fatos: analise.fatos,
    sinais_positivos: analise.positivos,
    tecnologias: analise.tecnologias,
    dados_sensiveis: analise.sensiveis,
    cabecalhos_seguranca: analise.cabecalhos_seguranca,
    servidor: pagina.headers["server"] || null,
    tipo_conteudo: pagina.headers["content-type"] || null,
    dns: {
      a: dnsA || [], aaaa: dnsAaaa || [], mx: dnsMx || [],
      ns: dnsNs || [], txt: (dnsTxt || []).slice(0, 10),
    },
    rdap,
    robots_txt: robots,
    security_txt: securityTxt,
    evidencia: {
      sha256_corpo: evidenceHash,
      bytes_coletados: pagina.bytes.length,
      corpo_truncado: pagina.truncado,
      coletado_em_utc: coletadoEm,
      metodo: "GET passivo sem login/cookies, UA identificado",
    },
    aviso: "Score heurístico de triagem a partir de informação pública. " +
      "Não é prova de fraude nem garantia de segurança. Fato = observado " +
      "na coleta; suspeita = padrão que pede verificação humana.",
  };

  const { data, error } = await auth.svc
    .from("cyber_hunter_investigations")
    .insert({
      url: url.toString(),
      domain: hostFinal,
      score: analise.score,
      nivel: analise.nivel,
      resultado,
      evidence_hash: evidenceHash,
      created_by: auth.userId,
    })
    .select("id, created_at")
    .single();
  if (error) {
    console.error("cyber-hunter insert falhou", error.message);
    return json({
      ok: true, salvo: false, resultado,
      message: "Investigação concluída, mas não consegui salvar no histórico.",
    });
  }
  return json({
    ok: true, salvo: true, id: data.id, created_at: data.created_at,
    resultado,
  });
}


// ---------- DEEP INTELLIGENCE 2.0 ----------
// Módulos A-F sobre a mesma coleta passiva. Erro de módulo vira estado
// honesto (nao_confirmado/indisponivel/nao_configurado), nunca derruba
// a investigação nem é simulado. Sem módulo de cassino: o Módulo D' é
// Transparência genérica e a regra dura de bloqueio segue valendo
// antes de qualquer requisição (inclusive subdomínios de CT e nós).

async function lerJsonLimitado(resp, teto) {
  const { bytes } = await lerCorpoLimitado(resp, teto || 1024 * 1024);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
  } catch {
    return null;
  }
}

// Módulo A: transparência de certificados (crt.sh, público).
async function consultarCrtSh(apex) {
  const vazio = {
    estado: "nao_confirmado", total_certificados: null,
    total_subdominios: null, subdominios: [], emissores: [],
    primeira_emissao: null, ultima_emissao: null,
    detalhe: "Não foi possível confirmar certificados públicos agora.",
  };
  try {
    const resp = await fetchComTimeout(
      "https://crt.sh/?q=%25." + encodeURIComponent(apex) + "&output=json",
      { headers: { "Accept": "application/json", "User-Agent": UA } },
      8000,
    );
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { ...vazio, detalhe: "crt.sh respondeu HTTP " + resp.status + "." };
    }
    const dados = await lerJsonLimitado(resp, 4 * 1024 * 1024);
    if (!Array.isArray(dados)) return vazio;
    const subdominios = new Set();
    const emissores = new Set();
    let primeira = null, ultima = null;
    for (const cert of dados) {
      if (cert?.issuer_name) {
        emissores.add(String(cert.issuer_name).slice(0, 160));
      }
      const nb = cert?.not_before ? String(cert.not_before) : null;
      if (nb) {
        if (!primeira || nb < primeira) primeira = nb;
        if (!ultima || nb > ultima) ultima = nb;
      }
      for (const nomeBruto of String(cert?.name_value || "").split("\n")) {
        const nome = nomeBruto.trim().toLowerCase()
          .replace(/^\*\./, "").replace(/\.$/, "");
        if (!nome || (nome !== apex && !nome.endsWith("." + apex))) continue;
        const u = normalizarUrl("https://" + nome);
        if (!u || categoriaBloqueada(u)) continue;
        subdominios.add(nome);
      }
    }
    const lista = [...subdominios].sort();
    return {
      estado: "confirmado",
      total_certificados: dados.length,
      total_subdominios: lista.length,
      subdominios: lista.slice(0, 60),
      emissores: [...emissores].slice(0, 10),
      primeira_emissao: primeira,
      ultima_emissao: ultima,
      detalhe: lista.length > 60
        ? "Subdomínios limitados aos primeiros 60 de " + lista.length + "."
        : "Certificados públicos consultados via crt.sh.",
    };
  } catch {
    return vazio;
  }
}

// Módulo A: hospedagem pelo RDAP do primeiro IP público.
async function rdapIp(ip) {
  if (!ip || ipPrivado(ip)) {
    return { estado: "nao_confirmado", ip: ip || null,
      detalhe: "Sem IP público para consultar hospedagem." };
  }
  try {
    const resp = await fetchComTimeout(
      "https://rdap.org/ip/" + encodeURIComponent(ip),
      { headers: { "Accept": "application/rdap+json", "User-Agent": UA } },
      6000,
    );
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { estado: "nao_confirmado", ip,
        detalhe: "RDAP do IP respondeu HTTP " + resp.status + "." };
    }
    const d = await lerJsonLimitado(resp, 512 * 1024);
    if (!d) return { estado: "nao_confirmado", ip,
      detalhe: "RDAP do IP sem dados utilizáveis." };
    return {
      estado: "confirmado", ip,
      rede_nome: d.name ? String(d.name).slice(0, 120) : null,
      handle: d.handle ? String(d.handle).slice(0, 120) : null,
      pais: d.country ? String(d.country).slice(0, 8) : null,
      tipo: d.type ? String(d.type).slice(0, 60) : null,
      detalhe: "Rede identificada pelo RDAP público do IP (não prova quem opera o site).",
    };
  } catch {
    return { estado: "nao_confirmado", ip,
      detalhe: "Consulta RDAP do IP indisponível agora." };
  }
}

// Módulo C: fontes públicas de reputação, estado honesto por fonte.
async function fonteUrlhaus(host) {
  const nome = "URLhaus (abuse.ch)";
  try {
    const chaveUrlhaus = Deno.env.get("URLHAUS_AUTH_KEY");
    const headers = { "User-Agent": UA };
    if (chaveUrlhaus) headers["Auth-Key"] = chaveUrlhaus;
    const resp = await fetchComTimeout(
      "https://urlhaus-api.abuse.ch/v1/host/",
      { method: "POST", headers, body: new URLSearchParams({ host }) },
      6000,
    );
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { nome, estado: chaveUrlhaus ? "indisponivel" : "nao_configurado",
        detalhe: "URLhaus respondeu HTTP " + resp.status +
          (chaveUrlhaus ? "." : " — a API agora exige Auth-Key gratuita " +
            "(URLHAUS_AUTH_KEY) no servidor; consulta não concluída.") };
    }
    return { nome, ...interpretarUrlhaus(await lerJsonLimitado(resp)) };
  } catch {
    return { nome, estado: "indisponivel",
      detalhe: "URLhaus indisponível agora (rede/tempo esgotado)." };
  }
}

async function fontePhishtank(urlFinal) {
  const nome = "PhishTank";
  try {
    const chavePhishtank = Deno.env.get("PHISHTANK_APP_KEY");
    const corpo = { url: urlFinal, format: "json" };
    if (chavePhishtank) corpo.app_key = chavePhishtank;
    const resp = await fetchComTimeout(
      "https://checkurl.phishtank.com/checkurl/",
      { method: "POST", headers: { "User-Agent": UA },
        body: new URLSearchParams(corpo) },
      6000,
    );
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { nome, estado: chavePhishtank ? "indisponivel" : "nao_configurado",
        detalhe: "PhishTank respondeu HTTP " + resp.status +
          (chavePhishtank ? "." : " — a API exige app key gratuita " +
            "(PHISHTANK_APP_KEY) no servidor; consulta não concluída.") };
    }
    return { nome, ...interpretarPhishtank(await lerJsonLimitado(resp)) };
  } catch {
    return { nome, estado: "indisponivel",
      detalhe: "PhishTank indisponível agora (rede/tempo esgotado)." };
  }
}

async function fonteSafeBrowsing(urlFinal) {
  const nome = "Google Safe Browsing";
  const chave = Deno.env.get("GOOGLE_SAFE_BROWSING_API_KEY");
  if (!chave) {
    return { nome, estado: "nao_configurado",
      detalhe: "GOOGLE_SAFE_BROWSING_API_KEY não configurada no servidor; consulta não realizada." };
  }
  try {
    const resp = await fetchComTimeout(
      "https://safebrowsing.googleapis.com/v4/threatMatches:find?key=" +
        encodeURIComponent(chave),
      { method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": UA },
        body: JSON.stringify({
          client: { clientId: "cyber-hunter", clientVersion: "deep-2.0" },
          threatInfo: {
            threatTypes: ["MALWARE", "SOCIAL_ENGINEERING",
              "UNWANTED_SOFTWARE", "POTENTIALLY_HARMFUL_APPLICATION"],
            platformTypes: ["ANY_PLATFORM"],
            threatEntryTypes: ["URL"],
            threatEntries: [{ url: urlFinal }],
          },
        }) },
      6000,
    );
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { nome, estado: "indisponivel",
        detalhe: "Safe Browsing respondeu HTTP " + resp.status + "." };
    }
    return { nome, ...interpretarSafeBrowsing(await lerJsonLimitado(resp)) };
  } catch {
    return { nome, estado: "indisponivel",
      detalhe: "Safe Browsing indisponível agora (rede/tempo esgotado)." };
  }
}

async function fonteVirusTotal(apex) {
  const nome = "VirusTotal";
  const chave = Deno.env.get("VIRUSTOTAL_API_KEY");
  if (!chave) {
    return { nome, estado: "nao_configurado",
      detalhe: "VIRUSTOTAL_API_KEY não configurada no servidor; consulta não realizada." };
  }
  try {
    const resp = await fetchComTimeout(
      "https://www.virustotal.com/api/v3/domains/" + encodeURIComponent(apex),
      { headers: { "x-apikey": chave, "Accept": "application/json",
          "User-Agent": UA } },
      6000,
    );
    if (resp.status === 404) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { nome, estado: "indisponivel",
        detalhe: "Domínio sem registro no VirusTotal." };
    }
    if (!resp.ok) {
      try { await resp.body?.cancel(); } catch { /* ignora */ }
      return { nome, estado: "indisponivel",
        detalhe: "VirusTotal respondeu HTTP " + resp.status + "." };
    }
    return { nome, ...interpretarVirusTotal(await lerJsonLimitado(resp)) };
  } catch {
    return { nome, estado: "indisponivel",
      detalhe: "VirusTotal indisponível agora (rede/tempo esgotado)." };
  }
}

function normalizarDominioEntrada(entrada) {
  if (typeof entrada !== "string") return null;
  const s = entrada.trim().toLowerCase().slice(0, 300);
  if (!s || /\s/.test(s)) return null;
  if (s.includes("://") || s.includes("/")) {
    const u = normalizarUrl(s);
    return u ? u.hostname.toLowerCase().replace(/\.$/, "") : null;
  }
  const host = s.replace(/\.$/, "");
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
    .test(host)) return null;
  return host;
}

async function investigarDeep(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const body = await req.json().catch(() => ({}));
  const url = normalizarUrl(body?.url);
  if (!url) {
    return json({
      error: "url_invalida",
      message: "Cole um link válido, por exemplo https://site-suspeito.com/pagina",
    }, 400);
  }
  if (categoriaBloqueada(url)) {
    const hash = await sha256Hex(new TextEncoder().encode(url.toString()));
    console.log("cyber-hunter bloqueio categoria jogos_azar hash=" + hash);
    return json({ error: "categoria_bloqueada", message: MSG_BLOQUEIO }, 422);
  }
  if (!saltoPermitido(url)) {
    return json({
      error: "alvo_nao_permitido",
      message: "Este endereço não pode ser investigado (rede interna, " +
        "porta não padrão ou formato não permitido).",
    }, 422);
  }

  // Rate-limit: 20 investigações (qualquer tipo) por admin por hora.
  try {
    const desde = new Date(Date.now() - 3600000).toISOString();
    const { count, error } = await auth.svc
      .from("cyber_hunter_investigations")
      .select("id", { count: "exact", head: true })
      .eq("created_by", auth.userId)
      .gte("created_at", desde);
    if (!error && typeof count === "number" && count >= 20) {
      return json({
        error: "limite_excedido",
        message: "Limite de 20 investigações por hora atingido. " +
          "Aguarde um pouco e tente de novo.",
      }, 429);
    }
    if (error) console.error("cyber-hunter rate-limit falhou", error.message);
  } catch (err) {
    console.error("cyber-hunter rate-limit erro", err);
  }

  const coletadoEm = new Date().toISOString();
  const cacheDns = new Map();
  const pagina = await fetchPassivo(url, cacheDns, 512 * 1024);
  if (pagina.erro) {
    if (pagina.erro === "categoria_bloqueada") {
      return json({ error: pagina.erro, message: MSG_BLOQUEIO }, 422);
    }
    const mensagens = {
      alvo_interno_bloqueado: "O domínio resolve para rede interna e foi bloqueado por segurança.",
      dns_indisponivel: "Não consegui consultar o DNS público agora. Tente de novo em instantes.",
      dominio_nao_resolve: "Este domínio não resolve no DNS público (pode não existir ou já ter caído).",
      alvo_inacessivel: "Não consegui acessar a página (tempo esgotado ou conexão recusada). O site pode estar fora do ar.",
      alvo_nao_permitido: "Um redirecionamento apontou para endereço não permitido e foi bloqueado.",
    };
    return json({
      error: pagina.erro,
      message: mensagens[pagina.erro] ||
        "A investigação passiva não conseguiu coletar a página agora.",
    }, pagina.statusHttp || 502);
  }

  const hostFinal = pagina.urlFinal.hostname.toLowerCase();
  const apex = apexDominio(hostFinal);
  const origem = pagina.urlFinal.origin;
  const urlFinal = pagina.urlFinal.toString();

  const [dnsA, dnsAaaa, dnsMx, dnsNs, dnsTxt, dnsCname, dnsSoa, rdap,
    robots, securityTxt, ct, fonteU, fonteP, fonteS, fonteV] =
    await Promise.all([
      doh(hostFinal, "A"), doh(hostFinal, "AAAA"),
      doh(apex, "MX"), doh(apex, "NS"), doh(apex, "TXT"),
      doh(hostFinal, "CNAME"), doh(apex, "SOA"),
      rdapDominio(apex),
      fetchPassivo(new URL("/robots.txt", origem), cacheDns, 64 * 1024)
        .then((r) => !r.erro && r.status === 200).catch(() => false),
      fetchPassivo(new URL("/.well-known/security.txt", origem), cacheDns, 64 * 1024)
        .then((r) => !r.erro && r.status === 200).catch(() => false),
      consultarCrtSh(apex),
      fonteUrlhaus(hostFinal),
      fontePhishtank(urlFinal),
      fonteSafeBrowsing(urlFinal),
      fonteVirusTotal(apex),
    ]);
  const fontes = [fonteU, fonteP, fonteS, fonteV];
  const primeiroIp = (dnsA || []).find((ip) => !ipPrivado(ip)) ||
    (dnsAaaa || []).find((ip) => !ipPrivado(ip)) || null;
  const hospedagem = await rdapIp(primeiroIp);

  // Reclamações registradas e investigação anterior (base interna).
  let reclamacoes = [];
  try {
    const { data } = await auth.svc
      .from("cyber_hunter_complaints")
      .select("id, domain, fonte, url_fonte, data_ocorrencia, resumo, classificacao, created_at")
      .in("domain", [...new Set([hostFinal, apex])])
      .order("created_at", { ascending: false })
      .limit(50);
    reclamacoes = data || [];
  } catch (err) {
    console.error("cyber-hunter reclamacoes falhou", err);
  }
  let anterior = null;
  try {
    const { data } = await auth.svc
      .from("cyber_hunter_investigations")
      .select("id, domain, score, nivel, tipo, resultado, created_at")
      .eq("domain", hostFinal)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    anterior = data || null;
  } catch (err) {
    console.error("cyber-hunter anterior falhou", err);
  }

  const html = new TextDecoder("utf-8", { fatal: false }).decode(pagina.bytes);
  const evidenceHash = await sha256Hex(pagina.bytes);
  const analise = analisar({
    html, headers: pagina.headers, urlFinal: pagina.urlFinal,
    status: pagina.status, redirects: pagina.redirects,
    setCookies: pagina.setCookies,
    dns: { a: dnsA, aaaa: dnsAaaa, mx: dnsMx, ns: dnsNs, txt: dnsTxt },
    rdap, robots, securityTxt,
  });
  const indicadores = [...analise.indicadores];
  const addInd = (id, titulo, pontos, detalhe) =>
    indicadores.push({ id, titulo, pontos, detalhe });

  // Módulo C: reputação, falsificação, login em domínio novo, reclamações.
  const fontesAlerta = fontes.filter((f) => f.estado === "alerta");
  const fontesSuspeita = fontes.filter((f) => f.estado === "suspeita");
  if (fontesAlerta.length) {
    addInd("alerta_reputacao", "Alerta em fonte pública de reputação", 40,
      fontesAlerta.map((f) => f.nome + ": " + f.detalhe).join(" "));
  } else if (fontesSuspeita.length) {
    addInd("suspeita_reputacao", "Suspeita em fonte pública de reputação", 15,
      fontesSuspeita.map((f) => f.nome + ": " + f.detalhe).join(" "));
  }
  const falsificacao = detectarFalsificacao(hostFinal, apex);
  const porTipo = (tipo) => falsificacao.filter((f) => f.tipo === tipo);
  if (porTipo("marca_em_subdominio").length) {
    addInd("falsificacao_marca", "Marca conhecida em subdomínio alheio", 20,
      porTipo("marca_em_subdominio").map((f) => f.detalhe).join(" "));
  }
  if (porTipo("homografo").length) {
    addInd("homografo_marca", "Nome imita marca (homógrafo)", 20,
      porTipo("homografo").map((f) => f.detalhe).join(" "));
  }
  if (porTipo("marca_no_dominio").length) {
    addInd("falsificacao_marca", "Marca conhecida dentro do domínio", 12,
      porTipo("marca_no_dominio").map((f) => f.detalhe).join(" "));
  }
  if ((analise.formularios.tem_senha || analise.tem_cadastro) &&
      rdap?.idade_dias !== null && rdap?.idade_dias !== undefined &&
      rdap.idade_dias < 180) {
    addInd("login_dominio_novo", "Login/cadastro em domínio novo", 12,
      "Página pede login/cadastro e o domínio tem " + rdap.idade_dias +
      " dia(s) de registro.");
  }
  const reclFato = reclamacoes.filter((r) => r.classificacao === "fato").length;
  const reclSuspeita = reclamacoes
    .filter((r) => r.classificacao === "suspeita").length;
  if (reclFato || reclSuspeita) {
    // Ajuste documentado: fato +15 (teto 30), suspeita +7 (teto 14),
    // indicador total com teto de 40 no subscore de reputação.
    const pontos = Math.min(40,
      Math.min(30, reclFato * 15) + Math.min(14, reclSuspeita * 7));
    addInd("reclamacoes_registradas", "Reclamações registradas do domínio",
      pontos,
      reclFato + " reclamação(ões) classificada(s) como fato e " +
      reclSuspeita + " como suspeita na base interna.");
  }

  // Subscores por bucket + score geral ponderado.
  const subscores = {
    seguranca_tecnica: 0, transparencia_empresarial: 0,
    reputacao_publica: 0, regularidade_regulatoria: 0, risco_fraude: 0,
  };
  for (const ind of indicadores) {
    subscores[bucketIndicador(ind.id)] += Number(ind.pontos) || 0;
  }
  for (const chave of Object.keys(subscores)) {
    subscores[chave] = limitarScore(subscores[chave]);
  }
  const score = scoreGeralPonderado(subscores);
  const faixa = faixaRisco(score);
  const achados = construirAchados(indicadores,
    { cabecalhos: analise.cabecalhos }, { url: urlFinal });
  const contadores = contadoresGravidade(achados);

  // Mudanças desde a investigação anterior do mesmo domínio.
  const mudancas = [];
  if (!anterior) {
    mudancas.push("Sem investigação anterior deste domínio para comparar.");
  } else {
    const ant = anterior.resultado || {};
    const comparar = (rotulo, antes, agora) => {
      const a = [...new Set(antes || [])].sort().join(", ");
      const b = [...new Set(agora || [])].sort().join(", ");
      if (a !== b) {
        mudancas.push(rotulo + " mudou: antes [" + (a || "nenhum") +
          "], agora [" + (b || "nenhum") + "].");
      }
    };
    comparar("IPs (A)", ant.dns?.a, dnsA || []);
    comparar("Nameservers (NS)", ant.dns?.ns, dnsNs || []);
    const cabAntes = ant.cabecalhos
      ? ant.cabecalhos.filter((c) => c.presente).map((c) => c.nome)
      : (ant.cabecalhos_seguranca?.presentes || []);
    comparar("Cabeçalhos de segurança presentes", cabAntes,
      analise.cabecalhos_seguranca.presentes);
    if (typeof anterior.score === "number" && anterior.score !== score) {
      mudancas.push("Score mudou de " + anterior.score + " para " +
        score + " (metodologia pode diferir entre tipos).");
    }
    if (!mudancas.length) {
      mudancas.push("Sem mudanças detectadas desde a investigação " +
        "anterior de " + String(anterior.created_at || "").slice(0, 10) + ".");
    }
  }

  // Módulo E: relacionamentos (nós bloqueados já filtrados na função).
  const rede = construirRelacionamentos({
    dominio: hostFinal,
    subdominios: ct.subdominios,
    redirects: pagina.redirects,
    nameservers: dnsNs || [],
    mx: dnsMx || [],
    externos: analise.externos,
  });

  const naoVerificados = [];
  for (const f of fontes) {
    if (f.estado === "nao_configurado" || f.estado === "indisponivel") {
      naoVerificados.push(f.nome + ": " + f.detalhe);
    }
  }
  if (ct.estado !== "confirmado") {
    naoVerificados.push("Certificados/subdomínios (crt.sh): " + ct.detalhe);
  }
  if (hospedagem.estado !== "confirmado") {
    naoVerificados.push("Hospedagem (RDAP do IP): " + hospedagem.detalhe);
  }
  if (analise.transparencia.licenca_declarada) {
    naoVerificados.push("Licença declarada na página não foi conferida " +
      "em fonte oficial do regulador.");
  }
  naoVerificados.push("Reclamações externas não são coletadas " +
    "automaticamente; use os links de consulta manual.");
  naoVerificados.push("Reverse IP indisponível nesta versão " +
    "(sem fonte pública confiável configurada).");

  const suspeitas = indicadores
    .map((i) => i.titulo + " — " + i.detalhe);

  // Módulo F: evidências por descoberta relevante.
  const evidenciasBrutas = [];
  const addEv = (categoria, titulo, observacao, fonte, metodo,
    confianca, classificacao, gravidade) => evidenciasBrutas.push({
      categoria, titulo, observacao, fonte, metodo,
      confianca, classificacao, gravidade,
    });
  addEv("pagina", "Página coletada (hash do corpo)",
    "HTTP " + pagina.status + " em " + urlFinal + "; SHA-256 " +
    evidenceHash + "; " + pagina.bytes.length + " bytes" +
    (pagina.truncado ? " (corpo truncado no teto de coleta)" : "") + ".",
    "coleta passiva", "GET sem login/cookies, UA identificado",
    "alta", "fato", "informativa");
  addEv("dominio", "Registro do domínio (RDAP)",
    rdap
      ? "Registrado há " + (rdap.idade_dias ?? "?") + " dia(s)" +
        (rdap.registrador ? " via " + rdap.registrador : "") +
        (rdap.expira_em ? "; expira em " + String(rdap.expira_em).slice(0, 10) : "") + "."
      : "RDAP público não retornou dados do domínio.",
    "RDAP público (rdap.org)", "consulta RDAP do domínio registrável",
    rdap ? "alta" : "baixa", rdap ? "fato" : "nao_verificado",
    rdap && rdap.idade_dias !== null && rdap.idade_dias < 30
      ? "media" : "informativa");
  addEv("dns", "Registros DNS públicos",
    "A: " + ((dnsA || []).join(", ") || "nenhum") + "; MX: " +
    ((dnsMx || []).join(", ") || "nenhum") + "; NS: " +
    ((dnsNs || []).join(", ") || "nenhum") + ".",
    "DNS-over-HTTPS público", "consultas DoH A/AAAA/MX/NS/TXT/CNAME/SOA",
    "alta", "fato", "informativa");
  addEv("certificados", "Transparência de certificados (crt.sh)",
    ct.estado === "confirmado"
      ? ct.total_certificados + " certificado(s), " +
        ct.total_subdominios + " subdomínio(s) distinto(s) listado(s)."
      : ct.detalhe,
    "crt.sh", "consulta pública de certificados do domínio",
    ct.estado === "confirmado" ? "media" : "baixa",
    ct.estado === "confirmado" ? "fato" : "nao_verificado", "informativa");
  addEv("hospedagem", "Hospedagem (RDAP do IP)",
    hospedagem.estado === "confirmado"
      ? "IP " + hospedagem.ip + " na rede " +
        (hospedagem.rede_nome || hospedagem.handle || "?") +
        (hospedagem.pais ? " (" + hospedagem.pais + ")" : "") + "."
      : hospedagem.detalhe,
    "RDAP público (rdap.org)", "consulta RDAP do primeiro IP público",
    hospedagem.estado === "confirmado" ? "media" : "baixa",
    hospedagem.estado === "confirmado" ? "fato" : "nao_verificado",
    "informativa");
  addEv("seguranca", "Cabeçalhos de segurança e cookies",
    "Presentes: " +
    (analise.cabecalhos_seguranca.presentes.join(", ") || "nenhum") +
    "; ausentes: " +
    (analise.cabecalhos_seguranca.ausentes.join(", ") || "nenhum") +
    "; cookies: " + (analise.cookies.presente
      ? analise.cookies.nomes.join(", ") + " (só nomes/flags)"
      : "nenhum na primeira visita") + ".",
    "resposta HTTP coletada", "leitura de cabeçalhos da resposta",
    "alta", "fato",
    analise.cabecalhos_seguranca.ausentes.length >= 4 ? "media" : "baixa");
  for (const f of fontes) {
    addEv("reputacao", "Reputação: " + f.nome, f.detalhe,
      f.nome, "consulta pública passiva da fonte",
      f.estado === "alerta" ? "alta" : "media",
      f.estado === "alerta" ? "fato"
        : f.estado === "suspeita" ? "suspeita"
        : f.estado === "sem_alerta" ? "fato" : "nao_verificado",
      f.estado === "alerta" ? "alta"
        : f.estado === "suspeita" ? "media" : "informativa");
  }
  if (falsificacao.length) {
    addEv("reputacao", "Possível falsificação de marca",
      falsificacao.map((f) => f.detalhe).join(" "),
      "heurística Cyber Hunter", "comparação do host com marcas conhecidas",
      "media", "suspeita", "alta");
  }
  addEv("transparencia", "Transparência empresarial na página",
    "CNPJ presente: " + (analise.transparencia.cnpj_presente ? "sim" : "não") +
    "; contato: " + (analise.transparencia.contato ? "sim" : "não") +
    "; termos: " + (analise.transparencia.termos ? "sim" : "não") +
    "; reembolso/cancelamento: " +
    ((analise.transparencia.reembolso ||
      analise.transparencia.cancelamento) ? "sim" : "não") +
    "; licença declarada: " +
    (analise.transparencia.licenca_declarada ? "sim (não verificada)" : "não") +
    ". Valores de CNPJ/razão social não são coletados.",
    "página coletada", "leitura do texto público da página",
    "media", "fato",
    analise.comercial && !analise.transparencia.cnpj_presente
      ? "media" : "informativa");
  addEv("rede", "Relacionamentos observados",
    rede.nos.length + " nó(s) e " + rede.arestas.length +
    " relação(ões) pública(s). " + rede.aviso,
    "DNS/certificados/redirects/links",
    "construção de grafo a partir da coleta",
    "media", "fato", "informativa");
  addEv("reclamacoes", "Reclamações registradas na base interna",
    reclamacoes.length
      ? reclamacoes.length + " reclamação(ões) registrada(s) para o domínio."
      : "Nenhuma reclamação registrada na base interna para este domínio.",
    "base interna Cyber Hunter", "consulta às reclamações registradas",
    "media", reclamacoes.length ? "fato" : "nao_verificado",
    reclFato ? "alta" : reclSuspeita ? "media" : "informativa");
  addEv("historico", "Comparação com investigação anterior",
    mudancas.join(" "), "histórico Cyber Hunter",
    "comparação com a investigação anterior do domínio",
    "media", anterior ? "fato" : "nao_verificado", "informativa");

  const evidencias = [];
  for (const bruta of evidenciasBrutas) {
    const hash = await sha256Hex(new TextEncoder().encode(
      bruta.categoria + "|" + bruta.titulo + "|" + bruta.observacao +
      "|" + urlFinal));
    evidencias.push(normalizarEvidencia({
      ...bruta, evidence_hash: hash,
      url_investigada: urlFinal, coletado_em: coletadoEm,
    }));
  }

  const linksConsultaManual = [
    { nome: "Consumidor.gov.br", url: "https://www.consumidor.gov.br/",
      rotulo: "Consulta manual: buscar pelo nome da empresa/domínio " +
        apex + " (sem coleta automática)" },
    { nome: "Reclame Aqui",
      url: "https://www.reclameaqui.com.br/busca/?q=" +
        encodeURIComponent(apex),
      rotulo: "Consulta manual de reclamações pelo domínio (sem scraping)" },
  ];

  const transparenciaModulo = {
    ...analise.transparencia,
    pais_hospedagem: hospedagem.pais || null,
    selo_licenca: analise.transparencia.licenca_declarada
      ? "Licença declarada ≠ verificada: confira no regulador competente."
      : null,
  };

  const resultado = {
    versao: "deep-2.0",
    tipo: "deep",
    url_solicitada: url.toString(),
    url_final: urlFinal,
    dominio: hostFinal,
    dominio_registravel: apex,
    status_http: pagina.status,
    redirects: pagina.redirects,
    titulo: analise.titulo,
    score,
    nivel: faixa.id,
    faixa,
    subscores,
    pesos: PESOS_SUBSCORES,
    metodologia: {
      resumo: "Score geral = média ponderada dos 5 subscores " +
        "(fraude 30%, reputação 25%, técnica 20%, transparência 15%, " +
        "regularidade 10%). Cada subscore é a soma dos pontos dos " +
        "indicadores do seu grupo, com teto 100. Reclamações: fato " +
        "+15 (teto 30), suspeita +7 (teto 14), total teto 40. " +
        "É triagem heurística, não prova de fraude.",
      faixas: FAIXAS_RISCO,
      aviso: "Fonte sem alerta não garante segurança; fonte não " +
        "configurada/indisponível é declarada como não verificada.",
    },
    achados,
    contadores_gravidade: contadores,
    indicadores,
    fatos: analise.fatos,
    suspeitas,
    nao_verificados: naoVerificados,
    sinais_positivos: analise.positivos,
    tecnologias: analise.tecnologias,
    dados_sensiveis: analise.sensiveis,
    cabecalhos_seguranca: analise.cabecalhos_seguranca,
    servidor: pagina.headers["server"] || null,
    tipo_conteudo: pagina.headers["content-type"] || null,
    dns: {
      a: dnsA || [], aaaa: dnsAaaa || [], mx: dnsMx || [],
      ns: dnsNs || [], txt: (dnsTxt || []).slice(0, 10),
      cname: dnsCname || [], soa: dnsSoa || [],
    },
    rdap,
    robots_txt: robots,
    security_txt: securityTxt,
    modulos: {
      dominio: {
        rdap,
        dns: {
          a: dnsA || [], aaaa: dnsAaaa || [], mx: dnsMx || [],
          ns: dnsNs || [], txt: (dnsTxt || []).slice(0, 10),
          cname: dnsCname || [], soa: dnsSoa || [],
        },
        ct,
        hospedagem,
        mudancas,
      },
      seguranca: {
        cabecalhos: analise.cabecalhos,
        cookies: analise.cookies,
        tecnologias: analise.tecnologias,
        formularios: analise.formularios,
        redirects: pagina.redirects,
      },
      reputacao: {
        fontes,
        falsificacao,
        reclamacoes,
        links_consulta_manual: linksConsultaManual,
      },
      transparencia: transparenciaModulo,
      rede: {
        nos: rede.nos, arestas: rede.arestas, aviso: rede.aviso,
        reverse_ip: { estado: "indisponivel",
          detalhe: "Reverse IP sem fonte pública confiável configurada; não simulado." },
      },
      evidencias,
    },
    relatorio: {
      identificacao: "Domínio " + hostFinal + " (registrável: " + apex +
        "), URL final " + urlFinal + ", HTTP " + pagina.status +
        (analise.titulo ? ", título “" + analise.titulo + "”" : "") + ".",
      resumo_executivo: "Score Deep " + score + "/100 (" + faixa.rotulo +
        "). Subscores — fraude " + subscores.risco_fraude +
        ", reputação " + subscores.reputacao_publica + ", técnica " +
        subscores.seguranca_tecnica + ", transparência " +
        subscores.transparencia_empresarial + ", regularidade " +
        subscores.regularidade_regulatoria + ". " + achados.length +
        " achado(s) diagnosticado(s).",
      seguranca_tecnica: "Cabeçalhos presentes: " +
        (analise.cabecalhos_seguranca.presentes.join(", ") || "nenhum") +
        "; ausentes: " +
        (analise.cabecalhos_seguranca.ausentes.join(", ") || "nenhum") +
        ". Formulários: senha=" +
        (analise.formularios.tem_senha ? "sim" : "não") +
        ", senha em HTTP=" +
        (analise.formularios.senha_http ? "sim" : "não") +
        ", action insegura=" +
        (analise.formularios.action_insegura ? "sim" : "não") + ".",
      reputacao_publica: fontes.map((f) =>
        f.nome + ": " + f.estado + " — " + f.detalhe),
      identidade_empresarial: "CNPJ presente na página: " +
        (analise.transparencia.cnpj_presente ? "sim (valor não coletado)" : "não") +
        "; contato público: " +
        (analise.transparencia.contato ? "sim" : "não") +
        "; endereço: " + (analise.transparencia.endereco ? "sim" : "não") +
        "; país da hospedagem: " + (hospedagem.pais || "não confirmado") + ".",
      regularidade_regulatoria: analise.transparencia.licenca_declarada
        ? "Há declaração de licença/autorização na página, NÃO " +
          "verificada em fonte oficial. Licença declarada ≠ verificada."
        : "Nenhuma declaração de licença/autorização identificada na página.",
      indicadores_positivos: analise.positivos,
      indicadores_suspeitos: suspeitas,
      fatos_comprovados: analise.fatos,
      informacoes_nao_verificadas: naoVerificados,
      evidencias_e_fontes: evidencias.map((e) =>
        "[" + e.categoria + "] " + e.titulo + " — " + e.fonte +
        " (" + e.classificacao + ", confiança " + e.confianca + ")"),
      score_e_metodologia: "Score " + score + "/100, faixa " +
        faixa.rotulo + " (" + faixa.min + "-" + faixa.max + "). " +
        "Pesos: fraude 30%, reputação 25%, técnica 20%, " +
        "transparência 15%, regularidade 10%.",
      conclusao_tecnica: "Triagem passiva concluída: " + faixa.rotulo +
        ". O score aponta onde olhar e não prova fraude nem garante " +
        "segurança; confirme identidade e licença em canais oficiais " +
        "antes de pagar ou informar dados.",
    },
    evidencia: {
      sha256_corpo: evidenceHash,
      bytes_coletados: pagina.bytes.length,
      corpo_truncado: pagina.truncado,
      coletado_em_utc: coletadoEm,
      metodo: "GET passivo sem login/cookies, UA identificado",
    },
    evidencias_salvas: false,
    aviso: "Score heurístico de triagem a partir de informação pública. " +
      "Não é prova de fraude nem garantia de segurança. Fato = observado " +
      "na coleta; suspeita = padrão que pede verificação humana; " +
      "não verificado = fonte indisponível/não configurada, declarado.",
  };

  const { data, error } = await auth.svc
    .from("cyber_hunter_investigations")
    .insert({
      url: url.toString(),
      domain: hostFinal,
      score,
      nivel: faixa.id,
      tipo: "deep",
      subscores,
      resultado,
      evidence_hash: evidenceHash,
      created_by: auth.userId,
    })
    .select("id, created_at")
    .single();
  if (error) {
    console.error("cyber-hunter deep insert falhou", error.message);
    return json({
      ok: true, salvo: false, resultado,
      message: "Investigação Deep concluída, mas não consegui salvar no histórico.",
    });
  }

  // Evidências: best effort, falha não derruba a investigação.
  try {
    const linhas = evidencias.map((e) => ({
      investigation_id: data.id,
      domain: hostFinal,
      categoria: e.categoria,
      titulo: e.titulo,
      observacao: e.observacao,
      fonte: e.fonte,
      metodo: e.metodo,
      confianca: e.confianca,
      classificacao: e.classificacao,
      gravidade: e.gravidade,
      evidence_hash: e.evidence_hash,
      url_investigada: e.url_investigada,
      coletado_em: e.coletado_em || coletadoEm,
    }));
    const { error: erroEv } = await auth.svc
      .from("cyber_hunter_evidences").insert(linhas);
    if (erroEv) {
      console.error("cyber-hunter evidencias insert falhou", erroEv.message);
    } else {
      resultado.evidencias_salvas = true;
      await auth.svc.from("cyber_hunter_investigations")
        .update({ resultado }).eq("id", data.id);
    }
  } catch (err) {
    console.error("cyber-hunter evidencias erro", err);
  }

  return json({
    ok: true, salvo: true, id: data.id, created_at: data.created_at,
    resultado,
  });
}

async function listarEvidencias(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const body = await req.json().catch(() => ({}));
  let consulta = auth.svc
    .from("cyber_hunter_evidences")
    .select("id, investigation_id, domain, categoria, titulo, observacao, fonte, metodo, confianca, classificacao, gravidade, evidence_hash, url_investigada, coletado_em, created_at")
    .order("created_at", { ascending: false })
    .limit(200);
  if (body?.categoria) {
    consulta = consulta.eq("categoria", String(body.categoria).slice(0, 80));
  }
  if (body?.gravidade) {
    if (!["informativa", "baixa", "media", "alta", "critica"]
      .includes(body.gravidade)) {
      return json({ error: "gravidade_invalida" }, 400);
    }
    consulta = consulta.eq("gravidade", body.gravidade);
  }
  if (body?.confianca) {
    if (!["alta", "media", "baixa"].includes(body.confianca)) {
      return json({ error: "confianca_invalida" }, 400);
    }
    consulta = consulta.eq("confianca", body.confianca);
  }
  if (body?.periodo_dias) {
    const dias = Number(body.periodo_dias);
    if (!Number.isFinite(dias) || dias < 1 || dias > 3650) {
      return json({ error: "periodo_invalido" }, 400);
    }
    consulta = consulta.gte("coletado_em",
      new Date(Date.now() - dias * 86400000).toISOString());
  }
  if (body?.domain) {
    const dominio = normalizarDominioEntrada(body.domain);
    if (!dominio) return json({ error: "dominio_invalido" }, 400);
    const u = normalizarUrl("https://" + dominio);
    if (u && categoriaBloqueada(u)) {
      return json({ error: "categoria_bloqueada", message: MSG_BLOQUEIO }, 422);
    }
    consulta = consulta.eq("domain", dominio);
  }
  const { data, error } = await consulta;
  if (error) return json({ error: "evidencias_falhou" }, 502);
  return json({ ok: true, evidencias: data || [] });
}

async function listarReclamacoes(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const body = await req.json().catch(() => ({}));
  const dominio = normalizarDominioEntrada(body?.domain);
  if (!dominio) return json({ error: "dominio_invalido" }, 400);
  const u = normalizarUrl("https://" + dominio);
  if (u && categoriaBloqueada(u)) {
    return json({ error: "categoria_bloqueada", message: MSG_BLOQUEIO }, 422);
  }
  const apex = apexDominio(dominio);
  const { data, error } = await auth.svc
    .from("cyber_hunter_complaints")
    .select("id, domain, fonte, url_fonte, data_ocorrencia, resumo, classificacao, created_at")
    .in("domain", [...new Set([dominio, apex])])
    .order("created_at", { ascending: false })
    .limit(200);
  if (error) return json({ error: "reclamacoes_falhou" }, 502);
  return json({ ok: true, reclamacoes: data || [] });
}

async function criarReclamacao(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const body = await req.json().catch(() => ({}));
  const dominio = normalizarDominioEntrada(body?.domain);
  if (!dominio) {
    return json({ error: "dominio_invalido",
      message: "Informe um domínio válido, por exemplo loja-suspeita.com" }, 400);
  }
  const u = normalizarUrl("https://" + dominio);
  if (u && categoriaBloqueada(u)) {
    return json({ error: "categoria_bloqueada", message: MSG_BLOQUEIO }, 422);
  }
  const fonte = typeof body?.fonte === "string"
    ? body.fonte.trim().slice(0, 300) : "";
  const resumo = typeof body?.resumo === "string"
    ? body.resumo.trim().slice(0, 2000) : "";
  if (!fonte || !resumo) {
    return json({ error: "campos_obrigatorios",
      message: "Fonte e resumo da reclamação são obrigatórios." }, 400);
  }
  const classificacao = body?.classificacao || "nao_verificado";
  if (!["fato", "suspeita", "nao_verificado"].includes(classificacao)) {
    return json({ error: "classificacao_invalida" }, 400);
  }
  let urlFonte = null;
  if (body?.url_fonte) {
    const uf = normalizarUrl(body.url_fonte);
    if (!uf) return json({ error: "url_fonte_invalida" }, 400);
    if (categoriaBloqueada(uf)) {
      return json({ error: "categoria_bloqueada", message: MSG_BLOQUEIO }, 422);
    }
    urlFonte = uf.toString();
  }
  let dataOcorrencia = null;
  if (body?.data_ocorrencia) {
    const d = String(body.data_ocorrencia).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d) ||
        Number.isNaN(Date.parse(d)) ||
        Date.parse(d) > Date.now() + 86400000) {
      return json({ error: "data_invalida" }, 400);
    }
    dataOcorrencia = d;
  }
  const { data, error } = await auth.svc
    .from("cyber_hunter_complaints")
    .insert({
      domain: dominio, fonte, url_fonte: urlFonte,
      data_ocorrencia: dataOcorrencia, resumo, classificacao,
      created_by: auth.userId,
    })
    .select("id, domain, fonte, url_fonte, data_ocorrencia, resumo, classificacao, created_at")
    .single();
  if (error) {
    console.error("cyber-hunter reclamacao insert falhou", error.message);
    return json({ error: "reclamacao_falhou" }, 502);
  }
  return json({ ok: true, reclamacao: data });
}

async function historico(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const { data, error } = await auth.svc
    .from("cyber_hunter_investigations")
    .select("id, url, domain, score, nivel, tipo, subscores, evidence_hash, created_at")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) return json({ error: "historico_falhou" }, 502);
  return json({ ok: true, investigacoes: data || [] });
}

async function detalhe(req) {
  const auth = await exigirAdmin(req);
  if (!auth.svc) return json({ error: auth.erro }, auth.status);
  const body = await req.json().catch(() => ({}));
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return json({ error: "id_invalido" }, 400);
  }
  const { data, error } = await auth.svc
    .from("cyber_hunter_investigations")
    .select("id, url, domain, score, nivel, tipo, subscores, resultado, evidence_hash, created_at")
    .eq("id", id)
    .maybeSingle();
  if (error) return json({ error: "detalhe_falhou" }, 502);
  if (!data) return json({ error: "nao_encontrada" }, 404);
  return json({ ok: true, investigacao: data });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  try {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path.endsWith("/health")) {
      return json({ ok: true, servico: "cyber-hunter", modo: "passivo",
        versao: "deep-2.0" });
    }
    if (req.method === "POST" && path.endsWith("/investigar-deep")) {
      return await investigarDeep(req);
    }
    if (req.method === "POST" && path.endsWith("/investigar")) {
      return await investigar(req);
    }
    if (req.method === "POST" && path.endsWith("/evidencias")) {
      return await listarEvidencias(req);
    }
    if (req.method === "POST" && path.endsWith("/reclamacao-criar")) {
      return await criarReclamacao(req);
    }
    if (req.method === "POST" && path.endsWith("/reclamacoes")) {
      return await listarReclamacoes(req);
    }
    if (req.method === "POST" && path.endsWith("/historico")) {
      return await historico(req);
    }
    if (req.method === "POST" && path.endsWith("/detalhe")) {
      return await detalhe(req);
    }
    return json({ error: "not_found" }, 404);
  } catch (err) {
    console.error("cyber-hunter error", err);
    return json({ error: "internal_error" }, 500);
  }
});
