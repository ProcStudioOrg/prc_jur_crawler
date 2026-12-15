// src/CARFNavigator.js
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { sanitizeFilename } = require('./inteiroTeorFetcher');

/**
 * Navigator do CARF (Conselho Administrativo de Recursos Fiscais) — contencioso
 * tributário federal, 2ª instância do processo administrativo fiscal (PAF).
 *
 * ⚠️ MIGRAÇÃO DE 28/11/2026 — O SOLR PÚBLICO SAIU DO AR E VIROU UMA API
 * ----------------------------------------------------------------------
 * Até a 1.5.1 o crawler falava direto com a UI Velocity do Solr
 * (`/solr/acordaos2/browse?q=...&wt=json`). Esse caminho **responde HTTP 404**
 * desde 28/11/2026 (medido do h2: `/solr/acordaos2/browse`, `/solr/acordaos2/select`
 * e `/solr/admin/cores` todos 404; a raiz `/` passou a servir o SPA novo
 * "Pesquisa de Acórdãos do CARF", o VER).
 *
 * A porta da frente oficial agora é a camada-API que o próprio SPA consome —
 * `js/api.js` do site diz, em comentário: "o navegador só fala com /api/*;
 * nunca com o Solr". Mesmo host, sem auth, sem cookie, sem captcha:
 *
 *   GET  https://acordaos.economia.gov.br/api/capacidades   limites + campos
 *   POST https://acordaos.economia.gov.br/api/busca         {texto, filtros, excluir,
 *                                                            datas, ordem, pagina,
 *                                                            tamanho, facetas, destaque}
 *   POST https://acordaos.economia.gov.br/api/sugestoes     {campo, termo}
 *   POST https://acordaos.economia.gov.br/api/exportar      CSV/JSON (não usado aqui)
 *   GET  https://acordaos.economia.gov.br/documentos/<arquivo_pdf>   PDF original
 *
 * 588.726 docs em 28/11/2026, sessões de 29/10/2026 já indexadas (base viva).
 *
 * RESSALVAS QUE CUSTAM CARO (todas medidas em 28/11/2026, do h2):
 *   1. NÃO existe mais `/solr/*` — qualquer URL de Solr devolve 404. Se este
 *      Navigator voltar a falar Lucene, o conserto está errado: a API recebe
 *      "o QUE" se quer (campos e valores), e decide "COMO" consultar.
 *   2. `OR` AGORA FUNCIONA DE VERDADE: "vale OR transporte" = 161.624 contra
 *      "vale transporte" = 31.039. Na base antiga o edismax tinha mm=100% e o
 *      OR era aceito e IGNORADO — a ressalva se INVERTEU, e o aviso que o
 *      Crawler emitia saiu. Frase exata ("vale transporte" = 6.303) funciona.
 *   3. O TEXTO DO ACÓRDÃO NÃO VEM MAIS NA BUSCA. O campo `conteudo` existe
 *      (a busca textual casa nele), mas é `card: false` e `exporta: false`:
 *      não há rota de documento (`/api/documento/<id>` = 404) nem parâmetro
 *      `campos` (= 400 "campo desconhecido"). Sobraram (a) os `trechos` do
 *      destaque — os pedaços onde a busca casou — e (b) o PDF original.
 *      Inteiro teor em txt, de graça no payload, acabou.
 *   4. O PDF continua embrulhado num dump COPY BINARY do PostgreSQL
 *      (assinatura PGCOPY, 25 bytes na frente + 4 no fim). Ver _desembrulharPdf().
 *      Caminho novo: /documentos/<arquivo_pdf> (antes /acordaos2/pdfs/processados/).
 *   5. `materia` MORREU como campo: não está em /api/capacidades. Filtro de
 *      matéria/tributo não existe mais — o Crawler recusa o filtro em vez de
 *      devolver resultado que ignora o pedido.
 *   6. Nº DE PROCESSO aceita com e sem máscara (a API normaliza: 1 resultado
 *      nos dois casos). Nº DE DECISÃO **exige** máscara: "2802-000.639" = 1,
 *      "2802000639" = 0 EM SILÊNCIO. formatarDecisao() é obrigatório.
 *   7. Paginação: `tamanho` ≤ 100 e `pagina * tamanho` ≤ 20.000 (`maxOffset`).
 *      Passar disso é HTTP 400 `limite_paginacao`. `limitado: true` na resposta
 *      quer dizer "o total passa da janela navegável de 20.000".
 *   8. `parcial: true` quer dizer que a base respondeu só parte da consulta —
 *      o total pode estar incompleto. O Crawler avisa em vez de calar.
 */

