// jur/tests/tjal-relator.test.js
// O `-r` do TJAL era um no-op SILENCIOSO até a 1.5.4: o cjsg ignora texto livre em `nmAgente` e
// devolvia o acervo inteiro como se estivesse filtrado. Medido em 01/12/2026, `dano moral` em
// ago/2026, 2º grau, acórdãos:
//
//   sem relator                              1.416
//   nmAgente = nome certo                    1.416
//   nmAgente = nome sem acento               1.416
//   nmAgente = "Zzzz Nao Existe Xyz"         1.416   <- o nome inventado filtra igual ao certo
//   entidade codigoCr=11460 (popup)            190   <- 20/20 cards da relatora pedida
//
// Quem filtra é a ENTIDADE do popup "Relatores". A sentinela não pegava porque a página 1 vinha
// dominada por aquela relatora de qualquer jeito (15 de 20) e a conferência passava por sorte.
// Mesma armadilha e mesmo conserto do TJMS (24/10/2026).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const TJALNavigator = require('../src/TJALNavigator');
const TJALCrawler = require('../src/TJALCrawler');

const AGENTE = { codigoCr: '11460', codigoTr: '11460', nome: 'Juíza Conv. Maria Lúcia de Fátima Barbosa Pirauá' };
const OUTRA = { codigoCr: '2048', codigoTr: '2048', nome: 'Maria Lúcia Fátima Barbosa Pirauá' };

// Uma linha da grid, no formato medido: `beanValue` antes de `property` nas células ocultas e o
// nome no `title` da célula visível.
const linhaGrid = (a, i) => `<tr id="linha_${i}" class="fundoClaro">`
  + `<td><div beanValue="${a.codigoCr}" property="codigoCr"></div></td>`
  + `<td><div beanValue="${a.codigoTr}" property="codigoTr"></div></td>`
  + `<td property="nmAgente" title="${a.nome}">${a.nome}</td></tr>`;

test('a entidade do popup vai no corpo; o nome solto NAO filtra e fica so espelhando a tela', () => {
  const soNome = new URLSearchParams(TJALNavigator.corpo({ query: 'dano moral', relator: AGENTE.nome }));
  assert.equal(soNome.get('nmAgente'), AGENTE.nome);
  assert.equal(soNome.get('agenteSelectedEntitiesList'), '', 'sem entidade o cjsg nao filtra nada');
  assert.equal(soNome.get('codigoCr'), '');

  const comEntidade = new URLSearchParams(TJALNavigator.corpo({
    query: 'dano moral', relator: AGENTE.nome, agentes: [AGENTE],
  }));
  assert.equal(comEntidade.get('codigoCr'), '11460');
  assert.equal(comEntidade.get('codigoTr'), '11460');
  assert.equal(comEntidade.get('contadoragente'), '1');
  assert.equal(comEntidade.get('contadorMaioragente'), '1');
  assert.equal(comEntidade.get('nmAgente'), AGENTE.nome);
  assert.equal(comEntidade.get('dados.agentes[0].codigoCr'), '11460');
  assert.equal(comEntidade.get('dados.agentes[0].nmAgente'), AGENTE.nome);
  // o nome vai DUPLAMENTE escapado dentro da lista de entidades — é o formato do SAJ
  assert.equal(comEntidade.get('agenteSelectedEntitiesList'),
    'DivID=divagente11460;11460;^dados.agentes[0].codigoCr=11460^dados.agentes[0].codigoTr=11460'
    + `^dados.agentes[0].nmAgente=${encodeURIComponent(encodeURIComponent(AGENTE.nome))}$`);
});

test('duas entidades do mesmo magistrado: o cjsg une a selecao e o nmAgente vira o rotulo da tela', () => {
  const p = new URLSearchParams(TJALNavigator.corpo({ query: 'dano moral', agentes: [AGENTE, OUTRA] }));
  assert.equal(p.get('contadoragente'), '2');
  assert.equal(p.get('codigoCr'), '', 'com mais de uma entidade a tela nao manda codigo unico');
  assert.equal(p.get('nmAgente'), '2 Registros selecionados');
  assert.equal(p.get('dados.agentes[1].codigoCr'), '2048');
});

