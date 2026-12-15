'use strict';
// `jur stj` pela rota dos DADOS ABERTOS (padrão desde PRC-1476). O SCON continua em `jur stj --scon`.
const fs = require('node:fs');
const path = require('node:path');
const da = require('./STJDadosAbertos');
const comp = require('./STJComplemento');

// Flags do SCON que não existem nos dados abertos: erro explícito em vez de ignorar em silêncio.
const SO_NO_SCON = [
  ['uf', '--uf'], ['nota', '--nota'], ['repetitivos', '--repetitivos'],
];

function deveUsarScon(opts) {
  if (opts.scon) return true;
  if (opts.temas || opts.listarNotas) return true; // precedentes qualificados: outro host, não bloqueado
  return false;
}

const diasAtras = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);

// Acórdãos pelo PDF do STJ, decisões pelo DJEN. Erro de uma fonte não impede a outra.
// `refazerPdf` (--complementar-refazer-pdf) só roda com a trava na mão: apagar textos enquanto
// outra rodada baixa de novo os mesmos acórdãos perderia o que ela já refez.
async function complementar(db, { arquivo, desde, ate = null, limite = Infinity, intervaloMs = 4300, refazerPdf = false, log }) {
  const trava = comp.adquirirTrava(arquivo);
  if (!trava.ok) {
    if (refazerPdf) {
      const msg = `outra rodada de complemento em andamento (pid ${trava.pid}); --complementar-refazer-pdf não roda junto, nada foi apagado`;
      log(`complemento: ${msg}`);
      return { desde, pulado: msg, erros: [msg] };
    }
    log(`complemento: outra rodada em andamento (pid ${trava.pid}); esta pula`);
    return { desde, pulado: `outra rodada em andamento (pid ${trava.pid})`, erros: [] };
  }
  try {
    if (refazerPdf) {
      const r = comp.reabrirAcordaosPdf(db);
      log(r.jaFeito ? 'refazer: este índice já foi reaberto antes; a rodada só retoma a fila'
        : `refazer: ${r.reabertos} acórdãos do PDF voltaram para a fila`);
    }
    return await complementarComTrava(db, { desde, ate, limite, intervaloMs, log });
  } finally { trava.soltar(); }
}

async function complementarComTrava(db, { desde, ate, limite, intervaloMs, log }) {
  const erros = [];
  let acordaos = null;
  let decisoes = null;
  try {
    acordaos = await comp.complementarAcordaos(db, { desde, ate, limite, intervaloMs, log });
    if (acordaos.interrompido) erros.push(`complemento de acórdãos: ${acordaos.interrompido}`);
    log(`acórdãos: ${acordaos.preenchidos} preenchidos de ${acordaos.tentados} tentados (${acordaos.semDocumento} sem documento no STJ)`);
  } catch (e) { erros.push(`complemento de acórdãos: ${e.message}`); }
  try {
    decisoes = await comp.complementarDecisoes(db, { desde, ate, log });
    erros.push(...decisoes.erros);
    log(`decisões: ${decisoes.preenchidos} preenchidas de ${decisoes.candidatos} (${decisoes.semPublicacao} sem publicação no DJEN, ${decisoes.ambiguos} ambíguas)`);
  } catch (e) { erros.push(`complemento de decisões: ${e.message}`); }
  return { desde, acordaos, decisoes, erros };
}

function escrever(jsonMode, obj) {
  if (jsonMode) process.stdout.write(JSON.stringify(obj) + '\n');
  else console.log(JSON.stringify(obj, null, 2));
}

