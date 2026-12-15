'use strict';
// Complemento das íntegras que o STJ publicou SEM texto nos dados abertos.
//
// Em 2026 o STJ passou a publicar dias com o metadado completo e o zip de textos quase vazio
// (12/02/2026: 4.960 decisões no metadado, UM .txt no zip). Medido em 09/12/2026: 2026 tinha
// íntegra em 37% dos documentos, contra 93–98% em 2021–2025. Rational:
// agents/rationals/2026-12-11-stj-complemento-2026.md.
//
// Duas fontes oficiais, uma por tipo de documento:
//   - ACÓRDÃO: o PDF da íntegra no "julgamento eletrônico" do STJ (processo.stj.jus.br), pedido
//     pelos três campos que o metadado já traz: SeqDocumento, número de registro e data de
//     publicação. É o mesmo documento (ementa, relatório, voto). O host não é o SCON e não está
//     atrás do desafio do Cloudflare, mas exige a sessão da página intermediária ("mediado").
//   - DECISÃO monocrática: o texto publicado no DJEN do CNJ (comunicaapi.pje.jus.br), que é a
//     publicação oficial da decisão inteira. O casamento é pelo número de registro do STJ, que
//     o texto traz no cabeçalho ("(2024/0282721-0)"). A decisão com publicação no dia D sai no
//     DJEN disponibilizada no dia útil anterior (medido: 2.843 de 2.843 em 12/02/2026).
//     O acórdão no DJEN vem só com o dispositivo (~900 caracteres, sem ementa): por isso o PDF.
//
// O texto complementado fica marcado em documentos.fonte_texto ('julgamento-eletronico' | 'djen')
// e o link de documentos.url_textos passa a ser o da fonte, para citar e conferir.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const da = require('./STJDadosAbertos');

const STJ_JULGAMENTO = 'https://processo.stj.jus.br/processo/julgamento/eletronico/documento';
const DJEN = 'https://comunicaapi.pje.jus.br/api/v1/comunicacao';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const FONTE_ACORDAO = 'julgamento-eletronico';
const FONTE_DECISAO = 'djen';

const dormir = (ms) => new Promise((ok) => setTimeout(ok, ms));
const compacta = (iso) => String(iso || '').replace(/-/g, '');

// ---------------------------------------------------------------- texto