test('agente sem codigoCr e descartado: entidade pela metade filtraria errado em silencio', () => {
  const p = new URLSearchParams(TJALNavigator.corpo({
    query: 'x', relator: 'alguem', agentes: [{ codigoTr: '9', nome: 'sem codigo' }],
  }));
  assert.equal(p.get('agenteSelectedEntitiesList'), '');
  assert.equal(p.get('nmAgente'), 'alguem', 'cai no espelho da tela, nao inventa entidade');
});

test('parsearGridAgentes le codigoCr/codigoTr/nome das linhas da grid', () => {
  const agentes = TJALNavigator.parsearGridAgentes(
    `<table>${linhaGrid(AGENTE, 0)}${linhaGrid(OUTRA, 1)}</table>`,
  );
  assert.deepEqual(agentes, [AGENTE, OUTRA]);
  assert.deepEqual(TJALNavigator.parsearGridAgentes('<table></table>'), [],
    'grid vazia e "relator nao cadastrado", nao "sem filtro"');
});

test('codigoTr ausente herda o codigoCr, como a grid faz', () => {
  const html = '<tr id="linha_0"><td><div beanValue="77" property="codigoCr"></div></td>'
    + '<td property="nmAgente" title="Des. Fulano">Des. Fulano</td></tr>';
  assert.deepEqual(TJALNavigator.parsearGridAgentes(html), [{ codigoCr: '77', codigoTr: '77', nome: 'Des. Fulano' }]);
});

test('o crawler resolve o trecho em entidades antes de buscar', async () => {
  const pedidos = [];
  const crawler = new TJALCrawler({
    log: () => {},
    navigator: {
      resolverRelatores: async (trecho) => { pedidos.push(trecho); return [AGENTE, OUTRA]; },
      buscar: async (f) => { pedidos.push(f.agentes.map((a) => a.codigoCr).join('+')); return { totais: {}, total: 0, resultados: [], formularioDeVolta: true, avisoIntervalo: false }; },
    },
  });
  await crawler.search('dano moral', { relator: 'Pirauá' }, { maxPaginas: 1 });
  assert.deepEqual(pedidos, ['Pirauá', '11460+2048']);
});

test('trecho que nao casa com entidade nenhuma e ERRO, nao busca sem filtro', async () => {
  let buscou = false;
  const crawler = new TJALCrawler({
    log: () => {},
    navigator: {
      resolverRelatores: async () => [],
      buscar: async () => { buscou = true; return { totais: { A: 0 }, total: 0, resultados: [] }; },
    },
  });
  await assert.rejects(crawler.search('dano moral', { relator: 'Zzzz Nao Existe Xyz' }, {}), (e) => {
    assert.match(e.message, /não consta do cadastro de relatores do cjsg do TJAL/);
    // ✅ aqui o acento NAO conta (medido): nao herde a mensagem do TJMS, onde conta
    assert.match(e.message, /acento NÃO conta aqui/);
    assert.match(e.message, /Juiz 1 Turma Recursal Unificada/, 'nos Colegios Recursais o cadastro e generico');
    return true;
  });
  assert.equal(buscou, false, 'buscar com relator que nao existe devolveria o acervo inteiro "filtrado"');
});

test('varios relatores separados por virgula, sem repetir entidade', async () => {
  const crawler = new TJALCrawler({
    log: () => {},
    navigator: { resolverRelatores: async (t) => (t === 'Pirauá' ? [AGENTE, OUTRA] : [OUTRA]) },
  });
  const agentes = await crawler.resolverRelatores('Pirauá, Maria Lúcia Fátima');
  assert.deepEqual(agentes.map((a) => a.codigoCr), ['11460', '2048']);
});
