# 2026-12-10 — TJPE: o 503 é o roteador do OpenShift, não a API (e não era `desconhecido`)

## A falha da sentinela

Assinatura FFD **285** — `tjpe|desconhecido|desconhecido|http # da api do tjpe (<html>`.
1 ocorrência, 0 regressões, sentinela de **10/12/2026 07:04:16 Z** (04:04 BRT), versão
**1.6.0**, revisão `c3e4caa`, caso `periodoJulgamento` (`dano moral`, 30/08/2025–30/08/2026).
O erro, como chegou ao painel:

```
HTTP 503 da API do TJPE (<html>\r\n  <head>\r\n    <meta name="viewport"
  content="width=device-width, initial-scale=1">\r\n\r\n    <style type="text/css")
```

Cento e vinte caracteres de **CSS** da página de erro. Nenhum diagnóstico, e classe
`desconhecido` — a única que a sentinela **não** retenta.

## Como reproduzi

Mesmo tribunal, termo simples, desta máquina, 07:30 Z:

```
$ ./bin/jur tjpe -q "dano moral" -m 1 --json
{"success":false,"error":"HTTP 503 da API do TJPE (<html>\r\n  <head>…"}
```

Depois fui ler o corpo inteiro, em três rotas do host, pelo mesmo agente HTTPS do
`TJPENavigator` (com o intermediário embutido, verificação de TLS ligada):

| rota | resultado (10/12/2026, 07:30 e 08:40 Z) |
|---|---|
| `GET /api/v1/jurisprudencias?pesquisaLivre.contains=dano%20moral&…` | **503**, `content-type: text/html` |
| `GET /api/v1/relatores` (combo da carga da tela) | **503**, `content-type: text/html` |
| `GET /` — a própria SPA Angular | **503** |
| `https://www.tjpe.jus.br/` no mesmo minuto | **200** em 0,49 s |

O texto dos três, sem o HTML:

```
Application is not available
The application is currently not serving requests at this endpoint.
It may not have been started or is still starting.
Possible reasons you are seeing this page:
  the host doesn't exist | the host exists, but doesn't have a matching path
  | route and path matches, but all pods are down
```

É a página padrão do **roteador do OpenShift**: a borda do TJPE responde, a aplicação por trás
dela não subiu.

## A causa: o site CAIU — não mudou e não nos bloqueou

A separação que o HARD-GATE da `jur-fixer` exige, com a medição de cada lado:

- **Não é layout.** Não há tela para comparar com `human-codegen/TJPE/`: a SPA também responde
  503. Nenhum seletor foi alcançado, nenhum campo foi parseado.
- **Não é bloqueio.** Nada de 403, captcha, Turnstile ou tela de verificação; a resposta veio em
  **0,44 s**, e o TLS passou (o intermediário `Amazon RSA 2048 M01` embutido continua válido —
  a armadilha da ressalva 9 não se repetiu).
- **Não é prazo nosso.** Não houve timeout: o servidor respondeu, rápido, dizendo que não tem
  aplicação.
- **É do lado deles, e só do app de jurisprudência**: `www.tjpe.jus.br` estava em 200 no mesmo
  minuto. Não há URL alternativa a tentar (inventar uma seria chute) nem conserto possível no
  crawler.

Às 08:40 Z, 1 h 36 min depois da sentinela, estava igual.

## O que mudou no código

`src/TJPENavigator.js`:

- `_json` deixou de ser um `if (status !== 200) throw`. Virou laço de **3 tentativas** com
  espera crescente (2 s, 4 s) **só** para 5xx de borda — queda de pod costuma ser janela de
  segundos. Esgotadas, a mensagem chama a coisa pelo nome:

```
TJPE fora do ar: /api/v1/jurisprudencias respondeu HTTP 503 em 3 tentativas (erro do
servidor do tribunal; quem responde é o roteador do portal, não a API): Application is
not available — The application is currently not serving requests at this endpoint.
```

  que o `classificar.js` lê como **`portal_fora`** — e `portal_fora` está em `RETENTAR` na
  sentinela, então a próxima rodada retenta e alimenta o disjuntor, em vez de abrir card de
  conserto.
- `quedaDoTribunal(status, corpo)`: é queda quando o status é **502/503/504** (quem responde é
  a borda: a API nem foi alcançada) **ou** quando qualquer 5xx vem com a página do roteador no
  corpo. O corpo manda mais que o status.
- `resumoDaPaginaDeErro(texto)`: tira HTML e CSS e devolve o título e a explicação da página.
  Deliberadamente **não** repete nenhuma das três "possible reasons": o roteador lista as três
  e não escolhe; carimbar "all pods are down" na mensagem seria afirmar um diagnóstico que a
  página não dá.
