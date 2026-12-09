const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const da = require('../src/STJDadosAbertos');

// O node:sqlite do Node 22.14 não tem FTS5; a imagem Docker (Node 22.23) tem. Os testes do índice
// pulam com motivo explícito em vez de falhar num Node antigo.
let semFts5 = null;
try {
  const { DatabaseSync } = require('node:sqlite');
  new DatabaseSync(':memory:').exec('CREATE VIRTUAL TABLE t USING fts5(x)');
} catch (e) {
  semFts5 = `node:sqlite sem FTS5 neste Node (${process.version}); use >= 22.23`;
}

// Monta um .zip em memória (deflate) igual aos do STJ: <SeqDocumento>.txt.
function zipar(arquivos) {
  const locais = [], central = [];
  let off = 0;
  for (const [nome, conteudo] of Object.entries(arquivos)) {
    const dados = Buffer.from(conteudo, 'utf8');
    const comp = zlib.deflateRawSync(dados);
    const n = Buffer.from(nome);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(dados.length, 22); lh.writeUInt16LE(n.length, 26);
    locais.push(lh, n, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(8, 10);
    ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(dados.length, 24); ch.writeUInt16LE(n.length, 28);
    ch.writeUInt32LE(off, 42);
    central.push(ch, n);
    off += 30 + n.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(Object.keys(arquivos).length, 8);
  eocd.writeUInt16LE(Object.keys(arquivos).length, 10); eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locais, cd, eocd]);
}

const ACORDAO = 'ACÓRDÃO<br>Vistos e relatados estes autos em que são partes as acima indicadas, acordam os Ministros da SEXTA TURMA do Superior Tribunal de Justiça, em Sessão Virtual de 29/05/2025 a 04/06/2025, por unanimidade, negar provimento ao recurso.<br>EMENTA<br>AGRAVO REGIMENTAL EM HABEAS CORPUS. AUXÍLIO-ACIDENTE NÃO.<br>Agravo regimental improvido.<br>RELATÓRIO<br>Trata-se de agravo &amp; outros.<br>EMENTA<br>AGRAVO REGIMENTAL EM HABEAS CORPUS. REPETIDA.<br>VOTO<br>Nego provimento.';
const ACORDAO_TURMA = 'ACÓRDÃO<br>Vistos, acordam os Ministros da Turma, por unanimidade, rejeitar os embargos.<br>EMENTA<br>Embargos de declaração. Tráfico de drogas.<br>VOTO<br>Rejeito.';
const DECISAO = 'DECISÃO<br>Trata-se de recurso especial sobre auxílio-acidente e termo inicial do benefício previdenciário.<br>Publique-se.<br>EMENTA';

test('limparTexto troca <br> por quebra e decodifica entidades', () => {
  assert.equal(da.limparTexto('a<br>b &amp; c<br/>&#186;'), 'a\nb & c\nº');
  assert.equal(da.extrairEmenta(da.limparTexto('EMENTA\rPROCESSUAL CIVIL.\r1. Texto.\rACÓRDÃO\rVistos')), 'PROCESSUAL CIVIL.\n1. Texto.', '2022–2023: quebra só com \\r');
});

test('extrairEmenta pega o PRIMEIRO bloco EMENTA e para na próxima seção', () => {
  const e = da.extrairEmenta(da.limparTexto(ACORDAO));
  assert.equal(e, 'AGRAVO REGIMENTAL EM HABEAS CORPUS. AUXÍLIO-ACIDENTE NÃO.\nAgravo regimental improvido.');
  assert.equal(da.extrairEmenta(da.limparTexto(DECISAO)), null, 'decisão com "EMENTA" vazio no fim não tem ementa');
});

test('extrairOrgao reconhece o órgão nomeado e devolve null para "da Turma"', () => {
  assert.equal(da.extrairOrgao(da.limparTexto(ACORDAO)), 'SEXTA TURMA');
  assert.equal(da.extrairOrgao('acordam os Ministros da PRIMEIRA SEÇÃO do Superior'), 'PRIMEIRA SEÇÃO');
  assert.equal(da.extrairOrgao(da.limparTexto(ACORDAO_TURMA)), null);
});

