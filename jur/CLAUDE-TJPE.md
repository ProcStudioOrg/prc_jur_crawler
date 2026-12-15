# TJPE — Tribunal de Justiça de Pernambuco

**Comando:** `./bin/jur tjpe`
**Portal:** https://consultajurisprudencia.app.tjpe.jus.br/
**Acesso:** API REST pública (JHipster), **HTTP direto, sem browser, sem captcha**
**Status:** 🟢 OK — base **corrente**
**Mapeado em:** 07/08/2026 · [`human-codegen/TJPE/`](human-codegen/TJPE/INDEX.md)

## Escopo — o que esta base tem e o que NÃO tem

| | |
|---|---|
| ✅ Tem | 2º grau (Câmaras e Grupos) + **Turmas Recursais / Colégios Recursais** |
| ✅ Cobre | **PJe e Projudi**, acervos eletrônico **e** físico |
| ✅ Ementa | campo próprio, real (~2,4 mil chars de texto útil em acórdão) |
| ✅ Inteiro teor | **já vem na busca** (~10,7 mil chars), sem captcha e sem request extra |
| ❌ Não tem | **1º grau (sentenças)** |
| ❌ Não tem | súmulas / enunciados |
| ❌ Não tem | ementa em decisão monocrática (só o texto da decisão) |

Matéria federal com origem em PE → `trf5`. Trabalhista → `trt6`/`tst`.
Constitucional → `stf`.

## Início rápido

```bash
./bin/jur tjpe -q "usucapião" -m 2
./bin/jur tjpe -q "dano moral" --origem turmas -di "01/01/2026" -df "31/07/2026"
./bin/jur tjpe -n "0056907-55.2023.8.17.2001"          # confirma que o julgado existe
./bin/jur tjpe -q "guarda compartilhada" --fetch-inteiro-teor --output-dir ./saida
./bin/jur tjpe --listar-filtros --json | jq '.relatores[:5]'
```

## Flags

| Flag | Efeito |
|---|---|
| `-q, --query` | termo. Operadores **em português** — ver ressalva 1 |
| `-n, --numero` | consulta direta por nº de processo (dispensa `-q`) |
| `-di / -df` | data de **julgamento** (DD/MM/YYYY) |
| `--origem` | `ambas` (default) · `comum` (2º grau) · `turmas` (Turmas Recursais) |
| `--meio` | `ambos` (default) · `eletronico` · `fisico` — meio de tramitação |
| `-t, --tipo` | `todos` (default) · `acordao` · `monocratica` |
| `-p, --processo` | filtra por nº **dentro** da busca |
| `-r, --relator` | nome exato (veja `--listar-filtros`) |
| `-c / -a` | classe / assunto CNJ, por **código** |
| `--listar-filtros` | despeja relatores (2.076), classes (798), assuntos (4.457), unidades (353) |
| `--verificar [N]` | audita N resultados reconsultando por número |
| `--fetch-inteiro-teor` | grava o inteiro teor (**sem request extra**) |
| `-m, --max-pages` | páginas (100 documentos por página) |

---

## Ressalvas — leia antes de montar a busca

### 1. 🔴 Os operadores são em PORTUGUÊS. Os ingleses ENGANAM.

**É o inverso exato do TJBA.** Medido contra `usucapiao` = 6.266:

| Funciona ✅ | Não funciona 🔴 |
|---|---|
| `E` (4.269) · `OU` (10.000) · `NAO` (2.007) · `NÃO` acentuado (2.007) · `PROX` (13) · `"frase exata"` (930) | `AND` → **0** · `OR` → **1** · `ADJ` → **0** · `NOT` → **1.281** |

⚠️ **`NOT` é o mais perigoso**: não zera — devolve 1.281, que se lê como busca
legítima, quando o operador certo (`NAO`) dá 2.007. O crawler avisa; repasse.

⚠️ **Espaço entre termos é `E` (AND)**, não OU: `usucapiao posse` = `usucapiao E
posse` = 4.269, menor que `usucapiao` sozinho.

⚠️ **`$` é ignorado** (não trunca) e **o curinga `*` devolve MENOS** que o termo
inteiro (`usucapi*` = 921 × `usucapiao` = 6.266) — não é truncamento de índice.

### 2. ✅ NÃO avise sobre acento aqui

O índice **normaliza**: `usucapiao` e `usucapião` dão **6.266** os dois.
(Ao contrário de TJMS e TJBA, onde acento é obrigatório.)

### 3. 🔴 O total satura em 10.000 — não é contagem

`x-total-count` trava em **10.000** e a paginação também para aí.
`recurso`, `posse`, `direito` e `alimentos` batem todos nesse número exato.
O crawler marca `saturado: true` e avisa. **Nunca relate 10.000 como número de
julgados** — refine com `-di/-df` para obter contagem exata.