// Rodapé que o PDF repete em toda página, no meio do parágrafo que a quebra de página cortou.
const RODAPE = /^(Documento eletrônico .* assinado eletronicamente|Signatário\(a\):|Publicação no DJEN\/CNJ de|Código de Controle do Documento:)/;
// Hífen no fim da linha é de palavra composta ("AUXÍLIO-" + "ACIDENTE", "fático-probatório",
// "e-STJ"): o STJ não hifeniza por sílaba (medido em 16 PDFs de 2026: nenhum caso). Junta as duas
// partes mantendo o hífen, também quando a quebra de página (rodapé) caiu no meio.
function limparTextoPdf(txt) {
  return String(txt || '')
    .replace(/\f/g, '\n')
    .split('\n')
    .filter((l) => !RODAPE.test(l.trim()))
    .join('\n')
    .replace(/([\p{L}\d])-[ \t]*\n\s*(?=[\p{L}\d])/gu, '$1-')
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// PDF -> texto pelo pdftotext (poppler-utils, instalado na imagem). `-raw`: sem ele o pdftotext
// "desifeniza" o fim de linha e cola a palavra composta ("AUXÍLIO-\nACIDENTE" vira
// "AUXÍLIOACIDENTE", que a busca por auxílio-acidente não acha). Sem pdftotext, erro com código
// SEM_PDFTOTEXT: a rodada de acórdãos para em vez de marcar milhares de falhas.
function textoDoPdf(buf) {
  const arq = path.join(os.tmpdir(), `stj-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`);
  fs.writeFileSync(arq, buf);
  return new Promise((ok, falha) => {
    execFile('pdftotext', ['-raw', '-enc', 'UTF-8', arq, '-'], { maxBuffer: 64 * 1024 * 1024 }, (e, saida) => {
      fs.rm(arq, { force: true }, () => {});
      if (e) {
        if (e.code === 'ENOENT') { const x = new Error('pdftotext não está instalado (pacote poppler-utils)'); x.code = 'SEM_PDFTOTEXT'; return falha(x); }
        return falha(e);
      }
      ok(saida);
    });
  });
}

// Registro do STJ no texto: "(2024/0282721-0)" -> "202402827210".
function registroDoTexto(t) {
  const m = String(t || '').match(/\((\d{4})\/(\d{7})-(\d)\)/);
  return m ? m[1] + m[2] + m[3] : null;
}

// ---------------------------------------------------------------- gravação

function prepararSchema(db) {
  const cols = db.prepare('PRAGMA table_info(documentos)').all().map((c) => c.name);
  if (!cols.includes('fonte_texto')) db.exec('ALTER TABLE documentos ADD COLUMN fonte_texto TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS ix_doc_sem_texto ON documentos(tipo, data_publicacao) WHERE tem_texto = 0');
  db.exec('CREATE INDEX IF NOT EXISTS ix_doc_fonte ON documentos(fonte_texto) WHERE fonte_texto IS NOT NULL');
}

// Grava um texto complementado num documento que ainda está sem texto. Ementa, órgão e data de
// julgamento saem do próprio texto, como na ingestão do zip; órgão/data já conhecidos ficam.
// No PDF o dispositivo ("acordam os Ministros da QUARTA TURMA ... Sessão Virtual de 03/02/2026 a
// 09/02/2026") vem DEPOIS da ementa, além dos 3.000 caracteres que extrairOrgao olha, e com quebra de
// linha no meio da frase. Órgão e data saem do trecho a partir do "acordam", com espaços normalizados.
function dispositivo(texto) {
  const plano = String(texto || '').replace(/\s+/g, ' ');
  const i = plano.search(/acordam/i);
  return i < 0 ? plano : plano.slice(Math.max(0, i - 50));
}

function gravarTexto(db, seq, { texto, fonte, url }) {
  const ementa = da.extrairEmenta(texto);
  const disp = dispositivo(texto);
  const r = db.prepare(`UPDATE documentos SET tem_texto = 1, texto = ?, ementa = ?, orgao = coalesce(orgao, ?),
      data_julgamento = coalesce(data_julgamento, ?), fonte_texto = ?, url_textos = ? WHERE seq = ? AND tem_texto = 0`)
    .run(texto, ementa, da.extrairOrgao(disp), da.extrairDataJulgamento(disp), fonte, url, seq);
  if (!r.changes) return false;
  db.prepare('DELETE FROM fts_documentos WHERE rowid = ?').run(seq);
  db.prepare('INSERT INTO fts_documentos (rowid, ementa, texto) VALUES (?,?,?)').run(seq, ementa || '', texto);
  return true;
}

// ---------------------------------------------------------------- acórdãos (PDF do STJ)

class Bloqueio extends Error {}

function urlMediado({ seq, registro, dataPublicacao }) {
  return `${STJ_JULGAMENTO}/mediado/?documento_tipo=integra&documento_sequencial=${seq}&registro_numero=${registro}&peticao_numero=-1&publicacao_data=${compacta(dataPublicacao)}&formato=PDF`;
}
function urlDocumento({ seq, registro, dataPublicacao }) {
  return `${STJ_JULGAMENTO}/?documento_tipo=integra&documento_sequencial=${seq}&registro_numero=${registro}&publicacao_data=${compacta(dataPublicacao)}`;
}

function cookiesDe(resp) {
  const lista = typeof resp.headers.getSetCookie === 'function' ? resp.headers.getSetCookie() : [resp.headers.get('set-cookie')].filter(Boolean);
  return lista.map((c) => c.split(';')[0]).filter(Boolean).join('; ');
}

const ehPdf = (r) => r.status === 200 && /pdf/i.test(r.headers.get('content-type') || '');
const descartar = async (r) => { try { await r.arrayBuffer(); } catch { /* corpo já lido */ } };

// Cliente do julgamento eletrônico, medido no h2 em 11/12/2026:
//   - LIMITE de ~15 pedidos por minuto por IP: o 16º responde 429 com Retry-After (até 60 s).
//     Um pedido a cada `intervaloMs` (padrão 4,3 s, ~14 por minuto), em série. 429 espera o
//     Retry-After e repete o mesmo pedido.
//   - UMA sessão serve para o PDF de qualquer documento: o cookie da página intermediária
//     ("mediado") de um documento mais o Referer dela. Sem o Referer: "Chamada inválida.".
//     Assim é 1 pedido por acórdão. Resposta que não é PDF renova a sessão pelo próprio
//     documento e tenta uma vez; de novo sem PDF, o documento não está lá.
function clienteStj({ fetchFn = fetch, intervaloMs = 4300, dormirFn = dormir, agora = Date.now, max429 = 5 } = {}) {
  let proximo = 0;
  let sessao = null;
  async function pedir(url, headers = {}) {
    for (let t = 0; ; t++) {
      const espera = proximo - agora();
      if (espera > 0) await dormirFn(espera);
      proximo = agora() + intervaloMs;
      const r = await fetchFn(url, { headers: { 'user-agent': UA, ...headers }, redirect: 'manual' });
      if (r.status === 429 && t < max429) {
        await descartar(r);
        const s = Number(r.headers.get('retry-after'));
        await dormirFn(((Number.isFinite(s) && s > 0 ? s : 60) + 1) * 1000);
        continue;
      }
      if ([403, 429, 503].includes(r.status) || r.headers.get('cf-mitigated')) {
        await descartar(r);
        throw new Bloqueio(`HTTP ${r.status}${r.headers.get('cf-mitigated') ? ' (desafio do Cloudflare)' : ''}`);
      }
      return r;
    }
  }
  async function abrir(doc) {
    const mediado = urlMediado(doc);
    const r = await pedir(mediado);
    const src = ((await r.text()).match(/src='([^']*\/documento\/\?[^']*)'/) || [])[1];
    sessao = { cookie: cookiesDe(r), referer: mediado };
    return src ? src.replace(/&amp;/g, '&') : null;
  }
  // Buffer do PDF, ou null quando o STJ não tem o documento nesse endereço.
  async function pdf(doc) {
    let r = null;
    if (sessao) {
      r = await pedir(urlDocumento(doc), sessao);
      if (!ehPdf(r)) { await descartar(r); r = null; }
    }
    if (!r) {
      const src = await abrir(doc);
      if (!src) return null;
      r = await pedir(src, sessao);
      if (!ehPdf(r)) { await descartar(r); return null; }
    }
    const buf = Buffer.from(await r.arrayBuffer());
    return buf.length > 1000 ? buf : null;
  }
  return { pdf };
}

// Preenche os acórdãos sem texto, do mais recente para o mais antigo, em série no ritmo do
// limite do STJ. Para depois de `maxBloqueios` bloqueios seguidos (403, desafio, 429 que não
// passa): não insiste num host que começou a recusar.
async function complementarAcordaos(db, {
  desde = da.DESDE, ate = null, limite = Infinity, intervaloMs = 4300, maxBloqueios = 3,
  fetchFn, dormirFn, extrairTexto = textoDoPdf, log = () => {},
} = {}) {
  prepararSchema(db);
  const alvo = db.prepare(`SELECT seq, registro, data_publicacao FROM documentos INDEXED BY ix_doc_sem_texto
      WHERE tem_texto = 0 AND tipo = 'ACÓRDÃO' AND registro IS NOT NULL AND data_publicacao >= ? AND data_publicacao <= ?
      ORDER BY data_publicacao DESC, seq DESC`).all(desde, ate || '9999-12-31');
  const fila = alvo.slice(0, Number.isFinite(limite) ? limite : undefined);
  const rel = { candidatos: alvo.length, tentados: 0, preenchidos: 0, semDocumento: 0, falhas: 0, interrompido: null };
  const stj = clienteStj({ intervaloMs, ...(fetchFn ? { fetchFn } : {}), ...(dormirFn ? { dormirFn } : {}) });
  let bloqueiosSeguidos = 0;
  for (const d of fila) {
    rel.tentados++;
    const doc = { seq: d.seq, registro: d.registro, dataPublicacao: d.data_publicacao };
    try {
      const pdf = await stj.pdf(doc);
      bloqueiosSeguidos = 0;
      const texto = pdf ? limparTextoPdf(await extrairTexto(pdf)) : '';
      if (!texto) rel.semDocumento++;
      else if (gravarTexto(db, d.seq, { texto, fonte: FONTE_ACORDAO, url: urlMediado(doc) })) rel.preenchidos++;
    } catch (e) {
      if (e.code === 'SEM_PDFTOTEXT') { rel.interrompido = e.message; break; }
      if (!(e instanceof Bloqueio)) { rel.falhas++; continue; }
      if (++bloqueiosSeguidos >= maxBloqueios) {
        rel.interrompido = `o STJ recusou ${bloqueiosSeguidos} pedidos seguidos (${e.message}); rodada interrompida`;
        break;
      }
    }
    if (rel.tentados % 200 === 0) log(`acórdãos: ${rel.tentados}/${fila.length} tentados, ${rel.preenchidos} preenchidos`);
  }
  return rel;
}

// ---------------------------------------------------------------- decisões (DJEN)

// Todas as comunicações do STJ disponibilizadas num dia, só as de "DESPACHO / DECISÃO",
// agrupadas pelo registro do STJ: Map(registro -> [{ id, texto, link }]).
async function decisoesDjenDoDia(dia, { fetchFn = fetch, pausaMs = 300, porPagina = 100, tentativas = 4 } = {}) {
  const porRegistro = new Map();
  for (let pagina = 1; ; pagina++) {
    const url = `${DJEN}?siglaTribunal=STJ&dataDisponibilizacaoInicio=${dia}&dataDisponibilizacaoFim=${dia}&itensPorPagina=${porPagina}&pagina=${pagina}`;
    let j;
    for (let t = 0; ; t++) {
      try {
        const r = await fetchFn(url, { headers: { 'user-agent': UA, accept: 'application/json' } });
        if (!r.ok) throw new Error(`DJEN HTTP ${r.status}`);
        j = await r.json();
        break;
      } catch (e) {
        if (t + 1 >= tentativas) throw e;
        await dormir(2000 * 2 ** t);
      }
    }
    const itens = j.items || [];
    for (const it of itens) {
      if (!/DESPACHO|DECIS/i.test(it.tipoDocumento || '')) continue;
      const texto = da.limparTexto(it.texto);
      const reg = registroDoTexto(texto);
      if (!reg) continue;
      // Só decisão: despacho de mero expediente sai no mesmo tipo do DJEN, mas não está no metadado.
      if (!/^DECIS[ÃA]O\s*$/m.test(texto)) continue;
      const v = porRegistro.get(reg) || [];
      v.push({ id: it.id, texto, link: it.link || null });
      porRegistro.set(reg, v);
    }
    if (itens.length < porPagina) break;
    if (pausaMs) await dormir(pausaMs);
  }
  return porRegistro;
}

const menosDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

// Para cada dia de publicação com decisões sem texto: lê o DJEN do dia útil anterior e casa pelo
// registro. Recua dia a dia (até `recuoMax` dias corridos) e para no primeiro dia do DJEN que
// casa alguma decisão: a publicação de um dia vem de UMA disponibilização. Medido: 09/12/2026
// (quarta) veio do DJEN de 04/12 (sexta), porque 07/12 saiu vazio e 08/12 é o Dia da Justiça.
// Registro com mais de uma decisão no dia, em número diferente do metadado, fica sem texto
// (ambíguo, contado).
async function complementarDecisoes(db, {
  desde = da.DESDE, ate = null, limiteDias = Infinity, recuoMax = 10, fetchFn, pausaMs = 300, log = () => {},
} = {}) {
  prepararSchema(db);
  const dias = db.prepare(`SELECT data_publicacao d, count(*) n FROM documentos INDEXED BY ix_doc_sem_texto
      WHERE tem_texto = 0 AND tipo = 'DECISÃO' AND data_publicacao >= ? AND data_publicacao <= ?
      GROUP BY d ORDER BY d DESC`).all(desde, ate || '9999-12-31');
  const pendentesDoDia = db.prepare(`SELECT seq, registro FROM documentos INDEXED BY ix_doc_sem_texto
      WHERE tem_texto = 0 AND tipo = 'DECISÃO' AND data_publicacao = ? AND registro IS NOT NULL ORDER BY seq`);
  const rel = { dias: 0, candidatos: 0, preenchidos: 0, semPublicacao: 0, ambiguos: 0, erros: [] };
  const cache = new Map();
  const doDjen = async (dia) => {
    if (!cache.has(dia)) cache.set(dia, await decisoesDjenDoDia(dia, { ...(fetchFn ? { fetchFn } : {}), pausaMs }));
    return cache.get(dia);
  };
  for (const { d } of dias.slice(0, Number.isFinite(limiteDias) ? limiteDias : undefined)) {
    const pend = pendentesDoDia.all(d);
    rel.dias++; rel.candidatos += pend.length;
    const porReg = new Map();
    for (const p of pend) porReg.set(p.registro, [...(porReg.get(p.registro) || []), p.seq]);
    let preenchidos = 0;
    try {
      for (let volta = 1; volta <= recuoMax && porReg.size; volta++) {
        const djen = await doDjen(menosDias(d, volta));
        let casados = 0;
        for (const [reg, seqs] of [...porReg]) {
          const pubs = djen.get(reg);
          if (!pubs) continue;
          porReg.delete(reg);
          casados += seqs.length;
          if (pubs.length !== seqs.length) { rel.ambiguos += seqs.length; continue; }
          const ordem = [...pubs].sort((a, b) => a.id - b.id);
          seqs.forEach((seq, k) => { if (gravarTexto(db, seq, { texto: ordem[k].texto, fonte: FONTE_DECISAO, url: ordem[k].link })) preenchidos++; });
        }
        if (casados) break;
      }
    } catch (e) {
      rel.erros.push(`djen ${d}: ${e.message}`);
    }
    for (const seqs of porReg.values()) rel.semPublicacao += seqs.length;
    rel.preenchidos += preenchidos;
    log(`decisões ${d}: ${preenchidos} de ${pend.length} preenchidas pelo DJEN`);
    // O cache só precisa dos dias vizinhos: a lista vem em ordem decrescente.
    for (const k of cache.keys()) if (k > d) cache.delete(k);
  }
  return rel;
}

// Devolve à fila os acórdãos já complementados pelo PDF (texto, ementa e FTS saem; órgão e data
// de julgamento ficam). Usado uma vez na 1.7.5: o pdftotext sem `-raw` tinha colado as palavras
// compostas quebradas no fim da linha. Uma vez por índice: a marca em `manutencao` sai na mesma
// transação, e repetir o comando (rodada interrompida por deploy) só retoma a fila, sem apagar
// de novo o que já foi baixado com `-raw`. Chamar com a trava do complemento já pega.
const MARCA_REFAZER_PDF = 'acordaos-pdf-raw';
function reabrirAcordaosPdf(db) {
  prepararSchema(db);
  db.exec('CREATE TABLE IF NOT EXISTS manutencao (chave TEXT PRIMARY KEY, feito_em TEXT NOT NULL)');
  if (db.prepare('SELECT 1 FROM manutencao WHERE chave = ?').get(MARCA_REFAZER_PDF)) return { reabertos: 0, jaFeito: true };
  const seqs = db.prepare("SELECT seq FROM documentos INDEXED BY ix_doc_fonte WHERE fonte_texto = ?").all(FONTE_ACORDAO).map((r) => r.seq);
  const delFts = db.prepare('DELETE FROM fts_documentos WHERE rowid = ?');
  const upd = db.prepare('UPDATE documentos SET tem_texto = 0, texto = NULL, ementa = NULL, fonte_texto = NULL, url_textos = NULL WHERE seq = ?');
  db.exec('BEGIN');
  try {
    for (const s of seqs) { delFts.run(s); upd.run(s); }
    db.prepare('INSERT INTO manutencao (chave, feito_em) VALUES (?, ?)').run(MARCA_REFAZER_PDF, new Date().toISOString());
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return { reabertos: seqs.length, jaFeito: false };
}

// ---------------------------------------------------------------- trava

// Uma rodada de complemento por índice: a recuperação longa (dias) e a sincronização diária não
// disputam o limite do STJ nem a escrita no SQLite. Trava = arquivo com o pid; pid morto não trava.
function adquirirTrava(arquivoIndice) {
  const trava = `${arquivoIndice}.complemento.lock`;
  try {
    const pid = Number(fs.readFileSync(trava, 'utf8'));
    if (pid && pid !== process.pid) {
      try { process.kill(pid, 0); return { ok: false, pid }; } catch { /* pid morto: trava velha */ }
    }
  } catch { /* sem trava */ }
  fs.writeFileSync(trava, String(process.pid));
  return { ok: true, soltar: () => { try { if (Number(fs.readFileSync(trava, 'utf8')) === process.pid) fs.rmSync(trava); } catch { /* já saiu */ } } };
}

module.exports = {
  adquirirTrava, reabrirAcordaosPdf,
  FONTE_ACORDAO, FONTE_DECISAO, limparTextoPdf, textoDoPdf, registroDoTexto, prepararSchema, gravarTexto,
  clienteStj, complementarAcordaos, decisoesDjenDoDia, complementarDecisoes, urlMediado,
};
