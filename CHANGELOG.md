# Changelog do JurCrawler

A versão fica em `jur/package.json` (fonte única) e aparece em `GET /api/v1/saude`
(`versao`). Cada deploy em produção leva uma versão nova:

- **patch** (1.0.x): correção de crawler, texto, ajuste sem mudança de contrato;
- **minor** (1.x.0): tribunal novo, recurso novo, campo novo na API;
- **major** (x.0.0): quebra de contrato da API REST/MCP.

Suba com `cd jur && npm version <patch|minor|major> --no-git-tag-version` e registre
aqui. No primeiro boot de cada release o servidor avisa o FFD
(`Deploy: jurcrawler v<versão>`), via `USAGE_WEBHOOK_URL` — ver `jur/servidor/aviso-deploy.js`.

## 1.7.6 — 16/12/2026

Rodada do agente-fixer sobre a sentinela de 14, 15 e 16/12/2026. Nenhum dos dois tribunais mudou
de tela: nos dois o portal respondeu **com a cara de normalidade** — um com HTTP 400 de
cancelamento, o outro com a página de resultados declarando zero — e nos dois o conserto é o
crawler saber dizer de quem é a falha, em vez de acusar defeito próprio ou, pior, ausência de
julgado. Sem mudança de contrato da API.

- **TJPA — a busca cancelada no backend deles chegava como bug nosso.** `POST /buscar` e
  `POST /buscar-por-numero-processo` responderam `HTTP 400 … "Falha ao buscar decisões. Erro:
  Falha ao buscar decisões: Request execution cancelled"` nas sentinelas de 15 e 16/12 (falha 298
  do FFD). É a moldura da falha 260 de 03/12 com outra mensagem interna, e a lista que
  reconhecia "falha de infraestrutura" só conhecia a de então — então a queda voltava a entrar
  como `desconhecido`, a única classe que a sentinela não retenta. Medido antes de editar:
  `{"query":"dano moral"}`, `{}` e o payload **exato** que a tela manda recebem os três o mesmo
  400 em ~0,42 s; a própria tela, em Chromium, recebe o mesmo 400 e fica vazia sem avisar o
  usuário; `GET /filtros` responde 200 com 97 kB na mesma hora. Agora a família de cancelamento e
  indisponibilidade do motor de busca é retentada (3 tentativas) e nomeada
  `TJPA fora do ar: … Request execution cancelled` → classe `portal_fora`. A porteira do 4xx
  segue fechada: o 400 de contrato desta API fala português e nomeia o campo
  (`O número de processo deve seguir o padrão CNJ`, medido) e continua subindo cru, sem
  retentativa.
- **TCE-PR — zero declarado passa a provar que a base tem acervo.** A sentinela de 14 e 15/12
  devolveu `vazio_suspeito` nos dois casos do tribunal **já com o conserto da 1.7.3 no ar**
  (falha 289, regressão 1): logo a resposta daquela madrugada *era* a página de resultados, com
  `var totalRegistros`, declarando 0 para `dano moral` em julho/2026 — que devolve 25 julgados
  horas depois — e "não encontrado" para o processo `784072/2025`, cujo acórdão 2034/2026
  existe. Truncamento está descartado por medição (o marcador fica a 97,2% do corpo, depois dos
  cards). Agora, toda vez que a listagem sai sem julgado declarando zero, o acervo é sondado
  (página 99999 de um termo genérico: 618 bytes, 18.199 registros em 16/12): **acervo vivo**, o
  zero é zero e sai como zero; **acervo também zerado**, vira
  `TCE-PR fora do ar: <Busca|Consulta> declarou 0 registros e a sonda de acervo … declarou 0` →
  `portal_fora`. Vale igual para a consulta por número — `encontrado: false` só sai daqui com o
  acervo vivo, porque negar um acórdão que a base não mediu é o que a `jur-verificador` existe
  para impedir. A sonda só roda em cima de zero, e o acervo vivo fica lembrado 10 min em memória
  de processo (mesmo padrão da chave do DataJud).

## 1.7.5 — 15/12/2026

- **STJ — palavra composta colada no texto do PDF.** O `pdftotext` no modo padrão tira o
  hífen do fim da linha e junta as partes: "AUXÍLIO-⏎ACIDENTE" virava "AUXÍLIOACIDENTE", e
  a busca por auxílio-acidente não achava esse trecho. Agora o texto sai com `-raw` e as partes
  são juntadas mantendo o hífen. Medido em 16 PDFs de 2026: todo hífen de fim de linha é
  composto ("fático-probatório", "vale-pedágio", "e-STJ"); o STJ não hifeniza por sílaba.
- `jur stj --complementar --complementar-refazer-pdf` devolve à fila os acórdãos já
  completados pelo PDF, para baixá-los de novo (10 mil na rodada da 1.7.1). Roda só com a trava
  do complemento (outra rodada em andamento = erro, nada apagado) e uma vez por índice: repetir
  o comando retoma a fila sem apagar o que já foi refeito.

## 1.7.4 — 14/12/2026

- **Chave do DataJud.** O CNJ invalidou a chave pública que 11 checkers tinham fixa (STJ, TRF2,
  TRF4, TRF6, TJAP, TJCE, TJDFT, TJMA, TJMG, TJRN, TJRR): todo `--datajud` voltava 401. A chave
  agora mora em `jur/src/datajudKey.js`, com a nova chave como padrão; num 401 o processo busca
  a chave atual na wiki do CNJ (uma busca por vez, no máximo a cada 10 min) e repete a consulta
  uma vez. `DATAJUD_API_KEY` e a opção `apiKey` continuam valendo e desligam a renovação.

## 1.7.3 — 13/12/2026

Rodada do agente-fixer sobre a sentinela de 12 e 13/12/2026. Nenhum dos dois tribunais mudou de
tela: num deles o portal está fora, no outro ele devolveu algo que não era a listagem. Os dois
consertos são o crawler saber **dizer de quem é a falha** em vez de acusar defeito próprio ou,
pior, ausência de julgado. Sem mudança de contrato da API.

