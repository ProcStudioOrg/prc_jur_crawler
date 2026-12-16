// src/TJPANavigator.js
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { sanitizeFilename, stripHtml } = require('./inteiroTeorFetcher');

/**
 * Navigator for the TJPA jurisprudence system (https://jurisprudencia.tjpa.jus.br).
 *
 * The SPA is backed by an open JSON API at /bff/api/decisoes. Every search
 * result already carries the ementa AND the inteiro teor (textopuro /
 * textooriginal), so no browser is needed — this navigator talks straight
 * to the API and also saves documents to disk (.txt / .html).
 *
 * Note: the RTF/PDF buttons on the site are generated client-side (jsPDF)
 * from these same fields; the .html saved here is that same source content.
 *
 * Endpoints (discovered from the Angular bundle, all unauthenticated):
 *   POST /bff/api/decisoes/buscar                     — pesquisa livre + filtros
 *   POST /bff/api/decisoes/buscar-por-numero-processo — {numeroprocesso}
 *   POST /bff/api/decisoes/buscar-por-numero-documento— {id} (id = "9999"+nº acórdão)
 *   GET  /bff/api/decisoes/filtros                    — relatores/órgãos/classes/assuntos
 * Permalink of a decision: https://jurisprudencia.tjpa.jus.br/documento/{id}
 */

const BASE_URL = 'https://jurisprudencia.tjpa.jus.br';
const API_URL = `${BASE_URL}/bff/api/decisoes`;

const ORIGENS = {
  tjpa: 'Tribunal de Justiça do Estado do Pará',
  turmas: 'Turmas Recursais dos Juizados Especiais',
};

const TIPOS = {
  acordao: 'Acórdão',
  monocratica: 'Decisão Monocrática',
};

/**
 * 🔴 Prefixo que o Kaizen (`servidor/kaizen/classificar.js`) lê como `portal_fora`:
 * "não é o crawler, é o servidor do tribunal". Mesmo tratamento de CARF e TCE-BA na
 * 1.5.1, TCE-PR e TJDFT na 1.5.3, TJRO na 1.5.4 e TJAL na 1.5.5.
 */
const FORA_DO_AR = 'TJPA fora do ar';

/**
 * 🔴 Falha INTERNA do backend do TJPA, reconhecida pelo que só o servidor dele pode
 * dizer — nunca por um filtro nosso.
 *
 * Medido em 03/12/2026 (falha 260 do FFD): `POST /bff/api/decisoes/buscar` e
 * `POST /bff/api/decisoes/buscar-por-numero-processo` respondem **HTTP 400** com
 *
 *     {"message":"Falha ao buscar decisões. Erro: Falha ao buscar decisões:
 *       Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found.",
 *      "data":null}
 *
 * — o nome do índice do Elasticsearch ficou com o **placeholder do Spring sem
 * resolver** no deploy deles, então nenhuma busca existe hoje, com qualquer filtro.
 * Provado fora do crawler, no mesmo dia:
 *   - `curl` com o payload mínimo (`{"pesquisaLivre":"dano moral"}`) e com os headers
 *     da própria tela (Origin/Referer/UA do Chrome): o mesmo HTTP 400;
 *   - a PRÓPRIA tela do portal, em Chromium, digitando "dano moral" e clicando em
 *     Pesquisar: o navegador dela recebe o mesmo HTTP 400 e a página fica vazia,
 *     sem nem mostrar erro ao usuário;
 *   - `GET /bff/api/decisoes/filtros` responde 200 com 97 kB na mesma hora, e o
 *     layout está idêntico aos prints de `human-codegen/TJPA/`.
 *
 * Medido de novo em 16/12/2026 (falha 298 do FFD), com OUTRA mensagem na mesma moldura:
 *
 *     {"message":"Falha ao buscar decisões. Erro: Falha ao buscar decisões:
 *       Request execution cancelled","data":null}
 *
 * — a busca do backend é **cancelada pelo lado deles** antes de responder (o
 * `Request execution cancelled` é a exceção de cancelamento do cliente de busca,
 * devolvida em ~0,42 s, rápido demais para ser prazo nosso). Mesma prova de 03/12:
 *   - `curl` com `{"query":"dano moral"}`, com `{}` e com o payload EXATO que a tela
 *     manda: os quatro recebem o mesmo 400, logo nenhum filtro nosso o provoca;
 *   - a PRÓPRIA tela do portal, em Chromium (digitar "dano moral" + Pesquisar):
 *     `POST /buscar` → 400 com esta mensagem, e a página fica vazia sem avisar;
 *   - `GET /filtros` → 200 com 97 kB na mesma hora (não toca no índice).
 *
 * ⚠️ Por que o 400 não basta sozinho: 4xx costuma ser contrato — pedido NOSSO errado,
 * que tem de aparecer como bug nosso. Só vira "fora do ar" com a evidência de
 * infraestrutura na mensagem (índice ausente, placeholder não resolvido, nó do
 * Elasticsearch fora, busca cancelada), que nenhum valor de filtro consegue provocar.
 * Um 400 por relator ou data inválida continua subindo cru, como `desconhecido`.
 *
 * 🔴 O 400 de contrato DESTA API existe e tem outra cara — medido em 16/12/2026,
 * `{"numeroprocesso":""}` responde, na mesma moldura, `"… Erro: Falha ao buscar
 * decisões: O número de processo deve seguir o padrão CNJ"`. Validação dela fala
 * português e nomeia o campo; falha de infraestrutura vaza a exceção do backend em
 * inglês. É essa a fronteira que a lista abaixo guarda — por isso ela é uma lista de
 * exceções conhecidas, e não "qualquer mensagem dentro da moldura".
 */
