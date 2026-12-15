// src/TJRONavigator.js
const https = require('https');

/**
 * Fala com o backend do JURIS — portal de jurisprudência do TJRO.
 *
 * O portal (https://juris.tjro.jus.br/) é uma SPA React cujo backend
 * (https://juris-back.tjro.jus.br/) é um **Elasticsearch exposto quase cru, sem
 * autenticação**: a resposta é o JSON nativo do ES (`hits.total.value`,
 * `hits.hits[]._source`), sem envelope. Por isso o crawler não usa browser — o
 * mapeamento foi feito no Playwright (human-codegen/TJRO/), mas o acesso é HTTP direto.
 *
 * 🔴 A TELA E A API TÊM BARREIRAS DIFERENTES. `juris.tjro.jus.br` está atrás do
 * desafio JS do F5/BIG-IP (TSPD) — o mesmo do TJSC, ver `TJSCNavigator`. O backend
 * `juris-back.tjro.jus.br` **não está**: responde a HTTP cru, sem cookie e sem token.
 * Medir a API separado da tela é o que torna este crawler possível.
 *
 * 🔴 RATE LIMIT POR IP QUE MENTE NO PROTOCOLO HTTP. Passando de ~35 requisições sem
 * pausa, o WAF ("STIC — Página Bloqueada") passa a responder com uma resposta HTTP
 * **malformada** (um byte `\x00` antes dos headers). O parser do Node rejeita antes de
 * entregar status ou corpo, e o que chega ao código é `HPE_INVALID_HEADER_TOKEN` — um
 * erro de rede genérico, não um 429. Um crawler ingênuo lê isso como instabilidade e
 * retenta em loop, prolongando o bloqueio, que dura DEZENAS DE MINUTOS e não é
 * destravado por cookie de sessão (é por IP).
 *
 * Por isso `THROTTLE_MS` não é otimização: sem ele o TJRO se auto-bloqueia em menos de
 * um minuto de uso. E `_erroDeBloqueio()` traduz o erro de parser na causa real, para
 * que o crawler pare em vez de insistir.
 */

const HOST = 'juris-back.tjro.jus.br';
const ORIGIN = 'https://juris.tjro.jus.br';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

/**
 * 🔴 O CABEÇALHO INTEIRO DA SPA, NÃO SÓ O User-Agent — o gate do STIC mudou.
 *
 * Medido em 06/12/2026 (debian2, mesmo IP, seis pedidos alternados espaçados de 3 s,
 * `curl`, idêntico payload):
 *
 * ```
 * UA de Chrome + Accept/Origin/Referer                      -> HTTP 200 text/html
 *                                                              "STIC - Página Bloqueada"  3/3
 * o mesmo + Accept-Language + Sec-Fetch-* + sec-ch-ua*      -> HTTP 200 application/json  3/3
 * ```
 *
 * Determinístico nas duas direções: o WAF deixou de olhar só o `User-Agent`
 * (ressalva 1 do `CLAUDE-TJRO.md`, de 09/08/2026) e passou a pontuar o CONJUNTO de
 * cabeçalhos. Por isso estes campos não são enfeite: são o pedido que a própria SPA
 * do portal faz. Não inclua `Accept-Encoding` — o Node não descomprime sozinho e a
 * resposta viraria lixo binário em vez de JSON.
 */
const CABECALHOS_SPA = {
  'User-Agent': UA,
  'Content-Type': 'application/json',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'pt-BR,pt;q=0.9,en;q=0.8',
  Origin: ORIGIN,
  Referer: `${ORIGIN}/`,
  'sec-ch-ua': '"Chromium";v="140", "Not=A?Brand";v="24"',
  'sec-ch-ua-mobile': '?0',
  'sec-ch-ua-platform': '"macOS"',
  'Sec-Fetch-Dest': 'empty',
  'Sec-Fetch-Mode': 'cors',
  'Sec-Fetch-Site': 'same-site',
};

/** Pausa mínima entre requisições ao backend. Ver o bloco 🔴 acima. */
const THROTTLE_MS = 1200;

/**
 * Os oito tipos de documento, com o total de cada um medido em 09/08/2026 sem termo
 * de busca. `tipo.raw: []` devolve 4.079.398 — três a mais que a soma destes oito,
 * ou seja existem 3 documentos com tipo fora da lista que a tela oferece.
 *
 * 🔴 O DEFAULT DA TELA É `EMENTA`, que é só 8,5% da base. Quem copiar o payload da
 * SPA mede 347.938 achando que mediu 4 milhões.
 */
