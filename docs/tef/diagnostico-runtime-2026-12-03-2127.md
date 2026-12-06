# Diagnostico do Runtime Destaxa — 2026-12-03

## Conclusao

Na enumeracao do Windows entre 21:25 e 21:27 (UTC-03:00), **nao foi possivel
confirmar um processo principal Electron/CDS nem um Native Host ativo**. Sem um
runtime identificado, comunicacao, sessao TEF-28, lease e Gate ficam
**NAO VERIFICAVEIS**. Isso descreve as capturas deste host e horario; nao
conclui sobre outro host, sessao ou momento.

| Resultado | Classificacao | Evidencia |
| --- | --- | --- |
| PID/caminho do ERP Electron | NAO VERIFICAVEL | Nenhum processo CDS/ERP/Electron persistente identificado |
| PID do Native Host | NAO VERIFICAVEL | Nenhum processo Native Host identificavel ou log local disponivel |
| Comunicacao ERP ↔ Native Host | NAO VERIFICAVEL | Sem arvore ERP/Host identificada; endpoint local indisponivel |
| Sessao TEF-28 | NAO VERIFICAVEL | Snapshot TEF-80 nao acessivel |
| Lease Destaxa global | NAO VERIFICAVEL | Allocator runtime nao acessivel |
| Slot PIX | NAO VERIFICAVEL | Snapshot runtime indisponivel |
| Slot debito | NAO VERIFICAVEL | Endpoint TEF-80 nao fornece estado individual de debito |
| Slot credito | NAO VERIFICAVEL | Endpoint TEF-80 nao fornece estado individual de credito |
| Gate financeiro | NAO VERIFICAVEL | Sem snapshot do processo ativo; nao inferido de ambiente do shell |

Nenhum PID real do ERP ou Native Host foi atribuido.

## Evidencias coletadas

- `Win32_Process` enumerou 150 processos as 21:25:32 e 151 as 21:27:05.
  A busca incluiu nomes/caminhos CDS, ERP, PDV, Electron, Node, Destaxa e TEF,
  alem de marcadores de subprocessos Chromium/Electron e Native Host. Excluidos
  processos de browser/editor e o proprio PowerShell de coleta, nao restou
  processo de aplicacao identificavel na captura final.
- Em uma captura intermediaria, as 21:26:15, apareceu `node.exe` PID 9392,
  executavel `C:\Program Files\nodejs\node.exe`, PPID 6508. O PPID 6508 era um
  `powershell.exe` do terminal integrado do VS Code. O PID 9392 ja nao existia
  na verificacao seguinte; sua linha de comando e funcao nao puderam ser
  confirmadas. Portanto, **nao e atribuido ao ERP, backend ou Native Host**.
- A captura de listeners de 21:25:31 encontrou 20 listeners. Os listeners de
  aplicacao visiveis eram dois `Code.exe` em `127.0.0.1` (portas 51166 e 51220);
  os demais eram servicos do Windows. `127.0.0.1:3001` nao aceitou conexao.
  Nova verificacao nao encontrou listeners nas portas 3000, 3001, 3002 ou 8080.
- O log padrao
  `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`
  nao foi encontrado nas verificacoes de 21:25 e 21:27. Nao havia eventos ou
  PID de Native Host nesse caminho para correlacionar.
- O endpoint oficial `GET /api/tef/homologacao-tef28/estado-runtime-readonly`,
  definido em `backend/rotas/tef.js`, nao foi chamado: nao havia backend local
  ouvindo na porta padrao e nenhum endpoint local identificado. A rota requer
  autenticacao e e somente leitura. Nao foi usada rota de conciliacao nem
  consultado o banco diretamente.
- Pelo formato implementado nessa rota, o snapshot retorna uma lease do runtime
  Destaxa global e o snapshot `slotPix`; nao retorna estados individuais dos
  slots de debito e credito. Mesmo com o endpoint acessivel, esses dois slots
  nao seriam confirmados por esse payload.

## Limitacoes e seguranca

O ERP pode operar em outro host/porta ou em outra sessao, mas nao houve evidencia
local suficiente para afirmar isso. Nenhum GET foi enviado: nao havia backend
local acessivel e a rota requer autenticacao. Nenhum token foi obtido ou usado.

Nao houve reinicio/encerramento de processos, alteracao de codigo, banco, Gate,
sessao, permits, leases ou slots. Nenhuma operacao TEF/financeira foi executada.
