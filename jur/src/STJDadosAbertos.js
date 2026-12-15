'use strict';
// STJ pelos DADOS ABERTOS (dadosabertos.web.stj.jus.br), no lugar do SCON bloqueado pelo Cloudflare.
// Mapeamento e medições: human-codegen/STJ/08-dados-abertos/00-mapeamento.md. Card: PRC-1476.
//
// Três fontes oficiais do próprio STJ, guardadas num índice SQLite (FTS5):
//   1. íntegras  — metadados + textos diários do DJe (acórdãos e decisões terminativas);
//   2. espelhos  — ficha mensal dos acórdãos (ementa, órgão, relator, legislação), 10 órgãos;
//   3. (temas    — precedentes qualificados: ficam no --temas do SCON, que não é bloqueado).
// Escopo decidido pelo Bruno em 07/12/2026: SÓ de 04/01/2021 em diante.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const CKAN = 'https://dadosabertos.web.stj.jus.br/api/3/action';
const DESDE = '2021-01-04';
const DESDE_COMPACTO = DESDE.replace(/-/g, '');
const CONJUNTO_INTEGRAS = 'integras-de-decisoes-terminativas-e-acordaos-do-diario-da-justica';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) jur-crawler';

// Sigla da CLI -> nome do órgão como aparece no texto e no espelho -> conjunto de espelhos.
const ORGAOS = {
  CE: { nome: 'CORTE ESPECIAL', conjunto: 'espelhos-de-acordaos-corte-especial' },
  S1: { nome: 'PRIMEIRA SEÇÃO', conjunto: 'espelhos-de-acordaos-primeira-secao' },
  S2: { nome: 'SEGUNDA SEÇÃO', conjunto: 'espelhos-de-acordaos-segunda-secao' },
  S3: { nome: 'TERCEIRA SEÇÃO', conjunto: 'espelhos-de-acordaos-terceira-secao' },
  T1: { nome: 'PRIMEIRA TURMA', conjunto: 'espelhos-de-acordaos-primeira-turma' },
  T2: { nome: 'SEGUNDA TURMA', conjunto: 'espelhos-de-acordaos-segunda-turma' },
  T3: { nome: 'TERCEIRA TURMA', conjunto: 'espelhos-de-acordaos-terceira-turma' },
  T4: { nome: 'QUARTA TURMA', conjunto: 'espelhos-de-acordaos-quarta-turma' },
  T5: { nome: 'QUINTA TURMA', conjunto: 'espelhos-de-acordaos-quinta-turma' },
  T6: { nome: 'SEXTA TURMA', conjunto: 'espelhos-de-acordaos-sexta-turma' },
};
// Atalho -s/--secao: a Seção e as suas Turmas.
const SECOES = {
  '1': ['S1', 'T1', 'T2'], publico: ['S1', 'T1', 'T2'],
  '2': ['S2', 'T3', 'T4'], privado: ['S2', 'T3', 'T4'],
  '3': ['S3', 'T5', 'T6'], penal: ['S3', 'T5', 'T6'],
  corte: ['CE'],
};

// ---------------------------------------------------------------- texto

const semAcento = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '');
const chaveNome = (s) => semAcento(s).toUpperCase().replace(/\s+/g, ' ').trim();