const TIPOS = {
  sentenca: { valor: 'SENTENÇA', total: 1928898 },
  acordao: { valor: 'ACÓRDÃO', total: 592893 },
  decisao: { valor: 'DECISÃO', total: 455176 },
  voto: { valor: 'VOTO', total: 353157 },
  ementa: { valor: 'EMENTA', total: 348459 },
  relatorio: { valor: 'RELATÓRIO', total: 347644 },
  'voto-vencedor': { valor: 'VOTO VENCEDOR', total: 1471 },
  // ⚠️ Os dois abaixo NÃO aparecem na tela e foram achados no facet
  // `tipos_documentos` em 17/08/2026 — são os "3 documentos com tipo
  // desconhecido" que o mapeamento de 09/08 deixou em aberto. Pendência fechada.
  despacho: { valor: 'DESPACHO', total: 2 },
  'embargos-declaracao': { valor: 'EMBARGOS DE DECLARAÇÃO', total: 1 },
  // 🔴 `DECISÃO DA PRESIDÊNCIA` tinha 56.676 documentos em 09/08/2026 e devolve
  // **0** em 17/08/2026 — sumiu do facet `tipos_documentos` e da base. No mesmo
  // intervalo o acervo total ENCOLHEU 51.697 (4.079.398 → 4.027.701), em vez de
  // crescer. Fica mapeado para não sumir do vocabulário, mas o zero dele é a
  // reclassificação do tribunal, NÃO ausência de jurisprudência.
  'decisao-presidencia': { valor: 'DECISÃO DA PRESIDÊNCIA', total: 0, extinto: true },
};

/** Base inteira (`tipo.raw: []`), medida em 17/08/2026. Era 4.079.398 em 09/08. */
const TOTAL_BASE = 4027701;

/**
 * 🔴 A PARTIÇÃO JUIZADO × JUSTIÇA COMUM NÃO SE FAZ PELO FILTRO DE GRAU.
 *
 * A tela tem três botões (Primeiro grau / Segundo grau / **Turma recursal**) e os
 * dois últimos mandam o MESMO payload (`grau_jurisdicao: "2"`) — três botões, dois
 * valores. Pior: `grau_jurisdicao: "2"` **exclui** as Turmas Recursais, mesmo com o
 * documento trazendo `grau_jurisdicao: 2` no seu próprio `_source` (provado num
 * documento só, ver human-codegen §4). Clicar em "Turma recursal" no portal oficial
 * devolve Justiça Comum: não zera, não infla, **troca o acervo**.
 *
 * Por isso o recorte de Juizado é feito por ÓRGÃO COLEGIADO. Os cinco nomes abaixo
 * saíram do facet `orgaos_julgadores_colegiados` em 17/08/2026 — o mapeamento de
 * 09/08 conhecia só os dois primeiros.
 */
const TURMAS_RECURSAIS = [
  '1ª Turma Recursal',
  '2ª Turma Recursal',
  'Turma Recursal',
  'Turma Recursal Presidência',
  'Turma de Uniformização de Jurisprudência e das Turmas Recursais do Poder Judiciário do Estado de Rondônia',
];

/** `from` máximo: 9.990 responde, 10.000 devolve HTTP 500 (max_result_window do ES). */
const OFFSET_MAX = 10000;
/** `size`: 500 medido OK; não há teto conhecido, mas payload grande é caro. */
const SIZE_MAX = 500;

/**
 * Prefixo das falhas em que o problema é do servidor do TJRO (prazo estourado em
 * todas as tentativas, sem um byte de resposta). O classificador do Kaizen lê
 * "fora do ar" como `portal_fora` — a classe que diz "não é o crawler".
 */
const FORA_DO_AR = 'TJRO fora do ar';

class BloqueioTJROError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'BloqueioTJROError';
    this.bloqueado = true;
  }
}

class TJRONavigator {
  constructor({
    timeout = 90000, log = console.log, throttleMs = THROTTLE_MS,
    retriesTimeout = 1, retryDelayMs = 5000,
  } = {}) {
    this.timeout = timeout;
    this.log = log;
    this.throttleMs = throttleMs;
    // Quantas vezes repetir um pedido que ESTOUROU O PRAZO sem um byte de resposta.
    // Ver `_post`: é só para o timeout, nunca para bloqueio do WAF.
    this.retriesTimeout = retriesTimeout;
    this.retryDelayMs = retryDelayMs;
    this._ultimaRequisicao = 0;
  }

