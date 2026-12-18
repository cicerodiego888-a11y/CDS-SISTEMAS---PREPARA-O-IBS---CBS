const fs = require('fs');
const path = require('path');
const { execFileSync, execSync } = require('child_process');
const { Worker } = require('worker_threads');
const {
  textoIndicaPpc930,
  extrairPortaCom,
  classificarDeteccaoPpc930,
  STATUS_EVIDENCIA
} = require('./pinpads/detectarPpc930');

const SITEF_DLL_NAMES = [
  'Clisitef64I.dll',
  'Clisitef32I.dll',
  'clisitef.dll',
  'libclisitef.so'
];

const PAYGO_DLL_NAMES = [
  'PayGo.dll',
  'paygo.dll',
  'libpaygo.so'
];

const SITEF_SEARCH_ROOTS = [
  'C:/CliSiTef',
  'C:/Program Files/CliSiTef',
  'C:/Program Files (x86)/CliSiTef',
  'C:/SiTef',
  'C:/TEF'
];

const PAYGO_SEARCH_ROOTS = [
  'C:/PayGo',
  'C:/Program Files/PayGo',
  'C:/Program Files (x86)/PayGo'
];

const SITEF_INI_NAMES = ['clisitef.ini', 'CliSiTef.ini'];
const PAYGO_INI_NAMES = ['paygo.ini', 'PayGo.ini'];

const GERTEC_DRIVER_PATHS = [
  'C:/Program Files/Gertec',
  'C:/Program Files (x86)/Gertec',
  'C:/Gertec',
  'C:/Program Files/Gertec/GerPCD',
  'C:/Program Files (x86)/Gertec/GerPCD'
];

/**
 * Cache das detecções Win32/PowerShell — cada spawn frio leva ~0,6–2,3s e trava o
 * event loop do Electron (tela “comunicação com a maquineta”).
 * Fresh: reutiliza sem spawn. Stale: no /tef/pagar, evita 3–5s de freeze.
 */
const DETECCAO_CACHE_TTL_MS = Number(process.env.TEF_DETECCAO_CACHE_TTL_MS) > 0
  ? Number(process.env.TEF_DETECCAO_CACHE_TTL_MS)
  : 10 * 60 * 1000;
const DETECCAO_STALE_TTL_MS = Number(process.env.TEF_DETECCAO_STALE_TTL_MS) > 0
  ? Number(process.env.TEF_DETECCAO_STALE_TTL_MS)
  : 30 * 60 * 1000;

const GERTEC_DRIVER_FILES = [
  'GerPCD.dll',
  'gertec.dll',
  'PPC930.dll'
];

const SITEF_SERVICO_NOMES = ['CliSiTef', 'SiTef', 'TEF'];
const PAYGO_SERVICO_NOMES = ['PayGo', 'PayGoTEF'];
const destaxaDllResolver = require('./destaxa/destaxaDllResolver');

class SDKDetector {
  constructor() {
    this._cacheDeteccao = Object.create(null);
    this._aquecerPromise = null;
  }

  _lerCacheDeteccao(chave, opcoes = {}) {
    const entrada = this._cacheDeteccao[chave];
    if (!entrada) return null;
    const idade = Date.now() - entrada.em;
    if (idade <= DETECCAO_CACHE_TTL_MS) {
      return entrada.valor;
    }
    // No caminho de pagamento: reusa resultado recente em vez de travar o PDV.
    if (opcoes.aceitarStale === true && idade <= DETECCAO_STALE_TTL_MS) {
      console.log('[TEF-DETECCAO] stale-hit', { chave, idadeMs: idade });
      return entrada.valor;
    }
    if (idade > DETECCAO_STALE_TTL_MS) {
      delete this._cacheDeteccao[chave];
    }
    return null;
  }

  _gravarCacheDeteccao(chave, valor) {
    this._cacheDeteccao[chave] = { em: Date.now(), valor };
    return valor;
  }

  /**
   * Invalida cache de detecção (ex.: pinpad trocado / Client reiniciado).
   */
  invalidarCacheDeteccao(chave = null) {
    if (chave == null) {
      this._cacheDeteccao = Object.create(null);
      return;
    }
    delete this._cacheDeteccao[chave];
  }

