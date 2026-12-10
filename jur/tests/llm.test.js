const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, it, before } = require('node:test');
const db = require('../servidor/db');
const jobs = require('../servidor/jobs');
const llm = require('../servidor/llm');
const ferramentas = require('../servidor/ferramentas');

let fila;
before(() => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-llm-'));
  fila = jobs.criarFila({
    con: db.abrir(path.join(dir, 'jur.db')),
    dirResultados: dir,
    executarFn: async () => ({ ok: true, total: 1, resultados: [], arquivo: null, erro: null }),
  });
});

/** Cliente falso com a mesma forma do SDK: .messages.stream(...) -> {on, finalMessage}. */
function clienteFalso(respostas) {
  let i = 0;
  return {
    messages: {
      stream(params) {
        const resposta = respostas[i++];
        const ouvintes = {};
        const p = {
          on(evento, fn) { ouvintes[evento] = fn; return p; },
          async finalMessage() {
            if (resposta instanceof Error) throw resposta;
            for (const bloco of resposta.content) {
              if (bloco.type === 'text' && ouvintes.text) ouvintes.text(bloco.text);
            }
            return resposta;
          },
          _params: params,
        };
        return p;
      },
    },
  };
}

describe('llm', () => {
  it('usa o model id exigido e nao manda parametro proibido', async () => {
    let capturado = null;
    const cliente = clienteFalso([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'oi' }] }]);
    const original = cliente.messages.stream.bind(cliente.messages);
    cliente.messages.stream = (p) => { capturado = p; return original(p); };

    await llm.conversar({ mensagens: [{ role: 'user', content: 'oi' }], cliente, deps: { fila } });
    assert.strictEqual(capturado.model, 'claude-opus-5');
    assert.strictEqual(capturado.max_tokens, 64000);
    assert.ok(!('temperature' in capturado), 'temperature devolve 400 no Opus 5');
    assert.ok(!JSON.stringify(capturado).includes('budget_tokens'), 'budget_tokens foi removido da API');
    assert.ok(!JSON.stringify(capturado).includes('"type":"disabled"'), 'nao desligue o thinking do Opus 5');
    assert.strictEqual(capturado.tools.length, ferramentas.definicoes().length,
      'o loop precisa publicar as MESMAS tools que ferramentas.js define — travar o numero aqui\n'
      + '     so obriga a editar o teste a cada tool nova, sem provar nada sobre o que foi enviado');
  });

  it('executa a tool pedida e devolve o resultado ao modelo', async () => {
    const cliente = clienteFalso([
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'listar_tribunais', input: { segmento: 'superior' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'o STF esta ok' }] },
    ]);
    const usadas = [];
    const r = await llm.conversar({
      mensagens: [{ role: 'user', content: 'quais superiores?' }],
      cliente, deps: { fila }, aoFerramenta: (n) => usadas.push(n),
    });
    assert.deepStrictEqual(usadas, ['listar_tribunais']);
    assert.match(r.texto, /STF esta ok/);
    const resultado = r.mensagens.find((m) => Array.isArray(m.content) && m.content[0] && m.content[0].type === 'tool_result');
    assert.ok(resultado, 'o tool_result precisa voltar para o modelo');
    assert.strictEqual(resultado.content[0].tool_use_id, 'tu1');
  });

  it('encaminha os deltas de texto', async () => {
    const cliente = clienteFalso([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'pedaco' }] }]);
    const pedacos = [];
    await llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila }, aoTexto: (t) => pedacos.push(t) });
    assert.deepStrictEqual(pedacos, ['pedaco']);
  });

  it('para no teto de iteracoes em vez de rodar para sempre', async () => {
    const semFim = Array.from({ length: 30 }, () => ({
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', id: 'x', name: 'listar_tribunais', input: {} }],
    }));
    const r = await llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso(semFim), deps: { fila }, maxIteracoes: 4 });
    assert.match(r.texto, /limite/i);
  });

  it('avisa quando o modelo recusa em vez de devolver texto vazio no fim', async () => {
    const cliente = clienteFalso([{ stop_reason: 'refusal', content: [] }]);
    const r = await llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila } });
    assert.notStrictEqual(r.texto, '', 'refusal com content vazio nao pode virar texto em branco');
    assert.match(r.texto, /recus/i);
  });

  it('nao chama a API se o signal ja chega abortado', async () => {
    const cliente = clienteFalso([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'nunca deveria rodar' }] }]);
    let chamadas = 0;
    const original = cliente.messages.stream.bind(cliente.messages);
    cliente.messages.stream = (p, o) => { chamadas++; return original(p, o); };

    const controlador = new AbortController();
    controlador.abort();
    await assert.rejects(
      () => llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila }, sinal: controlador.signal }),
      (e) => e.name === 'APIUserAbortError',
    );
    assert.strictEqual(chamadas, 0, 'nao deveria nem tentar chamar a API com o signal ja abortado');
  });

  it('aborta no meio do loop de tools e para de chamar a API de novo', async () => {
    const cliente = clienteFalso([
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'tu1', name: 'listar_tribunais', input: {} }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'nunca deveria rodar' }] },
    ]);
    let chamadas = 0;
    const original = cliente.messages.stream.bind(cliente.messages);
    cliente.messages.stream = (p, o) => { chamadas++; return original(p, o); };

    const controlador = new AbortController();
    await assert.rejects(
      () => llm.conversar({
        mensagens: [{ role: 'user', content: 'x' }],
        cliente, deps: { fila }, sinal: controlador.signal,
        aoFerramenta: () => controlador.abort(), // simula o cliente indo embora enquanto a tool roda
      }),
      (e) => e.name === 'APIUserAbortError',
    );
    assert.strictEqual(chamadas, 1, 'a primeira chamada ja tinha ido; a segunda nao deveria acontecer');
  });

  it('roda tools do mesmo turno em paralelo, preservando a ordem dos tool_result', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-llm-par-'));
    // 🔴 O que prova paralelismo é a SOBREPOSIÇÃO das duas execuções, não o relógio de
    // parede. A medição anterior era `duracao < 180` (paralelo ~150 ms, serial ~210 ms),
    // e os 30 ms de folga não cobrem o jitter de agendamento quando `node --test` roda os
    // 75 arquivos em paralelo: em 10/12/2026 o caso deu 182 ms e 183 ms — correto, e
    // vermelho — enquanto passava sozinho. Guardar a janela de cada execução é critério
    // MAIS forte, não mais frouxo: em série a segunda só começa depois de a primeira
    // terminar, e aí não há sobreposição nenhuma, por lenta que a máquina esteja.
    const janelas = [];
    const filaParalela = jobs.criarFila({
      con: db.abrir(path.join(dir, 'jur.db')),
      dirResultados: dir,
      executarFn: async (comando) => {
        // stf demora bem mais que trf2: em série, trf2 começaria depois de stf acabar.
        const atraso = comando === 'stf' ? 150 : 60;
        const comecou = Date.now();
        await new Promise((resolve) => { setTimeout(resolve, atraso); });
        janelas.push({ comando, comecou, terminou: Date.now() });
        return { ok: true, total: 1, resultados: [{ tribunal: comando }], arquivo: null, erro: null };
      },
    });
    const cliente = clienteFalso([
      {
        stop_reason: 'tool_use',
        content: [
          { type: 'tool_use', id: 'a-stf', name: 'buscar_jurisprudencia', input: { tribunal: 'stf', query: 'x' } },
          { type: 'tool_use', id: 'b-trf2', name: 'buscar_jurisprudencia', input: { tribunal: 'trf2', query: 'x' } },
        ],
      },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'pronto' }] },
    ]);

    const r = await llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila: filaParalela } });

    assert.equal(janelas.length, 2, 'as duas tools do turno precisam ter rodado');
    const [a, b] = janelas;
    const sobreposicao = Math.min(a.terminou, b.terminou) - Math.max(a.comecou, b.comecou);
    assert.ok(sobreposicao > 0,
      `esperava as duas tools rodando ao mesmo tempo; as janelas nao se sobrepoem `
      + `(${a.comando}: ${a.comecou}-${a.terminou}, ${b.comando}: ${b.comecou}-${b.terminou}) — parece serial`);

    const turnoDeResultados = r.mensagens.find((m) => Array.isArray(m.content) && m.content[0] && m.content[0].type === 'tool_result');
    assert.deepStrictEqual(turnoDeResultados.content.map((c) => c.tool_use_id), ['a-stf', 'b-trf2'],
      'a ordem do tool_result precisa bater com a ordem do tool_use, mesmo com trf2 terminando primeiro');
  });

  it('manda output_config.effort no opus e sonnet', async () => {
    for (const modelo of ['claude-opus-5', 'claude-sonnet-5']) {
      let capturado = null;
      const cliente = clienteFalso([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }]);
      const original = cliente.messages.stream.bind(cliente.messages);
      cliente.messages.stream = (p) => { capturado = p; return original(p); };
      await llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila }, modelo, esforco: 'low' });
      assert.strictEqual(capturado.model, modelo);
      assert.deepStrictEqual(capturado.output_config, { effort: 'low' });
      assert.ok(!('effort' in capturado), 'effort nao pode ir no topo do payload');
    }
  });

  it('NAO manda output_config no haiku, que rejeita o parametro', async () => {
    let capturado = null;
    const cliente = clienteFalso([{ stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }]);
    const original = cliente.messages.stream.bind(cliente.messages);
    cliente.messages.stream = (p) => { capturado = p; return original(p); };
    await llm.conversar({ mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila }, modelo: 'claude-haiku-4-5' });
    assert.strictEqual(capturado.model, 'claude-haiku-4-5');
    assert.ok(!('output_config' in capturado), 'haiku nao aceita output_config');
  });
});

