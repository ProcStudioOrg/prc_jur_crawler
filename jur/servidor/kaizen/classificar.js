// Classe da falha, na ordem em que a evidência é mais confiável. A rota importa:
// 403/reset no navegador local é IP do servidor bloqueado; no remoto, é o fornecedor.
const { FALHA_DO_FORNECEDOR } = require('../navegadores/remotos');
// Portal do tribunal fora do ar: o Navigator só escreve "fora do ar" depois de provar que o erro é do
// servidor dele (HTTP 5xx persistente, host que não completa a conexão). Ex.: "CARF fora do ar:
// acordaos.economia.gov.br:443 não completou a conexão em 15000ms", "TCE-BA fora do ar:
// obterDecisoes respondeu HTTP 500 em 3 tentativas". Vem antes do timeout: a mensagem do CARF não
// é estouro de busca lenta, e misturar as duas esconderia qual é qual no painel.
// Desde a 1.5.4 o TJRO entra aqui também: o backend do JURIS responde a busca em 1-3 s, logo um
// prazo estourado nas DUAS tentativas é não-resposta do servidor dele, e a mensagem diz
// "TJRO fora do ar: /search/varios_parametros/ não respondeu em 90000ms em 2 tentativas".
// Desde a 1.5.5, o TJAL pelo mesmo motivo (o cjsg responde em 1-4 s) e por um segundo modo: a tela
// de consulta devolvida no lugar do resultado, com critério e intervalo válidos, que antes virava
// `vazio_suspeito` — "filtro quebrado" — em vez de "o portal não respondeu". ⚠️ O erro cru do
// AbortController do Node é "This operation was aborted", sem a palavra "timeout": ele caía em
// `desconhecido`, a ÚNICA classe que a sentinela não retenta. Por isso o Navigator o renomeia.
// Desde a 1.5.8 o TRF4 entra aqui pela MESMA armadilha, e é o caso mais caro dela: o pool de
// backends dele (defeito do tribunal, medido em 26/07/2026) devolve `net::ERR_TIMED_OUT`, que
// NÃO contém a palavra "timeout" — a falha mais transitória do repo era a que passava direto,
// sem retentativa. `TRF4Crawler.prefixoIndisponivel()` só escreve "fora do ar" nos modos
// provados como do servidor dele (5xx e não-resposta); `ERR_CONNECTION_*`/403 continuam
// `bloqueio_ip` e `ERR_NAME_NOT_RESOLVED` continua `desconhecido`, porque DNS que sai do ar
// pode ser host aposentado — "o site mudou", não "o site caiu".
const PORTAL_FORA = /\bfora do ar\b/i;

const REMOTO_INDISPONIVEL = /Nenhum navegador remoto disponível|Não foi possível conectar ao navegador remoto|Navegador remoto não configurado/i;
// "bloqueio por IP" é a frase que o Navigator escreve de propósito, do mesmo jeito que
// "fora do ar": há WAF que bloqueia com HTTP **200** e corpo HTML (o STIC do TJRO, o F5
// Shape do TCE-PA) ou com HTTP malformado, e aí não existe 403 nenhum na mensagem para o
// padrão acima pegar. Sem isso, bloqueio do nosso egresso caía em `desconhecido` — a classe
// que diz "ninguém sabe" e não é retentada —, e o painel mandava consertar o crawler quando
// o que faltava era cooldown ou egresso diferente (ver TJRO na 1.5.11).
const BLOQUEIO_IP = /HTTP 403|\b403\b|ERR_CONNECTION_(REFUSED|RESET|CLOSED)|ERR_HTTP2_PROTOCOL_ERROR|bloqueio por IP/;
const CAPTCHA = /captcha|turnstile|recaptcha|verificação ainda não foi concluída/i;
// Timeout do executor: "timeout apos 600000ms", sempre no começo da mensagem, e é ele que
// precede o seletor.
const TIMEOUT_DO_EXECUTOR = /^timeout ap[oó]s \d+\s*ms/i;
// Timeout de qualquer outra origem: Playwright ("Timeout 30000ms exceeded", "TimeoutError") e
// cada Navigator com sua redação — "Timeout após 60000ms: <url>" (CARF, STF,
// TJCE), "timeout falando com o graphql do TJBA",
// "timeout de 30000ms em /jurisprudences/search" (TJPI). Reconhecer a palavra basta e é o que
// importa: só a classe 'timeout' recebe retentativa e alimenta o disjuntor da sentinela; em
// 'desconhecido' a falha passa direto. Vem depois da regra de seletor, senão rouba o call log do
// Playwright, que diz mais (qual seletor faltou) do que o estouro em si.
const TIMEOUT_DE_NAVEGADOR = /\btimeouts?\b/i;

function classificar({ erro, rota }) {
  const e = String(erro ?? '');
  if (REMOTO_INDISPONIVEL.test(e) || (rota === 'remoto' && FALHA_DO_FORNECEDOR.test(e))) return 'fornecedor_remoto';
  if (rota !== 'remoto' && BLOQUEIO_IP.test(e)) return 'bloqueio_ip';
  if (CAPTCHA.test(e)) return 'captcha';
  if (PORTAL_FORA.test(e)) return 'portal_fora';
  // o timeout do executor precede o seletor: a mensagem dele não é de Playwright
  if (TIMEOUT_DO_EXECUTOR.test(e)) return 'timeout';
  if (/waiting for (locator|selector)|waitForSelector/i.test(e)) return 'seletor';
  if (TIMEOUT_DE_NAVEGADOR.test(e)) return 'timeout';
  return 'desconhecido';
}

// Rótulo mostrado no painel (remotos.rotulo) -> rota usada na classificação.
function rotaDoNavegador(rotulo) {
  if (!rotulo) return null;
  if (/^Servidor ProcStudio/i.test(rotulo)) return 'local';
  if (/^(Kernel|Steel|Browserbase)\b/i.test(rotulo)) return 'remoto';
  return null;
}

module.exports = { classificar, rotaDoNavegador };
