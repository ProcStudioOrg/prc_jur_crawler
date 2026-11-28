# CLAUDE-CARF — Conselho Administrativo de Recursos Fiscais

**Status: 🟢 OK (API direta, sem browser).** Mapeado em 27/07/2026; **remapeado em 28/11/2026**.

> ⚠️ **28/11/2026: a base mudou de porta.** O Solr público
> (`/solr/acordaos2/browse`), usado até a 1.5.1, **responde HTTP 404** — e com ele
> morreram `/solr/acordaos2/select` e `/solr/admin/cores`. A raiz do host passou a
> servir o SPA novo **"Pesquisa de Acórdãos do CARF" (VER)**, que fala com uma
> **camada-API no mesmo host** (`/api/*`). O crawler foi reescrito para essa API.
> O que a sentinela viu de 04 a 27/11/2026 (`CARF fora do ar: ... não completou a
> conexão`) era a troca em andamento: o host voltou, mas só com o caminho novo.
> **Se voltar a falhar, cheque primeiro se `/api/capacidades` responde 200.**

A **primeira instância administrativa do repo depois do TCU**: o CARF é a 2ª instância
do contencioso administrativo tributário federal (processo administrativo fiscal — PAF),
julgando recursos contra autuações da Receita Federal. **Não é Judiciário**: a decisão
do CARF esgota a via administrativa; a discussão pode recomeçar do zero na Justiça
Federal (aí é `trf*`).

## Escopo

- **588.726 documentos** (28/11/2026), acórdãos **e** resoluções do CARF e dos antigos
  Conselhos de Contribuintes (1º/2º/3º CC, pré-2009) + Câmara Superior de Recursos
  Fiscais (CSRF). Anos de sessão de ~1993 a hoje.
- **Base viva**: sessões de **29/10/2026** já indexadas.
- Instância única — não há "1º grau" aqui (as decisões das DRJs não entram).
- **Súmulas CARF NÃO estão nesta base** (página estática:
  carf.economia.gov.br/jurisprudencia/sumulas-carf).

## A porta é a API do VER — e é oficial

O `js/api.js` do site oficial diz, em comentário: *"o navegador só fala com `/api/*`;
nunca com o Solr"*. É a mesma camada que a tela pública consome: sem auth, sem cookie,
sem captcha, **na busca e no download**.

```
GET  https://acordaos.economia.gov.br/api/capacidades        limites + campos
POST https://acordaos.economia.gov.br/api/busca              {texto, filtros, datas, ordem,
                                                              pagina, tamanho, facetas, destaque}
POST https://acordaos.economia.gov.br/api/sugestoes          {campo, termo}  autocomplete
GET  https://acordaos.economia.gov.br/documentos/<arquivo>    PDF original (permalink)
```

**Ementa e dispositivo vêm no payload da busca.** O **texto integral NÃO vem mais**
(ressalva 3): sobraram os `trechos` do destaque e o PDF original, que tem permalink
público por documento.

## Exemplos

```bash
./bin/jur carf -q "aposentadoria especial" -m 2
./bin/jur carf -q '"vale transporte"' -di 01/01/2024 -df 31/12/2024
./bin/jur carf -q "PLR OR participação nos lucros"      # OU funciona nesta base
./bin/jur carf -q "PLR" -s "Câmara Superior de Recursos Fiscais"   # só a CSRF
./bin/jur carf -q "omissão de receitas" -ord recentes --full-text  # + trechos do destaque
./bin/jur carf -n 13890.000160/2006-17          # consulta por processo (Checker)
./bin/jur carf --decisao 2802-000.639           # consulta por nº do acórdão
./bin/jur carf --listar                          # domínio dos filtros com contagens
./bin/jur carf -q "ágio" -m 1 --fetch-inteiro-teor   # grava PDF + txt de ementa/decisão
```

## Flags específicas

| Flag | O quê |
|---|---|
| `-s, --secao` | Seção de julgamento (CSRF = "Câmara Superior de Recursos Fiscais") |
| `--camara`, `--turma` | Câmara e Turma — strings exatas do facet |
| `-r, --relator` | Relator — string EXATA do facet (use `--listar`; `/api/sugestoes` ajuda) |
| `-di/-df` | Data da **sessão** de julgamento |
| `-dpi/-dpf` | Data de **publicação** (filtro diferente — sessão 2024: 1.022 × publicação 2024: 1.106) |
| `--decisao` | Consulta direta pelo nº do acórdão/resolução |
| `--full-text` | Anexa os **trechos do destaque** (não é o inteiro teor — ressalva 3) |
| `--fetch-inteiro-teor` | Grava o **PDF** (inteiro teor) + `<decisão>-ementa.txt` |
| `--pdf` | Com `--fetch-inteiro-teor`: grava **só** o PDF |
| `--materia` | ❌ **extinto** na base nova (ressalva 5) — usar dá erro |

## Ressalvas (todas medidas em 28/11/2026, do h2)

1. **Não existe mais Solr.** Qualquer `/solr/*` = HTTP 404. A API recebe **o que**
   se quer (campos e valores) e decide **como** consultar: não monte Lucene, não
   mande `q=`/`fq=`/`wt=json`. Se o conserto futuro voltar a falar Lucene, está errado.
2. **`OU`/`OR` AGORA FUNCIONA — a ressalva se inverteu.** `vale OR transporte` =
   **161.624** contra `vale transporte` = **31.039** (E implícito). `"frase exata"`
   restringe (6.303). Na base antiga (edismax `mm=100%`) o `OR` era aceito e
   ignorado, e o crawler avisava; esse aviso **saiu**.