/**
 * O escopo declarado pelo usuario entra no PROMPT, e e dai que vem a economia de chamada
 * de ferramenta: com o catalogo ja a vista, o modelo nao precisa gastar uma rodada
 * inteira chamando listar_tribunais so para descobrir onde pode buscar.
 */
describe('llm — escopo de tribunais no prompt do sistema', () => {
  function clienteEspiao(capturado) {
    return {
      messages: {
        stream(params) {
          capturado.params = params;
          const p = { on() { return p; }, async finalMessage() { return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }] }; } };
          return p;
        },
      },
    };
  }

  const rodar = async (escopo) => {
    const capturado = {};
    await llm.conversar({
      mensagens: [{ role: 'user', content: 'oi' }],
      cliente: clienteEspiao(capturado),
      deps: {},
      escopo,
    });
    return capturado.params.system;
  };

  it('sem escopo, o prompt fica como sempre foi', async () => {
    assert.strictEqual(await rodar(undefined), llm.SISTEMA);
  });

  it('com escopo, o prompt lista os tribunais ligados', async () => {
    const sistema = await rodar(['stf', 'trf4']);
    assert.notStrictEqual(sistema, llm.SISTEMA);
    assert.match(sistema, /\bstf\b/);
    assert.match(sistema, /\btrf4\b/);
  });

  it('o prompt dispensa explicitamente a chamada a listar_tribunais', async () => {
    const sistema = await rodar(['stf']);
    assert.match(sistema, /listar_tribunais/,
      'sem dizer que nao precisa chamar, o modelo chama assim mesmo e a economia nao acontece');
  });

  it('o prompt proibe buscar fora do escopo e proibe ler isso como ausencia de julgado', async () => {
    const sistema = await rodar(['stf']);
    assert.match(sistema, /desligad/i);
    assert.match(sistema, /nao ha jurisprudencia|não há jurisprudência|ausencia|ausência/i);
  });

  it('o prompt proibe trocar de tribunal por conta propria quando o pedido e indisponivel', async () => {
    const sistema = await rodar(['stf', 'trf4']);
    assert.match(sistema, /nao busque em outro tribunal|não busque em outro tribunal/i);
    assert.match(llm.SISTEMA, /indisponivel.*pergunte|pergunte.*indisponivel/is);
  });

  it('escopo vazio tambem entra no prompt — desligar tudo nao pode virar silencio', async () => {
    const sistema = await rodar([]);
    assert.notStrictEqual(sistema, llm.SISTEMA);
    assert.match(sistema, /nenhum tribunal/i);
  });
});

