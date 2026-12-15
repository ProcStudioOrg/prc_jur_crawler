# 2026-12-07 — STF: o portal saiu do ar, e "sem redirecionamento" não é "processo inexistente"

## A falha da sentinela

Assinatura FFD **282** — `stf|desconhecido|desconhecido|protocol "http:" not supported. expected "https:"`.
1 ocorrência, 0 regressões, sentinela de 07/12/2026 07:11 Z, versão 1.5.11, revisão `22864d0`,
caso `numero` (`Rcl 88673`). O erro completo:

```
Protocol "http:" not supported. Expected "https:"
```

É mensagem do **Node**, não do STF: alguém chamou `https.request()` com uma URL `http:`.

## Como reproduzi

Direto, e deu na primeira:

```
$ node src/STFChecker.js "Rcl 88673"
Erro: Protocol "http:" not supported. Expected "https:"
```

O caminho é `STFChecker.consultarPortal()` → `STFNavigator._get()`, que consulta
`portal.stf.jus.br/processos/listarProcessos.asp` para provar a **autuação** do processo.
Fui ver o que o portal responde hoje:

```
$ curl -sS -D - -o /dev/null "https://portal.stf.jus.br/processos/listarProcessos.asp?classe=Rcl&numeroProcesso=88673"
HTTP/2 302
location: http://portal.stf.jus.br.s3-website-sa-east-1.amazonaws.com
server: volt-adc
```

O mesmo 302 em `classe=ARE`, `classe=ADI`, `numeroUnico=…` e na própria raiz do portal. O
destino é um bucket de website do S3 — que **não fala TLS** — servindo:

```
<title>Portal do STF em manutenção</title>
MANUTENÇÃO EM ANDAMENTO
COMUNICADO — Indisponibilidade Temporária do Portal do STF
"passa por manutenção técnica necessária à atualização de sua infraestrutura tecnológica"
```

Sem prazo de volta. Print e medições em
`jur/human-codegen/STF/04-consulta-processual/04-portal-em-manutencao.txt` (seção 04, nova).

**O site não mudou: o portal caiu.** E caiu só ele — `jurisprudencia.stf.jus.br` é outro host
e respondeu normalmente no mesmo minuto:

```
$ ./bin/jur stf -q "auxilio-acidente" -m 1 --json
{"success":true,"totalResults":280,"count":100,…}
```

## A causa — são duas, e a segunda é a grave

**1. `_get` só falava HTTPS.** Ele segue redirecionamento, mas sempre com `https.request`.
Como o salto da manutenção aponta para `http:`, o Node recusou antes de qualquer resposta
chegar. O efeito colateral é de diagnóstico: o Kaizen classificava a queda do portal como
`desconhecido` — a classe que manda procurar seletor quebrado — em vez de `portal_fora`.

**2. O teste de existência do `Checker` passou a mentir.** O mapeamento registra (seção 03)
que o portal **não** devolve 404 para processo inexistente: ele permanece em
`listarProcessos.asp` com a tela de busca vazia. Por isso a prova de existência é o
redirecionamento:

    encontrado ⇔ a URL final casa com /detalhe\.asp\?incidente=\d+/

Com o portal fora, nenhuma consulta redireciona para o detalhe — e **todo processo do STF
passaria a ser "não encontrado"**. É exatamente o avesso do verificador anti-alucinação: a
manutenção do tribunal transformaria processo real em processo inventado. A consulta
processual tem **três** estados, e faltava o terceiro.

## O que mudou

`src/STFNavigator.js`
- `_get` escolhe o módulo pelo protocolo do alvo (`https` ou `http`), com teto de 5 saltos
  para não girar em laço de redirecionamento. O agent com a CA intermediária do STF só entra
  no caminho TLS, e o cookie do WAF só sai **por HTTPS e para `jurisprudencia.stf.jus.br`**:
  salto para outro host, ou para texto claro, não leva credencial nossa.