const BASE_URL = 'https://acordaos.economia.gov.br';
const API_URL = `${BASE_URL}/api`;
const PDF_BASE = `${BASE_URL}/documentos`;

/** limites.maxTamanho de /api/capacidades (28/11/2026). */
const ROWS_MAX = 100;

/** limites.maxOffset: a janela navegável vai até os 20.000 primeiros. */
const MAX_OFFSET = 20000;

/** Campos facetáveis (recursos.facetas) — chave amigável → id da API. */
const FACETS = {
  secao: 'secao',
  camara: 'camara',
  turma: 'turma',
  relator: 'relator',
  anoSessao: 'ano_sessao',
  anoPublicacao: 'ano_publicacao',
};

/** Campos de data filtráveis (`datas` do corpo da busca). */
const CAMPOS_DATA = { sessao: 'dt_sessao', publicacao: 'dt_publicacao' };

/**
 * Prefixo das falhas em que o problema é do servidor do CARF (conexão não
 * completa, HTTP 5xx persistente). O classificador do Kaizen lê "fora do ar"
 * como `portal_fora` — nem seletor, nem bloqueio.
 */
const FORA_DO_AR = 'CARF fora do ar';

class CARFNavigator {
  constructor(options = {}) {
    this.timeout = options.timeout ?? 60000;
    // Conexão TCP+TLS. A API responde em frações de segundo quando está no ar; um host que
    // não completa o handshake em 15 s não vai completar em 60 (medido em 27/11/2026, quando
    // a porta 443 de acordaos.economia.gov.br não respondia do Brasil e recusava de fora).
    this.connectTimeout = options.connectTimeout ?? 15000;
    this.retries = options.retries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 3000;
    // Agente próprio: o https.globalAgent do Node 22 tem `timeout: 5000`, que vale no socket
    // ANTES do req.setTimeout e derrubava a conexão em 5 s com a mensagem "Timeout após
    // 60000ms" (medido em 27/11/2026). Aqui o connectTimeout cuida da conexão e o timeout
    // de 60 s cuida da resposta.
    this.agent = options.agent ?? new https.Agent({ keepAlive: true });
    this.userAgent = options.userAgent ??
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    this.log = options.log ?? (() => {});
  }