/**
 * `aoResultadoFerramenta` e o gancho que leva o jobId de volta a rota, para ela vincular
 * a busca a conversa. Precisa existir separado do `aoFerramenta`, que dispara ANTES da
 * execucao (para o cliente ja mostrar "buscando…") e portanto nao tem resultado nenhum
 * em maos.
 */
describe('llm — aviso de resultado de ferramenta', () => {
  function clienteComToolUse() {
    let i = 0;
    const respostas = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'buscar_jurisprudencia', input: { tribunal: 'stf', query: 'x' } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'pronto' }] },
    ];
    return {
      messages: {
        stream() {
          const r = respostas[i++];
          const p = { on() { return p; }, async finalMessage() { return r; } };
          return p;
        },
      },
    };
  }

  it('avisa com o nome, a entrada e o resultado — inclusive o jobId', async () => {
    const vistos = [];
    const fila = {
      enfileirar: () => ({ id: 'job-42', status: 'enfileirado' }),
      obter: () => ({ id: 'job-42', status: 'concluido', total: 3 }),
      aguardar: async () => ({ id: 'job-42', status: 'concluido', total: 3 }),
    };
    await llm.conversar({
      mensagens: [{ role: 'user', content: 'busca' }],
      cliente: clienteComToolUse(),
      deps: { fila, timeoutBuscaMs: 0 },
      aoResultadoFerramenta: (nome, entrada, resultado) => vistos.push({ nome, entrada, resultado }),
    });
    assert.strictEqual(vistos.length, 1);
    assert.strictEqual(vistos[0].nome, 'buscar_jurisprudencia');
    assert.strictEqual(vistos[0].entrada.tribunal, 'stf');
    assert.strictEqual(vistos[0].resultado.jobId, 'job-42');
  });

  it('sem o gancho, o loop roda igual — ele e opcional', async () => {
    const fila = {
      enfileirar: () => ({ id: 'j', status: 'enfileirado' }),
      obter: () => ({ id: 'j', status: 'concluido', total: 0 }),
      aguardar: async () => ({ id: 'j', status: 'concluido', total: 0 }),
    };
    const r = await llm.conversar({
      mensagens: [{ role: 'user', content: 'busca' }],
      cliente: clienteComToolUse(),
      deps: { fila, timeoutBuscaMs: 0 },
    });
    assert.strictEqual(r.texto, 'pronto');
  });

  it('gancho que lanca nao derruba o turno', async () => {
    const fila = {
      enfileirar: () => ({ id: 'j', status: 'enfileirado' }),
      obter: () => ({ id: 'j', status: 'concluido', total: 0 }),
      aguardar: async () => ({ id: 'j', status: 'concluido', total: 0 }),
    };
    const r = await llm.conversar({
      mensagens: [{ role: 'user', content: 'busca' }],
      cliente: clienteComToolUse(),
      deps: { fila, timeoutBuscaMs: 0 },
      aoResultadoFerramenta: () => { throw new Error('ouvinte quebrado'); },
    });
    assert.strictEqual(r.texto, 'pronto',
      'o vinculo com a conversa e util, mas nao vale perder a resposta inteira por causa dele');
  });
});