async function executar(opts, { log, jsonMode }) {
  const arquivo = opts.indice || da.caminhoIndice();

  if (opts.listarOrgaos) {
    escrever(jsonMode, { success: true, orgaos: Object.entries(da.ORGAOS).map(([codigo, o]) => ({ codigo, nome: o.nome })) });
    return 0;
  }

  if (opts.sync) {
    const db = da.abrirIndice(arquivo);
    log(`Sincronizando o índice ${arquivo} com dadosabertos.web.stj.jus.br (desde ${da.DESDE})...`);
    const rel = await da.sincronizar(db, {
      refazerDias: opts.refazerDias !== undefined ? parseInt(opts.refazerDias, 10) : 30,
      espelhos: !opts.semEspelhos,
      limiteDias: opts.limiteDias ? parseInt(opts.limiteDias, 10) : Infinity,
      log,
    });
    // Dias recentes que o STJ publicou sem texto: completa pelo PDF do julgamento eletrônico e pelo DJEN.
    if (!opts.semComplemento) {
      const dias = parseInt(opts.complementarDias ?? 45, 10);
      rel.complemento = await complementar(db, { arquivo, desde: diasAtras(dias), log });
      for (const e of rel.complemento.erros) rel.erros.push(e);
    }
    const stats = da.estatisticas(db);
    db.close();
    escrever(jsonMode, { success: rel.erros.length === 0, indice: arquivo, ...rel, estatisticas: stats });
    return rel.erros.length ? 1 : 0;
  }

  // Carga de recuperação: todos os documentos sem texto desde --desde (padrão: 2026).
  if (opts.complementar) {
    const db = da.abrirIndice(arquivo);
    const desde = opts.complementarDesde || '2026-01-01';
    log(`Complementando textos ausentes desde ${desde} no índice ${arquivo}...`);
    const rel = await complementar(db, {
      arquivo,
      desde,
      ate: opts.complementarAte || null,
      limite: opts.complementarLimite ? parseInt(opts.complementarLimite, 10) : Infinity,
      intervaloMs: opts.complementarIntervalo ? parseInt(opts.complementarIntervalo, 10) : 4300,
      refazerPdf: !!opts.complementarRefazerPdf,
      log,
    });
    rel.orgaosInferidos = da.inferirOrgaos(db);
    const stats = da.estatisticas(db);
    db.close();
    escrever(jsonMode, { success: rel.erros.length === 0, indice: arquivo, ...rel, estatisticas: stats });
    return rel.erros.length ? 1 : 0;
  }

  const db = da.abrirIndice(arquivo, { somenteLeitura: true });
  try {
    if (opts.estatisticas) {
      escrever(jsonMode, { success: true, indice: arquivo, ...da.estatisticas(db) });
      return 0;
    }

    // Consulta direta por número: índice + conferência no arquivo oficial do STJ.
    if (opts.numero) {
      const res = da.consultar(db, opts.numero);
      const cache = new Map();
      for (const j of res.julgados.slice(0, 5)) {
        try { j.conferenciaFonte = await da.conferirNaFonte(j, { cache }); } catch (e) { j.conferenciaFonte = { confirmado: false, motivo: e.message }; }
      }
      res.confirmadosNaFonte = res.julgados.filter((j) => j.conferenciaFonte?.confirmado).length;
      escrever(jsonMode, { success: true, ...res });
      return res.encontrado ? 0 : 1;
    }

    for (const [chave, flag] of SO_NO_SCON) {
      if (opts[chave]) throw new Error(`${flag} só existe no SCON, que está bloqueado pelo Cloudflare. Os dados abertos não têm esse recorte.`);
    }
    if (!opts.query && !opts.ementa && !opts.processo && !opts.relator && !opts.classe && !opts.orgao && !opts.secao) {
      throw new Error('Informe -q "<termos>" (ou -n <número> para consulta direta, ou um filtro: --ementa/-p/-r/-cl/-oj/-s)');
    }
    const lista = (v) => (v ? String(v).split(',').map((s) => s.trim()).filter(Boolean) : []);
    const maxResults = opts.maxResults ? parseInt(opts.maxResults, 10)
      : parseInt(opts.maxPages, 10) * Math.max(parseInt(opts.porPagina, 10) || 10, 10);

    log('='.repeat(60));
    log('STJ — dados abertos (íntegras do DJe + espelhos de acórdãos), desde 04/01/2021');
    log(`Índice: ${arquivo}`);
    log(`Query: ${opts.query || '-'} | Base: ${opts.base} | Órgão: ${opts.orgao || opts.secao || 'todos'}`);
    log('='.repeat(60));

    const results = da.buscar(db, opts.query || '', {
      base: opts.base,
      orgaos: lista(opts.orgao),
      secao: opts.secao || null,
      dataInicio: opts.dataInicio || null,
      dataFim: opts.dataFim || null,
      dataPubInicio: opts.dataPubInicio || null,
      dataPubFim: opts.dataPubFim || null,
      ementa: opts.ementa || null,
      processo: opts.processo || null,
      classe: opts.classe || null,
      relator: opts.relator || null,
    }, { maxResults });

    log(`Total no índice: ${results.totalResults} (íntegras ${results.totalIntegras}, só espelho ${results.totalSoEspelho}) · coletados: ${results.length}`);
    for (const a of results.avisos) log(`⚠️  ${a}`);

    let baixados = null;
    if (opts.fetchInteiroTeor) {
      const dir = path.resolve(opts.outputDir);
      fs.mkdirSync(dir, { recursive: true });
      const texto = db.prepare('SELECT texto FROM documentos WHERE seq = ?');
      baixados = results.map((r) => {
        const t = r.seqDocumento ? texto.get(r.seqDocumento)?.texto : null;
        if (!t) return { id: r.id, arquivo: null };
        const nome = `${r.identificacao.replace(/[^\w.-]+/g, '_')}-${r.seqDocumento}.txt`;
        fs.writeFileSync(path.join(dir, nome), `${r.identificacao} — ${r.orgaoJulgador || ''} — Rel. ${r.relator || ''}\nFonte: ${r.urlFonte}\n\n${t}\n`);
        return { id: r.id, arquivo: path.join(dir, nome) };
      });
      log(`Inteiro teor gravado: ${baixados.filter((b) => b.arquivo).length}/${results.length} em ${dir}`);
    }

    let verificacao = null;
    if (opts.verificar) {
      const amostra = opts.verificar === true ? 5 : parseInt(opts.verificar, 10);
      const alvo = results.slice(0, amostra);
      const cache = new Map();
      const itens = [];
      for (const j of alvo) {
        try { itens.push({ id: j.id, identificacao: j.identificacao, ...(await da.conferirNaFonte(j, { cache })) }); } catch (e) { itens.push({ id: j.id, identificacao: j.identificacao, confirmado: false, motivo: e.message }); }
      }
      verificacao = { verificados: itens.length, confirmados: itens.filter((i) => i.confirmado).length, itens };
      log(`Verificação na fonte oficial: ${verificacao.confirmados}/${verificacao.verificados}`);
    }

    const outputPath = path.resolve(opts.output);
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, JSON.stringify(Array.from(results), null, 2), 'utf-8');
    log(`Results saved to: ${outputPath}`);

    if (jsonMode) {
      process.stdout.write(JSON.stringify({
        success: true,
        fonte: 'dados-abertos',
        totalResults: results.totalResults,
        totalIntegras: results.totalIntegras,
        totalSoEspelho: results.totalSoEspelho,
        count: results.length,
        expressaoFts: results.expressaoFts,
        ...(results.avisos.length ? { avisos: results.avisos, aviso: results.avisos.join(' ') } : {}),
        output: outputPath,
        ...(baixados ? { downloaded: baixados.filter((b) => b.arquivo).length, failed: baixados.filter((b) => !b.arquivo).length, outputDir: path.resolve(opts.outputDir) } : {}),
        ...(verificacao ? { verificacao } : {}),
      }) + '\n');
    }
    return 0;
  } finally {
    db.close();
  }
}

module.exports = { executar, deveUsarScon };