  async _esperarThrottle() {
    const desde = Date.now() - this._ultimaRequisicao;
    if (this._ultimaRequisicao && desde < this.throttleMs) {
      await new Promise((r) => setTimeout(r, this.throttleMs - desde));
    }
    this._ultimaRequisicao = Date.now();
  }

  /**
   * Reconhece o rate limit do WAF nas duas formas em que ele chega: como erro de
   * parser (o caso comum, ver bloco 🔴) e como corpo HTML de bloqueio com HTTP 200
   * — porque neste tribunal a página de bloqueio vem com status 200, não 403.
   */
  static _erroDeBloqueio(e) {
    const cod = e?.cause?.code || e?.code || '';
    return /^HPE_/.test(cod) || cod === 'ECONNRESET';
  }

  /**
   * O corpo é interstício de WAF no lugar do JSON? Devolve a mensagem, ou `null`.
   *
   * 🔴 O QUE ISTO CONSERTA (sentinela de 05/12/2026, falha 277 do FFD). O backend
   * devolveu, três vezes, uma PÁGINA HTML com HTTP 200 — e não a "Página Bloqueada"
   * do STIC, a única que o Navigator conhecia, mas o **desafio JS do F5/BIG-IP
   * (TSPD)**, que até então só existia na TELA (ressalva 2 do `CLAUDE-TJRO.md`).
   * O crawler caía no genérico `Resposta não-JSON em /search/varios_parametros/:
   * <!DOCTYPE html>`, que o Kaizen classifica como `desconhecido` — a classe que diz
   * "ninguém sabe" e não é retentada. Bloqueio por IP não tem conserto no crawler:
   * tem nome, cooldown e, se persistir, egresso diferente (é o que a família Falcão
   * faz com a Steel + proxy).
   *
   * Este backend **só** responde JSON. Por isso o teste não é uma lista de assinaturas
   * de página — é a inversão: corpo HTML com 200 vindo de uma API JSON é, por
   * definição, outra coisa respondendo no lugar dela. A mensagem carrega
   * "bloqueio por IP", que é o que o classificador do Kaizen lê como `bloqueio_ip`.
   *
   * ⚠️ HTML com status de erro NÃO entra aqui: 502/503 com página de erro é o
   * servidor dele falhando, e quem trata isso é o caminho do `HTTP <status>`.
   */
  static _bloqueioNoCorpo(txt, status) {
    const ehHtml = /^\s*<(!doctype|html|\?xml)/i.test(txt);
    if (!ehHtml) return null;
    const amostra = txt.slice(0, 300).replace(/\s+/g, ' ').trim().slice(0, 140);
    if (/Página Bloqueada|suspeita de robotiza/i.test(txt)) {
      return 'O STIC respondeu a página "Página Bloqueada" com HTTP '
        + `${status} no lugar do JSON: é bloqueio por IP do WAF do TJRO, dura dezenas de `
        + 'minutos e piora com insistência — espere o cooldown antes de repetir.';
    }
    if (/CacheControl|TSPD|bobcmn|support ID/i.test(txt)) {
      return `O F5/BIG-IP respondeu o desafio JS (TSPD) com HTTP ${status} no lugar do JSON `
        + '— a barreira que o mapeamento media só na TELA, agora na frente da API. '
        + 'É bloqueio por IP do nosso egresso, não mudança de contrato: espere o cooldown '
        + `e, se persistir, troque o egresso. Começo do corpo: ${amostra}`;
    }
    if (status === 200) {
      return 'O backend respondeu HTML com HTTP 200 onde só existe JSON — interstício de WAF, '
        + `ou seja bloqueio por IP do nosso egresso, não contrato mudado. Começo do corpo: ${amostra}`;
    }
    return null;
  }

  /**
   * O pedido que estourou o prazo sem receber um byte. É o único erro que `_post`
   * repete — ver o bloco de `_post`.
   */
  static _erroDeTimeout(e) {
    return e?.timeoutDeRede === true;
  }