test('extrairDataJulgamento: fim da sessão virtual, sessão simples e "Brasília, dd de mês de aaaa"', () => {
  assert.equal(da.extrairDataJulgamento(ACORDAO), '2025-06-04');
  assert.equal(da.extrairDataJulgamento('em Sessão de 12/03/2024, por maioria'), '2024-03-12');
  assert.equal(da.extrairDataJulgamento('Publique-se.\nBrasília, 05 de junho de 2025.'), '2025-06-05');
  assert.equal(da.extrairDataJulgamento(DECISAO), null);
});

test('parseProcesso e partirSigla separam recurso e classe', () => {
  assert.deepEqual(da.parseProcesso('HC 997282', 'AgRg  '), { classe: 'HC', numero: '997282', identificacao: 'AgRg no HC 997282' });
  assert.deepEqual(da.parseProcesso('REsp 1.809.043', null), { classe: 'REsp', numero: '1809043', identificacao: 'REsp 1809043' });
  assert.deepEqual(da.partirSigla('AgInt nos EDcl no REsp'), { classe: 'REsp', recurso: 'AgInt nos EDcl' });
  assert.deepEqual(da.partirSigla('REsp'), { classe: 'REsp', recurso: null });
});

test('traduzirConsulta: operadores do SCON viram FTS5 e cada termo vira frase segura', () => {
  assert.equal(da.traduzirConsulta('auxílio-acidente termo inicial'), '"auxílio-acidente" AND "termo" AND "inicial"');
  assert.equal(da.traduzirConsulta('"redução da capacidade" ou sequela'), '"redução da capacidade" OR "sequela"');
  assert.equal(da.traduzirConsulta('tráfico não privilegiado'), '"tráfico" NOT "privilegiado"');
  assert.equal(da.traduzirConsulta('previdenci$ e (rural ou urbano)'), '"previdenci"* AND ( "rural" OR "urbano" )');
  assert.equal(da.traduzirConsulta('e ou'), '');
  assert.equal(da.traduzirConsulta('a"b'), '"a" AND "b"', 'aspas soltas não quebram o FTS5');
});

test('interpretarNumero: classe+número, recurso, registro e CNJ', () => {
  assert.deepEqual(da.interpretarNumero('REsp 1809043'), { tipo: 'recurso', recurso: null, classe: 'REsp', numero: '1809043' });
  assert.deepEqual(da.interpretarNumero('AgInt no AREsp 3.111.835'), { tipo: 'recurso', recurso: 'AgInt', classe: 'AREsp', numero: '3111835' });
  assert.deepEqual(da.interpretarNumero('2019/0116080-0'), { tipo: 'registro', registro: '201901160800' });
  assert.equal(da.interpretarNumero('0000538-97.2015.4.05.8500').tipo, 'cnj');
});

test('lerZip lê o formato do STJ (deflate)', () => {
  const z = da.lerZip(zipar({ '1.txt': 'olá', '2.txt': ACORDAO }));
  assert.deepEqual(z.map((a) => [a.nome, a.dados.toString('utf8').slice(0, 3)]), [['1.txt', 'olá'], ['2.txt', 'ACÓ']]);
});

test('diasDasIntegras: só de 04/01/2021 em diante, e o metadado republicado mais novo vence', () => {
  const r = (name, url, position, size = 1) => ({ name, url, position, size, last_modified: `m${position}` });
  const dias = da.diasDasIntegras([
    r('20191120.zip', 'x/textos20191120.zip', 0), r('metadados20191120', 'x/metadados20191120.json', 1),
    r('dicionariointegrasdecisoes.csv', 'x/d.csv', 2),
    r('metadados20210104', 'x/a.json', 3), r('20210104.zip', 'x/textos20210104.zip', 4),
    r('metadados20210104', 'x/b.json', 5),
  ]);
  assert.equal(dias.length, 1);
  assert.equal(dias[0].dia, '20210104');
  assert.equal(dias[0].metadados.url, 'x/b.json');
  assert.equal(dias[0].textos.url, 'x/textos20210104.zip');
  // 02/05/2022: o zip está cadastrado com URL ".../download/___"; vale o nome.
  const semExt = da.diasDasIntegras([{ name: 'metadados20220502.json', url: 'x/m.json', position: 1 }, { name: '20220502.zip', url: 'x/download/___', position: 2 }]);
  assert.equal(semExt[0].textos.url, 'x/download/___');
  // Fev–abr e jul/2022: um arquivo por mês.
  const mensal = da.diasDasIntegras([{ name: 'metadados202202.json', url: 'x/m2.json', position: 1 }, { name: '202202.zip', url: 'x/___', position: 2 },
    { name: 'metadados20220301.json', url: 'x/d.json', position: 3 }, { name: 'dicionariointegrasdecisoes.csv', url: 'x/d.csv', position: 0 }, { name: 'metadados202012.json', url: 'x/velho.json', position: 0 }]);
  assert.deepEqual(mensal.map((d) => [d.dia, d.textos?.url || null]), [['202202', 'x/___'], ['20220301', null]]);
});