### 4. 🔴 NÃO EXISTE PERMALINK — e o link da busca entrega ZERO FALSO

- Não há rota por documento (`/api/v1/jurisprudencias/{chave}` → **404**).
- A URL que aparece na barra depois de buscar **restaura o formulário mas não
  executa a busca**. Colada numa aba limpa ela mostra
  **"Nenhum resultado encontrado"** — onde existem 6.266 julgados.

⚠️ **Nunca mande esse link ao usuário como prova.** A verificação de julgado é
por reconsulta: `./bin/jur tjpe -n "<nº>"`.

⚠️ O documento é identificado por **`chave`**, não pelo número do processo — o
mesmo processo tem vários julgados.

### 5. ⚠️ Juizado × Justiça Comum é recorte de CLIENTE

O filtro de órgão da API **não é confiável para agrupar**: alguns ids vazam
outro órgão (o id 7314, de uma Turma Recursal, devolve 3.439 documentos
majoritariamente do "1º Grupo de Câmaras Cíveis"), e as partições somam
8.090 contra um total de 6.266. Por isso `--origem` é aplicado no cliente, pelo
nome do órgão gravado no documento.

**Consequência prática:** com `--origem comum` ou `turmas`, o `totalResults` do
servidor se refere ao acervo **sem** esse recorte. O crawler avisa.

Quanto isso importa depende do tema (medido numa página de 100):

| Tema | Turmas Recursais | Justiça Comum |
|---|---|---|
| `usucapião` | 0,5 % | 99,5 % |
| `dano moral` | **34 %** | 66 % |

→ Em consumo (dano moral, telefonia, banco, plano de saúde, transporte aéreo),
**ofereça as duas**. Em direito real e família, `comum` basta.

### 6. ⚠️ No acervo ELETRÔNICO não existe data de publicação distinta

Medido em 60 documentos de cada origem:

- **`ELETRONICO`**: `dataJulgamento` e `dataPublicacao` são o **mesmo instante**
  (diferem por milissegundos) — 60/60. É carimbo de assinatura/ingestão.
- **`FISICO`**: datas reais e distintas (semanas de intervalo) — 60/60.

Não é a data-sentinela do TJAM (`-di/-df` funciona nas duas pontas), mas
**não prometa ao usuário um recorte por publicação que metade da base não tem**.

### 7. ⚠️ Decisão monocrática NÃO tem ementa

Medido em 40 de cada tipo: acórdão tem `textoEmenta` (39/40) **e** `textoAcordao`
(40/40); monocrática tem **só** `textoDecisao` (40/40) e `textoEmenta` vazio em
todas. Ao apresentar monocrática, diga que o texto é a decisão inteira, não uma
ementa.

### 8. ⚠️ Existem documentos ILEGÍVEIS que derrubam a página inteira

Há registro que faz a API responder **HTTP 500 em qualquer página que o
contenha**. Com `usucapiao`, o documento no offset 186 derruba
`page=1&size=100` de forma determinística (8/8), com as páginas vizinhas verdes.

O crawler detecta o 500, bisecta a página, pula **só** o documento ruim e avisa
quantos se perderam (`documentosIlegiveis` no resumo). É defeito da base, não da
busca — mas **repasse o aviso**, porque o documento pulado não aparece no
resultado.

🔴 **A página INTEIRA ilegível não é isso — é a busca caída.** Registro
envenenado derruba a página que o contém, não cada documento lido um a um. Se os
`size` documentos da página falham todos, um por um, o que quebrou é o índice de
busca, e o crawler diz `TJPE fora do ar: a busca … respondeu HTTP 500 nos N
documentos da página …` (→ `portal_fora`), em vez de devolver página vazia.
Medido em **11/12/2026**: `/api/v1/jurisprudencias` respondeu HTTP 500
`Erro ao processar a consulta.` (`text/plain`, 3/3) para **qualquer** consulta,
inclusive sem filtro nenhum, enquanto `/api/v1/relatores` e `/api/v1/classes`
seguiam em 200 com dados — aplicação de pé, índice de busca não. Até a 1.6.1 isso
saía como `success:true, count:0` com "100 documentos ilegíveis": zero silencioso
com cara de acervo vazio.

### 9. ✅ Não há bloqueio nenhum — mas o TLS engana

Sem captcha, sem Cloudflare, sem login, em nenhuma etapa (busca, ementa, inteiro
teor, consulta processual).

⚠️ **`curl` devolve HTTP 000 e isso NÃO é bloqueio.** O servidor apresenta só o
certificado folha e **omite o intermediário** (`Amazon RSA 2048 M01`); o
navegador busca esse intermediário sozinho pelo AIA, `curl` e Node não. O
`TJPENavigator` embute o intermediário e mantém a verificação de TLS **ligada**.
Se algum dia o comando falhar com "cadeia incompleta", o certificado do TJPE
mudou de emissor — atualize a constante, não desligue a verificação.