  /**
   * Request com backoff. `corpo` != null → POST JSON. @private
   * @returns {string|Buffer} corpo da resposta
   */
  _req(url, { corpo = null, binario = false, accept = 'application/json' } = {}, attempt = 0) {
    return new Promise((resolve, reject) => {
      const alvo = new URL(url);
      const hostPorta = `${alvo.hostname}:${alvo.port || 443}`;
      const payload = corpo == null ? null : Buffer.from(JSON.stringify(corpo), 'utf-8');
      const headers = { 'User-Agent': this.userAgent, Accept: binario ? '*/*' : accept };
      if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(payload.length);
      }
      const req = https.request(url, {
        method: payload ? 'POST' : 'GET',
        agent: this.agent,
        headers,
      }, (res) => {
        // o link http:// do card dá 302 para https://; segue uma vez
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(this._req(res.headers.location, { corpo, binario, accept }, attempt));
        }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          if (res.statusCode !== 200) {
            const texto = buf.toString('utf-8');
            // 5xx é problema do lado do CARF: vira `portal_fora`, não "seletor" nem "timeout".
            if (res.statusCode >= 500) {
              const e = new Error(`${FORA_DO_AR}: ${url} respondeu HTTP ${res.statusCode}`);
              e.statusCode = res.statusCode;
              return reject(e);
            }
            // erro de contrato da API: {"erro":{"codigo","mensagem","detalhes"}}
            let erroApi = null;
            try { erroApi = JSON.parse(texto).erro; } catch { /* corpo não-JSON */ }
            const e = erroApi
              ? new Error(`CARF ${erroApi.codigo}: ${erroApi.mensagem}${
                erroApi.detalhes ? ` — ${JSON.stringify(erroApi.detalhes)}` : ''}`)
              : new Error(`HTTP ${res.statusCode} em ${url}: ${texto.slice(0, 200)}`);
            if (erroApi) e.codigo = erroApi.codigo;
            e.statusCode = res.statusCode;
            return reject(e);
          }
          resolve(binario ? buf : buf.toString('utf-8'));
        });
        res.on('error', reject);
      });
      // Sem conexão em connectTimeout = servidor fora do ar, não "lento": mensagem própria,
      // para não se confundir com o timeout de resposta (API no ar, busca pesada).
      let conectou = false;
      const timerConexao = setTimeout(() => {
        if (!conectou) {
          req.destroy(new Error(`${FORA_DO_AR}: ${hostPorta} não completou a conexão em ${this.connectTimeout}ms`));
        }
      }, this.connectTimeout);
      req.on('socket', (socket) => {
        const pronto = () => { conectou = true; clearTimeout(timerConexao); };
        if (!socket.connecting && socket.encrypted && !socket.pending) pronto();
        else socket.once('secureConnect', pronto);
      });
      req.on('close', () => clearTimeout(timerConexao));
      // Se o socket estourar antes do handshake (agente injetado com timeout próprio), é
      // falta de conexão, não busca lenta.
      req.setTimeout(this.timeout, () => req.destroy(new Error(conectou
        ? `Timeout após ${this.timeout}ms: ${url}`
        : `${FORA_DO_AR}: ${hostPorta} não completou a conexão (socket sem resposta antes do handshake)`)));
      req.on('error', (err) => {
        if (/^(ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|ECONNRESET)$/.test(err.code) && !conectou) {
          return reject(new Error(`${FORA_DO_AR}: ${hostPorta} recusou a conexão (${err.code})`));
        }
        reject(err);
      });
      if (payload) req.write(payload);
      req.end();
    }).catch((err) => {
      // 4xx é contrato: repetir só gasta tempo e esconde a mensagem da API.
      const semRetry = err.statusCode >= 400 && err.statusCode < 500;
      if (attempt < this.retries && !semRetry) {
        const delay = this.retryDelayMs * (attempt + 1);
        this.log(`Retry ${attempt + 1}/${this.retries} em ${delay}ms: ${err.message}`);
        return new Promise((r) => setTimeout(r, delay))
          .then(() => this._req(url, { corpo, binario, accept }, attempt + 1));
      }
      throw err;
    });
  }

  /** Resposta JSON de uma rota da API. @private */
  async _json(rota, corpo = null) {
    const texto = await this._req(`${API_URL}${rota}`, { corpo });
    try {
      return JSON.parse(texto);
    } catch (e) {
      throw new Error(`JSON inválido em ${rota}: ${e.message} — corpo: ${texto.slice(0, 200)}`);
    }
  }

  /** Limites e campos que a API declara (GET /api/capacidades). */
  capacidades() {
    return this._json('/capacidades');
  }

  /** DD/MM/YYYY (ou YYYY-MM-DD) → YYYY-MM-DD, que é o que a API aceita. */
  static toIsoDate(d) {
    if (!d) return null;
    const br = String(d).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (br) return `${br[3]}-${br[2]}-${br[1]}`;
    const iso = String(d).match(/^\d{4}-\d{2}-\d{2}$/);
    if (iso) return iso[0];
    throw new Error(`Data inválida: "${d}" (use DD/MM/YYYY)`);
  }

  /** {de, ate} do corpo da busca, ou null quando não há período. */
  static rangeData(inicio, fim) {
    const de = CARFNavigator.toIsoDate(inicio);
    const ate = CARFNavigator.toIsoDate(fim);
    if (!de && !ate) return null;
    const out = {};
    if (de) out.de = de;
    if (ate) out.ate = ate;
    return out;
  }

  /** ISO da API → DD/MM/YYYY. */
  static fromApiDate(v) {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
  }

  /**
   * Máscara do processo administrativo fiscal: 17 dígitos →
   * NNNNN.NNNNNN/AAAA-DD. A API nova aceita os dois jeitos (ressalva 6), mas
   * devolver o número com máscara mantém a citação igual à da tela oficial.
   * Números legados com outro comprimento passam intocados.
   */
  static formatarProcesso(numero) {
    const d = String(numero || '').replace(/\D/g, '');
    if (d.length === 17) {
      return `${d.slice(0, 5)}.${d.slice(5, 11)}/${d.slice(11, 15)}-${d.slice(15)}`;
    }
    return String(numero || '').trim();
  }

  /**
   * Máscara do nº de decisão: 10 dígitos → NNNN-NNN.NNN (ex.: 2802-000.639).
   * ⚠️ Obrigatório: sem máscara a API devolve 0 em silêncio (ressalva 6).
   */
  static formatarDecisao(numero) {
    const bruto = String(numero || '').trim();
    if (/^\d{4}-\d{3}\.\d{3}$/.test(bruto)) return bruto;
    const d = bruto.replace(/\D/g, '');
    if (d.length === 10) return `${d.slice(0, 4)}-${d.slice(4, 7)}.${d.slice(7)}`;
    return bruto;
  }

  /**
   * A busca (POST /api/busca). `corpo` é o JSON da API:
   *   texto, filtros{campo:[valores]}, excluir{...}, datas{campo:{de,ate}},
   *   ordem{campo,direcao}, pagina (1-based), tamanho, facetas[], destaque
   * @returns {Object} {total, pagina, tamanho, totalPaginas, limitado, parcial,
   *                    ordem, resultados, facetas}
   */
  async buscar(corpo = {}) {
    const pagina = Math.max(1, corpo.pagina ?? 1);
    const tamanho = Math.min(corpo.tamanho ?? 20, ROWS_MAX);
    if ((pagina - 1) * tamanho >= MAX_OFFSET) {
      throw new Error(`CARF limite_paginacao: a navegação vai até os primeiros ${MAX_OFFSET} ` +
        `resultados (pedido: página ${pagina} × ${tamanho}). Refine a busca com filtros.`);
    }
    const json = await this._json('/busca', { ...corpo, pagina, tamanho });
    return {
      total: json.total ?? 0,
      pagina: json.pagina ?? pagina,
      tamanho: json.tamanho ?? tamanho,
      totalPaginas: json.totalPaginas ?? 0,
      limitado: Boolean(json.limitado),
      parcial: Boolean(json.parcial),
      ordem: json.ordem ?? null,
      resultados: json.resultados || [],
      facetas: json.facetas || {},
    };
  }

  /**
   * Valores de um facet com contagem. `campo` é chave de FACETS ou id da API.
   * Vem da própria busca (`facetas`) — a API não tem rota de facet separada.
   * @returns {Array<{valor: string, docs: number}>}
   */
  async facetar(campo, limite = -1) {
    const id = FACETS[campo] ?? campo;
    const data = await this.buscar({ tamanho: 1, facetas: [id] });
    const lista = (data.facetas?.[id] ?? []).map((f) => ({ valor: f.valor, docs: f.total }));
    return limite > 0 ? lista.slice(0, limite) : lista;
  }

  /** Autocomplete oficial (POST /api/sugestoes) — campos com `autocomplete: true`. */
  async sugerir(campo, termo) {
    const id = FACETS[campo] ?? campo;
    const json = await this._json('/sugestoes', { campo: id, termo: String(termo ?? '') });
    return (json.sugestoes || []).map((s) => ({ valor: s.valor, docs: s.total }));
  }

  /** Ementa completa (o card oficial imprime o campo inteiro, sem highlight). */
  ementa(doc) {
    const v = doc.ementa;
    return String(Array.isArray(v) ? v[0] : v || '').trim();
  }

  /** Dispositivo (ACORDAM.../RESOLVEM...). */
  dispositivo(doc) {
    const v = doc.decisao_texto;
    return String(Array.isArray(v) ? v[0] : v || '').trim();
  }

  /**
   * A base NÃO tem campo de tipo: acórdão e resolução têm o mesmo padrão de
   * número e o mesmo nome de arquivo. A heurística é o prefixo do dispositivo
   * (30.619 docs começam "RESOLVEM").
   */
  tipoDocumento(doc) {
    return /^\s*resolvem\b/i.test(this.dispositivo(doc)) ? 'RESOLUÇÃO' : 'ACÓRDÃO';
  }

  /**
   * Trechos do destaque: os pedaços de ementa/decisão/conteúdo onde a busca
   * casou, com <em> em volta do termo. É o único acesso ao TEXTO do acórdão que
   * a API nova dá (ressalva 3) — não é o inteiro teor, e não deve ser citado
   * como se fosse. Sem `destaque: true` na busca, vem vazio.
   * @returns {Array<string>} trechos com as marcas removidas
   */
  trechos(doc) {
    const v = doc.trechos;
    const lista = Array.isArray(v) ? v : (v ? [v] : []);
    return lista
      .map((t) => String(t)
        .replace(/<\/?em>/g, '')
        .replace(/&#x2F;/g, '/')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/­/g, '')
        .replace(/ /g, ' ')
        .trim())
      .filter(Boolean);
  }

  /** Melhor texto citável: ementa quando existe, senão o dispositivo. */
  textoCitavel(doc) {
    return this.ementa(doc) || this.dispositivo(doc);
  }

  /** URL estável (permalink) do PDF original do documento. */
  pdfUrl(doc) {
    return doc.arquivo_pdf ? `${PDF_BASE}/${encodeURIComponent(doc.arquivo_pdf)}` : null;
  }

  /**
   * Ressalva 4: o corpo servido é um COPY BINARY do PostgreSQL com o PDF
   * dentro. Fatia de %PDF até o último %%EOF; se não achar, devolve como veio.
   * @private
   */
  static _desembrulharPdf(buf) {
    const ini = buf.indexOf('%PDF');
    if (ini < 0) return buf;
    const fim = buf.lastIndexOf('%%EOF');
    return buf.slice(ini, fim >= 0 ? fim + 5 : buf.length);
  }

  /** Baixa o PDF original, já desembrulhado do PGCOPY. @returns {Buffer} */
  async baixarPdf(doc) {
    const url = this.pdfUrl(doc);
    if (!url) throw new Error(`documento ${doc.id} sem arquivo_pdf`);
    return CARFNavigator._desembrulharPdf(await this._req(url, { binario: true }));
  }

  /**
   * Texto que a API ainda entrega por documento: cabeçalho de identificação +
   * ementa + dispositivo (+ trechos do destaque, quando houver). O arquivo diz
   * no cabeçalho que o inteiro teor está só no PDF — não há como confundir
   * este .txt com o inteiro teor que a base antiga servia (ressalva 3).
   */
  textoDoCard(doc) {
    const linhas = [
      `Processo: ${doc.processo || '-'}`,
      `Acórdão/Resolução: ${doc.decisao || '-'}`,
      `Órgão: ${[doc.turma, doc.camara, doc.secao].filter(Boolean).join(' / ') || '-'}`,
      `Relator: ${(doc.relator || '-').trim()}`,
      `Sessão: ${CARFNavigator.fromApiDate(doc.dt_sessao) || '-'}`,
      `Publicação: ${CARFNavigator.fromApiDate(doc.dt_publicacao) || '-'}`,
      `PDF (inteiro teor): ${this.pdfUrl(doc) || '-'}`,
      '',
      'ATENÇÃO: a API da Pesquisa de Acórdãos do CARF não expõe mais o texto',
      'integral do acórdão (desde 28/11/2026). Abaixo vão a EMENTA e o',
      'DISPOSITIVO como a base os devolve; o inteiro teor está só no PDF.',
      '',
      '## EMENTA',
      this.ementa(doc) || '(sem ementa na base)',
      '',
      '## DECISÃO',
      this.dispositivo(doc) || '(sem dispositivo na base)',
    ];
    const trechos = this.trechos(doc);
    if (trechos.length) {
      linhas.push('', '## TRECHOS ONDE A BUSCA CASOU (destaque da API, não é o inteiro teor)');
      trechos.forEach((t, i) => linhas.push(`[${i + 1}] ${t}`));
    }
    return `${linhas.join('\n')}\n`;
  }

  /**
   * Grava o que existe de um documento. `formats`: 'pdf' (inteiro teor) e/ou
   * 'txt' (ementa + dispositivo, sufixo -ementa.txt). @returns {Array<string>}
   */
  async salvarDocumento(doc, outputDir, options = {}) {
    const formats = options.formats ?? ['pdf'];
    fs.mkdirSync(outputDir, { recursive: true });
    const base = sanitizeFilename(doc.decisao || doc.id);
    const written = [];
    // o PDF vem primeiro: é ele o inteiro teor, e `arquivo` do index.json é o [0]
    if (formats.includes('pdf')) {
      const file = `${base}.pdf`;
      fs.writeFileSync(path.join(outputDir, file), await this.baixarPdf(doc));
      written.push(file);
    }
    if (formats.includes('txt')) {
      const file = `${base}-ementa.txt`;
      fs.writeFileSync(path.join(outputDir, file), this.textoDoCard(doc), 'utf-8');
      written.push(file);
    }
    return written;
  }

  /** Grava um lote com index.json, no contrato de batchDownload. */
  async baixarLote(docs, outputDir, options = {}) {
    const log = options.log ?? console.log;
    const formats = options.formats ?? ['pdf'];
    fs.mkdirSync(outputDir, { recursive: true });

    const downloaded = [];
    for (let i = 0; i < docs.length; i++) {
      const d = docs[i];
      const label = d.decisao || d.id;
      try {
        const files = await this.salvarDocumento(d, outputDir, { formats });
        log(`  [${i + 1}/${docs.length}] ${label} → ${files.join(', ')}`);
        downloaded.push({ id: d.id, numeroDecisao: d.decisao, arquivo: files[0] ?? null });
      } catch (err) {
        log(`  [${i + 1}/${docs.length}] FALHOU ${label}: ${err.message}`);
        downloaded.push({ id: d.id, numeroDecisao: d.decisao, arquivo: null, downloadError: err.message });
      }
    }

    const indexPath = path.join(outputDir, 'index.json');
    fs.writeFileSync(indexPath, JSON.stringify(downloaded, null, 2), 'utf-8');
    log(`Index salvo em: ${indexPath}`);
    return downloaded;
  }
}

CARFNavigator.BASE_URL = BASE_URL;
CARFNavigator.API_URL = API_URL;
CARFNavigator.PDF_BASE = PDF_BASE;
CARFNavigator.ROWS_MAX = ROWS_MAX;
CARFNavigator.MAX_OFFSET = MAX_OFFSET;
CARFNavigator.FACETS = FACETS;
CARFNavigator.CAMPOS_DATA = CAMPOS_DATA;
CARFNavigator.FORA_DO_AR = FORA_DO_AR;

module.exports = CARFNavigator;
