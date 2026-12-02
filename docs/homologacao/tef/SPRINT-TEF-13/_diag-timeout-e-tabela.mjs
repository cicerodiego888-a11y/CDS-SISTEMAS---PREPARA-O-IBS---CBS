import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const logPath = 'C:\\VBI\\V$Pague\\Client\\logs\\vspague-client.log';
const raw = fs.readFileSync(logPath, 'utf8');
const lines = raw.split(/\r?\n/);

const window = lines.filter((l) =>
  /2026-12-01 10:2[89]|2026-12-01 10:30/.test(l)
);

const interesting = window.filter((l) =>
  /TLI|TLE|TLR|GTS|TABELA|Connect|Connected|Desconect|Configura|coleta|timeout|078|78|Processando|CKE|GCR|VISA|servico|SSL|60410|erro|ERROR|expir/i.test(l)
);

const tli = window.filter((l) => /TABELA EXPIRADA|commandId:'TLI'|commandId:'TLE'|commandId:'TLR'|commandId:'GTS'/.test(l));

// Measure gaps between Connect success and Desconectado for this session
const events = [];
for (const l of interesting) {
  const m = l.match(/^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}),(\d{3})\s+(\w+)\s+(\S+)\s+(.*)$/);
  if (!m) {
    events.push({ raw: l.slice(0, 300) });
    continue;
  }
  events.push({
    ts: `${m[1]}.${m[2]}`,
    level: m[3],
    logger: m[4],
    text: m[5].slice(0, 350)
  });
}

// Find connect->disconnect pairs
const pairs = [];
let lastConnect = null;
for (const e of events) {
  if (!e.ts) continue;
  if (/Connected successfull/i.test(e.text || '')) {
    lastConnect = e;
  }
  if (/Desconectado do V\$PagueServer/i.test(e.text || '') && lastConnect) {
    const t0 = Date.parse(lastConnect.ts.replace(' ', 'T') + '-03:00');
    const t1 = Date.parse(e.ts.replace(' ', 'T') + '-03:00');
    pairs.push({
      connect: lastConnect.ts,
      disconnect: e.ts,
      duracaoMs: t1 - t0,
      disconnectText: e.text,
      connectText: lastConnect.text
    });
    lastConnect = null;
  }
}

// Timezone comparison
let tzRecifeNow = null;
let tzSpNow = null;
try {
  tzRecifeNow = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Recife',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(new Date());
  tzSpNow = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).format(new Date());
} catch {}

// status folder
const statusDir = 'C:\\VBI\\V$Pague\\Client\\.status';
let statusFiles = [];
if (fs.existsSync(statusDir)) {
  statusFiles = fs.readdirSync(statusDir).map((name) => {
    const p = path.join(statusDir, name);
    const st = fs.statSync(p);
    return { name, size: st.size, mtime: st.mtime.toISOString() };
  });
}

// config folder
const configDir = 'C:\\VBI\\V$Pague\\Client\\.config';
let configFiles = [];
if (fs.existsSync(configDir)) {
  configFiles = fs.readdirSync(configDir).slice(0, 40).map((name) => {
    const p = path.join(configDir, name);
    const st = fs.statSync(p);
    return { name, size: st.size, mtime: st.mtime.toISOString() };
  });
}

// Windows time sync alternative
let timeSync = null;
try {
  timeSync = execSync(
    'powershell -NoProfile -Command "Get-ItemProperty HKLM:\\SYSTEM\\CurrentControlSet\\Services\\W32Time\\Parameters | Select-Object Type,NtpServer | ConvertTo-Json -Compress; w32tm /query /source 2>&1; Get-Date -Format o"',
    { encoding: 'utf8', timeout: 10000 }
  );
} catch (e) {
  timeSync = String(e.message || e);
}

const out = {
  sprint: 'TEF-13',
  geradoEm: new Date().toISOString(),
  janela: '2026-12-01 10:28–10:30 BRT (TEF 12)',
  timezone: {
    jvmClient: 'America/Recife (cmdline -Duser.timezone)',
    windowsOs: 'America/Sao_Paulo',
    agoraRecife: tzRecifeNow,
    agoraSaoPaulo: tzSpNow,
    nota: 'Brasil sem horário de verão desde 2019; offsets atuais iguais (UTC-3). Divergência de zona ainda é risco operacional/config Destaxa.'
  },
  timeSync,
  connectDisconnectPairs: pairs,
  tliCountInWindow: tli.length,
  tliSample: tli.slice(0, 15).map((l) => l.slice(0, 220)),
  events: events.slice(0, 120),
  statusFiles,
  configFiles,
  classificacaoTimeout: {
    hipotese: 'C',
    descricao: 'TLS conecta; serviço Configura Transacao enviado; sem servico recebido; Desconectado ~15s depois',
    evidencias: pairs
  },
  tabelaExpirada: {
    origem: 'PinPad → resposta comando TLI statusCode=020 display=TABELA EXPIRADA (via V$PagueClient)',
    contexto: 'Carga/consulta de tabelas EMV no PinPad (GTS/TLI/TLE/TLR)',
    naoE: 'Não é código Destaxa DLL 09/78; não é finaliza(9) do CDS',
    efeitoObservado: 'Atraso antes do primeiro 99; Client tenta reconectar cloud para renovar; não prova sozinho o timeout pós-cartão',
    procedimentoOficialLocal: 'Documentação CDS/homologação: validar carga de tabelas EMV com Destaxa/ACB antes da CRT. Sem comando inventado de atualização no CDS.'
  }
};

const outPath = path.join(__dirname, 'diag-timeout-tabela.json');
fs.writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({
  ok: true,
  outPath,
  pairs,
  tliCountInWindow: tli.length,
  timezone: out.timezone,
  classificacaoTimeout: out.classificacaoTimeout.hipotese
}, null, 2));