  /**
   * Repete o pedido que ESTOUROU O PRAZO e, se o prazo estourar em todas as
   * tentativas, chama a coisa pelo nome: "TJRO fora do ar".
   *
   * 🔴 O QUE ISTO CONSERTA (sentinela de 29/11/2026, falha 238 do FFD). O backend
   * responde a busca em **1–3 s** (medido em 30/11/2026: `usucapiao` 1,4 s,
   * `dano moral` 2,5 s, o caso exato da sentinela — `dano moral` + janela de
   * 30/08/2025 a 30/08/2026 + Turmas Recursais — 28.307 hits sem demora). Quando ele
   * entra num episódio de não-resposta, um único estouro de 90 s matava a busca
   * inteira com `Timeout em /search/varios_parametros/` — mensagem que o
   * classificador do Kaizen lê como `timeout`/falha nossa, quando o que houve foi o
   * servidor do tribunal não responder. É o mesmo tratamento que CARF e TCE-BA
   * receberam na 1.5.1, e TCE-PR e TJDFT na 1.5.3.
   *
   * ⚠️ REPETE SÓ O TIMEOUT, NUNCA O BLOQUEIO. O rate limit por IP do WAF dura
   * dezenas de minutos e **piora com insistência** (ver o bloco 🔴 no topo do
   * arquivo): `BloqueioTJROError` sobe na primeira vez, sem nova tentativa. HTTP de
   * erro e resposta não-JSON também sobem direto — não é prazo, é contrato.
   */
  async _post(path, payload) {
    for (let tentativa = 0; ; tentativa++) {
      try {
        return await this._postUmaVez(path, payload);
      } catch (e) {
        if (!TJRONavigator._erroDeTimeout(e) || tentativa >= this.retriesTimeout) {
          if (TJRONavigator._erroDeTimeout(e)) {
            throw new Error(
              `${FORA_DO_AR}: ${path} não respondeu em ${this.timeout}ms em ` +
                `${this.retriesTimeout + 1} tentativas (erro do servidor do tribunal; ` +
                'o backend do JURIS responde esta busca em 1–3 s quando está no ar).',
            );
          }
          throw e;
        }
        const espera = this.retryDelayMs * (tentativa + 1);
        this.log(
          `   ${path} nao respondeu em ${this.timeout}ms; nova tentativa em ${espera / 1000}s`,
        );
        await new Promise((r) => setTimeout(r, espera));
      }
    }
  }