const ENTIDADES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ordm: 'º', ordf: 'ª', sect: '§' };
function limparTexto(html) {
  return String(html || '')
    .replace(/\r\n?/g, '\n') // 2022–2023: a quebra de linha é só \r
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => ENTIDADES[n.toLowerCase()] ?? m)
    .replace(/[ \t ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Seções da íntegra: a ementa vem depois de "EMENTA" e termina na próxima seção.
// No acórdão o bloco EMENTA aparece DUAS vezes (depois do cabeçalho e depois do relatório): fica a primeira.
const SECAO = /^(EMENTA|RELAT[ÓO]RIO|VOTO(?: VENCIDO| VOGAL| VISTA)?|AC[ÓO]RD[ÃA]O|DECIS[ÃA]O|CERTID[ÃA]O)\s*$/;
function extrairEmenta(texto) {
  const linhas = String(texto || '').split('\n');
  const ini = linhas.findIndex((l) => /^EMENTA\s*$/.test(l.trim()));
  if (ini < 0) return null;
  const fim = linhas.findIndex((l, i) => i > ini && SECAO.test(l.trim()));
  const ementa = linhas.slice(ini + 1, fim < 0 ? undefined : fim).join('\n').trim();
  return ementa || null;
}

// Começo do texto sem o cabeçalho (para resultado sem ementa: decisão monocrática, acórdão sem bloco EMENTA).
function trechoInicial(texto, tamanho = 600) {
  const t = String(texto || '').replace(/^(AC[ÓO]RD[ÃA]O|DECIS[ÃA]O)\s*\n/, '').replace(/\nEMENTA\s*$/, '').trim();
  return t ? (t.length > tamanho ? t.slice(0, tamanho).replace(/\s+\S*$/, '') + '…' : t) : null;
}

const NOMES_ORGAO = Object.fromEntries(Object.entries(ORGAOS).map(([s, o]) => [chaveNome(o.nome), s]));
const RE_ORGAO = /Ministros d[ao]s? (CORTE ESPECIAL|PRIMEIRA SE[CÇ][AÃ]O|SEGUNDA SE[CÇ][AÃ]O|TERCEIRA SE[CÇ][AÃ]O|(?:PRIMEIRA|SEGUNDA|TERCEIRA|QUARTA|QUINTA|SEXTA) TURMA)/i;
function extrairOrgao(texto) {
  const m = String(texto || '').slice(0, 3000).match(RE_ORGAO);
  if (!m) return null;
  const sigla = NOMES_ORGAO[chaveNome(m[1])];
  return sigla ? ORGAOS[sigla].nome : null;
}

const MESES = { janeiro: 1, fevereiro: 2, marco: 3, abril: 4, maio: 5, junho: 6, julho: 7, agosto: 8, setembro: 9, outubro: 10, novembro: 11, dezembro: 12 };
const iso = (d, m, a) => `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
// Data do julgamento a partir do texto. Acórdão: "Sessão Virtual de 29/05/2025 a 04/06/2025" (fica o fim)
// ou "Sessão de 12/03/2024". Decisão monocrática: "Brasília, 05 de junho de 2025.". Sem achar: null.
function extrairDataJulgamento(texto) {
  const t = String(texto || '');
  const sessao = t.match(/[Ss]ess[ãa]o(?: [Vv]irtual| [Oo]rdin[áa]ria| [Ee]xtraordin[áa]ria)?,? (?:realizada )?(?:de|em) (\d{2})\/(\d{2})\/(\d{4})(?: a (\d{2})\/(\d{2})\/(\d{4}))?/);
  if (sessao) return sessao[4] ? iso(sessao[4], sessao[5], sessao[6]) : iso(sessao[1], sessao[2], sessao[3]);
  const ext = [...t.matchAll(/Bras[íi]lia(?: \(DF\))?,? (\d{1,2})(?:º)? de ([a-zçã]+) de (\d{4})/gi)].pop();
  if (ext) {
    const m = MESES[semAcento(ext[2]).toLowerCase()];
    if (m) return iso(ext[1], m, ext[3]);
  }
  return null;
}

// "HC 997282" + recurso "AgRg  " -> classe HC, numero 997282, identificacao "AgRg no HC 997282".
function parseProcesso(processo, recurso) {
  const p = String(processo || '').trim().replace(/\s+/g, ' ');
  const m = p.match(/^(.*?)\s*(\d[\d.]*)$/);
  const classe = m ? m[1].trim() : p;
  const numero = m ? m[2].replace(/\D/g, '') : '';
  const rec = String(recurso || '').trim();
  return { classe, numero, identificacao: rec ? `${rec} no ${classe} ${numero}`.trim() : `${classe} ${numero}`.trim() };
}

// Espelho: siglaClasse traz o recurso junto ("AgInt nos EDcl no REsp"). A classe do processo é a
// última sigla; o resto é o recurso. "REsp" -> { classe: 'REsp', recurso: null }.
function partirSigla(sigla) {
  const s = String(sigla || '').trim().replace(/\s+/g, ' ');
  const m = s.match(/^(.*\S)\s+n[oa]s?\s+(\S+)$/);
  return m ? { classe: m[2], recurso: m[1] } : { classe: s, recurso: null };
}

// "DJE        DATA:27/09/2024" -> 2024-09-27; "20240923" -> 2024-09-23.
function dataEspelho(v) {
  const s = String(v || '');
  let m = s.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (m) return iso(m[1], m[2], m[3]);
  m = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// ---------------------------------------------------------------- consulta (query -> FTS5)

// Operadores aceitos, no estilo do SCON: e/ou/nao (em PT, sem acento ou com), "frase exata", termo$ (radical).
// Cada termo vira uma frase FTS5 entre aspas: assim "auxílio-acidente" casa com "auxílio acidente" adjacentes
// e nenhum caractere do usuário vira sintaxe do FTS5. Espaço entre termos = E (AND).
function traduzirConsulta(q) {
  const tokens = String(q || '').match(/"[^"]*"|\(|\)|[^\s()"]+/g) || [];
  const saida = [];
  let anteriorEraTermo = false;
  for (const tok of tokens) {
    const baixo = semAcento(tok).toLowerCase();
    if (baixo === 'e' || baixo === 'and') { saida.push('AND'); anteriorEraTermo = false; continue; }
    if (baixo === 'ou' || baixo === 'or') { saida.push('OR'); anteriorEraTermo = false; continue; }
    if (baixo === 'nao' || baixo === 'not') { saida.push('NOT'); anteriorEraTermo = false; continue; }
    if (tok === '(') { if (anteriorEraTermo) saida.push('AND'); saida.push('('); anteriorEraTermo = false; continue; }
    if (tok === ')') { saida.push(')'); anteriorEraTermo = true; continue; }
    let termo = tok.startsWith('"') ? tok.slice(1, -1) : tok;
    const prefixo = /[$*]$/.test(termo);
    termo = termo.replace(/[$*]+$/, '').replace(/"/g, '').trim();
    if (!termo) continue;
    if (anteriorEraTermo) saida.push('AND');
    saida.push(`"${termo}"${prefixo ? '*' : ''}`);
    anteriorEraTermo = true;
  }
  while (saida.length && ['AND', 'OR', 'NOT'].includes(saida[saida.length - 1])) saida.pop();
  while (saida.length && ['AND', 'OR'].includes(saida[0])) saida.shift();
  return saida.join(' ');
}

// ---------------------------------------------------------------- zip (sem dependência)

// Lê um .zip inteiro em memória: [{ nome, dados(Buffer) }]. Suporta "stored" (0) e "deflate" (8),
// que é o que o STJ publica. Zip64 não é usado nesses arquivos (o maior medido tem ~15 MB).
function lerZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip inválido: fim do diretório central não encontrado');
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const arquivos = [];
  for (let n = 0; n < total; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('zip inválido: diretório central corrompido');
    const metodo = buf.readUInt16LE(p + 10);
    const tamComp = buf.readUInt32LE(p + 20);
    const lenNome = buf.readUInt16LE(p + 28);
    const lenExtra = buf.readUInt16LE(p + 30);
    const lenCom = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nome = buf.toString('utf8', p + 46, p + 46 + lenNome);
    p += 46 + lenNome + lenExtra + lenCom;
    if (nome.endsWith('/')) continue;
    const ini = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const bruto = buf.subarray(ini, ini + tamComp);
    let dados;
    if (metodo === 0) dados = bruto;
    else if (metodo === 8) dados = zlib.inflateRawSync(bruto);
    else throw new Error(`zip: método de compressão ${metodo} não suportado (${nome})`);
    arquivos.push({ nome, dados });
  }
  return arquivos;
}

// ---------------------------------------------------------------- índice

function caminhoIndice(env = process.env) {
  if (env.JUR_STJ_INDICE) return env.JUR_STJ_INDICE;
  // Fora do container: um índice local, fora do git (jur/.local é ignorado? usamos o diretório do usuário).
  return path.join(require('node:os').homedir(), '.local', 'share', 'jur', 'stj-dados-abertos.sqlite');
}

function abrirIndice(arquivo = caminhoIndice(), { somenteLeitura = false } = {}) {
  const { DatabaseSync } = require('node:sqlite');
  if (somenteLeitura && !fs.existsSync(arquivo)) {
    const e = new Error(`Índice do STJ (dados abertos) não encontrado em ${arquivo}. Rode: jur stj --sync`);
    e.code = 'SEM_INDICE';
    throw e;
  }
  if (!somenteLeitura) fs.mkdirSync(path.dirname(arquivo), { recursive: true });
  const db = new DatabaseSync(arquivo, somenteLeitura ? { readOnly: true } : {});
  try {
    db.exec('CREATE VIRTUAL TABLE IF NOT EXISTS temp.__fts5_teste USING fts5(x); DROP TABLE temp.__fts5_teste;');
  } catch {
    db.close();
    throw new Error(`Este Node (${process.version}) foi compilado sem FTS5 no node:sqlite. Use Node >= 22.23 (o da imagem Docker tem).`);
  }
  if (somenteLeitura) return db;
  db.exec(`
    PRAGMA busy_timeout = 300000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE IF NOT EXISTS documentos (
      seq INTEGER PRIMARY KEY,           -- SeqDocumento do STJ: nome do .txt no zip
      tipo TEXT NOT NULL,                -- ACÓRDÃO | DECISÃO
      identificacao TEXT, classe TEXT, numero TEXT, recurso TEXT,
      registro TEXT, ministro TEXT, ministro_chave TEXT, orgao TEXT, orgao_inferido INTEGER NOT NULL DEFAULT 0,
      data_publicacao TEXT, data_julgamento TEXT, data_recebimento TEXT, data_distribuicao TEXT,
      teor TEXT, descricao_monocratica TEXT, assuntos TEXT,
      tem_texto INTEGER NOT NULL DEFAULT 0,
      ementa TEXT, texto TEXT,
      dia TEXT NOT NULL,                 -- AAAAMMDD do arquivo diário (AAAAMM nos meses de 2022 publicados num arquivo só)
      url_metadados TEXT, url_textos TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_doc_proc ON documentos(classe, numero);
    CREATE INDEX IF NOT EXISTS ix_doc_reg ON documentos(registro);
    CREATE INDEX IF NOT EXISTS ix_doc_pub ON documentos(data_publicacao);
    CREATE INDEX IF NOT EXISTS ix_doc_num ON documentos(numero);
    CREATE TABLE IF NOT EXISTS espelhos (
      id INTEGER PRIMARY KEY,
      identificacao TEXT, classe TEXT, numero TEXT, registro TEXT,
      orgao TEXT, relator TEXT, relator_chave TEXT, data_julgamento TEXT, data_publicacao TEXT,
      ementa TEXT, decisao TEXT, referencias TEXT, tese TEXT, tema TEXT, informacoes TEXT,
      arquivo TEXT, url TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_esp_proc ON espelhos(numero);
    CREATE INDEX IF NOT EXISTS ix_esp_reg ON espelhos(registro);
    -- FTS sem conteúdo (content=''): o texto já mora em documentos/espelhos, e a busca só usa
    -- rowid + MATCH. Guardar a cópia dobraria o índice (medido no h2: ~48 MB por dia de DJe).
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_documentos USING fts5(ementa, texto, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2');
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_espelhos USING fts5(ementa, decisao, referencias, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2');
    CREATE TABLE IF NOT EXISTS arquivos (
      chave TEXT PRIMARY KEY,            -- integras:AAAAMMDD | espelhos:<conjunto>:AAAAMMDD
      url TEXT, tamanho INTEGER, modificado TEXT,
      registros INTEGER, com_texto INTEGER, ingerido_em TEXT
    );
  `);
  // Texto complementado fora do zip (STJComplemento.js): 'julgamento-eletronico' | 'djen'; null = zip.
  const cols = db.prepare('PRAGMA table_info(documentos)').all().map((c) => c.name);
  if (!cols.includes('fonte_texto')) db.exec('ALTER TABLE documentos ADD COLUMN fonte_texto TEXT');
  db.exec(`
    -- Parciais: o complemento procura só os sem texto, e a estatística conta só os complementados.
    -- Sem elas, cada consulta leria a tabela de ~50 GB inteira.
    CREATE INDEX IF NOT EXISTS ix_doc_sem_texto ON documentos(tipo, data_publicacao) WHERE tem_texto = 0;
    CREATE INDEX IF NOT EXISTS ix_doc_fonte ON documentos(fonte_texto) WHERE fonte_texto IS NOT NULL;
  `);
  return db;
}

// ---------------------------------------------------------------- rede

async function baixar(url, { tentativas = 3, fetchFn = fetch } = {}) {
  let ultimo;
  for (let i = 0; i < tentativas; i++) {
    try {
      const r = await fetchFn(url, { headers: { 'user-agent': UA } });
      if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      ultimo = e;
      await new Promise((ok) => setTimeout(ok, 2000 * (i + 1)));
    }
  }
  throw ultimo;
}

async function recursosDoConjunto(conjunto, opts = {}) {
  const buf = await baixar(`${CKAN}/package_show?id=${encodeURIComponent(conjunto)}`, opts);
  const j = JSON.parse(buf.toString('utf8'));
  if (!j.success) throw new Error(`CKAN recusou ${conjunto}`);
  return j.result.resources || [];
}

// Íntegras: { dia, metadados:{url,tamanho,modificado}, textos:{...} } por dia, de DESDE em diante.
// Dia com metadados republicados: fica o de maior `position` (o mais novo).
function diasDasIntegras(recursos) {
  const dias = new Map();
  for (const r of recursos) {
    const nome = r.name || r.url.split('/').pop();
    // Fev, mar, abr e jul/2022 vieram num arquivo por MÊS ("metadados202202.json" + "202202.zip"):
    // a unidade é AAAAMM, ordenada antes dos dias desse mês.
    const dia = (nome.match(/(20\d{6})/) || nome.match(/(?:^|\D)(20\d{2}(?:0[1-9]|1[0-2]))(?:\D|$)/) || [])[1];
    if (!dia || dia < DESDE_COMPACTO.slice(0, dia.length)) continue;
    // O zip às vezes vem com URL sem extensão (".../download/___"): vale o nome do recurso.
    const tipo = /\.zip/i.test(r.url) || /\.zip$/i.test(r.name || '') ? 'textos' : (/metadados/i.test(nome) ? 'metadados' : null);
    if (!tipo) continue;
    const d = dias.get(dia) || { dia };
    if (!d[tipo] || (r.position ?? 0) > d[tipo].position) {
      d[tipo] = { url: r.url, tamanho: Number(r.size) || 0, modificado: r.last_modified || r.created || '', position: r.position ?? 0 };
    }
    dias.set(dia, d);
  }
  return [...dias.values()].filter((d) => d.metadados).sort((a, b) => a.dia.localeCompare(b.dia));
}

// ---------------------------------------------------------------- ingestão

// O portal grafa o tipo com e sem acento conforme o ano ("DECISAO" em 2021, "DECISÃO" em 2025).
const tipoCanonico = (t) => (/ACORD/.test(chaveNome(t)) ? 'ACÓRDÃO' : 'DECISÃO');

// O STJ publicou os metadados em dois formatos. 2021 e 2024 em diante: SeqDocumento, NM_MINISTRO,
// datas "AAAA-MM-DD" e recurso em sigla ("AgRg"). 2022–2023: seqDocumento, ministro, datas em
// milissegundos (meia-noite de Brasília) e recurso por extenso ("AGRAVO INTERNO").
const SIGLA_RECURSO = { 'AGRAVO INTERNO': 'AgInt', 'AGRAVO REGIMENTAL': 'AgRg', 'EMBARGOS DE DECLARACAO': 'EDcl', 'EMBARGOS DE DIVERGENCIA': 'EREsp' };
function dataMetadado(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number' || /^\d{10,}$/.test(String(v))) {
    return new Date(Number(v)).toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
  }
  return String(v).slice(0, 10);
}
function normalizarMetadado(m) {
  const rec = String(m.recurso || '').trim().replace(/\s+/g, ' ');
  return {
    seq: Number(m.SeqDocumento ?? m.seqDocumento),
    ministro: m.NM_MINISTRO ?? m.ministro ?? null,
    recurso: rec ? (SIGLA_RECURSO[chaveNome(rec)] || rec) : null,
    dataPublicacao: dataMetadado(m.dataPublicacao),
    dataRecebimento: dataMetadado(m.dataRecebimento),
    dataDistribuicao: dataMetadado(m['dataDistribuição'] ?? m.dataDistribuicao),
  };
}

function ingerirDia(db, { dia, metadados, textos, urlMetadados, urlTextos }) {
  const porSeq = new Map();
  // 2022–2023: o zip guarda os textos numa pasta do dia ("20220503/110820077.txt").
  for (const t of textos || []) porSeq.set(t.nome.split('/').pop().replace(/\.txt$/i, ''), t.dados.toString('utf8'));
  const del = db.prepare('DELETE FROM documentos WHERE seq = ?');
  const delFts = db.prepare('DELETE FROM fts_documentos WHERE rowid = ?');
  const ins = db.prepare(`INSERT INTO documentos (seq, tipo, identificacao, classe, numero, recurso, registro, ministro, ministro_chave, orgao,
      data_publicacao, data_julgamento, data_recebimento, data_distribuicao, teor, descricao_monocratica, assuntos,
      tem_texto, ementa, texto, dia, url_metadados, url_textos, fonte_texto)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insFts = db.prepare('INSERT INTO fts_documentos (rowid, ementa, texto) VALUES (?,?,?)');
  // Texto que já estava indexado não se perde se a republicação vier sem ele.
  // O texto complementado (DJEN, julgamento eletrônico) fica com a fonte e o link dele.
  const antigo = db.prepare('SELECT tem_texto, ementa, texto, orgao, data_julgamento, fonte_texto, url_textos FROM documentos WHERE seq = ?');
  let comTexto = 0;
  let pulados = 0;
  db.exec('BEGIN');
  try {
    for (const m of metadados) {
      const n = normalizarMetadado(m);
      const seq = n.seq;
      // Registro sem número de documento não entra, mas é CONTADO: formato novo do STJ não some calado.
      if (!Number.isFinite(seq)) { pulados++; continue; }
      const bruto = porSeq.get(String(seq));
      const prev = bruto ? null : antigo.get(seq);
      const texto = bruto ? limparTexto(bruto) : (prev?.texto || null);
      const temTexto = texto ? 1 : 0;
      comTexto += temTexto;
      const ementa = bruto ? extrairEmenta(texto) : (prev?.ementa || null);
      const orgao = bruto ? extrairOrgao(texto) : (prev?.orgao || null);
      const julg = bruto ? extrairDataJulgamento(texto) : (prev?.data_julgamento || null);
      const p = parseProcesso(m.processo, n.recurso);
      del.run(seq); delFts.run(seq);
      ins.run(seq, tipoCanonico(m.tipoDocumento), p.identificacao, p.classe, p.numero, n.recurso,
        m.numeroRegistro || null, n.ministro, n.ministro ? chaveNome(n.ministro) : null, orgao,
        n.dataPublicacao, julg, n.dataRecebimento, n.dataDistribuicao,
        m.teor || null, m.descricaoMonocratica || null, m.assuntos || null,
        temTexto, ementa, texto, dia, urlMetadados || null,
        prev?.fonte_texto && prev.texto ? prev.url_textos : (urlTextos || null), bruto ? null : (prev?.fonte_texto || null));
      insFts.run(seq, ementa || '', texto || '');
    }
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return { registros: metadados.length, comTexto, pulados };
}

function ingerirEspelhos(db, { registros, orgaoPadrao, arquivo, url }) {
  const del = db.prepare('DELETE FROM espelhos WHERE id = ?');
  const delFts = db.prepare('DELETE FROM fts_espelhos WHERE rowid = ?');
  const ins = db.prepare(`INSERT INTO espelhos (id, identificacao, classe, numero, registro, orgao, relator, relator_chave, data_julgamento,
      data_publicacao, ementa, decisao, referencias, tese, tema, informacoes, arquivo, url) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insFts = db.prepare('INSERT INTO fts_espelhos (rowid, ementa, decisao, referencias) VALUES (?,?,?,?)');
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const e of registros) {
      const id = Number(e.id);
      if (!Number.isFinite(id)) continue;
      const julg = dataEspelho(e.dataDecisao);
      if (julg && julg < DESDE) continue; // escopo: 04/01/2021 em diante
      const sigla = String(e.siglaClasse || '').trim().replace(/\s+/g, ' ');
      const { classe } = partirSigla(sigla);
      const numero = String(e.numeroProcesso || '').replace(/\D/g, '');
      const refs = [e.referenciasLegislativas, e.jurisprudenciaCitada].filter(Boolean).join('\n');
      del.run(id); delFts.run(id);
      ins.run(id, `${sigla} ${numero}`.trim(), classe, numero, e.numeroRegistro ? String(e.numeroRegistro) : null,
        e.nomeOrgaoJulgador || orgaoPadrao || null, e.ministroRelator || null, e.ministroRelator ? chaveNome(e.ministroRelator) : null, julg, dataEspelho(e.dataPublicacao),
        e.ementa || null, e.decisao || null, refs || null, e.teseJuridica || null, e.tema || null,
        [e.informacoesComplementares, e.notas, e.termosAuxiliares].filter(Boolean).join('\n') || null, arquivo, url || null);
      insFts.run(id, e.ementa || '', e.decisao || '', refs || '');
      n++;
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return n;
}

// Muitos acórdãos dizem só "acordam os Ministros da Turma", sem nomear qual. Para esses, o órgão é
// deduzido do próprio acervo: o órgão em que o MESMO ministro relatou no MESMO ano, quando ao menos
// 90% dos acórdãos dele com órgão explícito são daquele órgão. Fica marcado orgao_inferido = 1 e a
// saída avisa. Sem dominância clara, fica null (não chutamos).
function inferirOrgaos(db, { dominancia = 0.9, minimo = 5 } = {}) {
  const base = db.prepare(`SELECT ministro_chave m, substr(data_publicacao,1,4) ano, orgao, count(*) n FROM documentos
    WHERE tipo = 'ACÓRDÃO' AND orgao IS NOT NULL AND orgao_inferido = 0 AND ministro_chave IS NOT NULL
    AND orgao NOT IN ('CORTE ESPECIAL','PRIMEIRA SEÇÃO','SEGUNDA SEÇÃO','TERCEIRA SEÇÃO') GROUP BY 1,2,3`).all();
  const por = new Map();
  for (const r of base) {
    const k = `${r.m}|${r.ano}`;
    const v = por.get(k) || { total: 0, top: null, n: 0 };
    v.total += r.n;
    if (r.n > v.n) { v.n = r.n; v.top = r.orgao; }
    por.set(k, v);
  }
  // "da Turma": só Turma (Seção/Corte se nomeiam). Acórdão sem órgão algum também recebe, se for de Turma no texto.
  const alvo = db.prepare(`SELECT seq, ministro_chave m, substr(data_publicacao,1,4) ano FROM documentos
    WHERE tipo = 'ACÓRDÃO' AND orgao IS NULL AND tem_texto = 1 AND texto LIKE '%Ministros da Turma%'`).all();
  const upd = db.prepare('UPDATE documentos SET orgao = ?, orgao_inferido = 1 WHERE seq = ?');
  let n = 0;
  db.exec('BEGIN');
  for (const a of alvo) {
    const v = por.get(`${a.m}|${a.ano}`);
    if (v && v.total >= minimo && v.n / v.total >= dominancia) { upd.run(v.top, a.seq); n++; }
  }
  db.exec('COMMIT');
  return n;
}

// Sincroniza o índice com o portal. Sem `refazerDias`, só baixa o que falta. Com `refazerDias = N`,
// baixa de novo os dias dos últimos N dias de publicação (o STJ pode completar textos depois).
async function sincronizar(db, { refazerDias = 30, espelhos = true, limiteDias = Infinity, log = () => {}, fetchFn } = {}) {
  const opts = fetchFn ? { fetchFn } : {};
  const visto = db.prepare('SELECT modificado FROM arquivos WHERE chave = ?');
  const marcar = db.prepare(`INSERT INTO arquivos (chave, url, tamanho, modificado, registros, com_texto, ingerido_em)
    VALUES (?,?,?,?,?,?,datetime('now')) ON CONFLICT(chave) DO UPDATE SET url=excluded.url, tamanho=excluded.tamanho,
    modificado=excluded.modificado, registros=excluded.registros, com_texto=excluded.com_texto, ingerido_em=excluded.ingerido_em`);
  const relatorio = { dias: 0, registros: 0, comTexto: 0, espelhos: 0, erros: [] };

  const dias = diasDasIntegras(await recursosDoConjunto(CONJUNTO_INTEGRAS, opts));
  // slice(-0) devolveria a lista inteira: refazerDias = 0 precisa ser conjunto vazio.
  const recentes = new Set(refazerDias > 0 ? dias.slice(-refazerDias).map((d) => d.dia) : []);
  let feitos = 0;
  for (const d of dias) {
    if (feitos >= limiteDias) break;
    const chave = `integras:${d.dia}`;
    const ja = visto.get(chave);
    const mudou = !ja || ja.modificado !== `${d.metadados.modificado}|${d.textos?.modificado || ''}`;
    if (ja && !mudou && !recentes.has(d.dia)) continue;
    try {
      const metadados = JSON.parse((await baixar(d.metadados.url, opts)).toString('utf8'));
      const textos = d.textos ? lerZip(await baixar(d.textos.url, opts)) : [];
      const r = ingerirDia(db, { dia: d.dia, metadados, textos, urlMetadados: d.metadados.url, urlTextos: d.textos?.url });
      marcar.run(chave, d.metadados.url, (d.metadados.tamanho || 0) + (d.textos?.tamanho || 0),
        `${d.metadados.modificado}|${d.textos?.modificado || ''}`, r.registros, r.comTexto);
      relatorio.dias++; relatorio.registros += r.registros; relatorio.comTexto += r.comTexto; feitos++;
      if (r.pulados) relatorio.erros.push(`${chave}: ${r.pulados} de ${r.registros} registros sem número de documento (formato desconhecido)`);
      log(`íntegras ${d.dia}: ${r.registros} registros, ${r.comTexto} com texto${r.pulados ? `, ${r.pulados} PULADOS` : ''}`);
    } catch (e) {
      relatorio.erros.push(`${chave}: ${e.message}`);
      log(`íntegras ${d.dia}: ERRO ${e.message}`);
    }
  }

  relatorio.orgaosInferidos = inferirOrgaos(db);
  if (espelhos) {
    for (const [sigla, o] of Object.entries(ORGAOS)) {
      let recursos;
      try { recursos = await recursosDoConjunto(o.conjunto, opts); } catch (e) { relatorio.erros.push(`${o.conjunto}: ${e.message}`); continue; }
      for (const r of recursos) {
        const nome = r.name || r.url.split('/').pop();
        const dia = (nome.match(/(20\d{6})/) || [])[1];
        if (!dia || !/\.json$/i.test(r.url)) continue;
        const chave = `espelhos:${sigla}:${dia}`;
        const modificado = r.last_modified || r.created || '';
        const ja = visto.get(chave);
        if (ja && ja.modificado === modificado) continue;
        try {
          const dados = JSON.parse((await baixar(r.url, opts)).toString('utf8'));
          const registros = Array.isArray(dados) ? dados : (Object.values(dados).find(Array.isArray) || []);
          const n = ingerirEspelhos(db, { registros, orgaoPadrao: o.nome, arquivo: chave, url: r.url });
          marcar.run(chave, r.url, Number(r.size) || 0, modificado, n, null);
          relatorio.espelhos += n;
          log(`espelhos ${sigla} ${dia}: ${n}`);
        } catch (e) {
          relatorio.erros.push(`${chave}: ${e.message}`);
        }
      }
    }
  }
  return relatorio;
}

// ---------------------------------------------------------------- busca

const BR = (isoData) => (isoData ? isoData.split('-').reverse().join('/') : '');
const paraIso = (br) => {
  if (!br) return null;
  const m = String(br).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) throw new Error(`Data inválida: ${br} (use DD/MM/AAAA)`);
  return `${m[3]}-${m[2]}-${m[1]}`;
};

function resolverOrgaos({ orgaos = [], secao = null } = {}) {
  const siglas = new Set();
  for (const o of orgaos) {
    const k = String(o).toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (ORGAOS[k]) { siglas.add(k); continue; }
    const porNome = Object.entries(ORGAOS).find(([, v]) => chaveNome(v.nome).replace(/\s/g, '') === chaveNome(o).replace(/[^A-Z]/g, ''));
    if (porNome) { siglas.add(porNome[0]); continue; }
    throw new Error(`Órgão desconhecido: ${o}. Use ${Object.keys(ORGAOS).join(', ')}`);
  }
  if (secao) {
    const s = SECOES[String(secao).toLowerCase()];
    if (!s) throw new Error(`Seção desconhecida: ${secao}. Use 1|publico, 2|privado, 3|penal, corte`);
    s.forEach((x) => siglas.add(x));
  }
  return [...siglas].map((s) => ORGAOS[s].nome);
}

function linkFonte(r) {
  return r.url_textos || r.url_metadados || r.url || null;
}

function montarDocumento(r, esp) {
  const ementa = r.ementa || esp?.ementa || null;
  return {
    tribunal: 'STJ',
    fonte: 'dados-abertos',
    id: `stj-da:${r.seq}`,
    seqDocumento: r.seq,
    tipoDocumento: r.tipo,
    identificacao: r.identificacao,
    processo: r.identificacao,
    classe: r.classe,
    numero: r.numero,
    registro: r.registro,
    relator: r.ministro || esp?.relator || null,
    orgaoJulgador: r.orgao || esp?.orgao || null,
    orgaoInferido: !r.orgao && esp?.orgao ? false : !!r.orgao_inferido,
    dataJulgamento: BR(r.data_julgamento || esp?.data_julgamento),
    dataPublicacao: BR(r.data_publicacao),
    teor: r.teor,
    ementa,
    fonteEmenta: r.ementa ? 'integra' : (esp?.ementa ? 'espelho' : null),
    temInteiroTeor: !!r.tem_texto,
    // Onde está o texto: zip dos dados abertos, PDF do julgamento eletrônico (acórdão) ou DJEN (decisão).
    fonteTexto: r.tem_texto ? (r.fonte_texto || 'dados-abertos') : null,
    semEmenta: !ementa,
    trecho: ementa ? null : trechoInicial(r.texto),
    referenciasLegislativas: esp?.referencias || null,
    tese: esp?.tese || null,
    urlFonte: linkFonte(r),
    urlMetadados: r.url_metadados || null,
    arquivoDia: r.dia,
  };
}

function montarEspelho(e) {
  return {
    tribunal: 'STJ',
    fonte: 'dados-abertos/espelho',
    id: `stj-esp:${e.id}`,
    tipoDocumento: 'ACÓRDÃO',
    identificacao: e.identificacao,
    processo: e.identificacao,
    classe: e.classe,
    numero: e.numero,
    registro: e.registro,
    relator: e.relator,
    orgaoJulgador: e.orgao,
    dataJulgamento: BR(e.data_julgamento),
    dataPublicacao: BR(e.data_publicacao),
    ementa: e.ementa,
    fonteEmenta: e.ementa ? 'espelho' : null,
    temInteiroTeor: false,
    semEmenta: !e.ementa,
    referenciasLegislativas: e.referencias,
    tese: e.tese,
    urlFonte: e.url,
  };
}

// Busca nas íntegras (FTS) e nos espelhos (FTS); o espelho só entra como resultado próprio quando o
// acórdão dele NÃO tem íntegra indexada — é o que cobre a lacuna de textos de 2026. Ordem: mais recente.
function buscar(db, query, filtros = {}, { maxResults = 50 } = {}) {
  const fts = traduzirConsulta(query);
  const base = filtros.base || 'acordao';
  if (!['acordao', 'monocratica', 'todas'].includes(base)) {
    throw new Error(`--base ${base} não existe nos dados abertos. Use acordao, monocratica ou todas (súmula/informativo/tese: só no SCON).`);
  }
  const orgaos = resolverOrgaos(filtros);
  const di = paraIso(filtros.dataInicio), df = paraIso(filtros.dataFim);
  const dpi = paraIso(filtros.dataPubInicio), dpf = paraIso(filtros.dataPubFim);
  const relator = filtros.relator ? `%${chaveNome(filtros.relator).split(' ').join('%')}%` : null;
  const numero = filtros.processo ? String(filtros.processo).replace(/\D/g, '') : null;
  const avisos = [];
  if ((di && di < DESDE) || (dpi && dpi < DESDE)) avisos.push(`A base dos dados abertos começa em ${BR(DESDE)}: nada anterior a isso é devolvido.`);

  // Cada condição leva os seus próprios argumentos: dá para tirar uma (ex.: as de data) sem desalinhar.
  const C = (sql, ...a) => ({ sql, a });
  const juntar = (cs) => ({ sql: cs.map((c) => c.sql).join(' AND ') || '1', a: cs.flatMap((c) => c.a) });

  // --ementa: termos restritos à coluna ementa do FTS (íntegra e espelho).
  const ftsEmenta = filtros.ementa ? traduzirConsulta(filtros.ementa) : '';
  const doc = [];
  if (fts) doc.push(C('d.seq IN (SELECT rowid FROM fts_documentos WHERE fts_documentos MATCH ?)', fts));
  if (ftsEmenta) doc.push(C('d.seq IN (SELECT rowid FROM fts_documentos WHERE fts_documentos MATCH ?)', `ementa : (${ftsEmenta})`));
  if (base === 'acordao') doc.push(C("d.tipo = 'ACÓRDÃO'"));
  if (base === 'monocratica') doc.push(C("d.tipo <> 'ACÓRDÃO'"));
  if (orgaos.length) doc.push(C(`d.orgao IN (${orgaos.map(() => '?').join(',')})`, ...orgaos));
  if (filtros.classe) doc.push(C('upper(d.classe) = upper(?)', String(filtros.classe).trim()));
  if (relator) doc.push(C('d.ministro_chave LIKE ?', relator));
  if (numero) doc.push(C('d.numero = ?', numero));
  if (dpi) doc.push(C('d.data_publicacao >= ?', dpi));
  if (dpf) doc.push(C('d.data_publicacao <= ?', dpf));
  // Decisão monocrática (e parte dos acórdãos) não traz data de julgamento no texto: para esses,
  // -di/-df caem na data de PUBLICAÇÃO, e a saída diz quantos.
  if (di) doc.push(C('coalesce(d.data_julgamento, d.data_publicacao) >= ?', di));
  if (df) doc.push(C('coalesce(d.data_julgamento, d.data_publicacao) <= ?', df));
  if (!doc.length) throw new Error('Informe -q ou um filtro (classe, relator, órgão, processo, datas).');
  const w = juntar(doc);

  const total = db.prepare(`SELECT count(*) n FROM documentos d WHERE ${w.sql}`).get(...w.a).n;
  const linhas = db.prepare(`SELECT d.* FROM documentos d WHERE ${w.sql}
    ORDER BY coalesce(d.data_julgamento, d.data_publicacao) DESC, d.seq DESC LIMIT ?`).all(...w.a, maxResults);
  const espDe = db.prepare('SELECT * FROM espelhos WHERE numero = ? AND upper(classe) = upper(?) ORDER BY data_julgamento DESC LIMIT 1');
  const resultados = linhas.map((r) => montarDocumento(r, r.tipo === 'ACÓRDÃO' && !r.ementa ? espDe.get(r.numero, r.classe) : null));

  // Espelhos de acórdãos SEM íntegra indexada (lacuna de textos de 2026). O espelho não tem data
  // de publicação filtrável com segurança, então -dpi/-dpf desligam esta parte.
  let totalEspelhos = 0;
  if (base !== 'monocratica' && !dpi && !dpf) {
    const esp = [];
    if (fts) esp.push(C('e.id IN (SELECT rowid FROM fts_espelhos WHERE fts_espelhos MATCH ?)', fts));
    if (ftsEmenta) esp.push(C('e.id IN (SELECT rowid FROM fts_espelhos WHERE fts_espelhos MATCH ?)', `ementa : (${ftsEmenta})`));
    if (orgaos.length) esp.push(C(`e.orgao IN (${orgaos.map(() => '?').join(',')})`, ...orgaos));
    if (filtros.classe) esp.push(C('upper(e.classe) = upper(?)', String(filtros.classe).trim()));
    if (relator) esp.push(C('e.relator_chave LIKE ?', relator));
    if (numero) esp.push(C('e.numero = ?', numero));
    if (di) esp.push(C('e.data_julgamento >= ?', di));
    if (df) esp.push(C('e.data_julgamento <= ?', df));
    esp.push(C(`NOT EXISTS (SELECT 1 FROM documentos d WHERE d.numero = e.numero AND upper(d.classe) = upper(e.classe)
      AND d.tipo = 'ACÓRDÃO' AND d.tem_texto = 1)`));
    const we = juntar(esp);
    totalEspelhos = db.prepare(`SELECT count(*) n FROM espelhos e WHERE ${we.sql}`).get(...we.a).n;
    if (totalEspelhos) {
      const linhasEsp = db.prepare(`SELECT e.* FROM espelhos e WHERE ${we.sql} ORDER BY e.data_julgamento DESC LIMIT ?`).all(...we.a, maxResults);
      resultados.push(...linhasEsp.map(montarEspelho));
      const chave = (r) => (r.dataJulgamento || r.dataPublicacao || '').split('/').reverse().join('');
      resultados.sort((a, b) => chave(b).localeCompare(chave(a)));
      resultados.splice(maxResults);
      avisos.push(`${totalEspelhos} acórdão(s) vieram só pelo ESPELHO (o STJ não publicou a íntegra nos dados abertos): ementa da Secretaria de Jurisprudência, sem inteiro teor.`);
    }
  }
  if (di || df) {
    const semData = db.prepare(`SELECT count(*) n FROM documentos d WHERE ${w.sql} AND d.data_julgamento IS NULL`).get(...w.a).n;
    if (semData) avisos.push(`${semData} documento(s) sem data de julgamento no texto (quase toda decisão monocrática): o recorte -di/-df usou a data de PUBLICAÇÃO deles.`);
  }
  const semTexto = resultados.filter((r) => r.fonte === 'dados-abertos' && !r.temInteiroTeor).length;
  const complementados = resultados.filter((r) => r.fonteTexto === 'djen' || r.fonteTexto === 'julgamento-eletronico').length;
  if (complementados) avisos.push(`${complementados} resultado(s) com texto de fora dos dados abertos (o STJ publicou o dia sem íntegra): acórdão pelo PDF do julgamento eletrônico do STJ, decisão pela publicação no DJEN. Veja fonteTexto e urlFonte.`);
  if (semTexto) avisos.push(`${semTexto} resultado(s) só com a ficha (processo, ministro, resultado): o STJ não publicou o texto nos dados abertos e ele ainda não foi complementado pelo julgamento eletrônico (acórdão) ou pelo DJEN (decisão).`);
  const inferidos = resultados.filter((r) => r.orgaoInferido).length;
  if (inferidos) avisos.push(`${inferidos} resultado(s) com órgão DEDUZIDO (o texto diz só "Ministros da Turma"; deduzido pelo ministro e ano). Confira antes de citar o órgão.`);
  resultados.totalResults = total + totalEspelhos;
  resultados.totalIntegras = total;
  resultados.totalSoEspelho = totalEspelhos;
  resultados.expressaoFts = fts || null;
  resultados.avisos = avisos;
  return resultados;
}

// Consulta por número: "REsp 1809043", "AgInt no REsp 1809043", "2019/0116080-0" / "201901160800".
function interpretarNumero(entrada) {
  const s = String(entrada || '').trim();
  const reg = s.match(/^(\d{4})\/?(\d{7})-?(\d)$/);
  if (reg) return { tipo: 'registro', registro: `${reg[1]}${reg[2]}${reg[3]}` };
  if (/^\d{12}$/.test(s)) return { tipo: 'registro', registro: s };
  const rec = s.match(/^(?:(.+?)\s+n[oa]s?\s+)?([A-Za-z][A-Za-z ]*?)\s*(\d[\d.]*)$/);
  if (rec) return { tipo: 'recurso', recurso: rec[1] ? rec[1].trim() : null, classe: rec[2].trim(), numero: rec[3].replace(/\D/g, '') };
  if (/^\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}$/.test(s)) return { tipo: 'cnj' };
  return { tipo: 'desconhecido' };
}

function consultar(db, entrada) {
  const alvo = interpretarNumero(entrada);
  if (alvo.tipo === 'cnj') {
    return { encontrado: false, total: 0, julgados: [], motivo: 'Os dados abertos do STJ não indexam número CNJ (é o da origem). Use classe+número ("REsp 1809043") ou o registro (2019/0116080-0).' };
  }
  if (alvo.tipo === 'desconhecido') return { encontrado: false, total: 0, julgados: [], motivo: `Número não reconhecido: ${entrada}` };
  let docs, esps;
  if (alvo.tipo === 'registro') {
    docs = db.prepare('SELECT * FROM documentos WHERE registro = ? ORDER BY data_publicacao DESC').all(alvo.registro);
    esps = db.prepare('SELECT * FROM espelhos WHERE registro = ? ORDER BY data_julgamento DESC').all(alvo.registro);
  } else {
    docs = db.prepare('SELECT * FROM documentos WHERE numero = ? AND upper(classe) = upper(?) ORDER BY data_publicacao DESC').all(alvo.numero, alvo.classe);
    esps = db.prepare('SELECT * FROM espelhos WHERE numero = ? AND upper(classe) = upper(?) ORDER BY data_julgamento DESC').all(alvo.numero, alvo.classe);
  }
  const julgados = [...docs.map((d) => montarDocumento(d, null)), ...esps.map(montarEspelho)];
  // Se o pedido nomeou o recurso ("AgInt no REsp"), destacamos os que batem, sem esconder os demais.
  const exato = alvo.recurso ? julgados.filter((j) => chaveNome(j.identificacao).startsWith(chaveNome(`${alvo.recurso} no`))) : julgados;
  return {
    encontrado: julgados.length > 0,
    total: julgados.length,
    totalExato: exato.length,
    consultado: entrada,
    alvo,
    fonte: 'dados-abertos',
    ressalva: julgados.length ? null : `Sem registro nos dados abertos do STJ de ${BR(DESDE)} em diante. Não prova que o processo não existe: pode ser anterior a 2021, ou decisão não publicada nesses conjuntos.`,
    julgados,
  };
}

// Confere na FONTE OFICIAL (o arquivo do dia, baixado de novo) que o documento existe. É a
// verificação forte do jur-verificador: não confia no índice local.
async function conferirNaFonte(julgado, { fetchFn, cache = new Map() } = {}) {
  if (!julgado.urlFonte) return { confirmado: false, motivo: 'sem URL da fonte' };
  if (julgado.fonte === 'dados-abertos/espelho') {
    const key = julgado.urlFonte;
    if (!cache.has(key)) cache.set(key, JSON.parse((await baixar(key, fetchFn ? { fetchFn } : {})).toString('utf8')));
    const dados = cache.get(key);
    const lista = Array.isArray(dados) ? dados : (Object.values(dados).find(Array.isArray) || []);
    const id = Number(String(julgado.id).split(':')[1]);
    const ok = lista.some((e) => Number(e.id) === id);
    return { confirmado: ok, fonte: key, motivo: ok ? null : 'espelho não está mais no arquivo oficial' };
  }
  // Íntegra: o arquivo de METADADOS do dia (menor que o zip) precisa listar o SeqDocumento.
  const urlMeta = julgado.urlMetadados;
  if (!urlMeta) return { confirmado: false, motivo: 'sem URL de metadados' };
  if (!cache.has(urlMeta)) cache.set(urlMeta, JSON.parse((await baixar(urlMeta, fetchFn ? { fetchFn } : {})).toString('utf8')));
  const reg = cache.get(urlMeta).find((m) => normalizarMetadado(m).seq === julgado.seqDocumento);
  if (!reg) return { confirmado: false, fonte: urlMeta, motivo: 'SeqDocumento não está no arquivo oficial do dia' };
  const p = parseProcesso(reg.processo, normalizarMetadado(reg).recurso);
  const bate = p.classe.toUpperCase() === String(julgado.classe).toUpperCase() && p.numero === julgado.numero;
  return { confirmado: bate, fonte: urlMeta, motivo: bate ? null : `o arquivo oficial diz ${p.identificacao}` };
}

function estatisticas(db) {
  const g = (sql) => db.prepare(sql).get();
  return {
    documentos: g('SELECT count(*) n FROM documentos').n,
    comTexto: g('SELECT count(*) n FROM documentos WHERE tem_texto = 1').n,
    acordaos: g("SELECT count(*) n FROM documentos WHERE tipo = 'ACÓRDÃO'").n,
    espelhos: g('SELECT count(*) n FROM espelhos').n,
    publicacaoDe: BR(g('SELECT min(data_publicacao) v FROM documentos').v),
    publicacaoAte: BR(g('SELECT max(data_publicacao) v FROM documentos').v),
    ultimoEspelho: BR(g('SELECT max(data_julgamento) v FROM espelhos').v),
    ultimaSincronizacao: g('SELECT max(ingerido_em) v FROM arquivos').v,
    textoComplementado: complementados(db),
  };
}

// Textos que vieram de fora do zip, por fonte. Índice antigo (sem a coluna): {}.
function complementados(db) {
  try {
    return Object.fromEntries(db.prepare('SELECT fonte_texto f, count(*) n FROM documentos WHERE fonte_texto IS NOT NULL GROUP BY 1').all().map((r) => [r.f, r.n]));
  } catch { return {}; }
}

module.exports = {
  CKAN, DESDE, ORGAOS, SECOES, CONJUNTO_INTEGRAS,
  limparTexto, extrairEmenta, extrairOrgao, extrairDataJulgamento, parseProcesso, dataEspelho,
  traduzirConsulta, lerZip, interpretarNumero, partirSigla, normalizarMetadado,
  caminhoIndice, abrirIndice, diasDasIntegras, ingerirDia, ingerirEspelhos, inferirOrgaos, sincronizar, trechoInicial,
  buscar, consultar, conferirNaFonte, estatisticas, resolverOrgaos,
};
