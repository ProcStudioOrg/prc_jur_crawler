// src/CARFCrawler.js
const CARFNavigator = require('./CARFNavigator');

/**
 * Crawler do CARF — contencioso administrativo tributário federal.
 *
 * Como TJPA/TJDFT/TJCE, NÃO estende BaseCrawler/Playwright: a base é a API
 * pública da Pesquisa de Acórdãos (a mesma que o SPA oficial consome), que
 * devolve ementa e dispositivo no payload da busca. Contrato público idêntico
 * aos demais: search(query, filters, options) → Array (com .totalResults anexado).
 *
 * ⚠️ Desde 28/11/2026 o inteiro teor em TEXTO não existe mais nesta base: a API
 * não expõe `conteudo` (ressalva 3 do Navigator). `temInteiroTeor` passou a
 * significar "tem PDF original"; `inteiroTeorLink` é o PDF.
 */
class CARFCrawler {
  constructor(options = {}) {
    this.pageSize = Math.min(options.pageSize ?? 20, CARFNavigator.ROWS_MAX);
    // `includeFullText` mantém o nome da flag da CLI, mas o que entra no
    // resultado são os TRECHOS do destaque — é o que a API ainda dá de texto.
    this.includeFullText = options.includeFullText ?? false;
    this.log = options.log ?? console.log;
    this.navigator = options.navigator ?? new CARFNavigator({
      timeout: options.timeout ?? 60000,
      log: this.log,
    });
    this.avisos = [];
  }

  /** Documento cru da API → formato padrão do repo. */
  mapDocumento(d) {
    const ementa = this.navigator.ementa(d);
    const pdf = this.navigator.pdfUrl(d);
    const result = {
      // `id` (do índice) identifica o julgado; o nº do processo não serve —
      // um processo tem vários julgados. O número CITÁVEL é `decisao`.
      id: d.id,
      tipoDocumento: this.navigator.tipoDocumento(d),
      numeroDecisao: d.decisao || '',
      processo: d.processo || '',
      processoUrl: null,
      orgaoJulgador: [d.turma, d.camara, d.secao].filter(Boolean).join(' / '),
      turma: d.turma || '',
      camara: d.camara || '',
      secao: d.secao || '',
      // campo extinto na base nova (ressalva 5) — fica vazio para não quebrar
      // quem consome o formato do repo.
      materia: '',
      relator: (d.relator || '').trim(),
      dataJulgamento: CARFNavigator.fromApiDate(d.dt_sessao),
      dataPublicacao: CARFNavigator.fromApiDate(d.dt_publicacao),
      uf: '',
      ementa,
      temEmenta: Boolean(ementa),
      decisao: this.navigator.dispositivo(d),
      // permalink verificável: o PDF original responde 200 sem sessão
      inteiroTeorLink: pdf,
      // agora é "tem PDF": o texto extraído não volta mais na busca
      temInteiroTeor: Boolean(pdf),
      textoIndexado: d.arquivo_indexado !== 'N' && d.sem_conteudo !== 'S',
    };
    if (this.includeFullText) result.trechos = this.navigator.trechos(d);
    return result;
  }

  /** Filtros no estilo da CLI → corpo da API. @private */
  _buildCorpo(query, filters = {}) {
    if (filters.materia) {
      throw new Error('O CARF não tem mais filtro de matéria: o campo `materia` saiu da base ' +
        'na migração de 28/11/2026 (não está em /api/capacidades). Refine pelo texto da ementa ' +
        'ou use --secao/--camara/--turma.');
    }

    const corpo = {};
    if (query) corpo.texto = String(query);

    const filtros = {};
    for (const campo of ['secao', 'camara', 'turma', 'relator']) {
      if (filters[campo]) filtros[campo] = [String(filters[campo])];
    }
    if (Object.keys(filtros).length) corpo.filtros = filtros;

    const datas = {};
    const rangeSessao = CARFNavigator.rangeData(filters.dataSessaoInicio, filters.dataSessaoFim);
    if (rangeSessao) datas[CARFNavigator.CAMPOS_DATA.sessao] = rangeSessao;
    const rangePub = CARFNavigator.rangeData(filters.dataPubInicio, filters.dataPubFim);
    if (rangePub) datas[CARFNavigator.CAMPOS_DATA.publicacao] = rangePub;
    if (Object.keys(datas).length) corpo.datas = datas;

    // 'relevancia' é o default da API quando há texto; sem texto ela já ordena
    // por data da sessão desc. Só o pedido explícito de "recentes" vira ordem.
    if (filters.ordenacao === 'recentes') {
      corpo.ordem = { campo: CARFNavigator.CAMPOS_DATA.sessao, direcao: 'desc' };
    }

    if (query) corpo.destaque = true;
    return corpo;
  }