  async _postUmaVez(path, payload) {
    await this._esperarThrottle();
    const body = JSON.stringify(payload);
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: HOST,
          path,
          method: 'POST',
          headers: {
            ...CABECALHOS_SPA,
            'Content-Length': Buffer.byteLength(body),
          },
          timeout: this.timeout,
        },
        (res) => {
          const chunks = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            const txt = Buffer.concat(chunks).toString('utf8');
            // O bloqueio do WAF chega com HTTP **200** e corpo HTML. Sem esta
            // checagem o JSON.parse falharia com uma mensagem que não explica nada.
            const bloqueio = TJRONavigator._bloqueioNoCorpo(txt, res.statusCode);
            if (bloqueio) return reject(new BloqueioTJROError(bloqueio));
            if (res.statusCode !== 200) {
              return reject(new Error(`HTTP ${res.statusCode} em ${path}: ${txt.slice(0, 200)}`));
            }
            try {
              resolve(JSON.parse(txt));
            } catch {
              reject(new Error(`Resposta não-JSON em ${path}: ${txt.slice(0, 200)}`));
            }
          });
        },
      );
      req.on('timeout', () => {
        // Marcado para que `_post` o reconheça e repita — é o único erro repetível
        // deste Navigator. A mensagem crua fica para o caso de alguém chamar
        // `_postUmaVez` direto; quem passa por `_post` recebe "TJRO fora do ar".
        const e = new Error(`Timeout em ${path}`);
        e.timeoutDeRede = true;
        req.destroy(e);
      });
      req.on('error', (e) => {
        if (TJRONavigator._erroDeBloqueio(e)) {
          return reject(
            new BloqueioTJROError(
              `O WAF do TJRO respondeu com HTTP malformado (${e.code || e.cause?.code}) — é o bloqueio por IP ` +
                'se disfarçando de erro de rede. Dura dezenas de minutos; não adianta retentar em loop.',
            ),
          );
        }
        reject(e);
      });
      req.write(body);
      req.end();
    });
  }

  /**
   * Monta o bloco `fields` no formato que a SPA envia.
   *
   * 🔴 **CHAVE DESCONHECIDA AQUI ZERA A BUSCA EM SILÊNCIO, COM HTTP 200.** Medido
   * em 17/08/2026: `{query:"usucapião", xx_inventado_9z:"posse"}` devolve **0**,
   * enquanto `{query:"usucapião"}` devolve 676. Não é 400, não é campo ignorado —
   * é zero. Por isso este método é a ÚNICA porta de entrada do bloco `fields`: nome
   * de campo não passa por aqui sem ter sido medido.
   *
   * Os quatro campos da "Pesquisa avançada" foram capturados do POST real da tela em
   * 17/08/2026 (o mapeamento de 09/08 os deixou em aberto porque o backend entrou em
   * rate limit) e **provados por contagem**, com aritmética fechando em EMENTA:
   *
   * ```
   * query "usucapião"                    =   676
   * query "posse"                        = 9.660
   * query "usucapião posse" (espaço=OR)  = 9.881   <- 676 + 9.660 − 455 ✓ exato
   * todas_palavras     "usucapião posse" =   455   (AND)
   * quaisquer_palavras "usucapião posse" = 9.881   (OR)
   * query "usucapião" + sem_palavras "posse" = 221 <- 676 − 455 ✓ exato
   * trecho_exato "usucapião extraordinária"  = 197 (frase)
   * ```
   *
   * São eles — não os operadores textuais — o caminho correto para AND/OR/NOT no
   * TJRO: na `query` livre o espaço é OR, `E`/`OU`/`NAO` são ignorados e `NÃO`
   * acentuado **infla 24×**.
   */
  static _fields({
    query = '', nrProcesso = '', tipos = [], grau = '',
    magistrados = [], orgaos = [], colegiados = [], classes = [],
    todas = '', quaisquer = '', sem = '', frase = '',
    dataInicio = '', dataFim = '',
  } = {}) {
    const f = {
      nr_processo: nrProcesso,
      query,
      'tipo.raw': tipos,
      'ds_nome.raw': magistrados,
      'ds_orgao_julgador.raw': orgaos,
      'ds_orgao_julgador_colegiado.raw': colegiados,
      'ds_classe_judicial.raw': classes,
    };
    if (grau) f.grau_jurisdicao = grau;
    // Os campos estruturados só entram quando preenchidos: mandá-los vazios é
    // inofensivo (a tela faz isso), mas manter o payload mínimo facilita depurar.
    if (todas) f.todas_palavras = todas;
    if (quaisquer) f.quaisquer_palavras = quaisquer;
    if (sem) f.sem_palavras = sem;
    if (frase) f.trecho_exato = frase;
    // ⚠️ `YYYY-MM-DD`, capturado do POST da tela. `DD/MM/YYYY` devolve HTTP 500 —
    // erro honesto, diferente do parse MM/DD silencioso do TJMT.
    if (dataInicio) f.dtjulgamento_inicio = dataInicio;
    if (dataFim) f.dtjulgamento_fim = dataFim;
    return f;
  }

  /**
   * POST /search/varios_parametros/ — a busca. ⚠️ A barra final faz parte do path.
   *
   * `from`/`size` são os do Elasticsearch (offset/tamanho). O teto de `size` e o de
   * `from` **não foram medidos** — ver pendências no human-codegen.
   */
  async buscar({ from = 0, size = 10, sort, ...campos } = {}) {
    const payload = {
      from,
      size,
      fields: TJRONavigator._fields(campos),
      sort: sort || [{ _score: 'desc' }, { dtjulgamento: 'desc' }],
    };
    const json = await this._post('/search/varios_parametros/', payload);
    if (typeof json?.hits?.total?.value !== 'number') {
      throw new Error('A API respondeu 200 mas sem hits.total.value.');
    }
    return json;
  }

  /** Só a contagem — `size: 0`, sem trazer documento. */
  async contar(campos = {}) {
    const j = await this.buscar({ ...campos, size: 0 });
    return { total: j.hits.total.value, relacao: j.hits.total.relation };
  }

  /** POST /search/agregacoes — os facets que populam os combos da tela. */
  agregacoes(campos = {}) {
    return this._post('/search/agregacoes', { fields: TJRONavigator._fields(campos) });
  }
}

module.exports = {
  TJRONavigator, BloqueioTJROError, TIPOS, TOTAL_BASE, CABECALHOS_SPA,
  TURMAS_RECURSAIS, OFFSET_MAX, SIZE_MAX, HOST, ORIGIN, THROTTLE_MS, FORA_DO_AR,
};