  /**
   * True se V$Pague + portas COM/PnP ainda estão no cache curto.
   * Usado para não disparar PowerShell/execSync no event loop do Electron
   * (trava o PDV ~0,6–2s) quando a detecção já foi aquecida.
   */
  deteccaoDestaxaAquecida() {
    return Boolean(
      this._lerCacheDeteccao('vspague')
      && this._lerCacheDeteccao('portasCom')
      && this._lerCacheDeteccao('pnpPpc')
    );
  }

  /**
   * Pré-aquece V$Pague + COM/PPC930 em background (sem TX financeira).
   * Reduz ~5–6s no primeiro `/tef/pagar` após abrir o PDV.
   * Se o cache ainda é válido, retorna imediatamente (sem spawn).
   */
  aquecerDeteccaoDestaxa(opcoes = {}) {
    const inicio = Date.now();
    try {
      if (this.deteccaoDestaxaAquecida() && opcoes.forcar !== true) {
        return {
          ok: true,
          ms: 0,
          aquecido: true,
          cache: true,
          vspague: this._lerCacheDeteccao('vspague'),
          gertec: null
        };
      }
      const vspague = this.detectarVsPagueClient();
      const gertec = this.detectarGertecPPC930({
        portaConfigurada: opcoes.portaConfigurada || null
      });
      const ms = Date.now() - inicio;
      console.log('[TEF-DETECCAO] aquecimento', {
        ms,
        cacheTtlMs: DETECCAO_CACHE_TTL_MS,
        vspague: vspague?.executando === true,
        pinpad: gertec?.detectado === true,
        porta: gertec?.porta || null
      });
      return {
        ok: true,
        ms,
        aquecido: true,
        cache: false,
        vspague,
        gertec
      };
    } catch (error) {
      console.warn('[TEF-DETECCAO] aquecimento falhou:', error.message);
      return { ok: false, ms: Date.now() - inicio, erro: error.message };
    }
  }

  _exportarCacheDeteccao() {
    const chaves = ['vspague', 'portasCom', 'pnpPpc'];
    const dump = {};
    for (const chave of chaves) {
      if (this._cacheDeteccao[chave]) {
        dump[chave] = this._cacheDeteccao[chave];
      }
    }
    return dump;
  }

  _importarCacheDeteccao(dump) {
    if (!dump || typeof dump !== 'object') return;
    for (const chave of Object.keys(dump)) {
      if (dump[chave] && dump[chave].valor != null) {
        this._cacheDeteccao[chave] = dump[chave];
      }
    }
  }

  /**
   * Aquecimento sem travar o event loop do Electron (PowerShell em Worker).
   * Usar em POST /tef/aquecer-deteccao — nunca no /tef/pagar.
   */
  aquecerDeteccaoDestaxaAsync(opcoes = {}) {
    if (this.deteccaoDestaxaAquecida() && opcoes.forcar !== true) {
      return Promise.resolve({
        ok: true,
        ms: 0,
        aquecido: true,
        cache: true,
        vspague: this._lerCacheDeteccao('vspague'),
        gertec: null
      });
    }
    if (this._aquecerPromise) {
      return this._aquecerPromise;
    }

    const detectorPath = __filename;
    this._aquecerPromise = new Promise((resolve) => {
      const inicio = Date.now();
      let settled = false;
      const finalizar = (resultado) => {
        if (settled) return;
        settled = true;
        this._aquecerPromise = null;
        resolve(resultado);
      };

      try {
        const worker = new Worker(
          `
          const { parentPort, workerData } = require('worker_threads');
          try {
            const detector = require(workerData.detectorPath);
            const out = detector.aquecerDeteccaoDestaxa(workerData.opcoes || {});
            parentPort.postMessage({
              ok: true,
              out,
              dump: detector._exportarCacheDeteccao()
            });
          } catch (error) {
            parentPort.postMessage({
              ok: false,
              erro: error && error.message ? error.message : String(error)
            });
          }
          `,
          {
            eval: true,
            workerData: {
              detectorPath,
              opcoes: {
                forcar: opcoes.forcar === true,
                portaConfigurada: opcoes.portaConfigurada || null
              }
            }
          }
        );

        worker.on('message', (msg) => {
          try {
            if (msg && msg.ok === true && msg.dump) {
              this._importarCacheDeteccao(msg.dump);
            }
            const out = (msg && msg.out) || {
              ok: false,
              ms: Date.now() - inicio,
              erro: (msg && msg.erro) || 'aquecimento_worker_sem_resultado'
            };
            console.log('[TEF-DETECCAO] aquecimento.async', {
              ms: Date.now() - inicio,
              ok: out.ok === true,
              cache: out.cache === true
            });
            finalizar(out);
          } catch (error) {
            finalizar({ ok: false, ms: Date.now() - inicio, erro: error.message });
          } finally {
            worker.terminate().catch(() => {});
          }
        });
        worker.on('error', (error) => {
          console.warn('[TEF-DETECCAO] aquecimento.async falhou:', error.message);
          finalizar({ ok: false, ms: Date.now() - inicio, erro: error.message });
        });
        worker.on('exit', (code) => {
          if (!settled && code !== 0) {
            finalizar({
              ok: false,
              ms: Date.now() - inicio,
              erro: `aquecimento_worker_exit_${code}`
            });
          }
        });
      } catch (error) {
        console.warn('[TEF-DETECCAO] aquecimento.async spawn falhou:', error.message);
        finalizar({ ok: false, ms: Date.now() - inicio, erro: error.message });
      }
    });

    return this._aquecerPromise;
  }