- A querystring fica **fora** da mensagem (só o pathname): a assinatura do Kaizen não muda com
  o termo buscado.

🔴 **A linha fina — por que o HTTP 500 ficou de fora, e isso não é descuido.** No TJPE o 500 é a
aplicação respondendo ao **nosso** pedido: `size=200` dá 500 (daí `SIZE_MAX`), busca textual sem
`tipoSentenca.in` dá 500, e o documento ilegível da ressalva 8 do `CLAUDE-TJPE.md` dá 500 em
qualquer página que o contenha — e é **exatamente esse 500, cru e na primeira tentativa**, o
sinal com que `TJPECrawler._buscarPaginaTolerante` bisecta a página e pula só o registro ruim.
Renomear esse 500 para "fora do ar" transformaria defeito conhecido da base em queda do
tribunal, mataria a bissecção (o laço compara `e.status !== 500`) e multiplicaria a espera por
três em cada página envenenada. Seria mudar o esperado para caber no bug. 4xx também continua
subindo cru e sem retry: status é contrato.

`tests/portal-fora.test.js` — 6 testes novos, todos offline (`_get` trocado):

1. 503 passageiro é repetido com o **mesmo** pedido e a busca segue;
2. 503 persistente vira `TJPE fora do ar`, com a mensagem do roteador, **sem HTML nem CSS** e
   sem fingir que escolheu uma das três causas, e classifica como `portal_fora` (o corpo cru da
   falha 285 classifica como `desconhecido` — é por isso que ele foi renomeado);
3. 4xx não é repetido nem chamado de fora do ar;
4. 500 da aplicação sobe cru, na **primeira** tentativa, com `e.status === 500`;
5. `quedaDoTribunal` nas seis combinações que importam (incluindo 500 **com** a página do
   roteador = queda, e 500 da aplicação = nosso pedido);
6. o documento ilegível continua sendo bisectado (2 de 3 recuperados, 1 contado como perdido),
   e a queda do portal sobe inteira, sem bissecção.

`CLAUDE-TJPE.md`: ressalva **12** nova, com a medição das quatro rotas, a mensagem que a falha
produz agora e a regra explícita de que 500 não é renomeado nem repetido.

**O que deliberadamente não fiz:**

- não inventei URL nova nem mexi no caso da sentinela;
- não mexi no catálogo (`cobertura/tribunais.json` registra **capacidade mapeada**, não
  disponibilidade do dia — mesmo critério do TJPA e do TCE-BA em 03/12). O status no cabeçalho
  do `CLAUDE-TJPE.md` segue 🟢 OK, como o TJDFT depois da mesma queda em 29/11;
- não desliguei a verificação de TLS nem toquei no intermediário embutido: ele funcionou;
- não refiz os prints — ver abaixo.

## Evidência de que voltou

O **portal** não voltou: às 08:40 Z continuava em 503, e isso é do TJPE. O que esta release
entrega é a falha com o nome certo e a retentativa, medido ao vivo contra o portal caído:

```
$ ./bin/jur tjpe -q "dano moral" -m 1 --json
{"success":false,"error":"TJPE fora do ar: /api/v1/jurisprudencias respondeu HTTP 503 em 3
tentativas (erro do servidor do tribunal; quem responde é o roteador do portal, não a API):
Application is not available — The application is currently not serving requests at this
endpoint."}

$ ./bin/jur tjpe -n "0056907-55.2023.8.17.2001" --json
{"success":false,"error":"TJPE fora do ar: /api/v1/jurisprudencias respondeu HTTP 503 em 3
tentativas …"}
```

A segunda linha é a que mais importa para a `jur-verificador`: com a base fora do ar, a consulta
por número **falha alto** em vez de responder `encontrado: false`. Inventar ausência de julgado
é o que o verificador existe para impedir — foi o buraco fechado no STF na 1.5.12 e no TJPA na
1.5.7, e aqui ele já não existia (o `TJPEChecker` deixa a exceção subir); a medição confirma.

E a leitura da falha, que é o entregável: o corpo exato da falha 285 produz agora
`portal_fora`, retentado pela sentinela, em vez de `desconhecido` com 120 caracteres de CSS.

## Prints

**Não atualizei `human-codegen/TJPE/` de propósito.** Não há tela nova para fotografar: a SPA
responde 503 igual à API. Gravar a página "Application is not available" no lugar dos prints de
07/08/2026 destruiria a única base de comparação que o próximo conserto tem — é exatamente o
"print desatualizado = conserto às cegas" invertido. O mapeamento segue valendo como está, e a
página de erro está transcrita aqui e na ressalva 12.
