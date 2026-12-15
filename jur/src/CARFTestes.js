// src/CARFTestes.js
const CARFCrawler = require('./CARFCrawler');
const CARFChecker = require('./CARFChecker');
const CARFNavigator = require('./CARFNavigator');

/**
 * Suíte de integração do CARF (API pública da Pesquisa de Acórdãos). Roda
 * contra o site de verdade.
 *   node src/CARFTestes.js            todos
 *   node src/CARFTestes.js <n>        só o teste n
 *
 * Cada teste cobre uma linha do critério de aceite do CLAUDE-CODEGEN §7 e as
 * RESSALVAS do CLAUDE-CARF.md — o que quebra em silêncio se o site mudar.
 *
 * ⚠️ Reescrita em 28/11/2026: o `/solr/acordaos2/browse` morreu (HTTP 404) e a
 * base passou a ser `/api/busca`. Testes de `conteudo_txt` e de "OR ignorado"
 * saíram porque o que eles afirmavam deixou de ser verdade.
 */

const QUERY = 'aposentadoria';
const PROCESSO_CONHECIDO = '13890.000160/2006-17';
const DECISAO_CONHECIDA = '2802-000.639';
const ID_CONHECIDO = '4738988';
const pausa = (ms = 2000) => new Promise((r) => setTimeout(r, ms));

const testes = [];
const teste = (nome, fn) => testes.push({ nome, fn });

const ok = (cond, msg) => {
  if (!cond) throw new Error(msg);
  return true;
};

teste('busca simples devolve resultados com ementa completa', async () => {
  const c = new CARFCrawler({ log: () => {} });
  const r = await c.search(QUERY, {}, { maxPages: 1 });
  ok(r.length > 0, 'busca não devolveu resultados');
  ok(r.totalResults > 10000, `total suspeito: ${r.totalResults} (aposentadoria tinha 18.825)`);
  ok(r[0].ementa.length > 100, `ementa curta demais: ${r[0].ementa.length} chars`);
  ok(r[0].numeroDecisao && r[0].id, 'resultado sem numeroDecisao/id');
  ok(r[0].processo, 'resultado sem número de processo');
  return `${r.length} resultados de ${r.totalResults}; ementa ${r[0].ementa.length} chars`;
});

teste('RESSALVA 3: a API não devolve o texto integral, só trechos do destaque', async () => {
  const c = new CARFCrawler({ log: () => {}, includeFullText: true });
  const r = await c.search(QUERY, {}, { maxPages: 1, maxResults: 3 });
  ok(r.length > 0, 'busca não devolveu resultados');
  ok(r[0].trechos && r[0].trechos.length > 0, 'destaque não veio: `trechos` vazio');
  ok(r[0].trechos.every((t) => !t.includes('<em>')), 'marcas <em> não foram removidas dos trechos');
  ok(!('inteiroTeor' in r[0]), 'o resultado trouxe `inteiroTeor` — a API não serve mais o texto');
  ok(r.avisos.some((a) => /não devolve mais o texto integral/.test(a)),
    'o aviso de que o inteiro teor só existe em PDF não foi emitido');
  // se um dia a API voltar a expor o texto, este teste cai e o doc precisa mudar
  const nav = new CARFNavigator({ log: () => {} });
  let recusou = false;
  try {
    await nav.buscar({ texto: QUERY, tamanho: 1, campos: ['conteudo'] });
  } catch (err) {
    recusou = /campo desconhecido|requisicao_invalida/i.test(err.message);
  }
  ok(recusou, 'a API aceitou `campos` — ATUALIZE a ressalva 3: o texto pode ter voltado');
  return `${r[0].trechos.length} trecho(s) no 1º resultado; `
    + 'parâmetro `campos` segue recusado';
});