  localizarSDKs() {
    const encontrados = [];
    const vistos = new Set();

    for (const root of SITEF_SEARCH_ROOTS) {
      for (const dll of SITEF_DLL_NAMES) {
        this._adicionarSeExistir(path.join(root, dll), 'sitef', encontrados, vistos);
      }
    }

    for (const root of PAYGO_SEARCH_ROOTS) {
      for (const dll of PAYGO_DLL_NAMES) {
        this._adicionarSeExistir(path.join(root, dll), 'paygo', encontrados, vistos);
      }
    }

    return encontrados;
  }

  _adicionarSeExistir(caminho, tipo, lista, vistos) {
    const key = caminho.toLowerCase();
    if (vistos.has(key)) return;
    if (!fs.existsSync(caminho)) return;
    vistos.add(key);
    lista.push({
      tipo,
      caminho,
      encontrado: true,
      pasta: path.dirname(caminho),
      nome: path.basename(caminho)
    });
  }

  _buscarIni(pasta, nomes) {
    for (const nome of nomes) {
      const caminho = path.join(pasta, nome);
      if (fs.existsSync(caminho)) {
        return { encontrado: true, caminho, conteudo: fs.readFileSync(caminho, 'utf8') };
      }
    }
    return { encontrado: false, caminho: null, conteudo: null };
  }

  _validarIniBasico(conteudo) {
    if (!conteudo || !String(conteudo).trim()) return false;
    const texto = String(conteudo);
    return texto.includes('=') && (texto.includes('[') || texto.includes('Terminal') || texto.includes('IP'));
  }