### 10. ⚠️ Número de processo vai SEM máscara

O campo indexado é o CNJ de 20 dígitos. `0056907-55.2023.8.17.2001` devolve
**0 em silêncio**; `00569075520238172001` devolve 1. O `Checker` normaliza
sozinho — a ressalva vale se você chamar a API na mão.

### 11. ⚠️ 41 documentos estão fora do default do próprio portal

`tipo A` (4.303) + `tipo D` (1.922) = 6.225, contra um total de 6.266. Há 41
documentos cujo `tipoSentenca` não é nem `A` nem `D`, invisíveis tanto ao portal
quanto ao crawler. Não foram identificados.

### 12. 🔴 HTTP 503 aqui é o roteador do OpenShift — a aplicação não subiu

Medido em **10/12/2026** (falha 285 do FFD; a sentinela das 04:04 pegou a busca de
`dano moral`, e às 05:30 −03 continuava igual). **Toda** rota do host responde
**HTTP 503 com `content-type: text/html`** e a página padrão do roteador OpenShift:

```
Application is not available
The application is currently not serving requests at this endpoint.
It may not have been started or is still starting.
Possible reasons: the host doesn't exist | the host exists but doesn't have a
matching path | route and path matches, but all pods are down
```

Não é só a API: `/api/v1/jurisprudencias`, `/api/v1/relatores` e `/` — a própria SPA —
devolvem a mesma página. No mesmo minuto, `https://www.tjpe.jus.br/` respondia **HTTP
200**: o que caiu é o app de jurisprudência, não o tribunal. O TLS passou (o
intermediário embutido continua válido) e a resposta veio em ~0,4 s — **não é bloqueio,
não é prazo, não é layout**. Não há URL alternativa a tentar nem seletor a consertar.

Por isso 5xx de **borda** (502/503/504, ou qualquer 5xx cujo corpo seja a página do
roteador) é repetido 3× com espera crescente e, se persistir, sai como

```
TJPE fora do ar: /api/v1/jurisprudencias respondeu HTTP 503 em 3 tentativas (erro do
servidor do tribunal; quem responde é o roteador do portal, não a API): Application is
not available — The application is currently not serving requests at this endpoint.
```

que o Kaizen classifica como `portal_fora`. Antes saía como
`HTTP 503 da API do TJPE (<html>\r\n  <head>…` — 120 caracteres de CSS da página de
erro — e entrava como `desconhecido`, a única classe que a sentinela **não** retenta.

⚠️ **O HTTP 500 NÃO é renomeado e NÃO é repetido**, de propósito: no TJPE o 500 é a
aplicação respondendo ao *nosso* pedido (`size=200`, busca textual sem
`tipoSentenca.in`, e o documento ilegível da ressalva 8), e é o sinal com que o crawler
bisecta a página e pula só o registro ruim. Chamar isso de "fora do ar" transformaria
defeito conhecido da base em queda do tribunal e mataria a bissecção. 4xx também sobe
cru, na primeira tentativa: é contrato.

Quem decide se um 500 é queda é o **Crawler**, depois de bisectar, e por uma única
evidência: a página inteira ilegível documento por documento (ressalva 8). O Navigator
continua entregando todo 500 cru, na primeira tentativa — a regra acima não mudou.
Em **11/12/2026** o 503 deste tópico deu lugar exatamente a esse caso: o roteador voltou,
a aplicação respondia `/api/v1/relatores` e `/api/v1/classes` em 200, e só a busca saía
HTTP 500 `Erro ao processar a consulta.` em `text/plain` para qualquer consulta.

---

## Vigência da base

✅ **CORRENTE.** Documento mais recente em 07/08/2026: julgado em **01/08/2026**
(275 documentos nesse dia). A ingestão é em lote, então os últimos dias podem
aparecer vazios sem que a base tenha parado.

⚠️ A contagem por ano **satura em 10.000 em todos os anos de 2019 a 2026** — para
medir vigência é preciso janela **diária ou mensal**, não anual.

## Pendências declaradas

1. Os 41 documentos com `tipoSentenca` fora de `A`/`D` não foram identificados.
2. O filtro `orgaoJulgador.in` não foi domado (ver ressalva 5) — a causa do
   vazamento de órgão é desconhecida.
3. `classeCNJ.in` e `assuntoCNJ.in` estão expostos como flags mas **não passaram
   pelo teste de contagem** — não está provado que restringem.
4. Não foi medido se o documento ilegível é sempre o mesmo registro ou um por corte.
5. `numAntigo.equals` (numeração antiga) não foi exercitado com número real.

## Testes

```bash
node src/TJPETestes.js        # 18 testes de integração, contra o site real
node src/TJPETestes.js 6      # só o teste 6
```