teste('filtro de data de sessão restringe de fato', async () => {
  const c = new CARFCrawler({ log: () => {} });
  const tudo = await c.search(QUERY, {}, { maxPages: 1, maxResults: 1 });
  await pausa();
  const so2024 = await c.search(QUERY, {
    dataSessaoInicio: '01/01/2024', dataSessaoFim: '31/12/2024',
  }, { maxPages: 1, maxResults: 1 });
  ok(so2024.totalResults > 0, 'filtro de 2024 zerou — deveria ter ~1.022');
  ok(so2024.totalResults < tudo.totalResults / 5,
    `filtro não restringiu: ${so2024.totalResults} vs ${tudo.totalResults}`);
  return `${tudo.totalResults} sem filtro → ${so2024.totalResults} em 2024`;
});

teste('datas de sessão e de publicação são filtros DIFERENTES', async () => {
  const c = new CARFCrawler({ log: () => {} });
  const sessao = await c.search(QUERY, {
    dataSessaoInicio: '01/01/2024', dataSessaoFim: '31/12/2024',
  }, { maxPages: 1, maxResults: 1 });
  await pausa();
  const pub = await c.search(QUERY, {
    dataPubInicio: '01/01/2024', dataPubFim: '31/12/2024',
  }, { maxPages: 1, maxResults: 1 });
  ok(sessao.totalResults !== pub.totalResults,
    `sessão e publicação deram igual (${sessao.totalResults}) — filtro ignorado?`);
  return `sessão 2024: ${sessao.totalResults} × publicação 2024: ${pub.totalResults}`;
});

teste('paginação anda, é estável 2× e sem sobreposição', async () => {
  const nav = new CARFNavigator({ log: () => {} });
  const p1a = await nav.buscar({ texto: QUERY, pagina: 1, tamanho: 10 });
  await pausa();
  const p1b = await nav.buscar({ texto: QUERY, pagina: 1, tamanho: 10 });
  const p2 = await nav.buscar({ texto: QUERY, pagina: 2, tamanho: 10 });
  const ids = (r) => r.resultados.map((d) => d.id).join(',');
  ok(p1a.resultados.length === 10, `página 1 veio com ${p1a.resultados.length} itens`);
  ok(ids(p1a) === ids(p1b), 'a MESMA página devolveu ids diferentes em 2 execuções');
  const s1 = new Set(p1a.resultados.map((d) => d.id));
  ok(!p2.resultados.some((d) => s1.has(d.id)), 'páginas 1 e 2 se sobrepõem');
  return 'página 1 estável; pág1 ∩ pág2 = vazio';
});

teste('RESSALVA 7: tamanho ≤ 100 e janela de 20.000 (limite_paginacao)', async () => {
  const nav = new CARFNavigator({ log: () => {} });
  const cheia = await nav.buscar({ texto: QUERY, pagina: 1, tamanho: 100 });
  ok(cheia.resultados.length === 100, `tamanho 100 devolveu ${cheia.resultados.length}`);
  let barrou = '';
  try {
    await nav.buscar({ texto: QUERY, pagina: 201, tamanho: 100 });
  } catch (err) {
    barrou = err.message;
  }
  ok(/limite_paginacao/.test(barrou), `offset acima de 20.000 não foi barrado: ${barrou || 'passou'}`);
  const c = new CARFCrawler({ log: () => {}, pageSize: 100 });
  const r = await c.search(QUERY, {}, { maxPages: 1 });
  ok(r.avisos.some((a) => /janela navegável/.test(a)) || r.totalResults <= CARFNavigator.MAX_OFFSET,
    'total acima de 20.000 sem o aviso de janela navegável');
  return `100 por página; página 201 recusada pela API (${CARFNavigator.MAX_OFFSET} navegáveis)`;
});

teste('filtro de seção muda a contagem (CSRF < total)', async () => {
  const c = new CARFCrawler({ log: () => {} });
  const tudo = await c.search(QUERY, {}, { maxPages: 1, maxResults: 1 });
  await pausa();
  const csrf = await c.search(QUERY, {
    secao: 'Câmara Superior de Recursos Fiscais',
  }, { maxPages: 1, maxResults: 1 });
  ok(csrf.totalResults > 0, 'CSRF zerou — string do facet mudou?');
  ok(csrf.totalResults < tudo.totalResults, 'filtro de seção não restringiu');
  return `${tudo.totalResults} sem filtro → ${csrf.totalResults} na CSRF`;
});

