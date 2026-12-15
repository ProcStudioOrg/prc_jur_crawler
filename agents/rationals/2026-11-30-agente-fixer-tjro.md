# 2026-11-30 - agente-fixer - TJRO: timeout do backend vira "TJRO fora do ar"

Origin: autonomous agente-fixer round of 2026-11-30 (no Linear card). Input: active FFD
failures, signature 238.

## The sentinela failure that started this

```
id 238 | tjro | classe timeout | ocorrencias 1 | versao 1.5.3
assinatura: tjro|timeout|desconhecido|timeout em /search/varios_parametros/
erro:       Timeout em /search/varios_parametros/
filtros:    query "dano moral", dataInicio 30/08/2025, dataFim 30/08/2026, juizados true
visto em:   2026-11-29T09:18:56Z (uma unica ocorrencia)
```

## How it was reproduced

1. `./bin/jur tjro -q "dano moral" -m 1 --json` on 2026-11-30, first run of the session:
   **reproduced** — `{"success":false,"error":"Timeout em /search/varios_parametros/"}`,
   after the 90 s budget of the single request.
2. Minutes later, the same command and the heavier sentinela case **both worked**:

| measurement (2026-11-30) | result |
|---|---|
| raw `curl` POST `/search/varios_parametros/`, crawler payload, `usucapiao` | HTTP 200 in 1,2 s, 12.597 hits |
| the same with `dano moral` | HTTP 200 in 3,3 s (`took` 1.959 ms), 1.132.951 hits |
| Navigator called straight from Node, `usucapiao` / `dano moral` | 1.453 ms / 2.490 ms, 200 |
| `./bin/jur tjro -q "usucapiao" -m 1` | 19 results, total 12.597 (exact) |
| `./bin/jur tjro -q "dano moral" -m 1` | 20 results, total 1.132.951 |
| **the exact sentinela case**: `-q "dano moral" -di 30/08/2025 -df 30/08/2026 --origem turmas -m 1` | 20 results, total **28.307** |

An HTTP 500 appeared only against a **hand-made payload missing the required keys** — the
honest 500 already documented in `CLAUDE-TJRO.md`, not the failure in hand. HTTP/2 vs
HTTP/1.1 was ruled out too (the backend answers 1.1 either way).

## The cause

**Not the site changing, and not a block.** The JURIS backend answers this search in
**1–3 s**; what happened on 29/11 was an episode of non-response from the tribunal's own
server. It is not the documented WAF rate limit either: the body was not the block page
(`Página Bloqueada`) and the error was not a parser error (`HPE_*`), which the Navigator
already translates.

What *was* wrong on our side is how that non-response was named and handled:

- `_post` had **no retry**, so a single 90 s overrun killed the whole search;
- the message `Timeout em /search/varios_parametros/` is read by
  `servidor/kaizen/classificar.js` as class `timeout` — "our slow search" — when the
  tribunal's server simply did not answer. The classifier even listed that exact string as
  its TJRO example of a navigator timeout.

## What changed

`jur/src/TJRONavigator.js`
- the `timeout` handler marks the error (`timeoutDeRede = true`);
- `_post` became a retry wrapper around the new `_postUmaVez`: it repeats a timed-out
  request once (5 s wait, `retriesTimeout`/`retryDelayMs` configurable) and, if the budget
  is blown on every attempt, throws
  `TJRO fora do ar: /search/varios_parametros/ não respondeu em 90000ms em 2 tentativas (...)`;
- 🔴 **the retry covers the timeout only.** `BloqueioTJROError` is raised on the first
  occurrence, with no second attempt — the per-IP rate limit lasts tens of minutes and gets
  *worse* with insistence (documented at the top of the file). Error statuses and non-JSON
  bodies also go straight up: that is contract, not deadline.

This is the same treatment CARF and TCE-BA got in 1.5.1, and TCE-PR and TJDFT in 1.5.3.
`fora do ar` makes the Kaizen class `portal_fora` instead of `timeout`.

`jur/tests/portal-fora.test.js` — four tests next to the CARF/TCE-BA/TCE-PR/TJDFT ones:
transient timeout is retried and the search proceeds; persistent timeout becomes
`TJRO fora do ar` *and* `classificar()` returns `portal_fora`; a WAF block is **not**
retried and is **not** called `fora do ar`; error status / non-JSON go up untouched.

`jur/CLAUDE-TJRO.md` — a fourth item in "O WAF — três barreiras diferentes": the
non-response mode, with the measurements above and the rule that only the timeout is retried.

`jur/servidor/kaizen/classificar.js` — comments moved TJRO from the `timeout` examples to
the `portal_fora` ones.

## Evidence it works

- `node --test tests/portal-fora.test.js` → 20/20.
- `npm test` → **814 tests, 0 failures**.
- Real timeout path against the **live** backend (`timeout: 30` ms to force it):
  logs the retry, then
  `TJRO fora do ar: /search/varios_parametros/ não respondeu em 30ms em 2 tentativas (...)`,
  and `classificar()` on that message returns **`portal_fora`**.
- No regression in the normal path: `./bin/jur tjro -q "usucapiao" -m 1 --json` →
  `success:true`, 19 results, total 12.597, `totalDeduplicadoEstimado` 11.967.

## Screenshots: deliberately not touched

`human-codegen/TJRO/` was **not** updated: nothing in the portal changed. This crawler is
HTTP-direct (no browser), the payload and the response contract are the same ones measured
on 17/08/2026, and the fix is in error handling and naming. Updating prints here would have
recorded a change that did not happen.

## Left open

- Why the backend stops answering, and for how long, was **not** measured — only that it
  does, and that it answers in 1–3 s outside the episode. If the sentinela reports 238
  again, the `regressoes` counter plus the now-correct `portal_fora` class will tell whether
  these are recurring windows rather than one-offs.
- Whether one extra attempt is enough is also unmeasured: on 30/11 the episode outlasted a
  90 s request but was over within minutes. The retry is deliberately conservative (one
  attempt, 5 s) because of the per-IP rate limit.