function meta(seq, tipo, processo, extra = {}) {
  return { SeqDocumento: seq, dataPublicacao: '2025-06-10', tipoDocumento: tipo, numeroRegistro: `2025000000${seq}`, processo, dataRecebimento: '2025-04-16', 'dataDistribuição': '2025-04-22', NM_MINISTRO: 'SEBASTIÃO REIS JÚNIOR', recurso: 'AgRg  ', teor: 'Negando', descricaoMonocratica: null, assuntos: '5847', ...extra };
}

function indiceDeTeste() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-stj-da-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  da.ingerirDia(db, {
    dia: '20250610',
    metadados: [
      meta(11, 'ACÓRDÃO', 'HC 997282'),
      meta(12, 'DECISAO', 'REsp 2000001', { recurso: '', NM_MINISTRO: 'SÉRGIO KUKINA' }),
      meta(13, 'ACORDAO', 'AREsp 3000001', { NM_MINISTRO: 'TEODORO SILVA SANTOS' }), // sem texto no zip (lacuna)
    ],
    textos: da.lerZip(zipar({ '11.txt': ACORDAO, '12.txt': DECISAO })),
    urlMetadados: 'https://exemplo/metadados20250610.json',
    urlTextos: 'https://exemplo/textos20250610.zip',
  });
  da.ingerirEspelhos(db, {
    registros: [
      { id: 900, numeroProcesso: 3000001, numeroRegistro: 202500000013, siglaClasse: 'AgRg no AREsp', nomeOrgaoJulgador: 'SEGUNDA TURMA', ministroRelator: 'TEODORO SILVA SANTOS', dataPublicacao: 'DJE        DATA:10/06/2025', ementa: 'TRIBUTÁRIO. CONTRIBUIÇÃO PREVIDENCIÁRIA. AUXÍLIO-ACIDENTE.', dataDecisao: '20250603', decisao: 'Vistos...', referenciasLegislativas: 'LEG:FED LEI:008213 ANO:1991 ART:00086', teseJuridica: null },
      { id: 901, numeroProcesso: 4000001, numeroRegistro: 201900000001, siglaClasse: 'REsp', nomeOrgaoJulgador: 'PRIMEIRA TURMA', ministroRelator: 'X', dataPublicacao: '', ementa: 'antigo', dataDecisao: '20191010' },
    ],
    orgaoPadrao: 'SEGUNDA TURMA', arquivo: 'espelhos:T2:20250630', url: 'https://exemplo/esp.json',
  });
  return db;
}

test('ingestão: tipo canônico, texto, ementa, órgão e lacuna de texto preservada como ficha', { skip: semFts5 || false }, () => {
  const db = indiceDeTeste();
  const linhas = db.prepare('SELECT seq, tipo, tem_texto, orgao, data_julgamento, identificacao FROM documentos ORDER BY seq').all().map((r) => ({ ...r }));
  assert.deepEqual(linhas, [
    { seq: 11, tipo: 'ACÓRDÃO', tem_texto: 1, orgao: 'SEXTA TURMA', data_julgamento: '2025-06-04', identificacao: 'AgRg no HC 997282' },
    { seq: 12, tipo: 'DECISÃO', tem_texto: 1, orgao: null, data_julgamento: null, identificacao: 'REsp 2000001' },
    { seq: 13, tipo: 'ACÓRDÃO', tem_texto: 0, orgao: null, data_julgamento: null, identificacao: 'AgRg no AREsp 3000001' },
  ]);
  assert.equal(db.prepare('SELECT count(*) n FROM espelhos').get().n, 1, 'espelho de 2019 fica fora do escopo (04/01/2021+)');
});