teste('facetas e sugestões alimentam o --listar', async () => {
  const c = new CARFCrawler({ log: () => {} });
  const filtros = await c.listarFiltros();
  for (const nome of Object.keys(CARFNavigator.FACETS)) {
    ok(Array.isArray(filtros[nome]) && filtros[nome].length > 0, `facet ${nome} vazio`);
    ok(filtros[nome][0].valor && filtros[nome][0].docs > 0, `facet ${nome} sem valor/contagem`);
  }
  await pausa();
  const sug = await c.navigator.sugerir('relator', 'rayd');
  ok(sug.length > 0 && /rayd/i.test(sug[0].valor), 'sugestão de relator não casou');
  return `${Object.keys(filtros).length} facets; ${sug.length} sugestão(ões) para "rayd"`;
});

teste('RESSALVA 5: o filtro de matéria morreu e o Crawler recusa em vez de ignorar', async () => {
  const c = new CARFCrawler({ log: () => {} });
  let erro = '';
  try {
    await c.search(QUERY, { materia: 'IRPF' }, { maxPages: 1 });
  } catch (err) {
    erro = err.message;
  }
  ok(/não tem mais filtro de matéria/.test(erro), `materia não foi recusada: ${erro || 'passou'}`);
  const caps = await c.navigator.capacidades();
  ok(!caps.campos.some((x) => x.id === 'materia'),
    'o campo `materia` VOLTOU em /api/capacidades — ATUALIZE a ressalva 5');
  return 'filtro recusado com mensagem própria; campo ausente das capacidades';
});

teste('consulta por número de PROCESSO (com e sem máscara) acha o julgado', async () => {
  const ch = new CARFChecker({ log: () => {} });
  const res = await ch.consultarProcesso(PROCESSO_CONHECIDO);
  ok(res.encontrado, `processo conhecido não encontrado: ${PROCESSO_CONHECIDO}`);
  ok(res.julgados.some((j) => j.numeroDecisao === DECISAO_CONHECIDA),
    `decisão ${DECISAO_CONHECIDA} não veio nos julgados`);
  await pausa();
  const crus = await ch.consultarProcesso(PROCESSO_CONHECIDO.replace(/\D/g, ''));
  ok(crus.encontrado, 'a API deixou de normalizar o processo sem máscara');
  return `${res.julgados.length} julgado(s); dígitos crus também encontram`;
});

teste('RESSALVA 6: a DECISÃO sem máscara dá 0 — formatarDecisao é obrigatório', async () => {
  const nav = new CARFNavigator({ log: () => {} });
  const sem = await nav.buscar({ filtros: { decisao: [DECISAO_CONHECIDA.replace(/\D/g, '')] }, tamanho: 1 });
  ok(sem.total === 0, `decisão sem máscara deveria dar 0, deu ${sem.total} — a base mudou?`);
  const ch = new CARFChecker({ log: () => {} });
  const res = await ch.consultarDecisao(DECISAO_CONHECIDA.replace(/\D/g, ''));
  ok(res.encontrado, 'o Checker não normalizou os 10 dígitos para a máscara');
  return 'dígitos crus = 0 na base; o Checker formata e encontra';
});

teste('consulta por número de DECISÃO e auditoria --verificar', async () => {
  const ch = new CARFChecker({ log: () => {} });
  const res = await ch.consultarDecisao(DECISAO_CONHECIDA);
  ok(res.encontrado, `decisão conhecida não encontrada: ${DECISAO_CONHECIDA}`);
  ok(res.julgados.some((j) => String(j.id) === ID_CONHECIDO),
    `id esperado ${ID_CONHECIDO} não veio`);
  const audit = await ch.verificarResultados([
    { id: ID_CONHECIDO, numeroDecisao: DECISAO_CONHECIDA },
  ], { amostra: 1 });
  ok(audit.confirmados === 1, 'auditoria não confirmou o documento conhecido');
  return `decisão confirmada, id ${ID_CONHECIDO}`;
});