const FALHA_INTERNA = new RegExp([
  // Índice do Elasticsearch ausente ou com placeholder do Spring sem resolver (03/12/2026).
  'Index \\S+ not found', 'index_not_found_exception', 'no such index', '\\$\\{[^}]*\\}',
  // Cluster/nó de busca fora ou sem resposta.
  'NoNodeAvailable', 'ElasticsearchStatusException',
  'listener timeout after waiting for', 'connect timed out', 'Connection refused',
  // Busca cancelada do lado deles antes de responder (16/12/2026).
  'Request execution cancelled', 'TaskCancelledException', 'CancellationException',
  'Task was cancelled',
].join('|'), 'i');

class TJPANavigator {
  constructor(options = {}) {
    this.timeout = options.timeout ?? 60000;
    this.retries = options.retries ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 3000;
    this.userAgent = options.userAgent ??
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    this.log = options.log ?? (() => {});
  }

  /**
   * Uma requisição JSON, sem retentativa e sem juízo: devolve `{status, text, json}`
   * de QUALQUER resposta HTTP. Só prazo e rede rejeitam — aí não houve resposta.
   * Quem decide o que a resposta significa é `_falhaDaResposta`.
   * @private
   */
  _requestUmaVez(method, url, body = null) {
    return new Promise((resolve, reject) => {
      const payload = body ? JSON.stringify(body) : null;
      const req = https.request(url, {
        method,
        headers: {
          'User-Agent': this.userAgent,
          'Accept': 'application/json',
          'Origin': BASE_URL,
          'Referer': `${BASE_URL}/`,
          ...(payload ? {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
          } : {}),
        },
      }, (res) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf-8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* corpo não-JSON: quem lê decide */ }
          resolve({ status: res.statusCode, text, json });
        });
        res.on('error', reject);
      });
      req.setTimeout(this.timeout, () => req.destroy(new Error(`Timeout after ${this.timeout}ms: ${url}`)));
      req.on('error', reject);
      if (payload) req.write(payload);
      req.end();
    });
  }

  /**
   * O que a resposta significa: `null` quando está boa, senão o erro já marcado com
   * `servidorDoTribunal` (falha do lado deles — repetir pode adiantar) e `status`
   * (houve resposta HTTP, logo não foi prazo nem rede).
   * @private
   */
  _falhaDaResposta(url, { status, text, json }) {
    const mensagem = json && typeof json.message === 'string' ? json.message : '';
    const marcar = (err, corpo) => {
      err.status = status;
      err.servidorDoTribunal = true;
      err.mensagemDoPortal = String(corpo).slice(0, 200);
      return err;
    };

    if (status !== 200) {
      const err = new Error(`HTTP ${status} for ${url}: ${String(text).slice(0, 200)}`);
      err.status = status;
      // 5xx é sempre do lado deles; 4xx só quando a mensagem prova infraestrutura.
      if (status >= 500 || FALHA_INTERNA.test(mensagem)) return marcar(err, mensagem || text);
      return err;
    }
    if (json === null) {
      return new Error(`Invalid JSON from ${url}: corpo não é JSON (${String(text).slice(0, 80)})`);
    }
    // API envelope: {message, data}; data === null signals a server-side failure
    if (Object.prototype.hasOwnProperty.call(json, 'data') && json.data === null) {
      const err = new Error(`API error: ${mensagem || 'data null'}`);
      if (FALHA_INTERNA.test(mensagem)) return marcar(err, mensagem);
      return err;
    }
    return null;
  }

  /**
   * Envelope de retentativa do `_requestUmaVez`.
   *
   * Repete prazo, rede e falha do SERVIDOR do TJPA — a API passa por janelas de
   * instabilidade (504/lentidão) de vários segundos, e retry imediato cai na mesma
   * janela, daí o backoff paciente. 🔴 HTTP de erro que **não** é do lado deles sobe
   * na primeira vez: status é contrato, e repetir não muda a resposta.
   *
   * Esgotadas as tentativas numa falha do servidor deles, a mensagem chama a coisa
   * pelo nome — `TJPA fora do ar: …` → `portal_fora` —, em vez do `HTTP 400 for …`
   * cru, que o classificador jogava em `desconhecido`, a ÚNICA classe que a
   * sentinela não retenta (falha 260 do FFD, 03/12/2026).
   * @private
   */
  async _request(method, url, body = null) {
    const rota = String(url).replace(BASE_URL, '') || '/';
    const tentativas = this.retries + 1;
    let ultimo = null;
    for (let attempt = 0; attempt < tentativas; attempt++) {
      let falha = null;
      try {
        const resposta = await this._requestUmaVez(method, url, body);
        falha = this._falhaDaResposta(url, resposta);
        if (!falha) return resposta.json;
      } catch (err) {
        falha = err; // prazo ou rede: não houve resposta nenhuma
      }
      // Contrato (4xx que não é do lado deles) sobe na primeira vez: repetir o mesmo
      // pedido não muda a resposta. Prazo, rede e falha do servidor deles repetem.
      if (Number.isInteger(falha.status) && !falha.servidorDoTribunal) throw falha;
      ultimo = falha;
      if (attempt < tentativas - 1) {
        const delay = this.retryDelayMs * (attempt + 1);
        this.log(`Retry ${attempt + 1}/${this.retries} after ${delay}ms: ${falha.message}`);
        await new Promise(r => setTimeout(r, delay));
      }
    }
    if (ultimo?.servidorDoTribunal) {
      const erro = new Error(
        `${FORA_DO_AR}: ${rota} respondeu HTTP ${ultimo.status} em ${tentativas} tentativas ` +
        `(erro do servidor do tribunal; a tela do portal falha igual): ${ultimo.mensagemDoPortal}`
      );
      erro.portalFora = true;
      throw erro;
    }
    throw ultimo;
  }

  /**
   * Free search. Payload fields (all optional except query):
   * query, queryType ('free'|'anywords'), queryScope ('ementa'|'inteiroTeor'),
   * origem [..], tipo [..], classe, assunto, relatores [..],
   * orgaoJulgadorColegiado, dataJulgamentoInicio/Fim, dataPublicacaoInicio/Fim
   * (YYYY-MM-DD), page, size, sortBy ('relevancia' only — the backend rejects
   * other values; date ordering is done client-side), sortOrder.
   * @returns {Object} {content: [...], totalElements, totalPages, currentPage, ...}
   */
  async buscar(payload) {
    const body = {
      queryType: 'free',
      queryScope: 'ementa',
      origem: [ORIGENS.tjpa],
      tipo: [TIPOS.acordao, TIPOS.monocratica],
      page: 0,
      size: 20,
      sortBy: 'relevancia',
      sortOrder: 'desc',
      ...payload,
    };
    const res = await this._request('POST', `${API_URL}/buscar`, body);
    return res.data;
  }

  /**
   * Direct lookup by processo number (formato CNJ).
   * @returns {Array} decisions found for that processo
   */
  async buscarPorProcesso(numeroprocesso) {
    const res = await this._request('POST', `${API_URL}/buscar-por-numero-processo`, { numeroprocesso });
    return (res.data && res.data.content) || [];
  }

  /**
   * Direct lookup by document (acórdão/decisão) number.
   * The internal id is "9999" + document number, so both are tried.
   *
   * 🔴 Só a recusa de UMA das formas do id é engolida — é para isso que o laço
   * existe. Portal fora do ar sobe: dizer "não encontrado" porque a base não
   * respondeu é inventar ausência de julgado, exatamente o que a `jur-verificador`
   * existe para impedir.
   * @returns {Array} decisions found
   */
  async buscarPorDocumento(numeroDocumento) {
    const n = String(numeroDocumento).replace(/\D/g, '');
    const ids = n.startsWith('9999') ? [Number(n)] : [Number(n), Number('9999' + n)];
    for (const id of ids) {
      try {
        const res = await this._request('POST', `${API_URL}/buscar-por-numero-documento`, { id });
        const content = (res.data && res.data.content) || [];
        if (content.length) return content;
      } catch (err) {
        if (err?.portalFora) throw err;
        /* try next id form */
      }
    }
    return [];
  }

  /**
   * Available filter values (relatores, órgãos julgadores, classes, assuntos,
   * origens, tipos), each with document counts.
   */
  async obterFiltros() {
    const res = await this._request('GET', `${API_URL}/filtros`);
    return res.data;
  }

  /** Public permalink of a decision. */
  documentoUrl(id) {
    return `${BASE_URL}/documento/${id}`;
  }

  /** Plain-text ementa of a raw API decision. */
  ementa(decisao) {
    return decisao.ementatextopuro || stripHtml(decisao.textoementa || '');
  }

  /** Plain-text inteiro teor of a raw API decision. */
  inteiroTeor(decisao) {
    return decisao.textopuro || stripHtml(decisao.textooriginal || '');
  }

  /**
   * Save one decision to disk.
   * @param {Object} decisao - raw API decision (needs textopuro/textooriginal)
   * @param {string} outputDir
   * @param {Object} options - {formats: ['txt','html']}
   * @returns {Array<string>} filenames written
   */
  salvarDecisao(decisao, outputDir, options = {}) {
    const formats = options.formats ?? ['txt'];
    fs.mkdirSync(outputDir, { recursive: true });
    const base = sanitizeFilename(decisao.numeroprocesso || decisao.numeroProcesso || String(decisao.id));
    const written = [];
    if (formats.includes('txt')) {
      const file = `${base}.txt`;
      fs.writeFileSync(path.join(outputDir, file), this.inteiroTeor(decisao), 'utf-8');
      written.push(file);
    }
    if (formats.includes('html')) {
      const file = `${base}.html`;
      fs.writeFileSync(path.join(outputDir, file), decisao.textooriginal || '', 'utf-8');
      written.push(file);
    }
    return written;
  }

  /**
   * Batch-save decisions to disk with an index.json, mirroring
   * inteiroTeorFetcher.batchDownload's contract.
   * Decisions missing the full text (rare) are re-fetched by processo number.
   * @returns {Array<Object>} decisions enriched with `arquivo` or `downloadError`
   */
  async baixarLote(decisoes, outputDir, options = {}) {
    const log = options.log ?? console.log;
    const formats = options.formats ?? ['txt'];
    fs.mkdirSync(outputDir, { recursive: true });

    const downloaded = [];
    for (let i = 0; i < decisoes.length; i++) {
      let d = decisoes[i];
      const label = d.numeroprocesso || d.numeroProcesso || d.id;
      try {
        if (!d.textopuro && !d.textooriginal) {
          const refetched = await this.buscarPorProcesso(d.numeroprocesso || d.numeroProcesso);
          const match = refetched.find(x => x.id === d.id) || refetched[0];
          if (match) d = { ...d, ...match };
        }
        const files = this.salvarDecisao(d, outputDir, { formats });
        log(`  [${i + 1}/${decisoes.length}] ${label} → ${files.join(', ')}`);
        downloaded.push({ ...decisoes[i], arquivo: files[0] ?? null });
      } catch (err) {
        log(`  [${i + 1}/${decisoes.length}] FAILED ${label}: ${err.message}`);
        downloaded.push({ ...decisoes[i], arquivo: null, downloadError: err.message });
      }
    }

    const indexPath = path.join(outputDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(downloaded, null, 2), 'utf-8');
    log(`Index saved to: ${indexPath}`);
    return downloaded;
  }
}

TJPANavigator.ORIGENS = ORIGENS;
TJPANavigator.TIPOS = TIPOS;
TJPANavigator.BASE_URL = BASE_URL;
TJPANavigator.API_URL = API_URL;

module.exports = TJPANavigator;