- A URL final deixou de ser reescrita no salto: quem respondeu 200 é que diz onde parou
  (antes, numa cadeia de dois ou mais saltos, voltava o primeiro).
- `manutencaoDoPortal()` separa os três estados pela URL final — detalhe, ainda no portal,
  ou **fora** do portal — e devolve o motivo com o prefixo `STF fora do ar:`, que o
  classificador do Kaizen lê como `portal_fora` (mesma convenção de CARF, TCE-BA, TCE-PR e
  TJDFT). Casa só trechos ASCII e só os que anunciam queda, porque o portal é latin-1 e a
  página do bucket é UTF-8 — e "manutenção" solto numa notícia não é queda.

`src/STFChecker.js`
- `consultarPortal()` ganhou `indisponivel`/`motivo`.
- `consultar()` (classe+número): com o portal fora, a resposta continua valendo **pela base de
  jurisprudência**, que é a fonte do que se cita, com `portalIndisponivel: true` e ressalva de
  que a autuação não foi conferida. `encontrado` não muda de valor: julgado publicado continua
  provado por consulta oficial, e a ausência dele continua sendo "nada a citar".
- `consultarNumeroUnico()` (CNJ): **erra**, com `STF fora do ar: …`. Aqui o portal é o único
  caminho — a base não indexa CNJ (ressalva 5) — e devolver "não encontrado" seria afirmar que
  um processo real é inventado. "Não deu para verificar" não pode ter a mesma cara que "não
  existe".

`src/STFTestes.js` — caso que depende do portal vira **SKIP** com o motivo, não FAIL.

Docs e mapeamento: ressalva 14 no `CLAUDE-STF.md`, seção 04 + print novo em
`human-codegen/STF/04-consulta-processual/`, `INDEX.md` regerado, `cobertura/build.js`
atualizado. O status do STF **não** mudou: a busca funciona.

## A evidência de que voltou

```
$ ./bin/jur stf -n "Rcl 88673" --json          # o caso da sentinela
{"success":true,"consulta":"RCL 88673","encontrado":true,"total":2,
 "portalIndisponivel":true,
 "avisos":["STF fora do ar: a consulta processual saiu de portal.stf.jus.br e terminou em
            portal.stf.jus.br.s3-website-sa-east-1.amazonaws.com — a página diz
            \"Portal do STF em manutenção\"…"],
 "ressalva":"julgado confirmado na base de jurisprudência; a autuação no portal não pôde ser
             conferida (portal em manutenção)"}            exit 0

$ ./bin/jur stf -n "0164903-80.2018.8.06.0001" --json      # CNJ: o portal é o único caminho
{"success":false,"error":"STF fora do ar: … Sem o portal, o número único não tem como virar
 classe+número: consulte pelo formato nativo (ex.: \"ARE 1596565\") enquanto durar a manutenção."}

$ node -e 'classificar({erro: "STF fora do ar: …"})'
portal_fora                                     # antes: desconhecido
```

Suíte ao vivo (`node src/STFTestes.js --rapido`): **21/21, 2 pulados** (os que dependem do
portal), nenhuma falha. Regressão travada offline em `tests/stf-portal-fora.test.js`, 7 casos:
`_get` falando HTTP, cookie que não vaza no salto, laço de redirecionamento, os três estados do
portal, e as três respostas do Checker.

## O que fica para a sentinela

Enquanto o portal do STF não voltar, o caso `stf|numero` passa pela base de jurisprudência e a
consulta por CNJ fica indisponível — **medido, não presumido**. Quando o portal voltar,
`manutencaoDoPortal()` para de disparar sozinha e os dois casos pulados da suíte ao vivo voltam
a rodar, sem mexer em código. Reteste de uma linha:

```
curl -sI "https://portal.stf.jus.br/processos/listarProcessos.asp?classe=ADI&numeroProcesso=4277" | grep -i ^location
```