teste('RESSALVA 4: PDF em /documentos, 200 sem sessão e desembrulhado do PGCOPY', async () => {
  const nav = new CARFNavigator({ log: () => {} });
  const data = await nav.buscar({ filtros: { decisao: [DECISAO_CONHECIDA] }, tamanho: 1 });
  ok(data.resultados.length === 1, 'doc conhecido sumiu');
  const doc = data.resultados[0];
  ok((nav.pdfUrl(doc) || '').startsWith(CARFNavigator.PDF_BASE),
    `PDF fora de ${CARFNavigator.PDF_BASE}: ${nav.pdfUrl(doc)}`);
  const pdf = await nav.baixarPdf(doc);
  ok(pdf.slice(0, 4).toString() === '%PDF', `PDF não começa em %PDF: ${pdf.slice(0, 8).toString('hex')}`);
  ok(pdf.length > 50000, `PDF pequeno demais: ${pdf.length} bytes`);
  return `PDF íntegro com ${pdf.length} bytes (wrapper PGCOPY removido)`;
});

teste('RESSALVA 2: OR agora É disjunção (era ignorado na base antiga)', async () => {
  const nav = new CARFNavigator({ log: () => {} });
  const and = await nav.buscar({ texto: 'vale transporte', tamanho: 1 });
  await pausa();
  const or = await nav.buscar({ texto: 'vale OR transporte', tamanho: 1 });
  ok(or.total > and.total * 2,
    `OR não ampliou (E=${and.total}, OR=${or.total}) — se voltou a ser ignorado, ATUALIZE o CLAUDE-CARF.md`);
  await pausa();
  const frase = await nav.buscar({ texto: '"vale transporte"', tamanho: 1 });
  ok(frase.total > 0 && frase.total < and.total, `frase exata não restringiu: ${frase.total} vs ${and.total}`);
  return `E=${and.total} < OR=${or.total}; frase exata=${frase.total}`;
});

teste('RESSALVA 1: o caminho do Solr antigo está morto (404)', async () => {
  const nav = new CARFNavigator({ log: () => {}, retries: 0 });
  let msg = '';
  try {
    await nav._req(`${CARFNavigator.BASE_URL}/solr/acordaos2/browse?q=*:*&wt=json`, {});
  } catch (err) {
    msg = err.message;
  }
  ok(/HTTP 404/.test(msg), `o Solr antigo respondeu algo diferente de 404: ${msg || 'passou'}`);
  return 'o /solr/acordaos2/browse segue 404 — a API é a única porta';
});

// ---------------------------------------------------------------- runner
(async () => {
  const so = process.argv[2] ? parseInt(process.argv[2], 10) : null;
  const rodar = so ? [testes[so - 1]].filter(Boolean) : testes;
  if (!rodar.length) {
    console.error(`Teste ${so} não existe (1..${testes.length})`);
    process.exit(2);
  }
  let falhas = 0;
  for (let i = 0; i < rodar.length; i++) {
    const t = rodar[i];
    const n = so ?? i + 1;
    process.stdout.write(`[${n}/${testes.length}] ${t.nome}... `);
    try {
      const detalhe = await t.fn();
      console.log(`OK${detalhe ? ` — ${detalhe}` : ''}`);
    } catch (err) {
      falhas += 1;
      console.log(`FALHOU — ${err.message}`);
    }
    if (i < rodar.length - 1) await pausa();
  }
  console.log(falhas ? `\n${falhas} teste(s) falharam` : '\nTodos os testes passaram');
  process.exit(falhas ? 1 : 0);
})();