3. **O TEXTO INTEGRAL NÃO VEM MAIS NA BUSCA.** O campo `conteudo` existe e a busca
   textual casa nele, mas é `card: false`/`exporta: false`: não há rota de documento
   (`/api/documento/<id>` = 404) nem parâmetro `campos` (= 400 "campo desconhecido").
   Restaram **(a)** os `trechos` do destaque — os pedaços onde a busca casou, com
   `<em>` que o Navigator remove — e **(b)** o **PDF**. Consequências práticas:
   - `--full-text` passou a anexar `trechos`, não `inteiroTeor`;
   - `--fetch-inteiro-teor` grava o **PDF** e um `<decisão>-ementa.txt` que avisa, no
     cabeçalho, que o integral está só no PDF;
   - **cite ementa/dispositivo da resposta**; para citar o corpo do voto, baixe o PDF.
4. **O "PDF" vem embrulhado num dump de Postgres.** Começa com a assinatura binária
   `PGCOPY` (25 bytes antes do `%PDF`, 4 depois do `%%EOF`) — a coluna bytea servida
   crua. O `CARFNavigator` fatia `%PDF`…`%%EOF` e entrega PDF íntegro. Caminho novo:
   `/documentos/<arquivo_pdf>` (antes `/acordaos2/pdfs/processados/`).
5. **`materia` morreu.** Não está em `/api/capacidades`: não há filtro de
   matéria/tributo. O Crawler **recusa** `--materia` com mensagem própria em vez de
   devolver resultado que ignora o pedido; `materia` sai vazio no resultado.
6. **Processo aceita sem máscara; DECISÃO não.** A API normaliza o nº de processo
   (`13890000160200617` e `13890.000160/2006-17` acham 1). Já a decisão **exige**
   máscara: `2802-000.639` = 1, `2802000639` = **0 em silêncio**. O Checker formata
   sozinho (17 dígitos → máscara de PAF; 10 dígitos → NNNN-NNN.NNN). **Não é
   numeração CNJ** (o Checker não usa `src/cnj.js`) e **o DataJud não cobre o CARF**.
7. **Paginação com teto duplo.** `tamanho` ≤ **100** (`maxTamanho`) e
   `pagina × tamanho` ≤ **20.000** (`maxOffset`): além disso é HTTP 400
   `limite_paginacao`. `limitado: true` na resposta = o total passa da janela
   navegável (o Crawler avisa e para em vez de levar 400).
8. **`parcial: true`** = a base não concluiu a consulta e o total pode estar
   incompleto. O Crawler avisa; **não** conclua ausência de julgado com `parcial`.
9. **Sem campo de tipo de documento.** Acórdão e resolução têm o mesmo padrão de
   número e o mesmo nome de arquivo; a distinção é o prefixo do dispositivo
   (`ACORDAM` × `RESOLVEM`) — é o que `tipoDocumento` usa.
10. **Facets sujos.** `relator` tem grafias duplicadas (a mesma pessoa em caixa alta
    e mista: "RAYD SANTANA FERREIRA" 883 × "Rayd Santana Ferreira" 369), "Não
    Informado" e "Não se aplica". Filtro exige a string EXATA — use `--listar` ou
    `/api/sugestoes`. `arquivo_indexado`/`sem_conteudo` (S/N) seguem como campos de
    processamento: dizem se a base extraiu o texto do PDF (o que afeta a busca
    textual), não se o PDF existe.
11. **Conexão × resposta.** O `CARFNavigator` usa agente HTTPS próprio, sem o
    `timeout: 5000` do `https.globalAgent` do Node 22: com o agente global, um host sem
    resposta derrubava o socket em 5 s com a mensagem enganosa "Timeout após 60000ms".
    Agora são dois prazos: **15 s para conectar** (`connectTimeout`; estourou,
    `ECONNREFUSED`/`ECONNRESET` ou **HTTP 5xx** = `CARF fora do ar` → classe Kaizen
    `portal_fora`) e **60 s para responder** ("Timeout após 60000ms" = API no ar e
    busca lenta). 3 retentativas; **4xx não é retentado** (é contrato, não falha de rede).
12. ⚠️ **Rede:** de 27 a 28/11/2026 a 443 deste host **recusa a conexão da debian2**
    (`ECONNRESET` no handshake) e **responde normalmente do h2**. O conserto e os
    testes de 28/11/2026 foram medidos do h2. Antes de concluir "fora do ar", teste
    de outro ponto de rede.

## Limites medidos

- `tamanho` 100 OK; janela navegável 20.000; paginação **estável** (mesma página 2× =
  idêntica; páginas não se sobrepõem); `total` exato abaixo da janela.
- Identidade do julgado: campo `id` do índice. Número citável: `decisao`
  (`numeroDecisao` no formato do repo). Permalink: o PDF (`inteiroTeorLink`).

## Arquivos

`src/CARFCrawler.js` + `src/CARFNavigator.js` + `src/CARFChecker.js` +
`src/CARFTestes.js` (15 testes, `node src/CARFTestes.js`).
Mapeamento: `human-codegen/CARF/01-consulta-acordaos/` (API nova em
`03-api-ver.txt`; os prints do Solr ficam como registro do que havia antes).

## O que mais existe (não mapeado)

- **`POST /api/exportar`** — CSV/JSON de até 100.000 linhas (`exportMax`), sem o
  campo `conteudo`. Não usado pelo crawler; é o caminho para extração em massa
  dentro de um período.
- **Interface antiga** (JSF): `carf.fazenda.gov.br/sincon/public/pages/
  ConsultarJurisprudencia/consultarJurisprudenciaCarf.jsf` — mesma base, menos
  recursos. Módulo secundário, não mapeado.
- **Súmulas CARF e Pareceres Vinculantes** — páginas estáticas do portal.
- API oficial **documentada** não existe: `/api/README.md` (citado em comentário do
  `estado.js` do site) responde 404. O contrato acima foi medido, não lido.