test('republicação sem texto não apaga o texto já indexado', { skip: semFts5 || false }, () => {
  const db = indiceDeTeste();
  da.ingerirDia(db, { dia: '20250610', metadados: [meta(11, 'ACÓRDÃO', 'HC 997282')], textos: [] });
  const r = db.prepare('SELECT tem_texto, orgao FROM documentos WHERE seq = 11').get();
  assert.equal(r.tem_texto, 1);
  assert.equal(r.orgao, 'SEXTA TURMA');
});

test('busca: acento indiferente, base, órgão, relator sem acento e espelho cobrindo a lacuna', { skip: semFts5 || false }, () => {
  const db = indiceDeTeste();
  const todas = da.buscar(db, 'auxilio acidente', { base: 'todas' });
  assert.deepEqual(todas.map((r) => r.id).sort(), ['stj-da:11', 'stj-da:12', 'stj-esp:900'].sort());
  const esp = todas.find((r) => r.id === 'stj-esp:900');
  assert.equal(esp.fonteEmenta, 'espelho');
  assert.equal(esp.orgaoJulgador, 'SEGUNDA TURMA');
  assert.ok(todas.avisos.some((a) => /ESPELHO/.test(a)));

  assert.deepEqual(da.buscar(db, 'auxílio', { base: 'monocratica' }).map((r) => r.id), ['stj-da:12']);
  assert.deepEqual(da.buscar(db, 'agravo', { orgaos: ['T6'] }).map((r) => r.id), ['stj-da:11']);
  assert.deepEqual(da.buscar(db, '', { base: 'todas', relator: 'sergio kukina' }).map((r) => r.id), ['stj-da:12']);
  assert.deepEqual(da.buscar(db, '', { ementa: 'auxilio', base: 'acordao' }).map((r) => r.id).sort(), ['stj-da:11', 'stj-esp:900']);
  assert.throws(() => da.buscar(db, 'x', { base: 'sumula' }), /só no SCON/);
});

test('busca por data de julgamento cai na publicação para quem não tem data no texto, e avisa', { skip: semFts5 || false }, () => {
  const db = indiceDeTeste();
  const r = da.buscar(db, 'auxílio', { base: 'monocratica', dataInicio: '01/06/2025', dataFim: '30/06/2025' });
  assert.deepEqual(r.map((x) => x.id), ['stj-da:12']);
  assert.ok(r.avisos.some((a) => /PUBLICAÇÃO/.test(a)));
  assert.equal(r[0].trecho.startsWith('Trata-se de recurso especial'), true, 'sem ementa: devolve trecho');
});

test('consulta por número: íntegra, recurso e espelho; CNJ é recusado com motivo', { skip: semFts5 || false }, () => {
  const db = indiceDeTeste();
  const c = da.consultar(db, 'AgRg no AREsp 3000001');
  assert.equal(c.encontrado, true);
  assert.deepEqual(c.julgados.map((j) => j.id).sort(), ['stj-da:13', 'stj-esp:900']);
  assert.equal(da.consultar(db, 'REsp 9999999').encontrado, false);
  assert.match(da.consultar(db, '0000538-97.2015.4.05.8500').motivo, /CNJ/);
});

test('inferirOrgaos: "Ministros da Turma" recebe o órgão dominante do mesmo ministro no ano, marcado', { skip: semFts5 || false }, () => {
  const db = indiceDeTeste();
  const metas = [];
  const textos = {};
  for (let i = 0; i < 6; i++) { metas.push(meta(100 + i, 'ACÓRDÃO', `HC ${500 + i}`)); textos[`${100 + i}.txt`] = ACORDAO; }
  metas.push(meta(200, 'ACÓRDÃO', 'HC 600'));
  textos['200.txt'] = ACORDAO_TURMA;
  da.ingerirDia(db, { dia: '20250611', metadados: metas, textos: da.lerZip(zipar(textos)) });
  assert.equal(da.inferirOrgaos(db), 1);
  const r = da.buscar(db, 'embargos', { base: 'acordao' });
  assert.equal(r[0].orgaoJulgador, 'SEXTA TURMA');
  assert.equal(r[0].orgaoInferido, true);
  assert.ok(r.avisos.some((a) => /DEDUZIDO/.test(a)));
});

