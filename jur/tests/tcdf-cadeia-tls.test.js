// O TCDF manda SÓ a folha do certificado: a cadeia que fecha a validação mora no repo
// (`src/certs/`) e entra via `TCDFNavigator.CA`. Ver o bloco "CADEIA TLS INCOMPLETA" no
// cabeçalho do Navigator.
//
// Esta é a MESMA falha que voltou três vezes — `unable to verify the first certificate`,
// sempre numa renovação do lado deles:
//   21/10/2026  folha RSA emitida pela YR1  -> faltava a linha YR inteira
//   29/11/2026  renovou e o emissor virou YR2 -> pinar uma intermediária só não basta
//   04/12/2026  renovou e a folha virou ECDSA pela YE2 -> pinar uma LINHA só não basta
//
// Por isso o teste trava as duas linhas (YR/RSA e YE/ECDSA) e as duas raízes
// cross-assinadas, sem rede: a regressão é sempre alguém tirar um PEM "por limpeza"
// ou pinar só o emissor do dia. Se o tribunal passar a usar uma raiz ISRG nova, o
// conserto é ACRESCENTAR o par — não trocar o que já está aqui.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const TCDFNavigator = require('../src/TCDFNavigator');

// `CA` = trust store do Node + os extras do repo. Só os extras interessam aqui.
const extras = TCDFNavigator.CA.filter((c) => !tls.rootCertificates.includes(c))
  .map((pem) => new X509Certificate(pem));
// `subject`/`issuer` do X509Certificate vêm separados por \n ("C=US\nO=ISRG\nCN=Root YE").
const cn = (dn) => /^CN=(.+)$/m.exec(dn)?.[1];
const porCN = (nome) => extras.find((c) => cn(c.subject) === nome);

test('a cadeia pinada do TCDF cobre as DUAS linhas de intermediária (YR e YE)', () => {
  for (const nome of ['YR1', 'YR2', 'YR3', 'YE1', 'YE2', 'YE3']) {
    const c = porCN(nome);
    assert.ok(c, `falta a intermediária ${nome} — pinar só o emissor do dia já quebrou 2x`);
    assert.match(c.issuer, /CN=Root Y[RE]$/m, `${nome} tem de ser filha de uma Root ISRG Y*`);
  }
});

test('as duas raízes cross-assinadas estão lá, cada uma fechando num root do Node', () => {
  // Sem a raiz cross-assinada a intermediária não resolve: a Root YR/YE nativa não
  // está no trust store do Node 22 (só X1 e X2).
  const paresEsperados = [['Root YR', 'ISRG Root X1'], ['Root YE', 'ISRG Root X2']];
  for (const [raiz, crossSigner] of paresEsperados) {
    const c = porCN(raiz);
    assert.ok(c, `falta a ${raiz} cross-assinada — sem ela a intermediária não fecha`);
    assert.match(c.issuer, new RegExp(`CN=${crossSigner}$`, 'm'),
      `a ${raiz} do repo tem de ser a cross-assinada pela ${crossSigner}`);
    assert.ok(tls.rootCertificates.some((r) => new X509Certificate(r).subject === c.issuer),
      `o emissor da ${raiz} (${crossSigner}) tem de estar no trust store do Node`);
  }
});

test('cada intermediária assina de fato sob a raiz cross-assinada do repo', () => {
  // Trava a correspondência real (chave pública), não só o texto do campo issuer.
  for (const nome of ['YR1', 'YR2', 'YR3', 'YE1', 'YE2', 'YE3']) {
    const inter = porCN(nome);
    const nomeRaiz = /^YR/.test(nome) ? 'Root YR' : 'Root YE';
    const raiz = porCN(nomeRaiz);
    assert.ok(inter, `falta a intermediária ${nome}`);
    assert.ok(raiz, `falta a ${nomeRaiz}`);
    assert.ok(inter.verify(raiz.publicKey), `${nome} tem de ser verificável pela ${nomeRaiz}`);
  }
});

test('nenhum certificado pinado está vencido', () => {
  // PEM vencido reabre a MESMA falha com outra mensagem — e silenciosamente.
  const agora = Date.now();
  for (const c of extras) {
    assert.ok(Date.parse(c.validTo) > agora, `${c.subject} venceu em ${c.validTo}`);
    assert.ok(Date.parse(c.validFrom) <= agora, `${c.subject} ainda não é válido`);
  }
});

test('a confiança extra é SÓ deste cliente: nada de trust store global', () => {
  // A tentação do atalho: mexer no processo inteiro em vez de passar `ca` no request.
  assert.notEqual(process.env.NODE_TLS_REJECT_UNAUTHORIZED, '0');
  assert.ok(TCDFNavigator.CA.length > tls.rootCertificates.length,
    'CA tem de ser trust store + extras, não os extras sozinhos');
});