describe('ganchos por rodada', () => {
  const USO = { input_tokens: 1, output_tokens: 2, cache_read_tokens: 0, cache_write_tokens: 0, cost_usd: 0.01, generation_id: 'g' };
  const filaVazia = {
    enfileirar: () => ({ id: 'j', status: 'enfileirado' }),
    obter: () => ({ id: 'j', status: 'concluido', total: 0 }),
    aguardar: async () => ({ id: 'j', status: 'concluido', total: 0 }),
  };
  const rodadaTool = () => ({ stop_reason: 'tool_use', usage: USO, content: [{ type: 'tool_use', id: 't1', name: 'listar_tribunais', input: {} }] });
  const rodadaFim = (usage = USO) => ({ stop_reason: 'end_turn', usage, content: [{ type: 'text', text: 'ok' }] });

  it('chama antesDaRodada -> stream -> aoUsoDaRodada por rodada, com indices', async () => {
    const eventos = [];
    const cliente = clienteFalso([rodadaTool(), rodadaFim()]);
    const original = cliente.messages.stream.bind(cliente.messages);
    cliente.messages.stream = (p, o) => { eventos.push('stream'); return original(p, o); };
    const r = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila: filaVazia }, modelo: 'm-x',
      antesDaRodada: async (i) => { eventos.push(`antes${i}`); },
      aoUsoDaRodada: async (usage, i, ctx) => { eventos.push(`uso${i}:${usage.generation_id}:${ctx.modelo}`); },
    });
    assert.deepStrictEqual(eventos, ['antes0', 'stream', 'uso0:g:m-x', 'antes1', 'stream', 'uso1:g:m-x']);
    assert.strictEqual(r.rodadas, 2);
  });

  it('antesDaRodada lancando na 2a rodada aborta sem chamar o provedor e deixa a rodada 1 no historico', async () => {
    let chamadas = 0;
    const cliente = clienteFalso([rodadaTool(), rodadaFim()]);
    const original = cliente.messages.stream.bind(cliente.messages);
    cliente.messages.stream = (p, o) => { chamadas++; return original(p, o); };
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente, deps: { fila: filaVazia },
      antesDaRodada: async (i) => { if (i === 1) throw Object.assign(new Error('sem saldo'), { code: 'SEM_SALDO' }); },
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.code, 'SEM_SALDO');
    assert.strictEqual(chamadas, 1);
    assert.strictEqual(erro.mensagens.length, 3, 'user + assistant(tool_use) + user(tool_result)');
  });

  it('aoUsoDaRodada lancando propaga e as ferramentas da rodada nao rodam', async () => {
    let ferramentaRodou = false;
    const fila = { ...filaVazia, enfileirar: () => { ferramentaRodou = true; return { id: 'j', status: 'enfileirado' }; } };
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaTool(), rodadaFim()]), deps: { fila },
      aoUsoDaRodada: async () => { throw new Error('falha de cobranca'); },
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.message, 'falha de cobranca');
    assert.strictEqual(ferramentaRodou, false);
  });

  it('exigirUso sem usage lanca USAGE_MISSING e nao chama aoUsoDaRodada', async () => {
    let chamou = false;
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaFim(null)]), deps: { fila: filaVazia },
      exigirUso: true, aoUsoDaRodada: async () => { chamou = true; },
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.code, 'USAGE_MISSING');
    assert.strictEqual(erro.message, 'O provedor não informou o consumo desta resposta.');
    assert.strictEqual(chamou, false);
  });

  it('aoUsoDaRodada lancando numa rodada tool_use nao deixa tool_use solto no historico', async () => {
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaTool()]), deps: { fila: filaVazia },
      aoUsoDaRodada: async () => { throw new Error('falha de cobranca'); },
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.rodadas, 1);
    assert.deepStrictEqual(erro.mensagens, [{ role: 'user', content: 'x' }]);
  });

  it('USAGE_MISSING numa rodada tool_use nao deixa tool_use solto, mas mantem o texto', async () => {
    const resposta = { stop_reason: 'tool_use', usage: null, content: [
      { type: 'text', text: 'vou buscar' },
      { type: 'tool_use', id: 't1', name: 'listar_tribunais', input: {} },
    ] };
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([resposta]), deps: { fila: filaVazia },
      exigirUso: true,
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.code, 'USAGE_MISSING');
    assert.strictEqual(erro.rodadas, 1);
    assert.deepStrictEqual(erro.mensagens, [
      { role: 'user', content: 'x' },
      { role: 'assistant', content: [{ type: 'text', text: 'vou buscar' }] },
    ]);
  });

  it('USAGE_MISSING numa rodada so com tool_use nao empurra assistente vazio', async () => {
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([{ ...rodadaTool(), usage: null }]),
      deps: { fila: filaVazia }, exigirUso: true,
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.code, 'USAGE_MISSING');
    assert.strictEqual(erro.rodadas, 1);
    assert.deepStrictEqual(erro.mensagens, [{ role: 'user', content: 'x' }]);
  });

  it('aoUsoDaRodada lancando numa rodada end_turn mantem o historico completo', async () => {
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaFim()]), deps: { fila: filaVazia },
      aoUsoDaRodada: async () => { throw new Error('falha de cobranca'); },
    }).then(() => null, (e) => e);
    assert.strictEqual(erro.message, 'falha de cobranca');
    assert.strictEqual(erro.rodadas, 1);
    assert.strictEqual(erro.mensagens.length, 2);
    assert.strictEqual(erro.mensagens[1].role, 'assistant');
  });

  it('erro do provedor na 2a rodada sai com o historico: a rodada 1, ja paga, fica para a rota gravar', async () => {
    const provedor = Object.assign(new Error('502 do provedor'), { code: 'PROVIDER_ERROR', status: 502 });
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaTool(), provedor]), deps: { fila: filaVazia },
      exigirUso: true, aoUsoDaRodada: async () => {},
    }).then(() => null, (e) => e);
    assert.strictEqual(erro, provedor, 'o erro do provedor segue o mesmo, so ganha o historico');
    assert.strictEqual(erro.rodadas, 1);
    assert.deepStrictEqual(erro.mensagens.map((m) => m.role), ['user', 'assistant', 'user'], 'pergunta + tool_use + tool_result');
    assert.strictEqual(erro.mensagens[2].content[0].type, 'tool_result');
  });

  // O abort continua sendo o MESMO erro (a rota o reconhece pelo nome e, sem pedido de
  // parar, nao grava nada). O historico vai junto para o botao de parar: ali a rota grava
  // as rodadas completas e o texto parcial que ja estava na tela.
  it('abort no stream segue como o mesmo erro, com historico e texto parcial para o botao de parar', async () => {
    const abortado = Object.assign(new Error('abortado'), { name: 'APIUserAbortError' });
    const erro = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaTool(), abortado]), deps: { fila: filaVazia },
    }).then(() => null, (e) => e);
    assert.strictEqual(erro, abortado);
    assert.deepStrictEqual(erro.mensagens.map((m) => m.role), ['user', 'assistant', 'user'],
      'a rodada de ferramenta que terminou fica; a cortada nao entra no historico');
    assert.strictEqual(erro.textoParcial, '');
  });

  it('sem exigirUso, usage nulo passa sem chamar aoUsoDaRodada', async () => {
    let chamou = false;
    const r = await llm.conversar({
      mensagens: [{ role: 'user', content: 'x' }], cliente: clienteFalso([rodadaFim(null)]), deps: { fila: filaVazia },
      aoUsoDaRodada: async () => { chamou = true; },
    });
    assert.strictEqual(r.texto, 'ok');
    assert.strictEqual(chamou, false);
  });
});
