import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execSync } from 'child_process';
import net from 'net';
import tls from 'tls';
import dns from 'dns/promises';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const out = { sprint: 'TEF-13', geradoEm: new Date().toISOString(), checks: {} };

function safe(fn, fallback = null) {
  try { return fn(); } catch (e) { return fallback ?? { erro: String(e.message || e) }; }
}

function sha256File(p) {
  if (!fs.existsSync(p)) return null;
  return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').toUpperCase();
}

function fileMeta(p) {
  if (!fs.existsSync(p)) return { existe: false, path: p };
  const st = fs.statSync(p);
  return {
    existe: true,
    path: p,
    size: st.size,
    mtime: st.mtime.toISOString(),
    sha256: sha256File(p)
  };
}

// --- Clock / timezone ---
out.checks.relogio = {
  agoraLocal: new Date().toString(),
  agoraIso: new Date().toISOString(),
  timezoneOffsetMin: new Date().getTimezoneOffset(),
  timezoneName: Intl.DateTimeFormat().resolvedOptions().timeZone,
  tzEnv: process.env.TZ || null
};
try {
  out.checks.w32tm = execSync('w32tm /query /status', { encoding: 'utf8', timeout: 8000 }).trim();
} catch (e) {
  out.checks.w32tm = { erro: String(e.message || e), stderr: String(e.stderr || '') };
}

// --- V$Pague Client ---
const clientDir = 'C:\\VBI\\V$Pague\\Client';
const jar = path.join(clientDir, 'V$PagueClient.jar');
const bat = path.join(clientDir, 'V$PagueClient.bat');
const conf = path.join(clientDir, 'V$PagueClient_Destaxa_LojaACB_TACB0120.conf');
out.checks.vspague = {
  jar: fileMeta(jar),
  bat: fileMeta(bat),
  conf: fileMeta(conf),
  batConteudo: safe(() => fs.readFileSync(bat, 'utf8')),
};

if (fs.existsSync(jar)) {
  try {
    const man = execSync(
      `powershell -NoProfile -Command "Add-Type -AssemblyName System.IO.Compression.FileSystem; $z=[IO.Compression.ZipFile]::OpenRead('${jar.replace(/'/g, "''")}'); $e=$z.GetEntry('META-INF/MANIFEST.MF'); $r=New-Object IO.StreamReader($e.Open()); Write-Output $r.ReadToEnd(); $r.Close(); $z.Dispose()"`,
      { encoding: 'utf8', timeout: 15000 }
    );
    out.checks.vspague.manifest = String(man || '').trim();
  } catch (e) {
    out.checks.vspague.manifestErro = String(e.message || e).slice(0, 400);
  }
}

// Parse conf for host/port/timeout/tls (sanitized)
if (fs.existsSync(conf)) {
  const raw = fs.readFileSync(conf, 'utf8');
  const lines = raw.split(/\r?\n/);
  const interesting = [];
  const keys = /host|porta|port|timeout|tls|cert|endpoint|server|cloud|destaxa|tabela|table|homolog|ambiente|timezone|ssl|connect|session|loja|terminal|estabelecimento/i;
  for (const line of lines) {
    const t = line.trim();
    if (!t || t.startsWith('#') || t.startsWith('//')) continue;
    if (keys.test(t)) {
      // redact secrets
      const redacted = t
        .replace(/(senha|password|secret|token|key|chave)\s*[=:]\s*.+/ig, '$1=[REDACTED]')
        .replace(/(CNPJ|cnpj)\s*[=:]\s*\d+/g, '$1=[REDACTED]');
      interesting.push(redacted.slice(0, 240));
    }
  }
  out.checks.vspague.confLinhasRelevantes = interesting.slice(0, 120);
  out.checks.vspague.confTotalLinhas = lines.length;
}

// Process list for VSPagueClient
try {
  const procs = execSync(
    'powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.Name -match \'java|VSPague|V\\$Pague\' -or $_.CommandLine -match \'V\\$PagueClient|destaxa.cloud\' } | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress"',
    { encoding: 'utf8', timeout: 15000 }
  );
  out.checks.vspague.processos = JSON.parse(procs || 'null');
} catch (e) {
  out.checks.vspague.processosErro = String(e.message || e).slice(0, 300);
}

// --- DLL Destaxa ---
const dllCandidates = [
  path.resolve(process.cwd(), 'resources/tef/destaxa/win-x64/libdll-integracao-tef.dll'),
  'C:\\CDS-SISTEMAS-MULT-CAIXAS C-INTLIGENTE\\resources\\tef\\destaxa\\win-x64\\libdll-integracao-tef.dll',
  path.resolve(process.cwd(), 'backend/services/tef/destaxa/native/libdll-integracao-tef.dll')
];
out.checks.dll = dllCandidates.map(fileMeta);