  _detectarServicosWindows(nomes) {
    if (process.platform !== 'win32') {
      return { verificado: false, servicos: [] };
    }

    const encontrados = [];
    for (const nome of nomes) {
      try {
        const saida = execSync(`sc query "${nome}"`, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
        if (/STATE\s+:\s+\d+\s+RUNNING/i.test(saida)) {
          encontrados.push({ nome, status: 'RUNNING' });
        } else if (/STATE/i.test(saida)) {
          encontrados.push({ nome, status: 'INSTALADO' });
        }
      } catch {
        // serviço não existe
      }
    }

    return { verificado: true, servicos: encontrados };
  }

  detectarSitef() {
    const sdks = this.localizarSDKs().filter((s) => s.tipo === 'sitef');
    const dll = sdks[0] || null;
    const pasta = dll?.pasta || SITEF_SEARCH_ROOTS[0];
    const ini = dll ? this._buscarIni(dll.pasta, SITEF_INI_NAMES) : this._buscarIni(pasta, SITEF_INI_NAMES);
    const servicos = this._detectarServicosWindows(SITEF_SERVICO_NOMES);

    return {
      sitefInstalado: Boolean(dll),
      dllEncontrada: Boolean(dll),
      caminho: dll?.caminho || null,
      pasta: dll?.pasta || null,
      ini,
      configuracaoValida: ini.encontrado && this._validarIniBasico(ini.conteudo),
      servicosWindows: servicos,
      sdks: sdks
    };
  }

  detectarPaygo() {
    const sdks = this.localizarSDKs().filter((s) => s.tipo === 'paygo');
    const dll = sdks[0] || null;
    const pasta = dll?.pasta || PAYGO_SEARCH_ROOTS[0];
    const ini = dll ? this._buscarIni(dll.pasta, PAYGO_INI_NAMES) : this._buscarIni(pasta, PAYGO_INI_NAMES);
    const servicos = this._detectarServicosWindows(PAYGO_SERVICO_NOMES);

    return {
      paygoInstalado: Boolean(dll),
      dllEncontrada: Boolean(dll),
      caminho: dll?.caminho || null,
      pasta: dll?.pasta || null,
      ini,
      configuracaoValida: ini.encontrado && this._validarIniBasico(ini.conteudo),
      servicosWindows: servicos,
      sdks: sdks
    };
  }

  detectarDestaxa(config = {}) {
    const resolucao = destaxaDllResolver.resolverDll(config, {
      arch: config.processArch || process.arch
    });
    return {
      destaxaInstalado: resolucao.dllExists === true,
      dllEncontrada: resolucao.dllExists === true,
      caminho: resolucao.dllPath || null,
      pasta: resolucao.dllPath ? path.dirname(resolucao.dllPath) : null,
      processArch: resolucao.processArch,
      dllArch: resolucao.dllArch || null,
      origem: resolucao.origem || null,
      codigo: resolucao.codigo || null
    };
  }

  detectarVsPagueClient(opcoes = {}) {
    if (process.platform !== 'win32') {
      return {
        detectado: false,
        executando: false,
        pid: null,
        caminho: null,
        responding: null
      };
    }

    const cached = this._lerCacheDeteccao('vspague', {
      aceitarStale: opcoes.aceitarStale === true || opcoes.somenteCache === true
    });
    if (cached) {
      return { ...cached, _cache: true };
    }
    // /tef/pagar no Electron: nunca spawn PowerShell (trava a UI 1–5s).
    if (opcoes.somenteCache === true) {
      return {
        detectado: false,
        executando: false,
        pid: null,
        caminho: null,
        responding: null,
        _cacheMiss: true
      };
    }

    const inicio = Date.now();
    try {
      const script = [
        "$proc = Get-CimInstance Win32_Process -Filter \"Name='VSPagueClient.exe'\" -ErrorAction SilentlyContinue | Select-Object -First 1;",
        'if (-not $proc) { return };',
        '$runtime = Get-Process -Id $proc.ProcessId -ErrorAction SilentlyContinue;',
        '[pscustomobject]@{',
        'pid=$proc.ProcessId;',
        'caminho=$proc.ExecutablePath;',
        'commandLine=$proc.CommandLine;',
        'responding=if($runtime){$runtime.Responding}else{$null}',
        '} | ConvertTo-Json -Compress'
      ].join(' ');
      const saida = execFileSync('powershell', ['-NoProfile', '-Command', script], {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 15000
      }).trim();
      const processo = saida ? JSON.parse(saida) : null;
      const resultado = {
        detectado: Boolean(processo),
        executando: Boolean(processo),
        pid: processo?.pid || null,
        caminho: processo?.caminho || null,
        responding: processo?.responding ?? null,
        commandLine: processo?.commandLine || null
      };
      this._gravarCacheDeteccao('vspague', resultado);
      console.log('[TEF-DETECCAO] vspague.miss', { ms: Date.now() - inicio, executando: resultado.executando });
      return resultado;
    } catch (error) {
      return {
        detectado: false,
        executando: false,
        pid: null,
        caminho: null,
        responding: null,
        erro: error.message
      };
    }
  }

  diagnosticarCompleto() {
    const sitef = this.detectarSitef();
    const paygo = this.detectarPaygo();
    const destaxa = this.detectarDestaxa();
    const vspague = this.detectarVsPagueClient();
    const gertecPPC930 = this.detectarGertecPPC930();

    return {
      sitefInstalado: sitef.sitefInstalado,
      paygoInstalado: paygo.paygoInstalado,
      destaxaInstalado: destaxa.destaxaInstalado,
      dllEncontrada: sitef.dllEncontrada || paygo.dllEncontrada || destaxa.dllEncontrada,
      caminho: sitef.caminho || paygo.caminho || destaxa.caminho || null,
      configuracaoValida: sitef.configuracaoValida || paygo.configuracaoValida,
      sitef,
      paygo,
      destaxa,
      vspague,
      gertecPPC930,
      plataforma: process.platform,
      timestamp: new Date().toISOString()
    };
  }

  /**
   * Leitura rápida do mapa SERIALCOMM (sem PowerShell) — usada no pré-check
   * do pagamento para não congelar o Electron quando o PinPad foi desconectado.
   * @returns {Array<{ porta: string, nome: string, descricao: string }>}
   */
  listarPortasComRegistro() {
    if (process.platform !== 'win32') {
      return [];
    }
    try {
      const saida = execFileSync(
        'reg',
        ['query', 'HKLM\\HARDWARE\\DEVICEMAP\\SERIALCOMM'],
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 3000 }
      );
      const portas = [];
      const linhas = String(saida || '').split(/\r?\n/);
      for (const linha of linhas) {
        // REG_SZ    COM5
        const m = /\s(COM\d+)\s*$/i.exec(linha);
        if (!m) continue;
        const porta = String(m[1]).toUpperCase();
        const nomeMatch = /^\s*(.+?)\s+REG_SZ/i.exec(linha);
        const nome = nomeMatch ? String(nomeMatch[1]).trim() : porta;
        portas.push({ porta, nome, descricao: nome });
      }
      return portas;
    } catch {
      return [];
    }
  }