test('conferirNaFonte confere o SeqDocumento e o processo no arquivo oficial do dia', { skip: semFts5 || false }, async () => {
  const db = indiceDeTeste();
  const j = da.consultar(db, 'AgRg no HC 997282').julgados[0];
  const oficial = [meta(11, 'ACÓRDÃO', 'HC 997282')];
  const fetchFn = async () => ({ ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify(oficial)) });
  assert.equal((await da.conferirNaFonte(j, { fetchFn })).confirmado, true);
  const outro = async () => ({ ok: true, arrayBuffer: async () => Buffer.from(JSON.stringify([meta(11, 'ACÓRDÃO', 'HC 1')])) });
  const r = await da.conferirNaFonte(j, { fetchFn: outro });
  assert.equal(r.confirmado, false);
  assert.match(r.motivo, /HC 1/);
});

test('sincronizar: baixa o que falta, pula o que não mudou e refaz os dias recentes', { skip: semFts5 || false }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jur-stj-sync-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  const pedidos = [];
  const recursos = [
    { name: 'metadados20250610', url: 'https://x/metadados20250610.json', position: 1, size: 1, last_modified: 'a' },
    { name: '20250610.zip', url: 'https://x/textos20250610.zip', position: 2, size: 1, last_modified: 'a' },
    { name: 'metadados20250611', url: 'https://x/metadados20250611.json', position: 3, size: 1, last_modified: 'a' },
  ];
  const fetchFn = async (url) => {
    pedidos.push(url);
    let corpo;
    if (url.includes('package_show')) corpo = JSON.stringify({ success: true, result: { resources: recursos } });
    else if (url.endsWith('.zip')) corpo = zipar({ '11.txt': ACORDAO });
    else if (url.includes('20250610')) corpo = JSON.stringify([meta(11, 'ACÓRDÃO', 'HC 997282')]);
    else corpo = JSON.stringify([meta(21, 'DECISÃO', 'REsp 1')]);
    return { ok: true, arrayBuffer: async () => Buffer.from(corpo) };
  };
  const r1 = await da.sincronizar(db, { refazerDias: 0, espelhos: false, fetchFn });
  assert.equal(r1.dias, 2);
  assert.equal(r1.comTexto, 1);
  pedidos.length = 0;
  const r2 = await da.sincronizar(db, { refazerDias: 0, espelhos: false, fetchFn });
  assert.equal(r2.dias, 0, 'nada mudou: nada baixado além da lista');
  assert.equal(pedidos.length, 1);
  const r3 = await da.sincronizar(db, { refazerDias: 1, espelhos: false, fetchFn });
  assert.equal(r3.dias, 1, 'o dia mais recente é refeito');
});

test('stj-sync: desligado sem JUR_STJ_SYNC=1; ligado agenda a carga inicial e a diária, e roda a CLI', async () => {
  const { ligarSincronizacaoStj } = require('../servidor/stj-sync');
  assert.equal(ligarSincronizacaoStj({ env: {} }), null);
  assert.equal(ligarSincronizacaoStj({ env: { JUR_STJ_SYNC: '1' } }), null, 'sem JUR_STJ_INDICE não liga');
  const agendados = [];
  const chamadas = [];
  const { EventEmitter } = require('node:events');
  const spawnFn = (bin, args, opts) => {
    chamadas.push({ args, indice: opts.env.JUR_STJ_INDICE });
    const f = new EventEmitter();
    f.stdout = new EventEmitter(); f.stderr = new EventEmitter();
    setImmediate(() => { f.stdout.emit('data', JSON.stringify({ success: true, dias: 1, registros: 2, comTexto: 2, espelhos: 0, erros: [], estatisticas: { publicacaoAte: '03/12/2026' } }) + '\n'); f.emit('close', 0); });
    return f;
  };
  const logs = [];
  const s = ligarSincronizacaoStj({
    env: { JUR_STJ_SYNC: '1', JUR_STJ_INDICE: path.join(os.tmpdir(), 'nao-existe-stj.sqlite') },
    spawnFn, esperar: (ms, fn) => agendados.push({ ms, fn }), log: (m) => logs.push(m), agora: () => Date.UTC(2026, 11, 7, 12),
  });
  assert.equal(agendados.length, 2, 'carga inicial (sem índice) + diária');
  assert.equal(agendados[0].ms, 5 * 60e3);
  assert.equal(agendados[1].ms, Date.UTC(2026, 11, 8, 9) - Date.UTC(2026, 11, 7, 12), 'próximas 06:00 de SP = 09:00 UTC');
  const r = await s.rodar();
  assert.equal(r.codigo, 0);
  assert.deepEqual(chamadas[0].args.slice(1), ['stj', '--sync', '--json', '--refazer-dias', '30']);
  assert.match(logs[0], /1 dias · 2 registros/);
});