// version resource via powershell
for (const d of out.checks.dll) {
  if (!d.existe) continue;
  try {
    const ver = execSync(
      `powershell -NoProfile -Command "(Get-Item -LiteralPath '${d.path.replace(/'/g, "''")}').VersionInfo | Select-Object FileVersion,ProductVersion,FileDescription,CompanyName | ConvertTo-Json -Compress"`,
      { encoding: 'utf8', timeout: 8000 }
    );
    d.versionInfo = JSON.parse(ver);
  } catch (e) {
    d.versionInfoErro = String(e.message || e).slice(0, 200);
  }
}

// --- CDS config TEF (read-only) ---
try {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync('C:/ProgramData/MercantilFiscal/dados/mercadao.db', { readOnly: true });
  const cfg = db.prepare('SELECT id,provedor,ambiente,timeout,tentativas,pinpadModelo,pinpadCodigo,portaCom,tipoConexao,atualizado_em FROM tef_configuracao LIMIT 5').all();
  out.checks.tefConfig = cfg;
  const maxTx = db.prepare('SELECT id,venda_id,status,valor,criado_em,atualizado_em FROM tef_transacoes ORDER BY id DESC LIMIT 3').all();
  out.checks.ultimasTxSomenteLeitura = maxTx;
  db.close();
} catch (e) {
  out.checks.tefConfigErro = String(e.message || e);
}

// --- Network to Destaxa cloud (no transaction) ---
const host = 'app-partner.destaxa.cloud';
const port = 60410;
out.checks.rede = { host, port };

async function probeTcp(h, p, ms = 8000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = net.connect({ host: h, port: p });
    const done = (result) => {
      try { socket.destroy(); } catch {}
      resolve({ ...result, duracaoMs: Date.now() - started });
    };
    socket.setTimeout(ms);
    socket.on('connect', () => done({ ok: true, fase: 'TCP_CONNECTED' }));
    socket.on('timeout', () => done({ ok: false, fase: 'TCP_TIMEOUT' }));
    socket.on('error', (err) => done({ ok: false, fase: 'TCP_ERROR', codigo: err.code, mensagem: err.message }));
  });
}

async function probeTls(h, p, ms = 10000) {
  return new Promise((resolve) => {
    const started = Date.now();
    const socket = tls.connect({
      host: h,
      port: p,
      servername: h,
      rejectUnauthorized: true,
      timeout: ms
    });
    const done = (result) => {
      try { socket.end(); socket.destroy(); } catch {}
      resolve({ ...result, duracaoMs: Date.now() - started });
    };
    socket.setTimeout(ms);
    socket.on('secureConnect', () => {
      const cert = socket.getPeerCertificate();
      done({
        ok: true,
        fase: 'TLS_OK',
        protocolo: socket.getProtocol(),
        authorized: socket.authorized,
        authorizationError: socket.authorizationError || null,
        peerCN: cert?.subject?.CN || null,
        peerIssuer: cert?.issuer?.CN || null,
        validTo: cert?.valid_to || null
      });
    });
    socket.on('timeout', () => done({ ok: false, fase: 'TLS_TIMEOUT' }));
    socket.on('error', (err) => done({
      ok: false,
      fase: 'TLS_ERROR',
      codigo: err.code,
      mensagem: err.message
    }));
  });
}

try {
  out.checks.rede.dns = await dns.lookup(host, { all: true });
} catch (e) {
  out.checks.rede.dnsErro = String(e.message || e);
}
out.checks.rede.tcp = await probeTcp(host, port);
out.checks.rede.tls = await probeTls(host, port);

// Proxy / firewall hints (read-only)
out.checks.proxyEnv = {
  HTTP_PROXY: process.env.HTTP_PROXY || process.env.http_proxy || null,
  HTTPS_PROXY: process.env.HTTPS_PROXY || process.env.https_proxy || null,
  NO_PROXY: process.env.NO_PROXY || process.env.no_proxy || null
};
try {
  const proxyWin = execSync(
    'powershell -NoProfile -Command "Get-ItemProperty -Path \'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings\' | Select-Object ProxyEnable,ProxyServer,ProxyOverride | ConvertTo-Json -Compress"',
    { encoding: 'utf8', timeout: 8000 }
  );
  out.checks.proxyWindows = JSON.parse(proxyWin);
} catch (e) {
  out.checks.proxyWindowsErro = String(e.message || e).slice(0, 200);
}

const outPath = path.join(__dirname, 'diag-ambiente.json');
fs.writeFileSync(outPath, `${JSON.stringify(out, null, 2)}\n`);
console.log(JSON.stringify({ ok: true, outPath, resumo: {
  relogio: out.checks.relogio,
  jar: out.checks.vspague.jar,
  dll: out.checks.dll.filter((d) => d.existe),
  redeTcp: out.checks.rede.tcp,
  redeTls: out.checks.rede.tls,
  tefConfig: out.checks.tefConfig
} }, null, 2));
