// jur/servidor/stj-sync.js
// Atualização diária do índice do STJ (dados abertos, PRC-1476) dentro do próprio container, no
// mesmo padrão da sentinela: setTimeout encadeado, sem cron no host. Roda a CLI num processo filho
// (`jur stj --sync`) para a ingestão (zips de até ~15 MB, FTS5) não pesar no processo do servidor.
//
// Liga com JUR_STJ_SYNC=1 e JUR_STJ_INDICE=<arquivo>. Às 06:00 de SP (depois da sentinela das 04:00)
// baixa os dias novos e refaz os últimos 30 (o STJ completa textos depois). Sem índice no boot,
// a primeira carga começa 5 minutos depois de subir.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { proximaExecucao } = require('./kaizen/agenda');

const CLI = path.join(__dirname, '..', 'bin', 'jur');

function ligarSincronizacaoStj({
  env = process.env, agora = Date.now, hora = 6, atrasoBootMs = 5 * 60e3,
  spawnFn = spawn, esperar = null, log = console.log,
} = {}) {
  if (env.JUR_STJ_SYNC !== '1' || !env.JUR_STJ_INDICE) return null;
  let rodando = false;
  let parado = false;
  const timers = new Set();
  const esperarPadrao = (ms, fn) => {
    const t = setTimeout(() => { timers.delete(t); if (!parado) fn(); }, Math.max(0, ms));
    t.unref?.();
    timers.add(t);
  };
  const agendar = esperar || esperarPadrao;

  function rodar() {
    if (rodando) return Promise.resolve(null);
    rodando = true;
    return new Promise((resolve) => {
      const args = [CLI, 'stj', '--sync', '--json', '--refazer-dias', String(env.JUR_STJ_REFAZER_DIAS || 30)];
      const filho = spawnFn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
      let saida = '';
      filho.stdout?.on('data', (d) => { saida += d; });
      filho.stderr?.on('data', (d) => { saida += d; });
      filho.on('close', (codigo) => {
        rodando = false;
        let resumo = null;
        try { resumo = JSON.parse(saida.trim().split('\n').pop()); } catch { /* saída não-JSON: loga crua */ }
        if (resumo) {
          log(`[stj-sync] código ${codigo} · ${resumo.dias} dias · ${resumo.registros} registros (${resumo.comTexto} com texto) · ${resumo.espelhos} espelhos · ${resumo.erros?.length || 0} erros · índice até ${resumo.estatisticas?.publicacaoAte}`);
        } else {
          log(`[stj-sync] código ${codigo}: ${saida.slice(-500)}`);
        }
        resolve({ codigo, resumo });
      });
      filho.on('error', (e) => { rodando = false; log(`[stj-sync] não iniciou: ${e.message}`); resolve({ codigo: null, erro: e.message }); });
    });
  }

  function agendarDiaria(desde = agora()) {
    const alvo = proximaExecucao(desde, hora);
    agendar(alvo - agora(), () => {
      agendarDiaria(Math.max(agora(), alvo));
      rodar();
    });
  }

  if (!fs.existsSync(env.JUR_STJ_INDICE)) agendar(atrasoBootMs, rodar);
  agendarDiaria();
  return {
    rodar,
    parar() { parado = true; for (const t of timers) clearTimeout(t); timers.clear(); },
  };
}

module.exports = { ligarSincronizacaoStj };