// Regressão: no índice real (2,5 mi de documentos, 34 GB) uma busca com espelho lia a tabela
// inteira para cada espelho, porque o NOT EXISTS e a consulta por número não tinham índice em numero.
test('número do processo tem índice: espelho e consulta por número não varrem documentos', { skip: semFts5 || false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stj-plano-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  const plano = (sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all().map((r) => r.detail).join(' | ');
  const naoExiste = plano(`SELECT count(*) FROM espelhos e WHERE NOT EXISTS (SELECT 1 FROM documentos d WHERE d.numero = e.numero
    AND upper(d.classe) = upper(e.classe) AND d.tipo = 'ACÓRDÃO' AND d.tem_texto = 1)`);
  assert.doesNotMatch(naoExiste, /SCAN d(\s|$)/, naoExiste);
  const porNumero = plano("SELECT * FROM documentos WHERE numero = '1' AND upper(classe) = upper('REsp')");
  assert.doesNotMatch(porNumero, /SCAN documentos/, porNumero);
});

// Regressão: em 2022–2023 o STJ publicou os metadados em outro formato, e a carga real pulou
// 559 mil registros de 2023 sem avisar. Registro copiado de metadados20230602.json.
test('ingestão: formato 2022–2023 (seqDocumento, ministro, datas em ms, recurso por extenso) e registro pulado é contado', { skip: semFts5 || false }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stj-fmt-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  const m2023 = { seqDocumento: 191936615, dataPublicacao: 1685674800000, tipoDocumento: 'ACÓRDÃO', numeroRegistro: '202300292291', processo: 'AREsp 2299207    ', dataRecebimento: 1675303200000, dataDistribuicao: 1677639600000, ministro: 'ANTONIO CARLOS FERREIRA', recurso: 'AGRAVO INTERNO', teor: 'Negando', descricaoMonocratica: null, assuntos: '9607;9607' };
  const r = da.ingerirDia(db, { dia: '20230602', metadados: [m2023, { processo: 'REsp 1' }], textos: da.lerZip(zipar({ '20230602/191936615.txt': ACORDAO })) });
  assert.deepEqual([r.registros, r.comTexto, r.pulados], [2, 1, 1]);
  const d = db.prepare('SELECT * FROM documentos WHERE seq = 191936615').get();
  assert.equal(d.data_publicacao, '2023-06-02', 'meia-noite de Brasília, não o dia UTC');
  assert.equal(d.data_distribuicao, '2023-03-01');
  assert.equal(d.ministro, 'ANTONIO CARLOS FERREIRA');
  assert.equal(d.identificacao, 'AgInt no AREsp 2299207');
  assert.equal(da.consultar(db, 'AgInt no AREsp 2299207').totalExato, 1);
});

test('sincronizar acusa registros pulados como erro', { skip: semFts5 || false }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stj-pul-'));
  const db = da.abrirIndice(path.join(dir, 'i.sqlite'));
  const ckan = { success: true, result: { resources: [{ name: 'metadados20230602.json', url: 'https://x/metadados20230602.json', position: 1 }] } };
  const fetchFn = async (url) => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from(JSON.stringify(/package_show/.test(url) ? ckan : [{ processo: 'REsp 1' }])) });
  const rel = await da.sincronizar(db, { espelhos: false, fetchFn });
  assert.match(rel.erros.join('\n'), /integras:20230602: 1 de 1 registros sem número de documento/);
});