  /**
   * Confirma se a porta COM configurada está presente (cache → registro).
   * Não dispara PowerShell.
   */
  verificarPortaComPresente(portaConfigurada) {
    const porta = String(portaConfigurada || '').trim().toUpperCase();
    if (!porta) {
      return { presente: false, origem: null, portas: [] };
    }
    const cached = this._lerCacheDeteccao('portasCom', { aceitarStale: true });
    if (Array.isArray(cached) && cached.length) {
      const hit = cached.some((p) => String(p.porta || '').toUpperCase() === porta);
      if (hit) {
        return { presente: true, origem: 'cache', portas: cached.map((p) => ({ ...p })) };
      }
      // Cache positivo sem a porta configurada pode estar stale (USB reconectou
      // em outra COM, ou PinPad voltou após ausência). Confirma no SERIALCOMM.
    }
    const registro = this.listarPortasComRegistro();
    // Atualiza cache com o mapa real — limpa “ausente” após reconectar o cabo.
    this._gravarCacheDeteccao('portasCom', registro.map((p) => ({ ...p })));
    const hitReg = registro.some((p) => String(p.porta || '').toUpperCase() === porta);
    return {
      presente: hitReg,
      origem: 'registro',
      portas: registro
    };
  }

  _listarPortasCOM(opcoes = {}) {
    if (process.platform !== 'win32') {
      return [];
    }

    const cached = this._lerCacheDeteccao('portasCom', {
      aceitarStale: opcoes.aceitarStale === true || opcoes.somenteCache === true
    });
    if (cached) {
      return cached.map((p) => ({ ...p }));
    }
    if (opcoes.somenteCache === true) {
      return [];
    }

    const inicio = Date.now();
    const porPorta = new Map();

    const registrar = (item) => {
      if (!item) return;
      const porta = item.porta ? String(item.porta).toUpperCase() : extrairPortaCom(`${item.nome || ''} ${item.descricao || ''}`);
      if (!porta) return;
      const atual = porPorta.get(porta) || { porta, nome: '', descricao: '' };
      // Prefere nome mais descritivo (ex.: PPC-920/930...) sobre genérico
      if ((item.nome || '').length > (atual.nome || '').length) {
        atual.nome = item.nome || '';
      }
      if ((item.descricao || '').length > (atual.descricao || '').length) {
        atual.descricao = item.descricao || '';
      }
      if (!atual.nome) atual.nome = item.nome || '';
      if (!atual.descricao) atual.descricao = item.descricao || atual.nome;
      porPorta.set(porta, atual);
    };

    // 1) Win32_SerialPort
    try {
      const saida = execSync(
        'powershell -NoProfile -Command "Get-CimInstance Win32_SerialPort | Select-Object DeviceID,Name,Description | ConvertTo-Json -Compress"',
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 }
      );
      const parsed = JSON.parse(saida || '[]');
      const lista = Array.isArray(parsed) ? parsed : [parsed];
      lista.filter(Boolean).forEach((item) => {
        registrar({
          porta: item.DeviceID || null,
          nome: item.Name || '',
          descricao: item.Description || ''
        });
      });
    } catch {
      // continua com fallback PnP
    }