- **TRF2 — conexão aceita e não atendida é queda do tribunal, retentada e nomeada.** A sentinela
  pegou três vezes em 20 minutos (13/12, 07:02–07:06) o erro cru do Node `Client network socket
  disconnected before secure TLS connection was established`, na busca por período de publicação
  e na consulta por número. Medido em camadas às 15h, de **duas redes independentes** (esta
  máquina e o h2): o TCP de `eproc.trf2.jus.br:443` abre em ~0,1 s, o ClientHello sai e o
  servidor fica **mudo por 25–37 s** até o EOF; `www.trf2.jus.br` (outro host do bloco
  177.47.101.x) e a **porta 80** fazem o mesmo. Duas redes sem relação, dois hosts e as duas
  portas = front-end do tribunal fora, não o nosso IP barrado — bloqueio recusa na hora, e não
  derrubaria o site institucional junto.
  O que estava quebrado era a reação: a mensagem crua não casa padrão nenhum de
  `classificar.js` — **nem contém a palavra "timeout"** — e caía em `desconhecido`, a única
  classe fora de `RETENTAR` na sentinela. Queda do tribunal não era retentada, não acionava o
  disjuntor e abria card de conserto com seletor nenhum a procurar: o mesmo buraco do
  `net::ERR_TIMED_OUT` do TRF4 na 1.5.8 e do `This operation was aborted` do TJAL na 1.5.5.
  Agora `_request` (o único ponto por onde passam as seis rotas do módulo) decide pelo desfecho:
  não-resposta (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`, EOF no handshake, `socket hang up`, prazo
  nosso estourado) e HTTP 5xx repetem em 3 tentativas com espera crescente e, persistindo, saem
  como `TRF2 fora do ar: …` — o prefixo que o Kaizen lê como `portal_fora`, igual a CARF,
  TCE-BA, TCE-PR, TJDFT e TJPR. **`ECONNREFUSED` e `ENOTFOUND` ficam de fora de propósito**
  (recusa imediata tem cara de bloqueio; DNS que some pode ser host aposentado — foi assim que
  `juris.trf2.jus.br` saiu do ar), e **4xx sobe na primeira tentativa**, sem retentativa e sem
  "fora do ar", porque é contrato. Formulário, charset ISO-8859-1, seletores, `normalizarQuery()`
  e parser intocados; prints mantidos, porque o TLS morre antes do HTTP e não há tela a
  fotografar. Ressalva em `CLAUDE-TRF2.md` §13, teste em `tests/trf2-portal-fora.test.js`
  (9 casos offline, incluindo a verificação de que a mensagem antiga caía em `desconhecido`).

- **TCE-PR — resposta que não é a listagem deixa de sair como "nenhum julgado".** A sentinela de
  12/12 devolveu `vazio_suspeito` nos **dois** casos do TCE-PR, com dois minutos de diferença e
  cada um já depois da retentativa dela; em 13/12 os dois voltaram sozinhos (25 julgados em
  01–31/07/2026; o processo 784072/2025 com o acórdão 2034/2026). O crawler não sabia distinguir
  "a base não tem isso" de "isto não é a listagem" — e este portal tem as duas cascas de HTTP 200
  já mapeadas: corpo vazio de app pool reciclando (IIS 10) e a tela de login do SSO, servida com
  200. Nesses casos `total()` devolve `null`, e `total ?? 0` transformava **"não sei" em "não
  existe"**, com `success: true`: no painel saía `vazio_suspeito` ("filtro quebrado") em vez de
  `portal_fora`, e na consulta por número saía "processo não encontrado" de um acórdão que
  existe — a armadilha do TJAL na 1.5.5, aqui dentro de um verificador.
  Medido em 13/12: as **quatro** respostas legítimas trazem `var totalRegistros`, inclusive as de
  zero (`licitação` 433.818 B/18156; termo inexistente 610 B/0; número inexistente 610 B/0;
  página 99999 618 B/18156). A busca passa a conferir esse marcador: 200 sem ele é retentado
  (3 tentativas, 10 s e 20 s) e, persistindo, sai como `TCE-PR fora do ar: Busca respondeu HTTP
  200 com o corpo vazio | com a tela de login do SSO | sem a pagina de resultados (N bytes)`.
  **Zero declarado continua zero**, sem retentativa; **detalhe e PDF não passam pela conferência**
  (lá não há página de resultados). Formulário, ordem do POST e parser intocados. Ressalva em
  `CLAUDE-TCEPR.md`, 6 testes novos em `tests/portal-fora.test.js`.

Gate desta release: `npm test` 940 ok · `npm run test:browser` 116 ok · `npm run aceite --rapido`
aprovado. Racionais em `agents/rationals/2026-12-13-agente-fixer-{trf2,tcepr}.md`.

## 1.7.2 — 12/12/2026

Rodada do agente-fixer sobre a sentinela de 11/12/2026. O TJPR **não mudou de tela e não nos
bloqueou**: ele caiu por minutos, e o conserto foi o crawler saber dizer isso em vez de acusar
defeito próprio. Sem mudança de contrato da API.

- **TJPR — HTTP 5xx no `pesquisa.do` é queda do servidor do tribunal, retentada e nomeada.**
  A sentinela pegou `TJPR respondeu HTTP 503` seis vezes entre 29/10 e 11/12/2026, em três
  pedidos diferentes (busca com filtro de data, busca sem filtro e consulta por número) — o que
  já descarta filtro quebrado. Em 12/12/2026, às 11h, os mesmos três voltaram em HTTP 200
  (145.429 julgados para "dano moral"; 1.829 no julgamento de agosto; o processo
  0004575-91.2026.8.16.0075 com o acórdão da 15ª Câmara Cível) e a suíte contra o portal fechou
  16/16: o `pesquisa.do` é o mesmo Struts, com os mesmos campos.
  O que estava quebrado era a reação. `buscar()` lançava no primeiro `!res.ok`, **sem nenhuma
  retentativa**, e `iniciar()` não conferia status nenhum — 503 ali deixava o JSESSIONID nulo e
  a falha só aparecia no POST seguinte. Pior, `TJPR respondeu HTTP 503` não casava padrão de
  `classificar.js` e caía em `desconhecido`, **a única classe fora de `RETENTAR`** na sentinela:
  queda de minuto do tribunal não era retentada, não acionava o disjuntor e abria card de
  conserto com seletor nenhum a procurar — a mesma armadilha que o TRF4 pagou na 1.5.8 e o STF
  na 1.5.12.
  Agora as quatro rotas (`actionType=iniciar`, `actionType=pesquisar`, a ficha do julgado e o
  `ajax.do` das facetas) passam por `_fetchOk`: 5xx repete em 3 tentativas com espera crescente
  (2 s e 4 s) e, persistindo, levanta `TJPR fora do ar: <rota> respondeu HTTP <status> em 3
  tentativas` — o prefixo que o Kaizen lê como `portal_fora`, igual a CARF, TCE-BA, TCE-PR e
  TJDFT. O corpo da resposta entra como texto legível, não HTML cru: é a única pista de qual
  camada do TJPR caiu. **4xx sobe na hora, sem retentativa e sem "fora do ar"** — é contrato
  (campo que o Struts recusa, id de documento que não existe) e tem de aparecer como bug nosso.
  Formulário, seletores, charset e parser intocados; prints do mapeamento mantidos, porque a tela
  é a mesma. Ressalva em `CLAUDE-TJPR.md` §19, teste em `tests/tjpr-portal-fora.test.js`
  (8 casos offline, incluindo a verificação de que a mensagem antiga caía em `desconhecido`).

## 1.7.1 — 11/12/2026

Correções do complemento de textos do STJ depois da primeira rodada no h2.

- **Ritmo do STJ.** O julgamento eletrônico limita ~15 pedidos por minuto por IP (o 16º leva
  429 com `Retry-After`). A 1.7.0 fazia 2 sessões paralelas e parou depois de 8 acórdãos.
  Agora: 1 pedido a cada 4,3 s, em série, e o 429 espera o `Retry-After` e repete. Uma sessão
  serve para o PDF de qualquer acórdão, então é 1 pedido por acórdão (~20 mil por dia).
  `--complementar-paralelo` virou `--complementar-intervalo <ms>`.
- **Recuo do DJEN.** A publicação de 09/12/2026 veio do DJEN de 04/12, com 5 dias corridos de
  distância, porque 07/12 saiu vazio e 08/12 é o Dia da Justiça. A 1.7.0 recuava só 4 dias.
  Agora recua até 10 e para no primeiro dia que casa.
- **Uma rodada por índice.** Trava `<índice>.complemento.lock`: a sincronização diária pula o
  complemento enquanto a recuperação roda, e o SQLite espera até 5 min por um lock
  (`busy_timeout`) em vez de falhar.

## 1.7.0 — 11/12/2026

STJ: o índice completa os textos que o STJ publicou sem íntegra nos dados abertos. Em 2026 só
37% dos documentos tinham texto (93–98% em 2021–2025), porque o STJ publica muitos dias com o
metadado completo e o zip quase vazio (12/02/2026: 4.960 decisões, um `.txt`).

- **Acórdão pelo PDF do julgamento eletrônico do STJ** (`processo.stj.jus.br`, sem desafio do
  Cloudflare), pedido pelo `SeqDocumento`, registro e data que o metadado já traz. Texto pelo
  `pdftotext`; a imagem passa a ter `poppler-utils`.
- **Decisão monocrática pela publicação no DJEN do CNJ** (API pública), casada pelo número de
  registro no dia útil anterior. Teste real em 12/02/2026: 2.901 de 2.907 decisões.
- Campo novo `fonteTexto` no resultado (`dados-abertos` | `julgamento-eletronico` | `djen`);
  `urlFonte` aponta para a fonte do texto; `estatisticas.textoComplementado` conta por fonte.
- `jur stj --sync` completa os últimos 45 dias (`--complementar-dias`, `--sem-complemento`);
  `jur stj --complementar --complementar-desde AAAA-MM-DD` faz a recuperação do passado e para
  sozinho se o STJ começar a recusar (403/desafio).
- Índices parciais novos (`ix_doc_sem_texto`, `ix_doc_fonte`) e coluna `fonte_texto`, criados
  na primeira abertura para escrita. No h2 o índice parcial leva alguns minutos para ser criado.

## 1.6.2 — 11/12/2026

Rodada do agente-fixer sobre a sentinela de 10/12/2026. O portal do TJPE **voltou** do 503
da 1.6.1 — e com ele apareceu outra falha, também do lado do tribunal, que o crawler lia
errado. Sem mudança de contrato da API.

- **TJPE — página inteira em HTTP 500 é a busca caída, não 100 documentos ilegíveis.**
  Medido em 11/12/2026: a aplicação está de pé (`/`, `/api/v1/relatores` e
  `/api/v1/classes` em 200 com dados), mas `/api/v1/jurisprudencias` responde HTTP 500
  `Erro ao processar a consulta.` em `text/plain` para **qualquer** consulta, inclusive sem
  filtro nenhum, 3/3 — caiu o índice de busca. O `content-type: text/plain` é o que separa
  este caso do 503: quem responde é a aplicação JHipster, não a página HTML do roteador.
  A bissecção do "documento envenenado" (ressalva 8) supõe que o 500 é de um registro, e
  por isso lia os 100 documentos da página como "100 ilegíveis", devolvendo
  `success:true, count:0` — zero silencioso com cara de acervo vazio. Agora, quando os
  `size` documentos da página falham **todos, um por um**, o crawler sobe `TJPE fora do ar:
  a busca … respondeu HTTP 500 nos N documentos da página …`, que o Kaizen classifica como
  `portal_fora` e a sentinela retenta. Registro envenenado derruba a página que o contém,
  não cada documento lido individualmente: é essa a distinção, e ela é medível.
- **TJPE — o Navigator não mudou.** "O 500 sobe cru e na primeira tentativa" segue sendo
  contrato de que a bissecção depende (`size=200`, busca sem `tipoSentenca.in`, documento
  ilegível). Quem decide se um 500 é queda é o Crawler, **depois** de bisectar e com a
  evidência na mão; `quedaDoTribunal` está intacto. O fim do acervo continua fora dessa
  regra: acervo vazio é leitura bem-sucedida, não falha.

A busca do TJPE seguia fora do ar pelo lado do tribunal no fecho desta versão — não há
conserto nosso para isso; o que esta versão entrega é a falha com nome, em vez do zero
silencioso.

## 1.6.1 — 10/12/2026

Rodada do agente-fixer sobre as falhas da sentinela de 10/12/2026. Não foi mudança de tela:
**a aplicação de jurisprudência do TJPE não subiu**, e o conserto foi o crawler saber dizer
isso. Sem mudança de contrato da API.

- **TJPE — HTTP 503 ali é o roteador do OpenShift, não a API.** Toda rota do host
  (`/api/v1/jurisprudencias`, `/api/v1/relatores` e `/`, a própria SPA) responde a página
  padrão `Application is not available`, enquanto `www.tjpe.jus.br` respondia 200 no mesmo
  minuto — caiu o app de jurisprudência, não o tribunal. A falha chegava ao painel como
  `HTTP 503 da API do TJPE (<html>\r\n  <head>…`, 120 caracteres de CSS da página de erro,
  classe `desconhecido` — a única que a sentinela **não** retenta. Agora 5xx de borda é
  repetido 3× com espera crescente e, se persistir, sai como `TJPE fora do ar: … (erro do
  servidor do tribunal; quem responde é o roteador do portal, não a API): Application is not
  available …`, que o Kaizen classifica como `portal_fora`.
- **TJPE — o HTTP 500 continua cru, de propósito.** Ali o 500 é a aplicação respondendo ao
  *nosso* pedido (`size=200`, busca textual sem `tipoSentenca.in`, e o documento ilegível da
  ressalva 8), e é com ele que o crawler bisecta a página e pula só o registro ruim.
  Renomeá-lo para "fora do ar" transformaria defeito conhecido da base em queda do tribunal e
  mataria a bissecção. 4xx também segue subindo na primeira tentativa: status é contrato.
- **TJPE — a consulta por número falha alto.** Com a base fora do ar, `jur tjpe -n` devolve a
  queda em vez de `encontrado: false`: inventar ausência de julgado é o que o
  `jur-verificador` existe para impedir (mesmo buraco fechado no STF na 1.5.12 e no TJPA na
  1.5.7). Ressalva 12 nova no `CLAUDE-TJPE.md`, com a medição das quatro rotas.
- **TRT9 voltou** (falhas 185 e 227 do FFD, classe `fornecedor_remoto`): medido de dentro do
  container do h2 pela rota remota da produção, os dois casos da sentinela verdes em 12 s e
  11 s, sem 403 do CloudFront. Nada mudou no crawler — foi janela do egresso. Ressalva que
  fica: só a Steel está configurada, então o Falcão roda sem failover.
- **Teste de paralelismo do chat deixou de depender do relógio de parede.** O caso "roda tools
  do mesmo turno em paralelo" media `duracao < 180 ms` e ficava vermelho quando a máquina
  estava carregada (182 ms no gate de hoje), passando sozinho. Agora exige que as janelas de
  execução das duas tools **se sobreponham** — critério mais forte: em série não há
  sobreposição, por lenta que a máquina esteja (conferido por mutação do `Promise.all`).

## 1.6.0 — 09/12/2026

**O STJ volta a funcionar, agora pelos dados abertos do próprio tribunal.** O portal SCON
está atrás de um desafio do Cloudflare desde 27/07/2026; em vez de insistir nele, o
`jur stj` passa a buscar num índice local (SQLite FTS5, no volume do h2) montado com os
arquivos oficiais do Diário da Justiça do STJ. Recurso novo, sem quebra de contrato.

- **Cobertura:** decisões publicadas de **04/01/2021 em diante** (corte decidido pelo
  Bruno: o acervo anterior tem pouca utilidade prática), com íntegra e as fichas de
  ementa dos acórdãos ("espelhos") por órgão julgador. O SCON continua acessível com `--scon`.
- **Atualização diária** às 06:00 de Brasília pelo próprio servidor (`JUR_STJ_SYNC=1`),
  refazendo os últimos 30 dias porque o STJ completa textos depois. Primeira carga
  automática 5 minutos após o boot quando não há índice.
- **Verificação:** `jur stj -n "REsp 123"` acha no índice e confere o documento no arquivo
  oficial do dia; o `jur-verificador` volta a confirmar julgado do STJ.
- **Ressalvas que a busca devolve em `avisos`:** lacuna de textos de fev–set/2026 na fonte
  (aparece a ficha; acórdão sai pelo espelho), órgão deduzido pelo relator e ano quando o
  texto diz só "Ministros da Turma", e `-di/-df` caindo na data de publicação de quem não
  traz data de julgamento no texto.
- **Formatos da fonte tratados:** dois formatos de metadados (2022–2023 com `seqDocumento`,
  datas em milissegundos e recurso por extenso), zip com pasta do dia, texto com quebra só
  em `\r`, meses de 2022 publicados num arquivo só e zip com URL sem extensão. Registro
  descartado na carga agora aparece como erro, nunca some calado.
- STJ sai do navegador remoto (Steel) e da lista de falhas; o botão de CAPTCHA manual fica
  só no TJSP.
- Deploy: o backup dos volumes deixa de fora `/dados/stj` (34 GB, refeito a partir da fonte).

## 1.5.12 — 07/12/2026

Rodada do agente-fixer sobre a única falha da sentinela de 07/12/2026. Não foi mudança de
tela: **o portal de processos do STF entrou em manutenção**, e o conserto foi o crawler saber
dizer isso — e, principalmente, **não confundir portal fora do ar com processo inexistente**.
Sem mudança de contrato da API.

- **STF — `portal.stf.jus.br` em manutenção redireciona para um bucket S3 em HTTP puro.** O
  302 aponta para `http://portal.stf.jus.br.s3-website-sa-east-1.amazonaws.com` e o `_get`
  do Navigator só falava HTTPS: o Node recusava com `Protocol "http:" not supported`, erro
  nosso que o Kaizen classificava como `desconhecido` — a classe que manda procurar seletor
  quebrado — numa queda de portal. `_get` passa a escolher o módulo pelo protocolo do alvo,
  com teto de 5 saltos, sem levar o cookie do WAF para fora de `jurisprudencia.stf.jus.br`.
- **STF — a consulta processual tem três estados, e faltava o terceiro.** A prova de
  existência é o redirecionamento para `detalhe.asp`; com o portal fora, nenhuma consulta
  redireciona e **todo processo do STF viraria "não encontrado"** — a manutenção do tribunal
  transformando processo real em processo inventado, o avesso do verificador
  anti-alucinação. `manutencaoDoPortal()` lê a URL final e separa detalhe × ainda no portal ×
  fora do portal, com o prefixo `STF fora do ar:` que o Kaizen lê como `portal_fora`.
- **STF — o que ainda dá para verificar, verifica; o que não dá, erra.** `jur stf -n
  "<CLASSE NÚMERO>"` continua respondendo pela base de jurisprudência (outro host, não
  afetada), com ressalva de que a autuação não foi conferida; `jur stf -n <CNJ>` erra com
  `STF fora do ar`, porque ali o portal é o único caminho (a base não indexa CNJ) e devolver
  "não encontrado" seria afirmar que um processo real é inventado.

Mapeamento e documentação: seção 04 nova com print da página de manutenção em
`human-codegen/STF/04-consulta-processual/`, ressalva 14 no `CLAUDE-STF.md`, e aviso na tabela
de roteamento da skill `jur-browser`. Racional em
`agents/rationals/2026-12-07-agente-fixer-stf.md`.

## 1.5.11 — 06/12/2026

Rodada do agente-fixer sobre as três falhas da sentinela de 05/12/2026. Nenhuma era mudança de
tela: duas eram o tribunal falhando e uma era o WAF do tribunal nos barrando — e, nas três, o
conserto foi o crawler **saber dizer de quem é a falha**, porque classe errada no Kaizen vira
conserto errado no dia seguinte. Sem mudança de contrato da API.

- **TJRO — o gate do WAF deixou de ser o User-Agent.** Medido do mesmo IP e no mesmo minuto,
  seis pedidos alternados: UA de Chrome sozinho tomou a página "STIC - Página Bloqueada" 3/3, e
  com `Accept-Language` + `Sec-Fetch-*` + `sec-ch-ua*` respondeu JSON 3/3. O Navigator passa a
  mandar o cabeçalho que a própria SPA do portal manda (sem `Accept-Encoding`: o Node não
  descomprime sozinho).
- **TJRO — o desafio JS do F5/BIG-IP (TSPD) apareceu na frente da API**, que o mapeamento media
  como livre dele. Corpo HTML com HTTP 200 numa API que só responde JSON agora é nomeado como
  bloqueio em vez de "Resposta não-JSON"; HTML com status de erro continua sendo o servidor dele
  falhando.
- **TCE-SP — o prazo do crawler não cabia no orçamento de quem o chama.** Eram 3 tentativas ×
  60 s = exatamente os 180 s da sentinela, então o executor matava o processo antes de o
  Navigator falar, e a falha chegava como `timeout apos 180000ms`, sem tribunal e sem caminho.
  Agora 30 s por pedido (45 s para o PDF), pior caso ~94 s, e prazo estourado nas três
  tentativas vira `TCE-SP fora do ar: <caminho> …`. 5xx persistente na busca também; 4xx não.
- **Falcão (TST + 24 TRTs + CSJT) — o 500 dele vinha vestido de 400.** `HTTP 400` com
  `developerMessage: "Request execution cancelled"` nos mesmos filtros que respondem 2.265
  acórdãos no dia seguinte. Quando a culpa é nossa, o Falcão diz o que está errado e deixa
  `developerMessage` vazio; quando é dele, manda a genérica de suporte e o estado interno. Os
  dois casos passam a ter nome: `Falcão fora do ar: …` (retentado) e `Falcão recusou a
  consulta: …` (não).
- **Falcão — a recusa de contrato mudou de HTTP 200 para 403** (ressalvas 2 e 3 corrigidas). O
  status fica fora da mensagem de recusa de propósito: "403" nela é lido como bloqueio de IP, e
  erro nosso de parâmetro apareceria no painel como "bloquearam nosso IP". O 403 **sem** o
  envelope dele (o `Request blocked` do CloudFront) continua `bloqueio_ip`.
- **Kaizen — `bloqueio por IP` entra na classe `bloqueio_ip`.** Mesma convenção que
  `fora do ar` já tem com `portal_fora`: há WAF que bloqueia com HTTP 200 e corpo HTML ou com
  HTTP malformado, sem 403 nenhum na mensagem para o padrão pegar.
- Testes novos, todos sem rede: `tests/tjro-bloqueio.test.js`,
  `tests/tcesp-portal-fora.test.js`, `tests/falcao-portal-fora.test.js`.

## 1.5.10 — 05/12/2026

O TRF4 continua operacional e ganha uma reserva: quando o acesso direto não carrega o portal,
a busca segue por uma sessão Steel. Sem mudança de contrato da API.

- **TRF4 — Steel como reserva da primeira request.** Se o `goto` do portal falha pelo IP do
  servidor (5xx do pool, timeout, `ERR_CONNECTION_*`), o crawler fecha o Chromium local, abre
  uma sessão Steel (sem proxy, com resolvedor de captcha) pelo helper do servidor e segue a
  busca por ela até o fim. A sessão é liberada sempre no `close()`, mesmo com falha. Só existe
  com `STEEL_API_KEY` e fora da rota remota; sem chave, tudo como antes (3 tentativas). Com
  reserva são 2 diretas + 2 pela Steel, para caber nos 90 s do smoke. Seletor sumido, filtro
  ou zero resultados **não** trocam de rota.
- **Classe da falha preservada.** Se a reserva também falhar, o erro lançado é o da rota
  direta com uma frase fixa, e o kaizen classifica igual (`portal_fora`, `bloqueio_ip`); o
  texto cru da Steel vai só ao log. A Kernel segue intocada no helper (ordem padrão
  `kernel,steel`).
- **Pesquisa avançada** confere `jQuery.fn.collapse` antes de usá-lo: pela Steel a página
  chega antes do bootstrap, e os fallbacks expandem.

## 1.5.9 — 05/12/2026

Rodada sem conserto de busca: as duas falhas ativas eram queda **do lado do tribunal**. O TJPA
voltou sozinho e o TCE-BA entra no nono dia fora — e o defeito que **havia** para consertar era
o repo afirmar que o TCE-BA estava operacional. Sem mudança de contrato da API.

- **TCE-BA — 9 dias fora do ar deixam de ser "caminho operacional" no catálogo.** A busca está
  fora desde **27/11/2026** (`obterDecisoes` → HTTP 500 `AmbienteException`) e a mensagem e a
  classe `portal_fora` já estavam certas. O problema era o **rótulo**: o catálogo marcava
  `status: 'ok'`, então o TCE-BA **não aparecia** em `cobertura/CLAUDE-FALHAS.md` e, pela
  invariante 3 do `CLAUDE.md` ("ausência da lista significa caminho operacional"), quem
  consultasse a lista concluía que estava de pé — e gastava os **~16 min** de backoff para
  descobrir o contrário. O guia ainda abria com `Status: 🟢 OK` três linhas acima do próprio
  aviso de queda. Agora é `instavel`, com o motivo em `MOTIVO_FALHA`, o badge em vermelho e a
  medição na ficha — o mesmo tratamento que o TJMT tem desde 19/10/2026.
- **Dois achados novos na medição de 05/12**, feita com uma chamada por rota e sem retentativa:
  falha em **toda** rota de busca e não só na de texto livre (só `anoDecisao` em 1,6 s, só
  `numeroProtocolo`+ano em 5,8 s), logo **a consulta por número também está fora** e o
  `TCEBAChecker` não verifica julgado nenhum do TCE-BA enquanto isso; e **não é sobrecarga**,
  porque o termo estreito (`nepotismo`, 7 documentos no mapeamento) falha em 48,3 s. O controle
  que fecha o diagnóstico: pedido **sem filtro** é recusado em **0,5 s** com `NegocioException`
  "Pelo menos 1 filtro deve ser informado", ou seja TLS, rota e validação estão de pé e só a
  execução da busca quebrou.
- **O caminho de volta ficou escrito, com uma ressalva medida.** Tribunal `instavel` sai da
  sentinela noturna **e também do smoke padrão**, porque `tests/smoke.js` filtra `status: 'ok'`
  **antes** do alvo nomeado (`node tests/smoke.js tceba` responde "nenhum tribunal
  corresponde"). A reprova é `node tests/smoke.js --todos tceba`, que espera falha e onde o
  **sucesso** é o sinal de que voltou. O caso `tceba/numero` foi para `_pendentes` com o motivo
  medido e os params originais, e o guia lista as três coisas a desfazer na volta.
- **TJPA — voltou, sem mudança de código** (falha 267). O erro era do backend **deles**: um
  placeholder do Spring que nunca foi resolvido vazava para a resposta
  (`Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found`), e
  `/bff/api/decisoes/buscar` devolvia HTTP 400 em toda busca. Conferido hoje, inclusive o caso
  exato da sentinela: busca livre 10.000 resultados e a janela de publicação 01–31/05/2026 com
  996, com ementa, relator e número CNJ reais.
- **A ficha do TCE-BA na tela ganhou resumo** (`cobertura/capacidades.json`), exigido para todo
  tribunal fora de `ok`, e `tests/falhas-documentacao.test.js` passou a travar a linha do
  TCE-BA na lista gerada — teste **mutado** para confirmar que morde.

## 1.5.8 — 04/12/2026

Duas falhas de infraestrutura **dos tribunais** que chegavam ao painel com cara de bug nosso:
o TCDF renovou o certificado e trocou a linha de chave, e o pool defeituoso do TRF4 abria card
de conserto para uma queda de um minuto. Sem mudança de contrato da API.

- **TCDF — a cadeia TLS pinada passa a cobrir as duas linhas do Let's Encrypt, RSA e ECDSA.**
  Terceira volta da mesma falha (falha 232 do FFD, `unable to verify the first certificate`,
  8 ocorrências), e de novo numa renovação deles: em **03/12/2026 19:54 GMT** o tribunal
  renovou (validade 03/03/2027) e a folha **deixou de ser RSA 2048 para ser ECDSA
  prime256v1, emitida pela `YE2`**. Como o portal manda só a folha e a `ISRG Root YE` não está
  no trust store do Node 22, a cadeia pinada — só a linha `YR*` — parou de fechar, e caíram
  **todas** as rotas: busca com termo, com relator + intervalo, por data de publicação e
  consulta por número SEI-GDF. Era exatamente a ressalva que estava escrita no código como
  hipótese desde 29/11. Agora as **duas linhas ficam pinadas ao mesmo tempo**: `ye{1,2,3}` +
  `Root YE` cross-assinada pela `ISRG Root X2`, ao lado de `yr{1,2,3}` + `Root YR`/`X1`.
  Pinar só o emissor do dia quebrou em 29/11; pinar só a **linha** do dia quebrou agora — e a
  volta (ECDSA → RSA) é igualmente provável. Os PEMs são **públicos**, baixados do AIA do
  próprio certificado (`ye4+`/`yr4+` não têm DNS, conferido no dia).
- **E segue sem afrouxar verificação.** Nada de `NODE_TLS_REJECT_UNAUTHORIZED` nem de trust
  store global: a confiança extra é só do cliente HTTPS do `TCDFNavigator`, como no
  TJRJ/TCEMG/TCEBA. Numa ferramenta cuja função é confirmar autenticidade de julgado, desligar
  validação de certificado é o conserto que não se faz. `tests/tcdf-cadeia-tls.test.js` trava
  as duas linhas **sem rede**, verificando a assinatura **por chave pública** (não só o texto
  do campo `issuer`) e a validade dos PEMs.
- **TRF4 — o pool 503 do tribunal vira `TRF4 fora do ar` em vez de card de conserto.** O
  defeito está medido e documentado desde 26/07/2026 (um único IP, backends diferentes a cada
  conexão: são em 0,4 s, degradado em HTTP 503 pendurando 76 s, um com certificado expirado) e
  o crawler já dizia de quem era — mas sem a expressão que o classificador procura. A
  sentinela de 03/12/2026 abriu **dois** cards (falhas 264 e 265) para o mesmo 503
  intermitente; a mesma busca passa verde hoje, com 87.816 resultados.
- **A pior das duas era a que passava direto:** `net::ERR_TIMED_OUT` **não contém a palavra
  "timeout"**, então caía em `desconhecido` — a única classe que a sentinela **não retenta**. A
  falha mais transitória do repo era justamente a sem retentativa e sem disjuntor. É a mesma
  armadilha já documentada no classificador para o `AbortController` do TJAL.
- **E não é catch-all.** Só viram "fora do ar" os modos **provados** como do servidor deles —
  5xx e não-resposta. `ERR_CONNECTION_*` e 403 continuam `bloqueio_ip` (chamar de queda
  esconderia bloqueio, e o classificador checa `bloqueio_ip` antes), e `ERR_NAME_NOT_RESOLVED`
  continua `desconhecido`, porque DNS que sai do ar pode ser **host aposentado** — "o site
  mudou", não "o site caiu": foi assim que se descobriu a migração do TRF2. Um 404 ou seletor
  sumido segue no caminho de sempre. `tests/trf4-portal-fora.test.js` trava as mensagens reais
  das duas ocorrências, as exclusões deliberadas, `portal_fora ∈ RETENTAR` (sem isso o conserto
  viraria regressão) e a ausência de `ignoreHTTPSErrors`.
- Cobertura **não** mexida nos dois: TCDF e TRF4 estão operacionais. O que era instável no TRF4
  continua instável — só com o rótulo certo.

## 1.5.7 — 03/12/2026

O índice de busca do TJPA sumiu do lado deles, e a falha chegava ao painel com cara de bug
nosso. Sem mudança de contrato da API.

- **TJPA — queda do servidor do tribunal vira `TJPA fora do ar` em vez de `desconhecido`.**
  A sentinela de 03/12/2026 derrubou os **três** casos do TJPA na mesma janela de 30 segundos
  (falha 260 do FFD): as duas buscas e a consulta por número, todas com `HTTP 400` e
  `Index ${elasticsearch.index.jurisprudencia:jurisprudencia-atual} not found` — o nome do
  índice do Elasticsearch ficou com o **placeholder do Spring sem resolver no deploy deles**,
  então nenhuma busca existe enquanto durar. Provado fora do crawler: `curl` com o payload
  mínimo e com os headers da própria tela recebe o mesmo 400; a **própria tela do portal**, em
  Chromium, recebe o mesmo 400 e fica vazia **sem avisar o usuário**; `GET /filtros` responde
  200 com 97 kB na mesma hora; e o layout está idêntico aos prints de `human-codegen/TJPA/`
  (por isso eles não foram refeitos). Como 400 não casa com nenhuma regra do classificador, a
  queda entrava como `desconhecido`, a única classe que a sentinela **não** retenta. Agora o
  Navigator chama a coisa pelo nome e o Kaizen classifica como `portal_fora`, como CARF e
  TCE-BA na 1.5.1, TCE-PR e TJDFT na 1.5.3, TJRO na 1.5.4 e TJAL na 1.5.5.
- **A linha fina: 4xx continua sendo contrato.** 5xx é sempre do lado deles, mas um 400 só
  vira "fora do ar" com evidência de **infraestrutura** na mensagem do envelope (índice
  ausente, placeholder não resolvido, nó do Elasticsearch fora). Um 400 causado por filtro
  nosso sobe cru — e agora **sem retentativa**, porque repetir o mesmo pedido não muda a
  resposta. 5xx, prazo e rede seguem repetindo (3 tentativas, backoff 3 s/6 s).
- **Consulta por documento deixa de transformar portal fora do ar em "não encontrado".**
  `buscarPorDocumento` engolia toda exceção no laço que tenta as duas formas do id e devolvia
  lista vazia; com a base fora do ar o Checker responderia `encontrado: false`. Inventar
  ausência de julgado é o que a `jur-verificador` existe para impedir.
- **TRT9 confirmado de volta pela 1.5.6.** Medido de dentro do container do h2, pelo caminho
  exato da produção (Steel com proxy): busca da sentinela → 2.265 acórdãos em 9,7 s; consulta
  por número → encontrado, graus 1 e 2, em 8,1 s. Nenhum 403 do CloudFront. Ressalva: só a
  Steel está configurada, então o Falcão roda **sem failover** enquanto a Kernel estiver fora.

## 1.5.6 — 02/12/2026

O Falcão (TST, 24 TRTs e CSJT) voltou a buscar em produção. Sem mudança de contrato da API.

- **Falcão — Steel com proxy.** A Kernel parou de abrir sessão (HTTP 401, plano esgotado) e a
  Steel, que era a reserva, passou a levar **403 do CloudFront em 3 de 3 sessões** (todas
  saindo pela faixa 128.14.93.x). Medido em 02/12/2026 de dentro do container do h2: a mesma
  Steel com `useProxy` responde **200**. Os comandos do Falcão ganham um perfil em
  `servidor/navegadores/remotos.js` que liga o proxy só na Steel; os demais tribunais seguem
  sem proxy (o TRF3 continua 200 pela Steel direta). O proxy é cobrado por tráfego.
- **Kernel em pausa, não removida.** Produção passa a `JUR_NAVEGADOR_REMOTO=steel`; código,
  chave e ordem padrão `kernel,steel` ficam como estão para a reativação.

## 1.5.5 — 01/12/2026

A sentinela pegou o TJAL fora do ar por cinco minutos — e, ao reproduzir, apareceu um `-r`
que nunca filtrou nada. Dois consertos no mesmo tribunal: um de honestidade de erro, outro
de resposta errada com cara de certa. Sem mudança de contrato da API.

- **TJAL — queda do portal vira `TJAL fora do ar` em vez de `vazio_suspeito` e de
  `desconhecido`.** A sentinela de 01/12/2026 derrubou **três dos quatro casos do TJAL na
  mesma janela de cinco minutos** (07:04–07:09 UTC): dois `vazio_suspeito` e um erro cru
  `This operation was aborted`. Horas depois nada reproduz — medido, **12 buscas seguidas
  respondem em 1,3 s a 4,0 s**, nos dois nós do balanceador (`.cjsg1` e `.cjsg2`), com
  `totais` e bytes idênticos nas 12. Era o portal, e voltou sozinho. O que era nosso é que o
  TJAL era o único lugar onde uma queda do tribunal chegava ao painel disfarçada de bug
  nosso: o abort do `AbortController` do Node não traz tribunal, nem rota, nem a palavra
  "timeout", e caía na classe `desconhecido` — **a única que a sentinela não retenta**.
  Agora `_fetch` envelopa `_fetchUmaVez`, repete **uma vez** (5 s) e responde
  `TJAL fora do ar: … não respondeu em 90000ms em 2 tentativas` (classe `portal_fora`, como
  CARF e TCE-BA na 1.5.1, TCE-PR e TJDFT na 1.5.3 e TJRO na 1.5.4).
  🔴 **Repete só o prazo:** HTTP de erro sobe na primeira vez, que é contrato e não prazo.
  O mesmo tratamento vale para a **tela de consulta devolvida no lugar do resultado** quando
  há critério e o intervalo cabe em 1 ano — era `success: true` com zero julgado, e no `-n`
  isso é pior que ruído, porque o Checker é a **única** verificação de julgado do TJAL (o
  tribunal não tem permalink). ✅ **Zero genuíno continua zero:** medido, processo
  inexistente, número mal formado e termo sem resultado devolvem `totais={"A":0}` com a tela
  de resultado; só a busca **sem critério nenhum** devolve a tela de consulta, e o intervalo
  acima de 1 ano continua a recusa conhecida que o crawler já fatia sozinho.
- **TJAL — `-r/--relator` passa a filtrar de verdade (entidade do cadastro, não texto
  livre).** Achado ao reproduzir o caso `magistrado`: o recorte da sentinela devolvia
  **24.669** julgados para uma única relatora. Medido com `dano moral` em ago/2026, acórdãos:
  sem relator **1.416**; com o nome certo **1.416**; com o nome **sem acento** 1.416; com
  `"Zzzz Nao Existe Xyz"` **1.416**. O cjsg **ignora texto livre em `nmAgente`** — só a
  entidade escolhida no popup "Relatores" filtra, e com ela o mesmo recorte cai para **190**,
  com 20/20 cards da relatora pedida. É a mesma armadilha que o TJMS mediu em 24/10/2026. A
  sentinela não pegava porque a página 1 vinha com **15 de 20** daquela relatora e a
  conferência passava por sorte. `TJALNavigator.resolverRelatores()` resolve o trecho na grid
  do popup (`searchAgente.jsp`, precedido do autocomplete obrigatório) e o crawler trata
  **trecho sem entidade como ERRO**, não como busca sem filtro — buscar sem entidade
  devolveria o acervo inteiro como se estivesse filtrado. ✅ Acento **não** conta na grid do
  TJAL (no TJMS conta); ⚠️ um magistrado tem mais de uma entidade (11460 e 2048 são a mesma
  pessoa) e o crawler manda todas, porque só uma costuma ter acórdãos.
  Prints novos: `01.03-relator-popup-entidades.png` e `01.04-form-relator-selecionado.png`.

### Medido e não consertado

- **TCE-BA continua fora — sexto dia, e o modo voltou ao HTTP 500 com lentidão junto.**
  Medido em 01/12/2026: o host está no ar e a API viva (`obterDecisoes` sem filtro devolve
  HTTP 400 `NegocioException` em **0,46 s**), mas `obterDecisoes` com `termo=licitacao` e
  `qtRegistros=5` devolve **HTTP 500 `AmbienteException` depois de 78 s**. O crawler, com
  três tentativas, levou **4m43s** e terminou em `TCE-BA fora do ar`. Em 30/11 ele pendurava
  sem responder; agora responde 500, devagar. Problema do servidor do tribunal, nada a
  consertar no crawler — a mensagem e a classe `portal_fora` continuam corretas.
- **TJAC e TJAM mandam o mesmo texto livre em `nmAgente`** que o TJAL mandava, e
  provavelmente têm o mesmo no-op silencioso no `-r`. **Não medido** nesta rodada (estão fora
  da lista de falhas): não se deve afirmar nem que funcionam nem que não. Vale uma rodada
  própria.

## 1.5.4 — 30/11/2026

Uma falha da sentinela, e ela não era do crawler: o backend do TJRO teve um episódio de
não-resposta. O conserto é de tratamento e de nome — passa a repetir uma vez e a chamar a
coisa de `portal_fora`. Sem mudança de contrato da API.

- **TJRO — prazo estourado do backend repete uma vez e vira `TJRO fora do ar`.** A sentinela
  de 29/11/2026 recebeu `Timeout em /search/varios_parametros/` numa busca que em 30/11/2026
  responde em **1–3 s** — medido: `usucapiao` 1,4 s, `dano moral` 2,5 s, e o caso exato da
  sentinela (`dano moral` + janela 30/08/2025–30/08/2026 + Turmas Recursais) devolvendo
  **28.307 hits** sem demora. Não é o site mudando e **não é bloqueio**: o corpo não era a
  página de bloqueio do WAF e o erro não era de parser (`HPE_*`), os dois modos que o
  Navigator já traduzia. `_post` não tinha retry, logo um único estouro de 90 s matava a
  busca inteira, e a mensagem crua entrava no Kaizen como classe `timeout` — "busca lenta
  nossa" — quando o servidor do tribunal simplesmente não respondeu. Agora `_post` envelopa
  `_postUmaVez`, repete **uma vez** (5 s de espera) e, se estourar nas duas, responde
  `TJRO fora do ar: … não respondeu em 90000ms em 2 tentativas` (classe `portal_fora`, como
  CARF e TCE-BA na 1.5.1, TCE-PR e TJDFT na 1.5.3).
  🔴 **O retry é só para o timeout:** `BloqueioTJROError` sobe na primeira vez, sem segunda
  tentativa — o rate limit é por IP e **piora com insistência**. HTTP de erro e resposta
  não-JSON também sobem direto, que é contrato e não prazo. `human-codegen/TJRO/` não foi
  tocado de propósito: nada no portal mudou.

### Medido e não consertado

- **TCE-BA continua fora, e o modo mudou.** O host `proinfo.tce.ba.gov.br` está no ar
  (`obterDecisoes` sem filtro devolve HTTP 400 `NegocioException` em 0,5 s), mas
  `obterDecisoes` **com termo agora pendura**: `termo=licitacao` estourou **90 s com 0 bytes**
  tanto com `qtRegistros=200` quanto com `5`, e o crawler passou de 280 s nas três tentativas.
  Era HTTP 500 `AmbienteException` desde 28/11. Problema do servidor do tribunal, nada a
  consertar no crawler — mas, como pendura, a falha pode voltar como `timeout` em vez de
  `portal_fora`.
- **TRT9 voltou.** `jur trt9 -q "dano moral" -m 1` devolve `success:true` pela rota local; o
  403 era o IP de saída do fornecedor remoto, não o portal nem o crawler.

## 1.5.3 — 29/11/2026

Duas falhas da sentinela, as duas do lado do tribunal: o TCDF rotacionou a intermediária do
certificado e o JurisDF do TJDFT estava na janela de manutenção dele. Sem mudança de contrato
da API.

- **TCDF — a cadeia TLS segue a intermediária que roda.** O tribunal renovou o certificado em
  28/11/2026 e o emissor passou de `YR1` para **`YR2`**; como o portal manda só a folha, a
  intermediária pinada deixou de fechar a cadeia e toda chamada voltou a morrer em
  `unable to verify the first certificate`. Agora ficam embutidas as **três** intermediárias
  publicadas da linha `ISRG Root YR` (`YR1`, `YR2`, `YR3`), e rotação entre elas é
  transparente. PEMs públicos, confiança restrita a este cliente. Documentado que certificado
  ECDSA cairia na linha `YE*`, não coberta.
- **TCDF — HTTP 502 do nginx é página grande demais, não portal fora.** A terceira forma do
  mesmo defeito (memória do proxy PHP): até 21/10 era HTTP 500 limpo ou 200 com `Allowed
  memory size`, hoje é **502 de 559 B** com `nginx/1.31.8`. `buscarPagina` reduz e repete em
  todo 5xx; só quando o 502 persiste com página já pequena a mensagem vira `TCDF fora do ar:
  …` (classe `portal_fora`). HTTP 500 continua com o diagnóstico das três causas — ele é
  ambíguo (profundidade × memória × sintaxe do `q`).
- **TJDFT — 503 do balanceador tem nome, e a janela de manutenção é do tribunal.** O
  `POST /api/v1/pesquisa` respondia **503 com 15 KB de HTML** do roteador OpenShift
  ("Aplicação indisponível"), enquanto `www.tjdft.jus.br` seguia em 200 — cai o JurisDF, não o
  tribunal. A própria página de erro declara as janelas: **0h de sábado às 22h de domingo** e
  **0h às 6h dos demais dias** (a sentinela das 04:00 cai dentro delas). 5xx persistente passa
  a responder `TJDFT fora do ar: … Pode ser a manutenção declarada pelo próprio tribunal: …`
  (classe `portal_fora`, como CARF, TCE-BA e TCE-PR) em vez de `HTTP 503 no JurisDF:
  <!DOCTYPE html>` como `desconhecido`; a mensagem leva o diagnóstico em texto, sem HTML. 4xx
  segue sem retry e sem renomeação — é contrato nosso.

## 1.5.2 — 28/11/2026

Conserto das três falhas que a sentinela acusou: o CARF trocou a base, e TRT9 e TCE-PR
devolviam zero ou `desconhecido` para um portal que não respondeu. Sem mudança de contrato
da API; muda o que `--full-text` e `--fetch-inteiro-teor` entregam no CARF.

- **CARF — a base mudou de porta.** O Solr público (`/solr/acordaos2/browse`), usado até a
  1.5.1, responde **HTTP 404**; a raiz do host passou a servir o SPA "Pesquisa de Acórdãos do
  CARF" (VER), com camada-API no mesmo host (`/api/capacidades`, `/api/busca`,
  `/api/sugestoes`, `/documentos/<pdf>`). O que a sentinela viu de 04 a 27/11 como "fora do
  ar" era a troca em andamento. Navigator, Crawler, Checker e os 15 testes de integração
  reescritos para a API. Mudanças que o usuário sente: o **texto integral não vem mais na
  busca** (`--full-text` passa a trazer os trechos do destaque; `--fetch-inteiro-teor` grava o
  **PDF** + um `.txt` de ementa/decisão), **`OR` virou disjunção de verdade** (a ressalva
  antiga se inverteu), o filtro **`--materia` foi extinto** na base e agora dá erro em vez de
  ser ignorado, e a paginação tem teto de 100 por página e 20.000 resultados navegáveis.
- **TRT9 (e todo o Falcão) — coleção que não responde não é processo inexistente.** A consulta
  por número varre as 4 coleções do acervo em sequência, justamente o padrão que o Falcão
  estrangula com HTTP 429; o erro de cada coleção era descartado e a resposta saía
  `encontrado: false` **sem erro nenhum** (a falha `trt9|vazio_suspeito` de 5 noites). Agora,
  sem nenhum achado e com coleção que falhou, a consulta **erra**; com achado parcial,
  responde com aviso de que a trajetória entre graus pode estar incompleta.
- **TCE-PR — 5xx do ViaJuris tem nome.** O `TCEPRNavigator` repete 5xx (10 s e 20 s) em busca,
  detalhe e PDF e, se persistir, responde `TCE-PR fora do ar: ...` (classe `portal_fora` no
  Kaizen, como CARF e TCE-BA) em vez de `Consulta respondeu HTTP 503` como `desconhecido`.
  4xx segue sem retry.

## 1.5.1 — 27/11/2026

CARF e TCE-BA: portal fora do ar do lado do tribunal deixa de virar `desconhecido` no Kaizen.
Sem mudança de contrato.

- **Timeout de Navigator** (`Timeout após Nms` lançado pelo próprio Navigator) passa a ser
  classificado como `timeout`, não `desconhecido`.
- **Classe `portal_fora`** no Kaizen para erro que o Navigator provou ser do servidor do tribunal
  (mensagem com "fora do ar"). A sentinela repete uma vez e conta no disjuntor, como `timeout`:
  tribunal fora não gera um card por caso.
- **CARF:** a 443 de `acordaos.economia.gov.br` não completa a conexão desde 04/11/2026 (o
  portal ainda aponta para lá; não é mudança de URL). O `CARFNavigator` passa a usar agente HTTPS
  próprio: o `timeout: 5000` do `https.globalAgent` do Node 22 derrubava a conexão em 5 s com a
  mensagem falsa "Timeout após 60000ms". Agora há 15 s para conectar (`CARF fora do ar: ...`) e
  60 s para responder.
- **TCE-BA:** `obterDecisoes` responde HTTP 500 (`AmbienteException` ou página do Tomcat) também
  na tela do portal. O `TCEBANavigator` repete 5xx 2 vezes (10 s e 20 s) e então responde
  `TCE-BA fora do ar: ...` com a mensagem do servidor sem HTML.

## 1.5.0 — 11/11/2026

Controle das conversas no chat. Sem quebra de contrato: rotas e campo novos.

- **Parar resposta.** Durante a resposta o botão de enviar vira ■. Como o turno sobrevive à aba
  fechada, parar é um pedido explícito: `POST /api/v1/conversas/{id}/interromper` aborta a chamada ao
  modelo e cancela as buscas do turno. O que já chegou fica gravado (rodadas completas + texto parcial,
  fechado por "Resposta interrompida pelo usuário."); os streams recebem o evento `interrompido`.
- **Renomear e fixar** na lateral: `PATCH /api/v1/conversas/{id}` com `titulo` e/ou `fixada`. Fixadas
  aparecem primeiro (seção "Fixadas"); renomear/fixar não conta como atividade.
- **Apagar** pede confirmação, e apagar uma conversa que está respondendo interrompe o turno antes.
- Banco: `conversa.fixada` (schema v8), acrescentada sozinha em banco antigo.

## 1.4.1 — 29/10/2026

- Cobrança do saldo compartilhado: `input_tokens` enviado ao Rails passa a excluir os tokens servidos pelo
  cache (OpenAI/OpenRouter `prompt_tokens` e Gemini `promptTokenCount` trazem o cache dentro do total; o
  Rails, via RubyLLM, soma `input_tokens` + `cache_read_tokens`). Em 1.4.0 a parte em cache era cobrada duas
  vezes — na primeira conversa real (28/10, 4 rodadas) R$ 0,22 em vez de R$ 0,16. Sem mudança de contrato.

## 1.4.0 — 27/10/2026

Saldo compartilhado: a conexão de IA nativa do ProcStudio, cobrada por rodada do saldo de IA do
time (detalhes em `docs/procstudio-llm.md`). Exige o PR ProcStudioOrg/ProcStudio#876 em produção.

- conexão `procstudio` gerenciada pelo operador (chave só no ambiente); modelo fixo `glm-5.3-flash`;
- cobrança por rodada em `service_access/ai_usage` (idempotente), pré-checagem de saldo em
  `service_access/ai_balance` (402 `saldo_insuficiente`, 409 `cobranca_pendente`, 503 `procstudio_indisponivel`);
- recibos não registrados ficam em `cobranca_pendente` e são reenviados por um varredor (60 s e no boot);
  alerta ao operador `procstudio_llm_operator_failure`, uma vez por recibo;
- evento SSE `custo`, `fim.custo`, tabela `custo_turno`, `custos`/`custoTotalBrl` em `GET /api/v1/conversas/:id`
  e rota nova `GET /api/v1/saldo`;
- interface: saldo, seletor de modelo com "recomendada", custo por resposta e total da conversa, cartão de
  bloqueio com "Adicionar créditos" e "Tentar de novo", reenvio sem duplicar a pergunta;
- ambiente local com carteira simulada (`JUR_LOCAL_SALDO_INICIAL`);
- credencial de serviço recusada (`SERVICE_AUTH`, 401 do Rails ou emissor desconhecido) não descarta mais o
  recibo: ele fica em `cobranca_pendente`, o varredor reenvia e o operador recebe o alerta `credencial_servico`
  (um por minuto); `ai_balance` com 401 também vira `SERVICE_AUTH`;
- usuário ou time inativo no ProcStudio (`ai_balance` com `active: false`) encerra a sessão do JurCrawler:
  `GET /api/v1/saldo` e o chat respondem 401 `sessao_invalida` (antes, 503 "indisponível") e a tela volta ao
  login com o motivo; Rails fora continua 503; carteira local simula os dois casos (`JUR_LOCAL_PROCSTUDIO`);
- envs novas: `PROCSTUDIO_LLM_API_KEY`, `PROCSTUDIO_LLM_ENDPOINT`, `PROCSTUDIO_LLM_MODELO`,
  `PROCSTUDIO_LLM_MODELO_CATALOGO`, `PROCSTUDIO_LLM_UPSTREAM`, `PROCSTUDIO_LLM_ROTULO`.

## 1.3.1 — 24/10/2026

BRU-99: as 5 regressões do `npm run smoke` de 19/10 (diagnóstico em
`docs/qa/2026-10-21-bru-99-smoke-regressoes.md`; revalidação após rebase sobre a 1.3.0 em
`docs/qa/2026-10-24-bru-99-rebase.md`).

- TCDF volta a funcionar: o portal manda só a folha do certificado, emitida pela intermediária
  nova do Let's Encrypt (`YR1`), cuja raiz `ISRG Root YR` não está no trust store do Node 22.
  A cadeia pública entra em `jur/src/certs/` e é passada como `ca` só no `TCDFNavigator`.
- TCEGO volta a funcionar: a API migrou para o proxy da SPA (`decisoes.tce.go.gov.br/api/proxy`),
  exige o cookie de contexto `_tce_nav_ctx` com idade mínima e limita a 20 requests por janela.
  A casca "sem contexto" (HTTP 200 com total 0) vira erro explícito, não "0 resultados".
- TJMT rebaixado para `instavel`: API em manutenção declarada (HTTP 503 "Site em manutenção —
  TJMT", BigIP) desde 19/10; o Navigator nomeia a manutenção. Casos da sentinela em `_pendentes`.
- TJGO rebaixado para `sem-acesso`: a busca passou a exigir Cloudflare Turnstile; zero por bloqueio
  vira erro explícito. Não automatizamos captcha.
- TCE-PA rebaixado para `sem-acesso`: captcha do F5 Shape já no primeiro request.

Correções da sentinela de 21/10 (BRU-101), validadas da debian2 em 24/10/2026 — ver
`docs/qa/2026-10-24-bru-101-sentinela.md`.

- STF: o portal saiu do AWS WAF (responde `server: volt-adc`, F5 Distributed Cloud) e deixou de
  emitir o cookie `aws-waf-token`; o crawler exigia o cookie e falhava. O token virou *lazy* em
  `STFNavigator` (`cookieAtual`, `_post`): a requisição sai com o cookie que houver e o navegador
  só abre se o servidor devolver o desafio. Os 3 casos (periodoJulgamento, periodoPublicacao,
  numero) voltam à sentinela.
- TJMS: o campo `nmAgente` (texto) não filtra relator — o cjsg ignora em silêncio. `-r` agora
  resolve o trecho na grid do popup Relatores (`TJMSNavigator.resolverRelatores`: autocomplete +
  `searchAgente.jsp` na mesma sessão) e manda as entidades em `agenteSelectedEntitiesList` /
  `dados.agentes[i]`; trecho sem entidade é erro. Caso `magistrado` volta (100 de 100 do relator).
- TJPI: a CLI descartava `-dpi/-dpf` (só `-di/-df` chegava ao `data_min/data_max`); o portal
  aplica o filtro normalmente. Caso `periodoPublicacao` volta (25 de 25 em 08/2026).
- TJRJ eJURIS: o servidor só filtra por ano; com `-di/-df` em DD/MM/AAAA o crawler recorta o
  dia no cliente sobre as páginas lidas, com aviso (lista do mais novo ao mais antigo, 10 por
  página). O caso `periodoJulgamento` da sentinela usa a janela do ano, que é o que o portal
  filtra.
- TJES: HTTP 403 só do H2 (IP de produção bloqueado); da debian2 e do Mac responde 200. Catálogo
  `instavel` com nota datada e resumo na ficha; os dois casos ficam em `_pendentes` até o H2
  voltar a passar.
- `jur/tests/sentinela-casos.json`: 84 casos ativos (77 da 1.2.1 + TCDF 4 + STF 3 + TJMS magistrado +
  TJPI periodoPublicacao + TJRJ-ejuris periodoJulgamento − TJMT 3); TJMT, TJES, TJGO e TCE-PA em
  `_pendentes` com motivo. A sentinela do h2 lê os casos da imagem — os casos devolvidos só entram
  na rodada das 04:00 com esta release. Acompanhamento dos rebaixados: BRU-100 (TJMT, TJGO, TCE-PA)
  e TJES (IP do H2).

## 1.3.0 — 22/10/2026

- Banco de processos: a sentinela passa a mandar ao FFD (source `jur-processos`, `acao: alvos`)
  os números CNJ que cada busca bem-sucedida devolveu. O FFD enfileira como alvos de captura
  do processo inteiro (agente da debian2 + extensão do ProcStudio) para o benchmark de IA
  jurídica. Só número, capacidade, query e data do julgado saem; nem texto nem usuário.
  Busca de usuário também alimenta a fila quando `KAIZEN_ALVOS_BUSCA=1` (padrão desligado).
  A key `jurcrawler` do FFD precisa do escopo `jur-processos` (feito em 22/10). Ver
  `docs/kaizen.md` > Banco de processos.

## 1.2.1 — 21/10/2026

Sentinela ligada em produção (`JUR_SENTINELA=1`), depois da validação ao vivo dos casos no H2
em 21/10 (87 casos locais: 59 ok, 16 falhas, 12 não verificáveis; detalhes em `docs/kaizen.md`).

- `jur/tests/sentinela-casos.json`: 12 casos que falham por crawler/portal ou IP saem da lista e
  vão para `_pendentes` com o motivo (STF: desafio do WAF mudou; TCDF: cadeia TLS incompleta;
  TJMS: filtro de relator ignorado; TJPI: filtro de data de publicação ignorado; TJRJ ejuris:
  filtro de data de julgamento ignorado; TJES: bloqueia o IP do H2). Ficam 77 casos; TJMT (API
  em 503 no dia) e TJRO (timeout só no H2) continuam na lista.

## 1.2.0 — 20/10/2026

Kaizen: o JurCrawler passa a enxergar as próprias falhas (detalhes em `docs/kaizen.md`).

- captura de falha com print, HTML e passo da navegação, por busca, sem custo em busca que dá certo;
- conferência dos filtros pedidos contra os resultados, com aviso ao usuário quando o tribunal ignora o filtro (na dúvida, `nao_verificavel`);
- resgates (navegador reserva e captcha resolvido à mão) registrados;
- outbox persistente para o FFD (`jur-diagnostico`), com retentativa e teto de tamanho;
- botão Relatar na interface: card no Linear BRU e cópia no FFD (`user-issues`), com o histórico da conversa;
  idempotente (mesmo título + descrição em 10 min devolve o mesmo card). Absorve o BRU-91
  (botão "Reportar" e rota `/api/v1/feedback`, em produção desde a 1.1.0): saem, e fica só o
  Relatar com a rota `/api/v1/relatos`, que faz o mesmo e ainda leva o contexto da busca, a
  conversa e a cópia no FFD;
- sentinela diária às 04:00 de São Paulo, com casos reais por tribunal e capacidade (`npm run sentinela`);
- envs novas: `KAIZEN_WEBHOOK_URL`, `KAIZEN_WEBHOOK_TOKEN`, `KAIZEN_SALT`, `LINEAR_API_KEY`, `LINEAR_TEAM_ID`, `JUR_SENTINELA`, `JUR_SENTINELA_MAX_REMOTO`, `JUR_SENTINELA_PRAZO_MIN`.

## 1.1.0 — 20/10/2026

Lote dos cards do Linear (detalhe em `docs/qa/2026-10-19-cards-linear-jurcrawler.md`; produção em
`docs/qa/2026-10-20-producao-lote-cards.md`):

- BRU-88: recorte de juizados do TJPR chega à tela, à API e ao chat;
- BRU-75: catálogo enxuto na listagem e detalhe por tribunal (`GET /api/v1/tribunais/{comando}`);
- BRU-87: tetos de admissão da fila com 429 e `Retry-After`;
- BRU-76: primeiro turno recusado não deixa conversa vazia;
- BRU-77: gate de release executável sem argumento (`npm run aceite`);
- BRU-91: botão "Reportar" vira card no Linear (`/api/v1/feedback`); substituído pelo Relatar na 1.2.0.

## 1.0.1 — 16/10/2026

- Tela de entrada nova: ícone oficial (lupa + raio) centralizado em 3D por camadas, nome
  JurCrawler, terminal em estilo CRT que reproduz a pesquisa real de pensão por morte no
  TJPR/STF (julgados verificados por número) e faixa "O que é o JurCrawler" com o robô 3D.
  Tudo escopado em `#login-procstudio`; o app logado não muda.
- `favicon.svg` e `icone.svg` com o ícone do JurCrawler; `robo.webp` servido com MIME correto.

## 1.0.0 — 14/10/2026

Primeira versão numerada. Reúne o que está em produção desde o SSO ProcStudio (24/09):

- navegadores remotos: TRF3 e Justiça do Trabalho pela Kernel, com a Steel de reserva;
- STJ pela Steel com resolvedor de captcha e navegador assistido aberto por padrão;
- TRF3: paginação, espera da lista e zero resultados falso corrigidos;
- aviso de deploy ao FFD.
