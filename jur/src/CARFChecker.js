// src/CARFChecker.js
const CARFNavigator = require('./CARFNavigator');

/**
 * Checker do CARF: consulta por número + auditoria anti-alucinação.
 *
 * ⚠️ O CARF NÃO USA NUMERAÇÃO CNJ (é processo ADMINISTRATIVO fiscal):
 *   - processo: NNNNN.NNNNNN/AAAA-DD (17 dígitos) — ex. 13890.000160/2006-17
 *   - decisão (acórdão/resolução): NNNN-NNN.NNN — ex. 2802-000.639
 * Por isso este checker NÃO importa src/cnj.js, e o DataJud NÃO cobre o CARF
 * (não é Judiciário). A única fonte é a própria base oficial.
 *
 * ⚠️ A DECISÃO SÓ COM MÁSCARA (medido em 28/11/2026, na API nova): o filtro
 * `decisao` com "2802000639" devolve 0 EM SILÊNCIO e com "2802-000.639"
 * devolve 1. O nº de PROCESSO a API normaliza (os dois jeitos acham), mas
 * formatarProcesso mantém a citação igual à da tela oficial.
 *
 * CLI: node src/CARFChecker.js <numero-processo | nº-decisão --decisao>
 */
class CARFChecker {
  constructor(options = {}) {
    this.timeout = options.timeout ?? 60000;
    this.log = options.log ?? (() => {});
    this.navigator = options.navigator ?? new CARFNavigator({
      timeout: this.timeout,
      log: this.log,
    });
  }

  /**
   * Consulta por número de PROCESSO administrativo fiscal.
   * @returns {Object} {numeroProcesso, encontrado, fonte, julgados: [...]}
   */
  async consultarProcesso(numero) {
    const formatado = CARFNavigator.formatarProcesso(numero);
    const data = await this.navigator.buscar({
      filtros: { processo: [formatado] },
      tamanho: CARFNavigator.ROWS_MAX,
    });

    return {
      numeroProcesso: formatado,
      encontrado: (data.total ?? 0) > 0,
      fonte: 'api-carf',
      julgados: (data.resultados || []).map((d) => this._resumo(d)),
    };
  }

  /**
   * Consulta por número de DECISÃO (acórdão/resolução) — o número citável.
   * @returns {Object} {numeroDecisao, encontrado, fonte, julgados: [...]}
   */
  async consultarDecisao(numero) {
    const formatado = CARFNavigator.formatarDecisao(numero);
    const data = await this.navigator.buscar({
      filtros: { decisao: [formatado] },
      tamanho: 10,
    });

    return {
      numeroDecisao: formatado,
      encontrado: (data.total ?? 0) > 0,
      fonte: 'api-carf',
      julgados: (data.resultados || []).map((d) => this._resumo(d)),
    };
  }

  /** @private */
  _resumo(d) {
    return {
      id: d.id,
      tipoDocumento: this.navigator.tipoDocumento(d),
      numeroDecisao: d.decisao,
      numeroProcesso: d.processo,
      orgaoJulgador: [d.turma, d.camara, d.secao].filter(Boolean).join(' / '),
      relator: (d.relator || '').trim(),
      dataSessao: CARFNavigator.fromApiDate(d.dt_sessao),
      dataPublicacao: CARFNavigator.fromApiDate(d.dt_publicacao),
      temEmenta: Boolean(this.navigator.ementa(d)),
      ementa: this.navigator.ementa(d).slice(0, 600),
      pdf: this.navigator.pdfUrl(d),
    };
  }

  /**
   * Auditoria: amostra N resultados e reconsulta cada um pelo número da
   * DECISÃO, confirmando que o MESMO documento (campo `id`) volta da base.
   * @returns {Object} {verificados, confirmados, divergentes, detalhes}
   */
  async verificarResultados(results, options = {}) {
    const amostra = Math.min(options.amostra ?? 5, results.length);
    const log = options.log ?? (() => {});
    const passo = Math.max(1, Math.floor(results.length / amostra));
    const detalhes = [];

    for (let i = 0; i < results.length && detalhes.length < amostra; i += passo) {
      const r = results[i];
      const numero = r.numeroDecisao || r.decisao;
      const item = { indice: i, numeroDecisao: numero, id: r.id, confirmado: false, motivo: '' };
      try {
        const res = await this.consultarDecisao(numero);
        if (!res.encontrado) {
          item.motivo = 'decisão não encontrada na base do CARF';
        } else if (r.id && !res.julgados.some((j) => String(j.id) === String(r.id))) {
          item.motivo = `decisão existe mas o documento ${r.id} não retornou ` +
            `(ids: ${res.julgados.map((j) => j.id).join(', ')})`;
        } else {
          item.confirmado = true;
        }
      } catch (err) {
        item.motivo = `erro na consulta: ${err.message}`;
      }
      log(`  verificando ${numero}: ${item.confirmado ? 'OK' : item.motivo}`);
      detalhes.push(item);
    }

    const confirmados = detalhes.filter((d) => d.confirmado).length;
    return {
      verificados: detalhes.length,
      confirmados,
      divergentes: detalhes.length - confirmados,
      detalhes,
    };
  }
}

module.exports = CARFChecker;

// CLI: node src/CARFChecker.js <numero> [--decisao]
if (require.main === module) {
  const numero = process.argv[2];
  const porDecisao = process.argv.includes('--decisao');
  if (!numero) {
    console.error('Uso: node src/CARFChecker.js <numero-processo> | <nº-decisão> --decisao');
    process.exit(2);
  }
  const checker = new CARFChecker();
  (porDecisao ? checker.consultarDecisao(numero) : checker.consultarProcesso(numero))
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
      process.exit(res.encontrado ? 0 : 1);
    })
    .catch((err) => {
      console.error('Erro:', err.message);
      process.exit(1);
    });
}
