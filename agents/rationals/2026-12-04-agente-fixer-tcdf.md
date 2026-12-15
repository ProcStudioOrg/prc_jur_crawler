# 2026-12-04 — TCDF: a linha de chave do certificado rodou (RSA → ECDSA)

## A falha da sentinela

Assinatura FFD **232** — `tcdf|desconhecido|desconhecido|unable to verify the first certificate`.
8 ocorrências, **1 regressão**, última na sentinela de 04/12/2026 07:15 Z, na versão 1.5.7.
Caiu em todas as rotas do TCDF: busca com termo, busca com relator + intervalo, busca por
data de publicação e consulta por número de processo SEI-GDF.

É a **terceira volta da mesma falha**: 21/10/2026 (linha YR inteira faltando) e 29/11/2026
(emissor rodou de `YR1` para `YR2`). A nota da assinatura já registrava o conserto da 1.5.3.

## Como reproduzi

```
$ ./bin/jur tcdf -q "nepotismo" -m 1 --json
{"success":false,"error":"unable to verify the first certificate"}
```

Reproduzida de primeira, nas duas pontas. O diagnóstico é o que o próprio cabeçalho do
`TCDFNavigator` manda fazer — ler a linha `i:` do certificado 0:

```
$ echo | openssl s_client -connect api-busca-publica.tc.df.gov.br:443 \
    -servername api-busca-publica.tc.df.gov.br
 0 s:CN=*.tc.df.gov.br
   i:C=US, O=Let's Encrypt, CN=YE2
   a:PKEY: EC, (prime256v1); sigalg: ecdsa-with-SHA384
   v:NotBefore: Dec  3 19:54:56 2026 GMT; NotAfter: Mar  3 19:54:55 2027 GMT
```

Mesmo resultado em `www.tc.df.gov.br`.

## A causa: **o site não mudou e não nos bloqueou — o certificado deles renovou**

O tribunal renovou em **03/12/2026 19:54 GMT** e, além de trocar de certificado, **trocou a
linha de chave**: a folha deixou de ser RSA 2048 e passou a ser **ECDSA prime256v1, emitida
pela `YE2`**. O portal continua mandando **só a folha** (cadeia incompleta — infra deles), e a
raiz `ISRG Root YE` não está no trust store do Node 22.

Isso é **exatamente** a ressalva que estava escrita no código desde 29/11, como hipótese:

> ⚠️ O que isto NAO cobre: se o tribunal trocar para certificado ECDSA, o emissor vira a
> linha `YE*`, cuja raiz `ISRG Root YE` e cross-assinada pela `ISRG Root X2` […] nao medido
> aqui porque a folha de hoje e RSA 2048.

Não havia nada a consertar no crawler: o pinning estava certo para a linha RSA e a linha
rodou para baixo dele. Nenhum seletor, filtro ou contrato de API mudou (confirmado depois:
os mesmos filtros voltaram a responder sem nenhuma outra edição).

## O que mudou no código

As duas linhas passam a ficar pinadas ao mesmo tempo, não só a do dia:

| Linha | Chave da folha | Intermediárias | Raiz embutida | Fecha em (Node 22) |
|---|---|---|---|---|
| `YR*` | RSA | `lets-encrypt-yr{1,2,3}.pem` | `isrg-root-yr-cross-signed-by-x1.pem` | `ISRG Root X1` |
| `YE*` | ECDSA | `lets-encrypt-ye{1,2,3}.pem` **(novo)** | `isrg-root-ye-cross-signed-by-x2.pem` **(novo)** | `ISRG Root X2` |

- `src/certs/lets-encrypt-ye{1,2,3}.pem` e `src/certs/isrg-root-ye-cross-signed-by-x2.pem`:
  baixados do **AIA do próprio certificado** (`CA Issuers - URI:http://ye2.i.lencr.org/`) e de
  `http://ye.i.lencr.org/`. São certificados **públicos de CA, não credencial**. `ye4+` não
  tem DNS (conferido em 04/12/2026), então as três são o conjunto publicado.
- `src/TCDFNavigator.js`: `CA_EXTRA` ganha os quatro PEMs, com a ressalva reescrita — o que
  era hipótese virou fato medido, e está documentado como tal.
- `tests/tcdf-cadeia-tls.test.js` (novo, **sem rede**): trava as duas linhas, as duas raízes
  cross-assinadas, a verificação real por chave pública (não só o texto do campo `issuer`),
  a validade dos PEMs e o fato de a confiança extra ser **só deste cliente**.
- `CLAUDE-TCDF.md`: seção nova com a medição, a tabela das duas linhas e o aviso de que a
  cadeia **cresce** (acrescentar o par, nunca trocar o que já está lá).

**Decisão deliberada: pinar as DUAS linhas, não só a de hoje.** Pinar só o emissor do dia foi
o que quebrou em 29/11; pinar só a linha do dia foi o que quebrou agora. O tribunal já provou
que rotaciona de RSA para ECDSA sem avisar, e a volta (ECDSA → RSA) é igualmente provável —
só o conjunto completo a torna transparente. Os PEMs extras são inofensivos quando não são a
cadeia em uso.

**O que continuo não fazendo:** `NODE_TLS_REJECT_UNAUTHORIZED`, trust store global ou
qualquer afrouxamento de verificação. A confiança extra fica restrita ao cliente HTTPS deste
Navigator, como no TJRJ/TCEMG/TCEBA. Numa ferramenta cuja função é confirmar autenticidade de
julgado, desligar validação de certificado é o conserto que não se faz.

## Evidência de que voltou

As três rotas que a sentinela reportou, todas verdes depois do conserto:

```
$ ./bin/jur tcdf -q "nepotismo" -m 1 --json
{"success":true,"count":119,"retornados":100,"totalExato":true,"acervoTotalConhecido":18370,"avisos":[]}

$ ./bin/jur tcdf -n "00600-00005654/2023-56" --json
{"success":true,"tribunal":"TCDF","forma":"processo SEI-GDF","encontrados":5,"totalExato":true,…}

$ ./bin/jur tcdf -q "dano moral" -r "Inácio Magalhães Filho" -di 30/08/2025 -df 30/08/2026 -m 1 --json
{"success":true,"count":13,"retornados":13,"totalExato":true,…}
```

Verificação independente de que a cadeia fecha de fato:

```
$ openssl s_client … -CAfile <(cat ca-certificates.crt ye2.pem rootye.pem)
Verification: OK   /   Verify return code: 0 (ok)
```

E o teste novo foi **mutado para confirmar que morde**: removendo `lets-encrypt-ye2.pem` da
lista, falha com `falta a intermediária YE2 — pinar só o emissor do dia já quebrou 2x`.

## Prints

Não há print a atualizar: o TCDF é acesso `api` (sem navegador) e **nada visual mudou** — a
falha foi no handshake TLS, antes de qualquer resposta. `npm run docs` rodado, sem diferença
em arquivo gerado; `INDEX.md` do TCDF segue sem pendências no aceite.

## Gate

`npm test` 845/845 · `npm run test:browser` 116/116 · `npm run aceite --rapido` APROVADO ·
`node sync-plugin.js --check` sincronizado.