  /**
   * Busca principal. Mesmo contrato de BaseCrawler.search().
   * @param {string} query - texto livre: espaço = E implícito, OR = OU (funciona
   *   desde a base nova), NOT/-, "frase", curinga *.
   * @param {Object} filters - dataSessaoInicio/Fim, dataPubInicio/Fim
   *   (DD/MM/YYYY), secao, camara, turma, relator (strings exatas do facet —
   *   use --listar), ordenacao ('relevancia'|'recentes')
   * @param {Object} options - maxPages, maxResults
   */
  async search(query, filters = {}, options = {}) {
    const maxPages = options.maxPages ?? 10;
    const maxResults = options.maxResults ?? Infinity;
    const corpo = this._buildCorpo(query, filters);
    this.avisos = [];

    const allResults = [];
    let totalResults = null;

    for (let page = 1; page <= maxPages; page++) {
      // ressalva 7: a janela navegável termina em MAX_OFFSET; pedir além é HTTP 400.
      if ((page - 1) * this.pageSize >= CARFNavigator.MAX_OFFSET) {
        const aviso = `A navegação do CARF para nos primeiros ${CARFNavigator.MAX_OFFSET} ` +
          'resultados (limite da API). Refine com período ou seção para ver o resto.';
        this.avisos.push(aviso);
        this.log(`AVISO: ${aviso}`);
        break;
      }
      this.log(`Extraindo resultados da página ${page}...`);
      const data = await this.navigator.buscar({ ...corpo, pagina: page, tamanho: this.pageSize });
      if (totalResults === null) {
        totalResults = data.total ?? null;
        this.log(`Total no servidor: ${totalResults}${data.limitado ? ' (navegáveis: 20.000)' : ' (exato)'}`);
        if (data.limitado) {
          const aviso = `O total (${totalResults}) passa da janela navegável de ` +
            `${CARFNavigator.MAX_OFFSET} resultados: só os primeiros são paginináveis.`;
          this.avisos.push(aviso);
          this.log(`AVISO: ${aviso}`);
        }
      }
      if (data.parcial) {
        const aviso = 'A API do CARF respondeu PARCIAL nesta página (`parcial: true`): a base não ' +
          'concluiu a consulta e o total pode estar incompleto. Repita antes de concluir ausência.';
        if (!this.avisos.includes(aviso)) this.avisos.push(aviso);
        this.log(`AVISO: ${aviso}`);
      }
      const docs = data.resultados || [];
      allResults.push(...docs.map((d) => this.mapDocumento(d)));
      this.log(`${docs.length} resultados na página ${page} (acumulado: ${allResults.length})`);

      if (allResults.length >= maxResults) {
        allResults.length = maxResults;
        this.log(`Limite de maxResults (${maxResults}) atingido.`);
        break;
      }
      if (!docs.length || allResults.length >= totalResults) break;
    }

    // ressalva 3: o texto do acórdão só existe no PDF. Quem consome precisa saber.
    if (allResults.length) {
      const aviso = 'A API do CARF não devolve mais o texto integral do acórdão: cite a ementa/' +
        'dispositivo desta resposta e, para o inteiro teor, baixe o PDF do inteiroTeorLink.';
      this.avisos.push(aviso);
      this.log(`AVISO: ${aviso}`);
    }
    const semPdf = allResults.filter((r) => !r.temInteiroTeor);
    if (semPdf.length) {
      const aviso = `${semPdf.length} de ${allResults.length} documentos estão sem PDF original ` +
        '(`arquivo_pdf` vazio) — para esses só há ementa e dispositivo.';
      this.avisos.push(aviso);
      this.log(`AVISO: ${aviso}`);
    }

    allResults.totalResults = totalResults;
    allResults.avisos = this.avisos;
    return allResults;
  }

  /**
   * Grava o que a base ainda dá por documento: o PDF original (inteiro teor,
   * 1 GET por documento) e/ou o .txt de ementa + dispositivo.
   */
  async fetchInteiroTeorBatch(results, outputDir, options = {}) {
    const log = options.log ?? this.log;
    const docs = results.map((r) => ({
      id: r.id,
      decisao: r.numeroDecisao,
      processo: r.processo,
      turma: r.turma,
      camara: r.camara,
      secao: r.secao,
      relator: r.relator,
      dt_sessao: r.dataJulgamento ? CARFCrawler._paraIso(r.dataJulgamento) : '',
      dt_publicacao: r.dataPublicacao ? CARFCrawler._paraIso(r.dataPublicacao) : '',
      ementa: r.ementa,
      decisao_texto: r.decisao,
      trechos: r.trechos || [],
      arquivo_pdf: r.inteiroTeorLink ? decodeURIComponent(r.inteiroTeorLink.split('/').pop()) : null,
    }));
    return this.navigator.baixarLote(docs, outputDir, { log, formats: options.formats ?? ['pdf', 'txt'] });
  }

  /** DD/MM/YYYY → YYYY-MM-DD (o textoDoCard formata de volta). @private */
  static _paraIso(br) {
    const m = String(br).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    return m ? `${m[3]}-${m[2]}-${m[1]}` : '';
  }

  /** Domínio dos filtros com contagens (facetas da tela oficial). */
  async listarFiltros() {
    const ids = Object.values(CARFNavigator.FACETS);
    const data = await this.navigator.buscar({ tamanho: 1, facetas: ids });
    const out = {};
    for (const [nome, id] of Object.entries(CARFNavigator.FACETS)) {
      out[nome] = (data.facetas?.[id] ?? []).map((f) => ({ valor: f.valor, docs: f.total }));
    }
    return out;
  }
}

module.exports = CARFCrawler;