    // 2) PnP Ports / nomes com (COMx) — captura CDC USB-to-Serial que às vezes não vem em Win32_SerialPort completo
    try {
      const script = [
        "Get-CimInstance Win32_PnPEntity -ErrorAction SilentlyContinue |",
        "Where-Object { $_.Name -match '\\(COM\\d+\\)' } |",
        "Select-Object Name, DeviceID, Description, Manufacturer |",
        "ConvertTo-Json -Compress"
      ].join(' ');
      const pnp = execSync(
        `powershell -NoProfile -Command "${script}"`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20000 }
      );
      const dispositivos = JSON.parse(pnp || '[]');
      const lista = Array.isArray(dispositivos) ? dispositivos : (dispositivos ? [dispositivos] : []);
      lista.filter(Boolean).forEach((d) => {
        const nome = d.Name || '';
        registrar({
          porta: extrairPortaCom(nome),
          nome,
          descricao: d.Description || nome,
          manufacturer: d.Manufacturer || ''
        });
      });
    } catch {
      // ignore
    }

    const listaPortas = Array.from(porPorta.values());
    this._gravarCacheDeteccao('portasCom', listaPortas);
    console.log('[TEF-DETECCAO] portasCom.miss', { ms: Date.now() - inicio, portas: listaPortas.length });
    return listaPortas.map((p) => ({ ...p }));
  }

  _listarDispositivosPnpPpc(opcoes = {}) {
    if (process.platform !== 'win32') {
      return { verificado: false, dispositivos: [] };
    }

    const cached = this._lerCacheDeteccao('pnpPpc', {
      aceitarStale: opcoes.aceitarStale === true || opcoes.somenteCache === true
    });
    if (cached) {
      return {
        verificado: cached.verificado,
        dispositivos: (cached.dispositivos || []).map((d) => ({ ...d }))
      };
    }
    if (opcoes.somenteCache === true) {
      return { verificado: false, dispositivos: [], _cacheMiss: true };
    }

    const inicio = Date.now();
    try {
      const script = [
        "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue |",
        "Where-Object {",
        "  $_.FriendlyName -match 'Gertec|PPC[\\s\\-]?930|PPC[\\s\\-]?920\\s*/\\s*930|PPC920\\s*/\\s*930'",
        "} |",
        "Select-Object FriendlyName,Status,InstanceId,Manufacturer,Class |",
        "ConvertTo-Json -Compress"
      ].join(' ');
      const pnp = execSync(
        `powershell -NoProfile -Command "${script}"`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 20000 }
      );
      const dispositivos = JSON.parse(pnp || '[]');
      const lista = Array.isArray(dispositivos) ? dispositivos : (dispositivos ? [dispositivos] : []);
      const resultado = {
        verificado: true,
        dispositivos: lista.filter(Boolean).map((d) => ({
          FriendlyName: d.FriendlyName || '',
          nome: d.FriendlyName || '',
          Status: d.Status || '',
          InstanceId: d.InstanceId || '',
          Manufacturer: d.Manufacturer || '',
          Class: d.Class || '',
          porta: extrairPortaCom(d.FriendlyName || '')
        }))
      };
      this._gravarCacheDeteccao('pnpPpc', resultado);
      console.log('[TEF-DETECCAO] pnpPpc.miss', {
        ms: Date.now() - inicio,
        dispositivos: resultado.dispositivos.length
      });
      return {
        verificado: resultado.verificado,
        dispositivos: resultado.dispositivos.map((d) => ({ ...d }))
      };
    } catch {
      return { verificado: false, dispositivos: [] };
    }
  }

  _verificarDriversGertec() {
    const encontrados = [];

    for (const root of GERTEC_DRIVER_PATHS) {
      if (!fs.existsSync(root)) continue;
      encontrados.push({ tipo: 'pasta', caminho: root });
      for (const arquivo of GERTEC_DRIVER_FILES) {
        const caminho = path.join(root, arquivo);
        if (fs.existsSync(caminho)) {
          encontrados.push({ tipo: 'dll', caminho });
        }
      }
    }

    const dllOuPastaGertec = encontrados.some((i) => i.tipo === 'dll' || i.tipo === 'pasta');

    return {
      // true somente com evidência positiva de driver/pasta Gertec
      confirmado: dllOuPastaGertec,
      // null = não confirmado (nunca false por ausência de pasta)
      instalado: dllOuPastaGertec ? true : null,
      itens: encontrados
    };
  }

  /**
   * Detecção física do Gertec PPC930 (TEF-02).
   * Não altera configuração TEF; não exige middleware/SDK/DLL.
   * @param {object} [opcoes]
   * @param {string} [opcoes.portaConfigurada]
   */
  detectarGertecPPC930(opcoes = {}) {
    const portas = this._listarPortasCOM({
      aceitarStale: opcoes.aceitarStale === true || opcoes.somenteCache === true,
      somenteCache: opcoes.somenteCache === true
    });
    const pnp = this._listarDispositivosPnpPpc({
      aceitarStale: opcoes.aceitarStale === true || opcoes.somenteCache === true,
      somenteCache: opcoes.somenteCache === true
    });
    // Drivers = só fs.existsSync (rápido). PnP/COM frios são o que travam o Electron.
    const drivers = this._verificarDriversGertec();

    const usbConfirmado = pnp.verificado
      ? pnp.dispositivos.some((d) => {
        const id = String(d.InstanceId || '');
        const classe = String(d.Class || '');
        return textoIndicaPpc930(d.FriendlyName || d.nome) &&
          (/USB\\VID_/i.test(id) || /usb/i.test(classe));
      })
      : null;

    const resultado = classificarDeteccaoPpc930(portas, {
      portaConfigurada: opcoes.portaConfigurada || null,
      dispositivosPnp: pnp.dispositivos,
      driverConfirmado: drivers.confirmado === true ? true : null,
      usbConfirmado: usbConfirmado === true ? true : null,
      verificacaoDriverDisponivel: true,
      verificacaoUsbDisponivel: pnp.verificado
    });

    return {
      ...resultado,
      // Compatibilidade com consumidores anteriores
      driver: resultado.driver,
      usb: resultado.usb,
      portasCOM: portas,
      drivers: drivers.itens,
      pnp: {
        verificado: pnp.verificado,
        dispositivos: pnp.dispositivos
      },
      statuses: {
        driver: resultado.driverStatus || STATUS_EVIDENCIA.NAO_CONFIRMADO,
        usb: resultado.usbStatus || STATUS_EVIDENCIA.NAO_CONFIRMADO,
        deteccao: resultado.estado
      }
    };
  }

  /**
   * API pública — reutilizada pelo Discovery Engine (RC2).
   * @returns {Array<{ porta: string|null, nome: string, descricao: string }>}
   */
  listarPortasCOM() {
    return this._listarPortasCOM();
  }

  /**
   * Enumera dispositivos USB/PnP com VID/PID quando disponíveis (Windows).
   * Reutiliza a mesma abordagem PowerShell do detector TEF.
   * @returns {Array<Object>}
   */
  listarDispositivosUsb() {
    if (process.platform !== 'win32') {
      return [];
    }

    try {
      const script = [
        "Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue |",
        "Where-Object { $_.InstanceId -match 'USB\\\\VID_' -or $_.Class -match 'USB|Ports' } |",
        "Select-Object FriendlyName, InstanceId, Manufacturer, Status, Class |",
        "ConvertTo-Json -Compress"
      ].join(' ');
      const pnp = execSync(
        `powershell -NoProfile -Command "${script}"`,
        { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 15000 }
      );
      const dispositivos = JSON.parse(pnp || '[]');
      const lista = Array.isArray(dispositivos) ? dispositivos : (dispositivos ? [dispositivos] : []);

      return lista.filter(Boolean).map((d) => {
        const instanceId = String(d.InstanceId || '');
        const vidMatch = /VID_([0-9A-Fa-f]{4})/i.exec(instanceId);
        const pidMatch = /PID_([0-9A-Fa-f]{4})/i.exec(instanceId);
        const serialMatch = /\\([0-9A-Fa-f\-]+)$/i.exec(instanceId);
        return {
          nome: d.FriendlyName || '',
          caminho_dispositivo: instanceId || null,
          manufacturer: d.Manufacturer || '',
          product: d.FriendlyName || '',
          status: d.Status || '',
          classe: d.Class || '',
          vid: vidMatch ? vidMatch[1].toUpperCase() : null,
          pid: pidMatch ? pidMatch[1].toUpperCase() : null,
          serial_number: serialMatch && !/^VID_/i.test(serialMatch[1]) ? serialMatch[1] : null
        };
      });
    } catch {
      return [];
    }
  }
}

module.exports = new SDKDetector();
