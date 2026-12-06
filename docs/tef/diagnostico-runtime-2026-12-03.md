# Diagnostico de Runtime TEF — 2026-12-03

## Resultado

**Diagnostico inconclusivo por ausencia do runtime observavel.** Na captura de
2026-12-03, aproximadamente 21:02 (UTC-03:00), a enumeracao do Windows nao
encontrou processo identificavel do ERP Electron, backend Node do CDS ou
Destaxa Native Host. Portanto, nao ha PID real que possa ser atribuido ao ERP
ou ao Native Host nesta maquina/captura.

| Item | Resultado |
| --- | --- |
| ERP Electron | Nao identificado; nenhum processo candidato com PID, caminho ou linha de comando correspondente |
| Processo principal / filhos | Nao identificados; sem processo principal do ERP nao foi possivel formar sua arvore |
| Native Host | Nao identificado; PID nao verificavel porque nenhum processo correspondente foi encontrado |
| Comunicacao ERP ↔ Native Host | **Nao verificavel**; nao havia processos/runtime observaveis para inspecionar o IPC |
| Sessao TEF-28 | **Nao verificavel** |
| Lease Destaxa | **Nao verificavel** |
| Ledger TEF-28 / banco oficial | Nao consultado |

## Evidencias coletadas

- Enumeracao via `Win32_Process`: 151 processos no total. O filtro por
  Electron, Node, CDS, ERP, PDV, Destaxa, TEF e Native Host nao encontrou
  processo de aplicacao correspondente. As unicas correspondencias eram os
  processos PowerShell usados pela propria coleta; foram excluidos como
  artefatos do diagnostico.
- Cruzamento adicional por marcadores de subprocessos Chromium/Electron
  (`--type=renderer|utility|gpu-process|zygote`, `ELECTRON_RUN_AS_NODE`) e por
  nomes CDS/ERP/PDV nao encontrou processo de aplicacao; a unica correspondencia
  era o PowerShell da coleta.
- Nenhum listener TCP na porta padrao do backend, `3001`; a tentativa de
  conexao TCP em `127.0.0.1:3001` retornou `False`.
- O log padrao de observabilidade configurado pelo codigo,
  `%LOCALAPPDATA%\CDS-SISTEMAS\logs\destaxa-nativehost-observability.jsonl`,
  nao existe. Assim, nao havia log local desse caminho para correlacionar com
  PID ou eventos de comunicacao.
- O codigo define `GET /api/tef/homologacao-tef28/estado-runtime-readonly` em
  `backend/rotas/tef.js`. O endpoint requer autenticacao (`verificarToken`) e
  agrega snapshots somente leitura do Native Host, allocator/leases e ledger
  TEF-28. Como nao havia servidor na porta padrao nem processo ERP observado,
  o endpoint nao foi chamado; a implementacao classifica os estados como
  `NOT_VERIFIABLE` quando o runtime nao esta acessivel.
- O accessor `obterSnapshotTef28ReadOnly` documenta que a leitura do ledger e
  condicionada a `runtimeAcessivel`; portanto, nao foi feita leitura avulsa do
  ledger que pudesse confundir estado persistido com estado do runtime ativo.

## Classificacao e limites

A ausencia de processos na enumeracao e evidencia de que **nenhum processo
correspondente estava observavel nesta captura**. Nao permite afirmar que
ERP/Native Host estao desconectados em outra maquina, sessao de usuario,
ambiente ou momento. Comunicacao e lease nao foram marcados como inativos:
ambos permanecem nao verificaveis.

## Seguranca operacional

Nenhum processo foi iniciado, encerrado ou reiniciado. Nenhuma chamada TEF,
operacao financeira, consulta ao banco oficial, alteracao de ledger, emissao,
consumo ou revogacao de permit, renovacao de sessao ou liberacao de slot foi
executada. O Gate nao foi alterado.
