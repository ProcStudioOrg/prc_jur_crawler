// jur/tests/falcao-checker.test.js
// A consulta por número na base FALCÃO (TST + 24 TRTs + CSJT) é prova de existência:
// ela não pode confundir "a base respondeu que não há" com "a base não respondeu".
// O Falcão estrangula rajada com HTTP 429 por uma janela longa, e uma consulta por
// número bate nas 4 coleções em sequência — era assim que a falha 43 do FFD
// (trt9|vazio_suspeito, 5 ocorrências entre 25/10 e 28/11/2026) nascia: erro de
// coleção virava `encontrado: false` sem erro nenhum. Tudo offline: navigator falso.
const assert = require('node:assert');
const { describe, it } = require('node:test');
const FalcaoChecker = require('../src/FalcaoChecker');

const NUMERO = '0000860-84.2024.5.09.0195';

/** Navigator falso: `porColecao` diz o que cada coleção responde (array ou Error). */
function navegadorFalso(porColecao) {
  return {
    ementa: () => '',
    async pesquisar({ colecao }) {
      const r = porColecao[colecao];
      if (r instanceof Error) throw r;
      return { documentos: r ?? [] };
    },
  };
}

const doc = (extra = {}) => ({
  numeroProcesso: NUMERO,
  idDocumentoAcordao: '80764285',
  tribunal: 'TRT9',
  orgaoJulgadorPorExtenso: '2ª Turma',
  relator: 'ROSEMARIE DIEDRICHS PIMPAO',
  dataJulgamento: '28/10/2025',
  ...extra,
});

const checker = (porColecao) => new FalcaoChecker({
  tribunal: 'TRT9', codigoCNJ: 9, navigator: navegadorFalso(porColecao),
});

describe('FalcaoChecker.consultarProcesso: ausência só com base respondendo', () => {
  it('nenhuma coleção respondeu: erro, e não "não encontrado"', async () => {
    const estrangulado = new Error('HTTP 429 em pesquisa: limite de taxa do Falcão');
    await assert.rejects(
      () => checker({
        acordaos: estrangulado,
        sentencas: estrangulado,
        decisoesmonocraticas: estrangulado,
        recursorevista: estrangulado,
      }).consultarProcesso(NUMERO),
      (err) => {
        assert.match(err.message, /a base não respondeu em 4 de 4 coleção/);
        assert.match(err.message, /não dá para afirmar que 0000860-84\.2024\.5\.09\.0195 não existe/);
        assert.match(err.message, /HTTP 429/);
        assert.strictEqual(err.colecoesComErro.length, 4);
        return true;
      },
    );
  });

  it('zero achados com UMA coleção muda também é erro', async () => {
    await assert.rejects(
      () => checker({
        acordaos: [],
        sentencas: new Error('HTTP 502 em pesquisa: Bad Gateway'),
        decisoesmonocraticas: [],
        recursorevista: [],
      }).consultarProcesso(NUMERO),
      /a base não respondeu em 1 de 4 coleção\(ões\) \(sentencas\)/,
    );
  });

  it('a base respondeu e não achou: "não encontrado" de verdade, sem erro', async () => {
    const res = await checker({
      acordaos: [], sentencas: [], decisoesmonocraticas: [], recursorevista: [],
    }).consultarProcesso(NUMERO);
    assert.strictEqual(res.encontrado, false);
    assert.deepStrictEqual(res.graus, []);
    assert.strictEqual(res.avisos, undefined);
  });

  it('achou numa coleção e outra falhou: responde, mas avisa que pode faltar grau', async () => {
    const res = await checker({
      acordaos: [doc()],
      sentencas: new Error('HTTP 429 em pesquisa: limite de taxa do Falcão'),
      decisoesmonocraticas: [],
      recursorevista: [],
    }).consultarProcesso(NUMERO);
    assert.strictEqual(res.encontrado, true);
    assert.deepStrictEqual(res.graus, ['2']);
    assert.strictEqual(res.avisos.length, 1);
    assert.match(res.avisos[0], /A coleção sentencas não respondeu .*trajetória do processo entre os graus pode estar incompleta/);
  });

  it('o filtro exato continua valendo: vizinho não confirma processo', async () => {
    const res = await checker({
      acordaos: [doc({ numeroProcesso: '0000416-67.2024.5.09.4199' })],
      sentencas: [], decisoesmonocraticas: [], recursorevista: [],
    }).consultarProcesso(NUMERO);
    assert.strictEqual(res.encontrado, false);
  });
});
